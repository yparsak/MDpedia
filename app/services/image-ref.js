// The one definition of an image address and of the file types accepted. No
// imports, so the renderer and the tests can use it without the image library.

// Exactly /img/<32 lowercase hex>: no scheme, host, query or extension.
export const IMAGE_SRC = /^\/img\/([0-9a-f]{32})$/;
export const IMAGE_ID = /^[0-9a-f]{32}$/;

export const imageSrc = (id) => `/img/${id}`;

export const MIME_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

// The type from the first bytes, never from the name or the declared MIME type.
// Resolves to a key of MIME_TYPES, or null. SVG and everything else is refused
// here, before the image library sees the data.
export function sniffImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  const ascii = (from, to) => buffer.toString('latin1', from, to);
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'gif';
  return null;
}

// What a new version of a doc does to its images: { removed: [id], added: [id] }.
export function compareImages(before, after) {
  return {
    removed: before.filter((id) => !after.includes(id)),
    added: after.filter((id) => !before.includes(id)),
  };
}
