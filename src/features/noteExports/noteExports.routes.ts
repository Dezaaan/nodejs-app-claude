import { Router } from "express";

import { requirePermission } from "../../shared/http/requirePermission.js";
import type { NoteExportsController } from "./noteExports.controller.js";

type CreateNoteExportsRoutesDependencies = {
  noteExportsController: NoteExportsController;
};

// Mounted behind requireAuth. Exporting is reading, so viewers may export.
export const createNoteExportsRoutes = ({
  noteExportsController,
}: CreateNoteExportsRoutesDependencies): Router => {
  const router = Router();

  const canView = requirePermission("notes.view");

  router.post("/", canView, noteExportsController.startExport);
  router.get("/", canView, noteExportsController.listExports);
  router.get("/:id", canView, noteExportsController.getExport);
  router.post(
    "/:id/download-link",
    canView,
    noteExportsController.createDownloadLink,
  );

  return router;
};

// Not behind requireAuth: the signed link is the permission.
export const createExportFilesRoutes = ({
  noteExportsController,
}: CreateNoteExportsRoutesDependencies): Router => {
  const router = Router();

  router.get("/:id", noteExportsController.downloadFile);

  return router;
};
