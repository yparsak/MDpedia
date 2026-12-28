// Images (Phase 14). An upload is checked by its bytes, decoded and written again
// (which applies the camera orientation and drops metadata such as GPS), and
// stored in IMAGES_DIR under a random id. Nothing here ever deletes a stored
// image: there is no undo yet.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { IMAGE_ID, MIME_TYPES, sniffImageType } from './image-ref.js';

const SHARP_FORMAT = { png: 'png', jpg: 'jpeg', webp: 'webp', gif: 'gif' };

const fail = (status, ...errors) => ({ ok: false, status, errors });

// Loaded on first use, so a Pi where sharp will not install still runs the wiki;
// only uploading is refused.
let sharpModule = null;
export async function loadSharp() {
  if (!sharpModule) {
    sharpModule = (await import('sharp')).default;
    sharpModule.cache(false);
    sharpModule.concurrency(1);
  }
  return sharpModule;
}

export const imagePath = (config, id, ext) => path.join(config.paths.images, `${id}.${ext}`);

// Decodes and re-encodes. Resolves to { ok: true, type, data, width, height }
// or { ok: false, status, errors }.
export async function reencode(config, buffer) {
  const type = sniffImageType(buffer);
  if (!type) return fail(400, 'Only PNG, JPEG, WebP and GIF images are accepted.');

  let sharp;
  try {
    sharp = await loadSharp();
  } catch {
    return fail(503, 'The image library (sharp) is not installed or cannot run on this machine. Run: make install');
  }

  const limit = config.images.maxPixels;
  const tooLarge = fail(400, `The image is too large: at most ${limit} pixels, counting every frame.`);
  try {
    const animated = type === 'gif' || type === 'webp';
    const input = () => sharp(buffer, { animated, limitInputPixels: limit });
    // For an animated image, height is the height of all frames together.
    const meta = await sharp(buffer, { animated, limitInputPixels: false }).metadata();
    if (meta.width * meta.height > limit) return tooLarge;
    const image = (meta.pages ?? 1) > 1 ? input() : input().rotate();
    const { data, info } = await image.toFormat(SHARP_FORMAT[type]).toBuffer({ resolveWithObject: true });
    return { ok: true, type, data, width: info.width, height: info.pageHeight ?? info.height };
  } catch (err) {
    if (/pixel limit/i.test(String(err?.message))) return tooLarge;
    return fail(400, 'The image could not be read. It may be damaged.');
  }
}

// Stores one upload. file is multer's. Resolves to { ok: true, id } or { ok: false, status, errors }.
export async function saveImage(pool, config, { file, actor }) {
  if (!file?.buffer?.length) return fail(400, 'Choose an image file.');
  if (file.buffer.length > config.images.maxBytes) return fail(413, `The file is over the ${config.images.maxBytes} byte limit.`);
  const encoded = await reencode(config, file.buffer);
  if (!encoded.ok) return encoded;

  const id = crypto.randomBytes(16).toString('hex');
  const target = imagePath(config, id, encoded.type);
  const temp = `${target}.tmp`;
  await fs.mkdir(config.paths.images, { recursive: true, mode: 0o750 });
  try {
    await fs.writeFile(temp, encoded.data, { flag: 'wx', mode: 0o640 });
    await fs.rename(temp, target);
    await pool.query('INSERT INTO images (id, ext, width, height, bytes, created_by) VALUES (?, ?, ?, ?, ?, ?)', [
      id,
      encoded.type,
      encoded.width,
      encoded.height,
      encoded.data.length,
      actor,
    ]);
  } catch (err) {
    // This upload never became an image, so removing it deletes nothing anyone has seen.
    await fs.rm(temp, { force: true });
    await fs.rm(target, { force: true });
    throw err;
  }
  return { ok: true, id };
}

// The image as this visitor may see it, or null. A reader gets it only when a
// published doc shows it; an admin always. { fileName, mime }.
export async function findServable(pool, id, { isAdmin }) {
  if (!IMAGE_ID.test(id)) return null;
  const visible = isAdmin
    ? ''
    : 'AND EXISTS (SELECT 1 FROM doc_images di JOIN docs d ON d.id = di.doc_id WHERE di.image_id = i.id AND d.published = 1)';
  const [rows] = await pool.query(`SELECT i.id, i.ext FROM images i WHERE i.id = ? ${visible}`, [id]);
  const row = rows[0];
  return row && Object.hasOwn(MIME_TYPES, row.ext) ? { fileName: `${row.id}.${row.ext}`, mime: MIME_TYPES[row.ext] } : null;
}

// ------------------------------------------------------------- references

// Records the images of a new doc (on the caller's connection).
export async function insertImageRefs(conn, docId, ids) {
  if (ids.length === 0) return;
  await conn.query('INSERT IGNORE INTO doc_images (doc_id, image_id) VALUES ?', [ids.map((id) => [docId, id])]);
}

export async function replaceImageRefs(conn, docId, ids) {
  await conn.query('DELETE FROM doc_images WHERE doc_id = ?', [docId]);
  await insertImageRefs(conn, docId, ids);
}

// ----------------------------------------------------------------- reading

async function fileExists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

// The Images page: a page of uploads (newest first), plus the problems.
export async function listImages(pool, config, { limit, offset }) {
  const [[{ total }]] = await pool.query('SELECT COUNT(*) AS total FROM images');
  const [rows] = await pool.query(
    `SELECT i.id, i.ext, i.width, i.height, i.bytes, i.created_by, i.created_at,
            (SELECT COUNT(*) FROM doc_images di WHERE di.image_id = i.id) AS uses
       FROM images i ORDER BY i.created_at DESC, i.id LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return { total: Number(total), rows: rows.map((r) => ({ ...r, uses: Number(r.uses) })) };
}

// Report only. { missingFiles: [id], unknown: [{ docId, title, imageId }], unused: n }.
export async function imageReport(pool, config) {
  const [all] = await pool.query('SELECT id, ext FROM images');
  const missingFiles = [];
  for (const { id, ext } of all) if (!(await fileExists(imagePath(config, id, ext)))) missingFiles.push(id);
  const [unknown] = await pool.query(
    `SELECT di.doc_id, d.title, di.image_id FROM doc_images di JOIN docs d ON d.id = di.doc_id
       LEFT JOIN images i ON i.id = di.image_id WHERE i.id IS NULL ORDER BY di.doc_id LIMIT 100`,
  );
  const [[{ unused }]] = await pool.query(
    'SELECT COUNT(*) AS unused FROM images i WHERE NOT EXISTS (SELECT 1 FROM doc_images di WHERE di.image_id = i.id)',
  );
  return {
    missingFiles,
    unknown: unknown.map((r) => ({ docId: r.doc_id, title: r.title, imageId: r.image_id })),
    unused: Number(unused),
  };
}
