import type { RequestHandler } from "express";
import { pipeline } from "node:stream/promises";

import { getAuth } from "../../shared/http/authContext.js";
import { validatedHandler } from "../../shared/http/validatedHandler.js";
import { mapNoteExportToResponseDto } from "./noteExports.mapper.js";
import {
  downloadQuerySchema,
  exportIdParamsSchema,
  startExportSchema,
} from "./noteExports.schema.js";
import type { NoteExportsService } from "./noteExports.service.js";

export type NoteExportsController = {
  startExport: RequestHandler;
  listExports: RequestHandler;
  getExport: RequestHandler;
  createDownloadLink: RequestHandler;
  downloadFile: RequestHandler;
};

type CreateNoteExportsControllerDependencies = {
  noteExportsService: NoteExportsService;
  // Where a single export can be read, for the Location header.
  exportsPath: string;
};

const isClientGone = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  error.code === "ERR_STREAM_PREMATURE_CLOSE";

// Every handler except downloadFile must be mounted behind requireAuth.
export const createNoteExportsController = ({
  noteExportsService,
  exportsPath,
}: CreateNoteExportsControllerDependencies): NoteExportsController => {
  // 202: accepted, not done. The client follows the export's progress.
  const startExport = validatedHandler(
    { body: startExportSchema },
    async ({ body }, response) => {
      const created = await noteExportsService.startExport(
        getAuth(response).userId,
        body.format,
      );

      response
        .status(202)
        .location(`${exportsPath}/${created.id}`)
        .json(mapNoteExportToResponseDto(created));
    },
  );

  const listExports: RequestHandler = async (_request, response) => {
    const exports = await noteExportsService.listExports(
      getAuth(response).userId,
    );

    response.status(200).json({
      items: exports.map(mapNoteExportToResponseDto),
    });
  };

  const getExport = validatedHandler(
    { params: exportIdParamsSchema },
    async ({ params }, response) => {
      const found = await noteExportsService.getExport(
        getAuth(response).userId,
        params.id,
      );

      response.status(200).json(mapNoteExportToResponseDto(found));
    },
  );

  const createDownloadLink = validatedHandler(
    { params: exportIdParamsSchema },
    async ({ params }, response) => {
      const link = await noteExportsService.createDownloadLink(
        getAuth(response).userId,
        params.id,
      );

      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({
        url: link.url,
        expiresAt: link.expiresAt.toISOString(),
      });
    },
  );

  // Opened by the browser itself, which saves the file and shows the
  // download's progress. The file is streamed from storage, so memory use
  // doesn't depend on its size.
  const downloadFile = validatedHandler(
    { params: exportIdParamsSchema, query: downloadQuerySchema },
    async ({ params, query }, response) => {
      const { file, fileName, contentType } =
        await noteExportsService.openDownload(
          params.id,
          query.expires,
          query.signature,
        );

      response.status(200);
      response.attachment(fileName);
      response.setHeader("Content-Type", contentType);
      response.setHeader("Content-Length", String(file.size));
      response.setHeader("Cache-Control", "private, no-store");

      try {
        await pipeline(file.stream, response);
      } catch (error) {
        // The user cancelled the download; nothing to report.
        if (!isClientGone(error)) {
          throw error;
        }
      }
    },
  );

  return {
    createDownloadLink,
    downloadFile,
    getExport,
    listExports,
    startExport,
  };
};
