-- Phase 14: images.
--
-- images       one row per uploaded file. The file is IMAGES_DIR/<id>.<ext>; the id is
--              128 random bits, so an address cannot be guessed.
-- doc_images   which images the LIVE version of each doc shows. A reader is served an
--              image only when a published doc has a row here. Staged versions are not
--              recorded. No foreign key on image_id: a doc may name an image that was
--              never uploaded, which the Images page reports.

CREATE TABLE IF NOT EXISTS images (
  id         CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  ext        VARCHAR(4)   NOT NULL,
  width      INT UNSIGNED NOT NULL,
  height     INT UNSIGNED NOT NULL,
  bytes      INT UNSIGNED NOT NULL,
  created_by VARCHAR(64)  NOT NULL,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS doc_images (
  doc_id   INT UNSIGNED NOT NULL,
  image_id CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (doc_id, image_id),
  KEY idx_doc_images_image (image_id),
  CONSTRAINT fk_doc_images_doc FOREIGN KEY (doc_id) REFERENCES docs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO schema_migrations (version) VALUES ('014_images');
