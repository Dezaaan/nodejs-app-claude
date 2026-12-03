import type { Logger } from "../../infrastructure/createLogger.js";
import type { Database } from "../../infrastructure/database/database.types.js";
import {
  createJobQueue,
  type JobQueue,
} from "../../infrastructure/queue/jobQueue.js";
import type { FileStorage } from "../../infrastructure/storage/fileStorage.js";
import { createPostgresNotesRepository } from "../notes/notes.repository.postgres.js";
import {
  startNoteExportCleanup,
  type NoteExportCleanup,
} from "./noteExports.cleanup.js";
import {
  createNoteExportsController,
  type NoteExportsController,
} from "./noteExports.controller.js";
import { createDownloadLinks } from "./noteExports.links.js";
import {
  createNoteExportProcessor,
  type ProcessNoteExport,
} from "./noteExports.processor.js";
import { createPostgresNoteExportsRepository } from "./noteExports.repository.postgres.js";
import {
  createNoteExportsService,
  type NoteExportsService,
} from "./noteExports.service.js";
import type { NoteExportJob } from "./noteExports.types.js";

export const NOTE_EXPORTS_QUEUE = "note-exports";

// Where the routes are mounted (see createRoutes).
export const NOTE_EXPORTS_PATH = "/api/v1/notes/exports";
export const EXPORT_FILES_PATH = "/api/v1/export-files";

// Notes read per query: large enough that a 100,000-note export takes 100
// short queries, small enough to keep memory use low.
const BATCH_SIZE = 1_000;

const HOUR_MS = 60 * 60 * 1000;

// Finished exports are kept for a day, then deleted.
const RETENTION_MS = 24 * HOUR_MS;

// A download link only needs to last until the browser opens it.
const DOWNLOAD_LINK_TTL_MS = 5 * 60 * 1000;

const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

// Progress is recorded after every batch, so an export that hasn't
// reported for an hour has lost its worker.
const STALE_AFTER_MS = HOUR_MS;

export type NoteExportsFeature = {
  service: NoteExportsService;
  controller: NoteExportsController;
  jobs: JobQueue<NoteExportJob>;
  // Runs one job. Used by the worker, and by tests to run a job directly.
  processExport: ProcessNoteExport;
  // Started by the worker only.
  startCleanup(): NoteExportCleanup;
};

type CreateNoteExportsFeatureDependencies = {
  database: Database;
  storage: FileStorage;
  logger: Logger;
  queueUrl: string;
  jwtSecret: string;
};

export const createNoteExportsFeature = ({
  database,
  storage,
  logger,
  queueUrl,
  jwtSecret,
}: CreateNoteExportsFeatureDependencies): NoteExportsFeature => {
  const noteExportsRepository = createPostgresNoteExportsRepository({
    database,
  });

  const jobs = createJobQueue<NoteExportJob>({
    name: NOTE_EXPORTS_QUEUE,
    url: queueUrl,
    logger,
    jobOptions: {
      // A failed attempt is retried twice, after 10 s and 20 s.
      attempts: 3,
      backoff: { type: "exponential", delay: 10_000 },
      // The record in PostgreSQL is what users see; the jobs themselves
      // are kept only long enough to look into problems.
      removeOnComplete: { age: HOUR_MS / 1000 },
      removeOnFail: { age: (7 * 24 * HOUR_MS) / 1000 },
    },
  });

  const service = createNoteExportsService({
    noteExportsRepository,
    jobs,
    storage,
    downloadLinks: createDownloadLinks({
      secret: jwtSecret,
      ttlMs: DOWNLOAD_LINK_TTL_MS,
      basePath: EXPORT_FILES_PATH,
    }),
    logger,
  });

  return {
    service,
    controller: createNoteExportsController({
      noteExportsService: service,
      exportsPath: NOTE_EXPORTS_PATH,
    }),
    jobs,
    processExport: createNoteExportProcessor({
      noteExportsRepository,
      notesRepository: createPostgresNotesRepository({ database }),
      storage,
      logger,
      batchSize: BATCH_SIZE,
      retentionMs: RETENTION_MS,
    }),
    startCleanup: () =>
      startNoteExportCleanup({
        noteExportsRepository,
        storage,
        logger,
        intervalMs: CLEANUP_INTERVAL_MS,
        staleAfterMs: STALE_AFTER_MS,
        retentionMs: RETENTION_MS,
      }),
  };
};
