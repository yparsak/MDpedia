// Chapters: a document filed under a parent document ("RAG" with its chapters).
//
// The rules, which every reader query shares:
//   - Two levels only. A chapter cannot have chapters, and a parent cannot be a chapter.
//   - A chapter is left out of the reader's browse lists (home, category pages) only
//     while its parent exists, is published and is not itself a chapter. In every
//     other case it is listed as a normal document ("fail open"), so unpublishing a
//     parent, or a typo in `parent:`, never makes a published document unreachable.
//     Because the parent must not be a chapter, a loop (A under B, B under A) hides nobody.
//   - Nothing else changes. A chapter stays published and reachable by URL, search,
//     [[links]] and backlinks, and it still counts in the category totals. Admins see
//     every document in the lists, with the chapters marked.
//
// The parent is a slug (permanent and unique) so a chapter can be imported before
// its parent. The front matter keys `parent` and `order` are canonical: a change
// writes the file first and then the row, like categories.

import { SLUG_MAX, SLUG_PATTERN, slugify } from '../public/js/slug.js';
import { updateDocFile } from './docfiles.js';

export const ORDER_MAX = 100000;

// The parent that hides a chapter from the reader lists: published, and not a chapter.
// `alias` is the docs alias of the chapter in the outer query (a constant, never user input).
const parentConditions = (alias) =>
  `hp.slug = ${alias}.parent_slug AND hp.published = 1 AND hp.parent_slug IS NULL AND hp.id <> ${alias}.id`;

// SQL that is true when the doc is a chapter hidden from the reader lists.
export const hiddenChapterSql = (alias = 'd') => `EXISTS (SELECT 1 FROM docs hp WHERE ${parentConditions(alias)})`;

// SQL for the title of the parent that hides the chapter, or NULL when it is not hidden.
export const chapterOfSql = (alias = 'd') => `(SELECT hp.title FROM docs hp WHERE ${parentConditions(alias)})`;

// Chapters are ordered by their number, the ones without a number last, then by title.
const CHAPTER_ORDER = 'chapter_order IS NULL, chapter_order, title, id';

// The published chapters of a doc, in reading order. A chapter has none of its own.
export async function listChapters(pool, parent) {
  if (parent.parent_slug) return [];
  const [rows] = await pool.query(
    `SELECT id, slug, title, summary FROM docs WHERE parent_slug = ? AND published = 1 ORDER BY ${CHAPTER_ORDER}`,
    [parent.slug],
  );
  return rows;
}

// The parent row of a chapter when the chapter is hidden from the lists because of it, else null.
export async function getParent(pool, doc) {
  if (!doc.parent_slug) return null;
  const [rows] = await pool.query(
    'SELECT id, slug, title, summary, parent_slug FROM docs WHERE slug = ? AND published = 1 AND parent_slug IS NULL AND id <> ?',
    [doc.parent_slug, doc.id],
  );
  return rows[0] ?? null;
}

// ------------------------------------------------------------------ checking

// A parent typed by an admin or written in front matter, as a slug. { slug } or { error }.
export function normalizeParent(value) {
  const slug = slugify(String(value ?? ''), { max: Infinity });
  if (slug === '') return { error: 'The parent has no letters or digits to make a slug from.' };
  if (slug.length > SLUG_MAX || !SLUG_PATTERN.test(slug)) return { error: `The parent slug is longer than ${SLUG_MAX} characters.` };
  return { slug };
}

// { ok: true, parent } or { ok: false, error }. `parent` is the parent's row, or null
// when no document has that slug yet. requireExisting: the admin form refuses a parent
// that does not exist (a file may name one that arrives later).
export async function checkParent(pool, { slug, parentSlug, requireExisting = false }) {
  if (parentSlug === slug) return { ok: false, error: 'A document cannot be its own parent.' };

  const [[{ children }]] = await pool.query('SELECT COUNT(*) AS children FROM docs WHERE parent_slug = ?', [slug]);
  if (Number(children) > 0) {
    return { ok: false, error: 'This document has chapters of its own, so it cannot be a chapter. Only two levels are supported.' };
  }

  const [rows] = await pool.query('SELECT id, slug, title, published, parent_slug FROM docs WHERE slug = ?', [parentSlug]);
  const parent = rows[0] ?? null;
  if (!parent) {
    return requireExisting ? { ok: false, error: `No document has the slug "${parentSlug}".` } : { ok: true, parent: null };
  }
  if (parent.parent_slug) {
    return { ok: false, error: `"${parentSlug}" is itself a chapter of "${parent.parent_slug}". Only two levels are supported.` };
  }
  return { ok: true, parent };
}

// ------------------------------------------------------------------ changing

// Sets or clears (parentSlug null) the parent and the order. File first, then the row.
// Throws like updateDocFile if the file is missing or cannot be parsed.
export async function setDocParent(pool, config, doc, { parentSlug, order }) {
  const chapterOrder = parentSlug === null ? null : order;
  await updateDocFile(config, doc.slug, (data) => ({
    ...data,
    parent: parentSlug ?? undefined,
    order: chapterOrder ?? undefined,
  }));
  await pool.query('UPDATE docs SET parent_slug = ?, chapter_order = ? WHERE id = ?', [parentSlug, chapterOrder, doc.id]);
}

// What the admin page shows: the parent (with how it affects listing) and the chapters.
//   parent.state: 'ok' (the chapter is hidden from reader lists), or why it is listed as a normal document:
//   'missing' (no such doc), 'unpublished', 'nested' (the parent is a chapter itself).
export async function describeChapters(pool, doc) {
  let parent = null;
  if (doc.parent_slug) {
    const [rows] = await pool.query('SELECT id, slug, title, published, parent_slug FROM docs WHERE slug = ?', [doc.parent_slug]);
    const row = rows[0];
    const state = !row ? 'missing' : row.parent_slug ? 'nested' : !row.published ? 'unpublished' : 'ok';
    parent = { slug: doc.parent_slug, id: row?.id ?? null, title: row?.title ?? '', state };
  }
  const [chapters] = await pool.query(
    `SELECT id, slug, title, published, chapter_order FROM docs WHERE parent_slug = ? ORDER BY ${CHAPTER_ORDER}`,
    [doc.slug],
  );
  return {
    parent,
    chapters: chapters.map((c) => ({ id: c.id, slug: c.slug, title: c.title, published: Boolean(c.published), order: c.chapter_order })),
  };
}
