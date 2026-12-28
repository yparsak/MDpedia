import { Router } from 'express';
import { verifyCsrf } from '../middleware/admin-session.js';
import { receiveUpload } from '../middleware/receive-upload.js';
import { recordAudit } from '../services/audit.js';
import { IMAGE_ID, imageSrc } from '../services/image-ref.js';
import { imageReport, listImages, saveImage } from '../services/images.js';
import { pageCount, parsePage } from '../services/pagination.js';

const PAGE_SIZE = 24;

// Upload an image, then paste its snippet into a document. There is no delete.
export function adminImagesRouter({ pool, config, needAdmin }) {
  const router = Router();
  const receive = receiveUpload({ maxBytes: config.images.maxBytes });

  async function renderPage(req, res, status, errors = []) {
    const page = parsePage(req.query.page);
    const { total, rows } = await listImages(pool, config, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
    // Only an id is honoured, so a crafted ?added= puts no text of its own on the page.
    const added = typeof req.query.added === 'string' && IMAGE_ID.test(req.query.added) ? req.query.added : '';
    res.status(status).render('admin/images', {
      title: 'Images',
      errors,
      added: added ? `![description](${imageSrc(added)})` : '',
      rows: rows.map((r) => ({
        src: imageSrc(r.id),
        snippet: `![description](${imageSrc(r.id)})`,
        width: r.width,
        height: r.height,
        bytes: r.bytes,
        createdBy: r.created_by,
        createdAt: r.created_at,
        uses: r.uses,
      })),
      report: await imageReport(pool, config),
      maxBytes: config.images.maxBytes,
      maxPixels: config.images.maxPixels,
      page,
      pages: pageCount(total, PAGE_SIZE),
      total,
    });
  }

  router.get('/', needAdmin, (req, res) => renderPage(req, res, 200));

  router.post('/', needAdmin, receive, verifyCsrf, async (req, res) => {
    if (req.uploadError) {
      const tooBig = req.uploadError.code === 'LIMIT_FILE_SIZE';
      const message = tooBig ? `The file is over the ${config.images.maxBytes} byte limit.` : 'The upload could not be read. Choose the file again.';
      return renderPage(req, res, tooBig ? 413 : 400, [message]);
    }
    const result = await saveImage(pool, config, { file: req.file, actor: req.session.username });
    if (!result.ok) return renderPage(req, res, result.status, result.errors);
    await recordAudit(pool, {
      actor: req.session.username,
      action: 'image.upload',
      targetType: 'image',
      targetId: null,
      summary: `Uploaded image ${result.id}.`,
      ip: req.ip,
    });
    res.redirect(303, `/admin/images?added=${result.id}`);
  });

  return router;
}
