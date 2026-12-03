import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createPostgresUsersRepository } from "../../features/auth/auth.repository.postgres.js";
import { createPostgresNoteExportsRepository } from "../../features/noteExports/noteExports.repository.postgres.js";
import type { NoteExport } from "../../features/noteExports/noteExports.types.js";
import { createTestDatabase } from "../helpers/createTestDatabase.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

const database = createTestDatabase();
const repository = createPostgresNoteExportsRepository({ database });
const usersRepository = createPostgresUsersRepository({ database });

const NOW = new Date("2026-12-02T12:00:00.000Z");
const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000);

const createUser = async (): Promise<string> => {
  const user = await usersRepository.create({
    id: randomUUID(),
    email: `user-${randomUUID()}@example.com`,
    passwordHash: "not-a-real-hash",
    role: "user",
    createdAt: NOW,
    updatedAt: NOW,
  });

  return user!.id;
};

describe("PostgresNoteExportsRepository", () => {
  let userId: string;

  const buildExport = (overrides: Partial<NoteExport> = {}): NoteExport => ({
    id: randomUUID(),
    userId,
    format: "csv",
    status: "queued",
    totalNotes: null,
    exportedNotes: 0,
    fileKey: null,
    fileSize: null,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: null,
    expiresAt: null,
    ...overrides,
  });

  beforeEach(async () => {
    await resetDatabase(database);
    userId = await createUser();
  });

  afterAll(async () => {
    await database.close();
  });

  it("allows one export in progress per user", async () => {
    const first = await repository.create(buildExport());

    expect(first).toMatchObject({ userId, status: "queued" });
    expect(await repository.create(buildExport())).toBeNull();

    // Another user isn't affected.
    const otherUserId = await createUser();
    expect(
      await repository.create(buildExport({ userId: otherUserId })),
    ).not.toBeNull();

    // Once the first one finishes, a new one may start.
    await repository.start(first!.id, 10, NOW);
    await repository.complete(first!.id, {
      fileKey: "file.csv",
      fileSize: 5_000_000_000,
      exportedNotes: 10,
      completedAt: NOW,
      expiresAt: minutes(60),
    });

    expect(await repository.create(buildExport())).not.toBeNull();
    expect(await repository.findById(userId, first!.id)).toMatchObject({
      status: "completed",
      fileKey: "file.csv",
      // bigint, read back as a number.
      fileSize: 5_000_000_000,
      exportedNotes: 10,
      totalNotes: 10,
      completedAt: NOW,
      expiresAt: minutes(60),
    });
  });

  it("only finds a user's own exports", async () => {
    const created = await repository.create(buildExport());
    const otherUserId = await createUser();

    expect(await repository.findById(otherUserId, created!.id)).toBeNull();
    expect(await repository.findByIdForAnyUser(created!.id)).toMatchObject({
      id: created!.id,
    });
  });

  it("moves through running to completed, and only from in progress", async () => {
    const created = await repository.create(buildExport());

    expect(await repository.start(created!.id, 3, minutes(1))).toMatchObject({
      status: "running",
      totalNotes: 3,
      exportedNotes: 0,
    });

    await repository.updateProgress(created!.id, 2, minutes(2));
    expect(await repository.findById(userId, created!.id)).toMatchObject({
      exportedNotes: 2,
      updatedAt: minutes(2),
    });

    await repository.fail(created!.id, minutes(3), minutes(60));

    // A failed export can't be restarted or completed.
    expect(await repository.start(created!.id, 3, minutes(4))).toBeNull();
    expect(
      await repository.complete(created!.id, {
        fileKey: "file.csv",
        fileSize: 1,
        exportedNotes: 3,
        completedAt: minutes(4),
        expiresAt: minutes(60),
      }),
    ).toBe(false);
    expect(await repository.findById(userId, created!.id)).toMatchObject({
      status: "failed",
      expiresAt: minutes(60),
    });
  });

  it("lists exports in progress and unexpired ones, newest first", async () => {
    const expired = await repository.create(
      buildExport({
        status: "completed",
        createdAt: minutes(-30),
        expiresAt: minutes(-1),
      }),
    );
    const finished = await repository.create(
      buildExport({
        status: "completed",
        createdAt: minutes(-20),
        expiresAt: minutes(60),
      }),
    );
    const running = await repository.create(
      buildExport({ createdAt: minutes(-10) }),
    );

    const listed = await repository.listRecent(userId, NOW, 10);

    expect(listed.map(({ id }) => id)).toEqual([running!.id, finished!.id]);
    expect(listed.map(({ id }) => id)).not.toContain(expired!.id);
  });

  it("fails exports that stopped reporting", async () => {
    const stuck = await repository.create(
      buildExport({ updatedAt: minutes(-90) }),
    );
    const otherUserId = await createUser();
    const fresh = await repository.create(
      buildExport({ userId: otherUserId, updatedAt: minutes(-5) }),
    );

    expect(await repository.failStale(minutes(-60), NOW, minutes(60))).toBe(1);
    expect(await repository.findById(userId, stuck!.id)).toMatchObject({
      status: "failed",
    });
    expect(await repository.findById(otherUserId, fresh!.id)).toMatchObject({
      status: "queued",
    });
  });

  it("finds and deletes expired exports", async () => {
    const expired = await repository.create(
      buildExport({
        status: "completed",
        fileKey: "old.csv",
        expiresAt: minutes(-1),
      }),
    );
    await repository.create(
      buildExport({
        status: "completed",
        fileKey: "new.csv",
        expiresAt: minutes(60),
      }),
    );

    const found = await repository.findExpired(NOW, 10);

    expect(found).toEqual([{ id: expired!.id, fileKey: "old.csv" }]);

    await repository.deleteByIds(found.map(({ id }) => id));

    expect(await repository.findByIdForAnyUser(expired!.id)).toBeNull();
    expect(await repository.findExpired(NOW, 10)).toEqual([]);
  });
});
