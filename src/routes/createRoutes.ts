import { Router } from "express";
import type { AppContainer } from "../app/container.types.js";
import { createAuthRoutes } from "../features/auth/auth.routes.js";
import {
  createExportFilesRoutes,
  createNoteExportsRoutes,
} from "../features/noteExports/noteExports.routes.js";
import { createNotesRoutes } from "../features/notes/notes.routes.js";
import { createRateLimiter } from "../shared/http/createRateLimiter.js";
import { createTrustedOriginMiddleware } from "../shared/http/trustedOriginMiddleware.js";

export const createRoutes = (container: AppContainer): Router => {
  const router = Router();
  const { auth, notes, noteExports } = container.features;

  const authRateLimiter = createRateLimiter({
    name: "auth",
    limit: container.config.rateLimit.authPerMinute,
    windowMs: 60_000,
    redis: container.infrastructure.redis,
    logger: container.infrastructure.logger,
  });

  router.use(
    "/auth",
    authRateLimiter,
    // Auth routes use the refresh token cookie, so they need CSRF protection.
    createTrustedOriginMiddleware(container.config.cors.origin),
    createAuthRoutes({
      authController: auth.controller,
      requireAuth: auth.requireAuth,
    }),
  );

  // Before "/notes", whose "/:id" would otherwise take "exports" as an id.
  // Paths must match NOTE_EXPORTS_PATH and EXPORT_FILES_PATH.
  router.use(
    "/notes/exports",
    auth.requireAuth,
    createNoteExportsRoutes({
      noteExportsController: noteExports.controller,
    }),
  );

  // Signed download links: no access token.
  router.use(
    "/export-files",
    createExportFilesRoutes({
      noteExportsController: noteExports.controller,
    }),
  );

  router.use(
    "/notes",
    auth.requireAuth,
    createNotesRoutes({
      notesController: notes.controller,
    }),
  );

  return router;
};
