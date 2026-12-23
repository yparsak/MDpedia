-- Undoes 013. Destructive: the parent and order of every chapter are lost from the
-- table (the front matter in the files keeps them).
-- `make rollback-one` runs it only against the test database.

ALTER TABLE docs DROP INDEX IF EXISTS idx_docs_parent;
ALTER TABLE docs
  DROP COLUMN IF EXISTS chapter_order,
  DROP COLUMN IF EXISTS parent_slug;

DELETE FROM schema_migrations WHERE version = '013_chapters';
