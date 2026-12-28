// Chapters: a document filed under a parent document.
//
// The first half needs no database. The second half uses a real one, so it runs only
// against a database whose name ends in _test, taken from TEST_DB_NAME
// (scripts/lib/test-db.js); `make test` sets it. Without it that half is skipped.
//
// What is pinned down:
//   - readers do not see a chapter in the home and category lists while its parent is
//     published; admins see everything, with the chapters marked
//   - it fails open: a missing or unpublished parent, a loop, a parent that is itself a
//     chapter, a self-reference all leave the document listed
//   - nothing else changes: the chapter is still served and searchable, the category
//     count still includes it, and the pager total follows the list

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app/app.js';
import { chapterOfSql, checkParent, hiddenChapterSql, normalizeParent } from '../app/services/chapters.js';
import { loadTree, publishedSubtreeCounts } from '../app/services/categories.js';
import { listPublished } from '../app/services/docs.js';
import { listPublishedInCategory } from '../app/services/doc-categories.js';
import { parseFrontMatter, serializeFrontMatter } from '../app/services/frontmatter.js';
import { COOKIE_NAME, createSession } from '../app/services/sessions.js';
import { openTestDatabase } from '../scripts/lib/test-db.js';

// ------------------------------------------------------------ without a database

test('a parent is normalised to a slug, and nonsense is refused', () => {
  assert.deepEqual(normalizeParent('RAG Guide'), { slug: 'rag-guide' });
  assert.deepEqual(normalizeParent('  rag-guide  '), { slug: 'rag-guide' });
  assert.match(normalizeParent('!!!').error, /no letters or digits/);
  assert.match(normalizeParent('x'.repeat(200)).error, /longer than 80/);
});

test('the SQL that hides a chapter needs a published parent that is not a chapter', () => {
  const sql = hiddenChapterSql('d');
  assert.match(sql, /hp\.slug = d\.parent_slug/);
  assert.match(sql, /hp\.published = 1/);
  assert.match(sql, /hp\.parent_slug IS NULL/);
  assert.match(sql, /hp\.id <> d\.id/);
  assert.match(chapterOfSql('d'), /^\(SELECT hp\.title FROM docs hp WHERE /);
});

test('parent and order are read from front matter and written back in a fixed place', () => {
  const parsed = parseFrontMatter('---\nparent: rag-guide\norder: 3\n---\nbody');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.parent, 'rag-guide');
  assert.equal(parsed.data.order, 3);

  const text = serializeFrontMatter({ order: 3, summary: 'S', parent: 'rag-guide', title: 'T', id: 1 }, 'x');
  assert.match(text, /^---\nid: 1\ntitle: T\nparent: rag-guide\norder: 3\nsummary: S\n---\nx$/);

  for (const bad of ['order: -1', 'order: two', 'order: 1.5', 'parent: 12']) {
    assert.equal(parseFrontMatter(`---\n${bad}\n---\nbody`).ok, false, bad);
  }
});

// A stand-in for the pool: the count of chapters under the doc, then the parent's row.
const fakePool = ({ children = 0, parent = null }) => ({
  query: async (sql) => (sql.includes('COUNT(*)') ? [[{ children }]] : [parent ? [parent] : []]),
});

test('a document cannot be its own parent', async () => {
  const result = await checkParent(fakePool({}), { slug: 'a', parentSlug: 'a' });
  assert.equal(result.ok, false);
  assert.match(result.error, /own parent/);
});

test('a document with chapters cannot become a chapter', async () => {
  const result = await checkParent(fakePool({ children: 2 }), { slug: 'rag', parentSlug: 'book' });
  assert.equal(result.ok, false);
  assert.match(result.error, /two levels/);
});

test('a parent that is itself a chapter is refused', async () => {
  const parent = { id: 9, slug: 'mid', title: 'Mid', published: 1, parent_slug: 'top' };
  const result = await checkParent(fakePool({ parent }), { slug: 'leaf', parentSlug: 'mid' });
  assert.equal(result.ok, false);
  assert.match(result.error, /itself a chapter/);
});

test('a parent that does not exist yet is allowed from a file, refused from the form', async () => {
  const fromFile = await checkParent(fakePool({}), { slug: 'a', parentSlug: 'later' });
  assert.deepEqual(fromFile, { ok: true, parent: null });
  const fromForm = await checkParent(fakePool({}), { slug: 'a', parentSlug: 'later', requireExisting: true });
  assert.equal(fromForm.ok, false);
  assert.match(fromForm.error, /No document has the slug "later"/);
});

test('a valid parent is accepted', async () => {
  const parent = { id: 9, slug: 'rag', title: 'RAG', published: 1, parent_slug: null };
  const result = await checkParent(fakePool({ parent }), { slug: 'chunking', parentSlug: 'rag', requireExisting: true });
  assert.equal(result.ok, true);
  assert.equal(result.parent.slug, 'rag');
});

// ---------------------------------------------------------- against the database

const db = openTestDatabase();

const T = 'Chapzz';
const DOCS = [
  { slug: 'chap-rag', title: `${T} RAG Guide`, published: 1, parent: null, order: null },
  { slug: 'chap-rag-1', title: `${T} Chunking`, published: 1, parent: 'chap-rag', order: 2 },
  { slug: 'chap-rag-2', title: `${T} Embeddings`, published: 1, parent: 'chap-rag', order: 1 },
  { slug: 'chap-rag-draft', title: `${T} Draft Chapter`, published: 0, parent: 'chap-rag', order: 3 },
  { slug: 'chap-orphan', title: `${T} Orphan`, published: 1, parent: 'chap-nowhere', order: null },
  { slug: 'chap-plain', title: `${T} Plain`, published: 1, parent: null, order: null },
  { slug: 'chap-off-parent', title: `${T} Offline Parent`, published: 0, parent: null, order: null },
  { slug: 'chap-off-child', title: `${T} Offline Child`, published: 1, parent: 'chap-off-parent', order: null },
  { slug: 'chap-loop-a', title: `${T} Loop A`, published: 1, parent: 'chap-loop-b', order: null },
  { slug: 'chap-loop-b', title: `${T} Loop B`, published: 1, parent: 'chap-loop-a', order: null },
];
const HIDDEN_FOR_READERS = ['chap-rag-1', 'chap-rag-2'];
const LISTED = ['chap-rag', 'chap-orphan', 'chap-plain', 'chap-off-child', 'chap-loop-a', 'chap-loop-b'];
const titleOf = (slug) => DOCS.find((d) => d.slug === slug).title;

describe('chapters against the test database', { skip: db ? false : 'TEST_DB_NAME is not set (run `make test`)' }, () => {
  let server;
  let base;
  let adminCookie;
  let categoryId;
  const ids = new Map();

  const cleanup = async () => {
    await db.pool.query("DELETE FROM sessions WHERE admin_id IN (SELECT id FROM admin_users WHERE username = 'chap-admin')");
    await db.pool.query("DELETE FROM admin_users WHERE username = 'chap-admin'");
    await db.pool.query("DELETE FROM docs WHERE slug LIKE 'chap-%'");
    await db.pool.query("DELETE FROM categories WHERE slug = 'chap-cat'");
  };

  const get = async (path, { admin = false, cookie = null } = {}) => {
    const headers = admin ? { cookie: adminCookie } : cookie ? { cookie } : {};
    const res = await fetch(`${base}${path}`, { redirect: 'manual', headers });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };

  const setPublished = (slug, published) => db.pool.query('UPDATE docs SET published = ? WHERE slug = ?', [published, slug]);

  before(async () => {
    await cleanup();

    const [category] = await db.pool.query("INSERT INTO categories (parent_id, name, slug, sort_order) VALUES (NULL, 'Chap Cat', 'chap-cat', 1)");
    categoryId = category.insertId;

    for (const d of DOCS) {
      const [result] = await db.pool.query(
        `INSERT INTO docs (slug, title, status, published, summary, body_hash, html, plain_text, parent_slug, chapter_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [d.slug, d.title, d.published ? 'published' : 'unpublished', d.published, `Summary of ${d.title}`, 'a'.repeat(64), `<p>Body of ${d.title}</p>`, `${T} body`, d.parent, d.order],
      );
      ids.set(d.slug, result.insertId);
      await db.pool.query('INSERT INTO doc_categories (doc_id, category_id, position) VALUES (?, ?, 1)', [result.insertId, categoryId]);
      await db.pool.query("INSERT INTO doc_terms (doc_id, kind, term, weight) VALUES (?, 'keyword', ?, 2)", [result.insertId, 'chapzz']);
    }

    const [admin] = await db.pool.query("INSERT INTO admin_users (username, password_hash) VALUES ('chap-admin', 'not-a-real-hash')");
    const session = await createSession(db.pool, db.config, admin.insertId);
    adminCookie = `${COOKIE_NAME}=${session.token}`;

    const app = createApp({ config: db.config, pool: db.pool });
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await cleanup();
    await db.pool.end();
  });

  test('readers do not see a chapter on the home page, but do see everything that fails open', async () => {
    const res = await get('/');
    assert.equal(res.status, 200);
    for (const slug of HIDDEN_FOR_READERS) assert.ok(!res.text.includes(titleOf(slug)), `${slug} must not be listed`);
    for (const slug of LISTED) assert.ok(res.text.includes(titleOf(slug)), `${slug} must be listed`);
    assert.ok(!res.text.includes(`chapter of ${titleOf('chap-rag')}`), 'readers get no admin markers');
  });

  test('an admin sees every document, with the chapters marked', async () => {
    const res = await get('/', { admin: true });
    assert.equal(res.status, 200);
    for (const slug of [...HIDDEN_FOR_READERS, ...LISTED]) assert.ok(res.text.includes(titleOf(slug)), `${slug} must be listed for an admin`);
    assert.ok(res.text.includes(`chapter of ${titleOf('chap-rag')}`));
    assert.ok(!res.text.includes(titleOf('chap-rag-draft')), 'an unpublished chapter is never listed');
    assert.ok(!res.text.includes(`chapter of ${titleOf('chap-off-parent')}`), 'a chapter that readers still see is not marked');
  });

  test('a stale or forged cookie is treated as a reader', async () => {
    const res = await get('/', { cookie: `${COOKIE_NAME}=${'x'.repeat(43)}` });
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes(titleOf('chap-rag-1')));
  });

  test('the list pages say they vary by cookie, so a cache cannot mix the two views', async () => {
    for (const path of ['/', '/category/chap-cat']) {
      const res = await get(path);
      assert.match(res.headers.get('vary') ?? '', /cookie/i, path);
    }
  });

  test('the category page follows the same rule', async () => {
    const reader = await get('/category/chap-cat');
    assert.equal(reader.status, 200);
    for (const slug of HIDDEN_FOR_READERS) assert.ok(!reader.text.includes(titleOf(slug)));
    for (const slug of LISTED) assert.ok(reader.text.includes(titleOf(slug)));

    const admin = await get('/category/chap-cat', { admin: true });
    for (const slug of HIDDEN_FOR_READERS) assert.ok(admin.text.includes(titleOf(slug)));
  });

  test('the pager total follows the list, and the category count does not change', async () => {
    const readerHome = await listPublished(db.pool, { limit: 1000, offset: 0 });
    const adminHome = await listPublished(db.pool, { limit: 1000, offset: 0, includeChapters: true });
    assert.equal(adminHome.total - readerHome.total, HIDDEN_FOR_READERS.length);
    assert.equal(readerHome.rows.length, readerHome.total);

    const readerCategory = await listPublishedInCategory(db.pool, categoryId, { limit: 1000, offset: 0 });
    const adminCategory = await listPublishedInCategory(db.pool, categoryId, { limit: 1000, offset: 0, includeChapters: true });
    assert.equal(readerCategory.total, LISTED.length);
    assert.equal(adminCategory.total, LISTED.length + HIDDEN_FOR_READERS.length);

    const counts = await publishedSubtreeCounts(db.pool, await loadTree(db.pool));
    assert.equal(counts.get(categoryId), LISTED.length + HIDDEN_FOR_READERS.length, 'the category still counts its chapters');
  });

  test('a chapter is still served, and found by search', async () => {
    const page = await get(`/wiki/chap-cat/chap-rag-1`);
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(titleOf('chap-rag-1')));

    const search = await get('/search?q=chapzz');
    assert.equal(search.status, 200);
    for (const slug of HIDDEN_FOR_READERS) assert.ok(search.text.includes(titleOf(slug)), `${slug} must stay searchable`);
  });

  test('the parent page lists its published chapters in order, and a chapter names its parent and neighbours', async () => {
    const parent = await get('/wiki/chap-cat/chap-rag');
    assert.equal(parent.status, 200);
    const embeddings = parent.text.indexOf(titleOf('chap-rag-2'));
    const chunking = parent.text.indexOf(titleOf('chap-rag-1'));
    assert.ok(embeddings > -1 && chunking > embeddings, 'chapter 1 (Embeddings) comes before chapter 2 (Chunking)');
    assert.ok(!parent.text.includes(titleOf('chap-rag-draft')), 'an unpublished chapter is not listed');

    const first = await get('/wiki/chap-cat/chap-rag-2');
    assert.ok(first.text.includes('Chapter of'));
    assert.ok(first.text.includes('rel="next"') && !first.text.includes('rel="prev"'));
    const second = await get('/wiki/chap-cat/chap-rag-1');
    assert.ok(second.text.includes('rel="prev"') && !second.text.includes('rel="next"'));
  });

  test('unpublishing the parent puts its chapters back in the lists, and publishing it hides them again', async () => {
    await setPublished('chap-rag', 0);
    try {
      const res = await get('/');
      for (const slug of HIDDEN_FOR_READERS) assert.ok(res.text.includes(titleOf(slug)), `${slug} must be listed while its parent is unpublished`);
      const chapter = await get('/wiki/chap-cat/chap-rag-1');
      assert.ok(!chapter.text.includes('Chapter of'), 'no "Chapter of" line while the parent is not published');
    } finally {
      await setPublished('chap-rag', 1);
    }
    const again = await get('/');
    for (const slug of HIDDEN_FOR_READERS) assert.ok(!again.text.includes(titleOf(slug)));
  });

  test('a loop hides nobody, and a chapter of a chapter is listed', async () => {
    await db.pool.query("UPDATE docs SET parent_slug = 'chap-rag-1' WHERE slug = 'chap-plain'");
    try {
      const res = await get('/');
      assert.ok(res.text.includes(titleOf('chap-plain')), 'a chapter whose parent is a chapter is listed');
      assert.ok(res.text.includes(titleOf('chap-loop-a')) && res.text.includes(titleOf('chap-loop-b')), 'a loop hides neither');
    } finally {
      await db.pool.query("UPDATE docs SET parent_slug = NULL WHERE slug = 'chap-plain'");
    }
  });
});
