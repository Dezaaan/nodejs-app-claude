import { randomUUID } from "node:crypto";

import type { Logger } from "../../infrastructure/createLogger.js";
import type { JobQueue } from "../../infrastructure/queue/jobQueue.js";
import type {
  FileStorage,
  StoredFile,
} from "../../infrastructure/storage/fileStorage.js";
import { AppError } from "../../shared/errors/AppError.js";
import { NotFoundError } from "../../shared/errors/NotFoundError.js";
import { ServiceUnavailableError } from "../../shared/errors/ServiceUnavailableError.js";
import { EXPORT_FILE_TYPES, exportFileName } from "./noteExports.format.js";
import type { DownloadLink, DownloadLinks } from "./noteExports.links.js";
import type { NoteExportsRepository } from "./noteExports.repository.js";
import type {
  ExportFormat,
  NoteExport,
  NoteExportJob,
} from "./noteExports.types.js";

// How many exports the list shows: the ones in progress and recent ones.
export const RECENT_EXPORTS_LIMIT = 10;

export type ExportDownload = {
  file: StoredFile;
  fileName: string;
  contentType: string;
};

export type NoteExportsService = {
  // Records the export and queues it; the worker does the rest.
  startExport(userId: string, format: ExportFormat): Promise<NoteExport>;

  listExports(userId: string): Promise<NoteExport[]>;

  getExport(userId: string, id: string): Promise<NoteExport>;

  createDownloadLink(userId: string, id: string): Promise<DownloadLink>;

  // Checks a download link and opens its file. The link is the permission:
  // no access token is needed.
  openDownload(
    id: string,
    expires: number,
    signature: string,
  ): Promise<ExportDownload>;
};

const exportInProgress = () =>
  new AppError({
    statusCode: 409,
    code: "EXPORT_IN_PROGRESS",
    message: "An export is already in progress; wait for it to finish",
  });

const exportNotReady = () =>
  new AppError({
    statusCode: 409,
    code: "EXPORT_NOT_READY",
    message: "The export isn't finished",
  });

const exportExpired = () =>
  new AppError({
    statusCode: 410,
    code: "EXPORT_EXPIRED",
    message: "The export has expired; start a new one",
  });

const invalidDownloadLink = () =>
  new AppError({
    statusCode: 403,
    code: "INVALID_DOWNLOAD_LINK",
    message: "The download link is invalid or has expired",
  });

type CreateNoteExportsServiceDependencies = {
  noteExportsRepository: NoteExportsRepository;
  jobs: JobQueue<NoteExportJob>;
  storage: FileStorage;
  downloadLinks: DownloadLinks;
  logger: Logger;
  now?: () => Date;
};

export const createNoteExportsService = ({
  noteExportsRepository,
  jobs,
  storage,
  downloadLinks,
  logger,
  now = () => new Date(),
}: CreateNoteExportsServiceDependencies): NoteExportsService => {
  const startExport = async (userId: string, format: ExportFormat) => {
    const createdAt = now();

    const created = await noteExportsRepository.create({
      id: randomUUID(),
      userId,
      format,
      status: "queued",
      totalNotes: null,
      exportedNotes: 0,
      fileKey: null,
      fileSize: null,
      createdAt,
      updatedAt: createdAt,
      completedAt: null,
      expiresAt: null,
    });

    if (!created) {
      throw exportInProgress();
    }

    try {
      await jobs.add(created.id, { exportId: created.id });
    } catch (error) {
      // Without its job the export would never run, and it would block the
      // user's next one. Removing it lets them simply try again.
      await noteExportsRepository.deleteById(created.id);

      logger.error("Could not queue note export", {
        exportId: created.id,
        error,
      });

      throw new ServiceUnavailableError(
        "Exports are unavailable right now, try again shortly",
      );
    }

    logger.info("Note export queued", { exportId: created.id, format });

    return created;
  };

  const getExport = async (userId: string, id: string) => {
    const found = await noteExportsRepository.findById(userId, id);

    if (!found) {
      throw new NotFoundError("Export not found");
    }

    return found;
  };

  const isExpired = (noteExport: NoteExport, at: Date) =>
    noteExport.expiresAt !== null && noteExport.expiresAt <= at;

  const createDownloadLink = async (userId: string, id: string) => {
    const found = await getExport(userId, id);
    const at = now();

    if (isExpired(found, at)) {
      throw exportExpired();
    }

    if (found.status !== "completed") {
      throw exportNotReady();
    }

    return downloadLinks.create(found.id, at);
  };

  const openDownload = async (
    id: string,
    expires: number,
    signature: string,
  ): Promise<ExportDownload> => {
    const at = now();

    if (!downloadLinks.verify(id, expires, signature, at)) {
      throw invalidDownloadLink();
    }

    // Gone means the cleanup already removed it.
    const found = await noteExportsRepository.findByIdForAnyUser(id);

    if (!found || isExpired(found, at)) {
      throw exportExpired();
    }

    if (found.status !== "completed" || !found.fileKey) {
      throw exportNotReady();
    }

    const file = await storage.open(found.fileKey);

    if (!file) {
      throw exportExpired();
    }

    return {
      file,
      fileName: exportFileName(found.format, found.createdAt),
      contentType: EXPORT_FILE_TYPES[found.format].contentType,
    };
  };

  return {
    createDownloadLink,
    getExport,
    listExports: (userId) =>
      noteExportsRepository.listRecent(userId, now(), RECENT_EXPORTS_LIMIT),
    openDownload,
    startExport,
  };
};
