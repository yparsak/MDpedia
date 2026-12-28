// Renders every document again from its file and records which images it shows.
// Needed once after Phase 14, for documents that already held image syntax.
// Run with `make rerender`. A doc whose file differs from its row, or that needs
// attention, is skipped: the reconciliation scan handles those.

import { loadEnvFile, loadConfig } from '../app/config.js';
import { createPool } from '../app/db.js';
import { readDocFile } from '../app/services/docfiles.js';
import { bodyHash } from '../app/services/frontmatter.js';
import { replaceImageRefs } from '../app/services/images.js';
import { renderWithLinks } from '../app/services/wiki-links.js';

loadEnvFile();
const result = loadConfig();
if (!result.ok) {
  console.error(result.errors.join('\n'));
  process.exit(1);
}
const { config } = result;
const pool = createPool(config.db);
let done = 0;
let skipped = 0;
try {
  const [docs] = await pool.query('SELECT id, slug, title, body_hash, attention FROM docs ORDER BY id');
  for (const doc of docs) {
    try {
      const { body } = await readDocFile(config, doc.slug);
      if (doc.attention !== null || bodyHash(body) !== doc.body_hash) throw new Error('needs a rescan or attention');
      const rendered = await renderWithLinks(pool, body, doc.title);
      await pool.query('UPDATE docs SET html = ?, updated_at = updated_at WHERE id = ?', [rendered.html, doc.id]);
      await replaceImageRefs(pool, doc.id, rendered.imageIds);
      done += 1;
    } catch (err) {
      skipped += 1;
      console.warn(`skipped ${doc.slug}: ${err.message}`);
    }
  }
} finally {
  await pool.end();
}
console.log(`${done} document(s) rendered again, ${skipped} skipped.`);
process.exit(skipped > 0 ? 1 : 0);
