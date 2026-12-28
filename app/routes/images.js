import { Router } from 'express';
import { findServable } from '../services/images.js';
import { COOKIE_NAME, loadSession, parseCookies } from '../services/sessions.js';

// Serves uploaded images. An image a visitor may not see, an unknown id and a
// missing file all get the one generic 404. Nothing is cached, so unpublishing
// a document takes effect at once.
export function imagesRouter({ pool, config }) {
  const router = Router();

  const notFound = (res) => res.status(404).render('404', { title: 'Page not found' });

  router.get('/img/:id', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const session = await loadSession(pool, config, parseCookies(req.headers.cookie)[COOKIE_NAME]);
    const image = await findServable(pool, req.params.id, { isAdmin: session !== null });
    if (!image) return notFound(res);
    res.type(image.mime);
    res.set('Content-Disposition', 'inline');
    // root: only the file name is checked for dot segments, not the directory.
    res.sendFile(image.fileName, { root: config.paths.images, cacheControl: false, etag: false, lastModified: false }, (err) => {
      if (!err) return;
      if (res.headersSent) return;
      res.removeHeader('Content-Disposition');
      if (err.code === 'ENOENT' || err.status === 404) {
        res.type('html');
        return notFound(res);
      }
      next(err);
    });
  });

  return router;
}
