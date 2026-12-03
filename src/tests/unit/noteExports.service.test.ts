import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import type { DownloadLinks } from "../../features/noteExports/noteExports.links.js";
import type { NoteExportsRepository } from "../../features/noteExports/noteExports.repository.js";
import { createNoteExportsService } from "../../features/noteExports/noteExports.service.js";
import type { NoteExport } from "../../features/noteExports/noteExports.types.js";
import type { JobQueue } from "../../infrastructure/queue/jobQueue.js";
import type { FileStorage } from "../../infrastructure/storage/fileStorage.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

const USER_ID = "user-1";
const EXPORT_ID = "3f2b8c1e-6d4a-4e9b-9a7c-2d1e0f5b6a71";
const NOW = new Date("2026-12-02T12:00:00.000Z");

const buildExport = (overrides: Partial<NoteExport> = {}): NoteExport => ({
  id: EXPORT_ID,
  userId: USER_ID,
  format: "csv",
  status: "completed",
  totalNotes: 2,
  exportedNotes: 2,
  fileKey: `${EXPORT_ID}.csv`,
  fileSize: 100,
  createdAt: NOW,
  updatedAt: NOW,
  completedAt: NOW,
  expiresAt: new Date(NOW.getTime() + 60_000),
  ...overrides,
});

const createService = () => {
  const repository = {
    create: vi.fn(),
    findById: vi.fn(),
    findByIdForAnyUser: vi.fn(),
    listRecent: vi.fn(),
    deleteById: vi.fn(),
    start: vi.fn(),
    updateProgress: vi.fn(),
    complete: vi.fn(),
    fail: vi.fn(),
    failStale: vi.fn(),
    findExpired: vi.fn(),
    deleteByIds: vi.fn(),
  } satisfies NoteExportsRepository;
  const jobs = {
    add: vi.fn(),
    clear: vi.fn(),
    close: vi.fn(),
  } satisfies JobQueue<{ exportId: string }>;
  const storage = {
    write: vi.fn(),
    open: vi.fn(),
    remove: vi.fn(),
  } satisfies FileStorage;
  const downloadLinks = {
    create: vi.fn(),
    verify: vi.fn(),
  } satisfies DownloadLinks;

  const service = createNoteExportsService({
    noteExportsRepository: repository,
    jobs,
    storage,
    downloadLinks,
    logger: createTestLogger(),
    now: () => NOW,
  });

  return { service, repository, jobs, storage, downloadLinks };
};

describe("NoteExportsService", () => {
  describe("startExport", () => {
    it("records a queued export and queues its job", async () => {
      const { service, repository, jobs } = createService();
      repository.create.mockImplementation((value: NoteExport) =>
        Promise.resolve(value),
      );

      const created = await service.startExport(USER_ID, "json");

      expect(created).toMatchObject({
        userId: USER_ID,
        format: "json",
        status: "queued",
        exportedNotes: 0,
        totalNotes: null,
        expiresAt: null,
      });
      expect(jobs.add).toHaveBeenCalledWith(created.id, {
        exportId: created.id,
      });
    });

    it("refuses a second export while one is in progress", async () => {
      const { service, repository, jobs } = createService();
      repository.create.mockResolvedValue(null);

      await expect(service.startExport(USER_ID, "csv")).rejects.toMatchObject({
        statusCode: 409,
        code: "EXPORT_IN_PROGRESS",
      });
      expect(jobs.add).not.toHaveBeenCalled();
    });

    it("removes the export when its job can't be queued", async () => {
      const { service, repository, jobs } = createService();
      repository.create.mockImplementation((value: NoteExport) =>
        Promise.resolve(value),
      );
      jobs.add.mockRejectedValue(new Error("Redis is down"));

      await expect(service.startExport(USER_ID, "csv")).rejects.toMatchObject({
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
      });

      const created = repository.create.mock.calls[0]![0];
      expect(repository.deleteById).toHaveBeenCalledWith(created.id);
    });
  });

  describe("createDownloadLink", () => {
    it("creates a link for a finished export", async () => {
      const { service, repository, downloadLinks } = createService();
      const link = { url: "/files/x", expiresAt: NOW };
      repository.findById.mockResolvedValue(buildExport());
      downloadLinks.create.mockReturnValue(link);

      await expect(
        service.createDownloadLink(USER_ID, EXPORT_ID),
      ).resolves.toEqual(link);
      expect(downloadLinks.create).toHaveBeenCalledWith(EXPORT_ID, NOW);
    });

    it.each([
      [
        "in progress",
        buildExport({ status: "running" }),
        409,
        "EXPORT_NOT_READY",
      ],
      ["failed", buildExport({ status: "failed" }), 409, "EXPORT_NOT_READY"],
      ["expired", buildExport({ expiresAt: NOW }), 410, "EXPORT_EXPIRED"],
    ])(
      "refuses an export that is %s",
      async (_case, found, statusCode, code) => {
        const { service, repository } = createService();
        repository.findById.mockResolvedValue(found);

        await expect(
          service.createDownloadLink(USER_ID, EXPORT_ID),
        ).rejects.toMatchObject({ statusCode, code });
      },
    );

    it("reports another user's export as not found", async () => {
      const { service, repository } = createService();
      repository.findById.mockResolvedValue(null);

      await expect(
        service.createDownloadLink(USER_ID, EXPORT_ID),
      ).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  describe("openDownload", () => {
    it("opens the file of a valid link", async () => {
      const { service, repository, storage, downloadLinks } = createService();
      const file = { stream: Readable.from(["data"]), size: 4 };
      downloadLinks.verify.mockReturnValue(true);
      repository.findByIdForAnyUser.mockResolvedValue(buildExport());
      storage.open.mockResolvedValue(file);

      await expect(
        service.openDownload(EXPORT_ID, 1, "signature"),
      ).resolves.toEqual({
        file,
        fileName: "notes-2026-12-02.csv",
        contentType: "text/csv; charset=utf-8",
      });
      expect(downloadLinks.verify).toHaveBeenCalledWith(
        EXPORT_ID,
        1,
        "signature",
        NOW,
      );
    });

    it("refuses an invalid link before looking anything up", async () => {
      const { service, repository, downloadLinks } = createService();
      downloadLinks.verify.mockReturnValue(false);

      await expect(
        service.openDownload(EXPORT_ID, 1, "wrong"),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: "INVALID_DOWNLOAD_LINK",
      });
      expect(repository.findByIdForAnyUser).not.toHaveBeenCalled();
    });

    it("reports a deleted export or a missing file as expired", async () => {
      const { service, repository, storage, downloadLinks } = createService();
      downloadLinks.verify.mockReturnValue(true);

      repository.findByIdForAnyUser.mockResolvedValueOnce(null);
      await expect(
        service.openDownload(EXPORT_ID, 1, "signature"),
      ).rejects.toMatchObject({ statusCode: 410, code: "EXPORT_EXPIRED" });

      repository.findByIdForAnyUser.mockResolvedValueOnce(buildExport());
      storage.open.mockResolvedValueOnce(null);
      await expect(
        service.openDownload(EXPORT_ID, 1, "signature"),
      ).rejects.toMatchObject({ statusCode: 410, code: "EXPORT_EXPIRED" });
    });
  });
});
