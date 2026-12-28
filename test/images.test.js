// Images (Phase 14): type sniffing, what the renderer lets through, and who is
// served an image. The last group needs the test database (scripts/lib/test-db.js).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../app/app.js';
import { compareImages, sniffImageType } from '../app/services/image-ref.js';
import { reencode } from '../app/services/images.js';
import { renderMarkdown } from '../app/services/markdown.js';
import { openTestDatabase } from '../scripts/lib/test-db.js';

const ID = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);
const bytes = (...parts) => Buffer.concat([...parts.map((p) => Buffer.from(p)), Buffer.alloc(12)]);
const config = { images: { maxPixels: 10000, maxBytes: 1024 * 1024 } };

test('the type comes from the bytes; SVG and HTML are refused', () => {
  assert.equal(sniffImageType(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png');
  assert.equal(sniffImageType(bytes([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.equal(sniffImageType(bytes('RIFF', [0, 0, 0, 0], 'WEBP')), 'webp');
  assert.equal(sniffImageType(bytes('GIF89a')), 'gif');
  for (const text of ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', '<html><script>x</script></html>', '']) {
    assert.equal(sniffImageType(Buffer.from(text)), null);
  }
});

test('a new version reports the images it removes and adds', () => {
  assert.deepEqual(compareImages([ID], [OTHER]), { removed: [ID], added: [OTHER] });
  assert.deepEqual(compareImages([ID], [ID]), { removed: [], added: [] });
});

test('an app image is rendered with only src, alt and loading', async () => {
  const { html, imageIds } = await renderMarkdown(`![a "b" <c>](/img/${ID} "title")\n\n![r][x]\n\n[x]: /img/${OTHER}`, { title: 'T' });
  assert.deepEqual(imageIds, [ID, OTHER]);
  assert.equal(html.match(/<img /g).length, 2);
  assert.doesNotMatch(html, /title=/);
});

test('every other image address stays inert', async () => {
  const addresses = [
    'https://example.invalid/x.png', `//example.invalid/img/${ID}`, `https://example.invalid/img/${ID}`, 'data:image/png;base64,AAAA',
    'javascript:alert(1)', 'photo.png', `/img/${ID}?x=1`, `/img/${ID}/..`, `/img/../admin`, `/img/${'A'.repeat(32)}`,
  ];
  for (const address of addresses) {
    const { html, imageIds } = await renderMarkdown(`![alt](${address})`, { title: 'T' });
    assert.doesNotMatch(html, /<img/, address);
    assert.deepEqual(imageIds, [], address);
  }
});

test('raw <img> HTML and images inside code are not images', async () => {
  const { html, imageIds } = await renderMarkdown(`<img src="/img/${ID}">\n\n\`![x](/img/${ID})\``, { title: 'T' });
  assert.doesNotMatch(html, /<img/);
  assert.deepEqual(imageIds, []);
});

let sharp = null;
try {
  sharp = (await import('sharp')).default;
} catch {
  // Skipped below, with the reason shown.
}

describe('re-encoding', { skip: sharp ? false : 'sharp is not installed' }, () => {
  const picture = (width, height) => sharp({ create: { width, height, channels: 3, background: '#336699' } });

  test('metadata is dropped and the orientation applied', async () => {
    const input = await picture(20, 10).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const result = await reencode(config, input);
    assert.equal(result.ok, true);
    assert.deepEqual([result.width, result.height], [10, 20]);
    const meta = await sharp(result.data).metadata();
    assert.equal(meta.exif, undefined);
    assert.equal(meta.orientation, undefined);
  });

  test('each format is accepted', async () => {
    for (const format of ['png', 'jpeg', 'webp', 'gif']) {
      const result = await reencode(config, await picture(10, 10).toFormat(format).toBuffer());
      assert.equal(result.ok, true, format);
    }
  });

  test('too many pixels and damaged files are refused', async () => {
    assert.equal((await reencode(config, await picture(200, 200).png().toBuffer())).ok, false);
    assert.equal((await reencode(config, bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).ok, false);
  });
});

const db = openTestDatabase();

describe('who is served an image', { skip: db ? false : 'TEST_DB_NAME is not set (run `make test`)' }, () => {
  let server;
  let base;
  let dir;
  let docId;

  const cleanup = async () => {
    await db.pool.query("DELETE FROM docs WHERE slug = 'img-test'");
    await db.pool.query('DELETE FROM images WHERE id IN (?)', [[ID, OTHER]]);
  };
  const get = (id) => fetch(`${base}/img/${id}`);

  before(async () => {
    await cleanup();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), '.mdpedia-img-'));
    for (const id of [ID, OTHER]) {
      await fs.writeFile(path.join(dir, `${id}.png`), 'x');
      await db.pool.query("INSERT INTO images (id, ext, width, height, bytes, created_by) VALUES (?, 'png', 1, 1, 1, 'test')", [id]);
    }
    const [result] = await db.pool.query(
      `INSERT INTO docs (slug, title, status, published, body_hash, html, plain_text)
       VALUES ('img-test', 'Image test', 'ready', 0, ?, '', '')`,
      ['a'.repeat(64)],
    );
    docId = result.insertId;
    await db.pool.query('INSERT INTO doc_images (doc_id, image_id) VALUES (?, ?)', [docId, ID]);
    const app = createApp({ config: { ...db.config, paths: { ...db.config.paths, images: dir } }, pool: db.pool });
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (dir) await fs.rm(dir, { recursive: true, force: true });
    await cleanup();
    await db.pool.end();
  });

  test('only while a published document shows it', async () => {
    assert.equal((await get(ID)).status, 404);
    await db.pool.query('UPDATE docs SET published = 1 WHERE id = ?', [docId]);
    const served = await get(ID);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.equal(served.headers.get('cache-control'), 'no-store');
    assert.equal((await get(OTHER)).status, 404, 'an image no document shows');
    await db.pool.query('UPDATE docs SET published = 0 WHERE id = ?', [docId]);
    assert.equal((await get(ID)).status, 404);
  });
});
