-- Phase 13: chapters (a document filed under a parent document).
--
-- parent_slug    the slug of the parent document, or NULL. It is a slug, not an id,
--                so a chapter can be imported before its parent exists. Slugs are
--                permanent and unique, so the pointer cannot go stale. Nothing
--                enforces that the parent exists: the reader queries hide a chapter
--                from the lists only while its parent is published and is not
--                itself a chapter, and list it as a normal document otherwise.
-- chapter_order  position among the chapters of one parent (ties by title), or NULL.
--
-- The front matter keys `parent` and `order` are canonical; these columns follow.

ALTER TABLE docs
  ADD COLUMN IF NOT EXISTS parent_slug   VARCHAR(80)  NULL,
  ADD COLUMN IF NOT EXISTS chapter_order INT UNSIGNED NULL;

ALTER TABLE docs ADD INDEX IF NOT EXISTS idx_docs_parent (parent_slug, chapter_order);

INSERT IGNORE INTO schema_migrations (version) VALUES ('013_chapters');
