-- Undoes 014. Destructive: the image records are lost. The files in IMAGES_DIR stay.
-- `make rollback-one` runs it only against the test database.

DROP TABLE IF EXISTS doc_images;
DROP TABLE IF EXISTS images;

DELETE FROM schema_migrations WHERE version = '014_images';
