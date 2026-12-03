import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../app.js";
import {
  registerTestUser,
  setTestUserRole,
  type TestUser,
} from "../helpers/authHelpers.js";
import { createTestContainer } from "../helpers/createTestContainer.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

const container = createTestContainer();
const app = createApp(container);
const { noteExports } = container.features;

// The worker isn't running in tests: each test runs the queued job itself.
const runJob = (exportId: string) =>
  noteExports.processExport({ exportId }, { attempt: 1, isFinalAttempt: true });

describe("Note exports API", () => {
  let user: TestUser;

  const get = (url: string, as = user) =>
    request(app).get(url).auth(as.accessToken, { type: "bearer" });
  const post = (url: string, as = user) =>
    request(app).post(url).auth(as.accessToken, { type: "bearer" });

  const createNotes = async (count: number) => {
    for (let index = 0; index < count; index += 1) {
      await post("/api/v1/notes").send({
        title: `Note ${index}`,
        content: `Content, "quoted" ${index}`,
      });
    }
  };

  // Starts an export, runs its job and returns a download link for it.
  const exportAndLink = async (format: "csv" | "json") => {
    const started = await post("/api/v1/notes/exports").send({ format });
    await runJob(started.body.id);

    const link = await post(
      `/api/v1/notes/exports/${started.body.id}/download-link`,
    );

    return { id: started.body.id as string, url: link.body.url as string };
  };

  beforeAll(async () => {
    await container.infrastructure.redis.connect();
  });

  beforeEach(async () => {
    await resetDatabase(container.infrastructure.database);
    await noteExports.jobs.clear();

    user = await registerTestUser(app);
  });

  afterAll(async () => {
    await noteExports.jobs.clear();
    await noteExports.jobs.close();
    await container.infrastructure.database.close();
    await container.infrastructure.redis.close();
  });

  it("requires an access token", async () => {
    const response = await request(app)
      .post("/api/v1/notes/exports")
      .send({ format: "csv" });

    expect(response.status).toBe(401);
  });

  it("accepts an export and reports its progress until it is ready", async () => {
    await createNotes(3);

    const started = await post("/api/v1/notes/exports").send({
      format: "csv",
    });

    expect(started.status).toBe(202);
    expect(started.headers.location).toBe(
      `/api/v1/notes/exports/${started.body.id}`,
    );
    expect(started.body).toEqual({
      id: expect.any(String),
      format: "csv",
      status: "queued",
      totalNotes: null,
      exportedNotes: 0,
      fileName: expect.stringMatching(/^notes-\d{4}-\d{2}-\d{2}\.csv$/),
      fileSize: null,
      createdAt: expect.any(String),
      completedAt: null,
      expiresAt: null,
    });

    await runJob(started.body.id);

    const finished = await get(`/api/v1/notes/exports/${started.body.id}`);

    expect(finished.status).toBe(200);
    expect(finished.body).toMatchObject({
      status: "completed",
      totalNotes: 3,
      exportedNotes: 3,
      fileSize: expect.any(Number),
      completedAt: expect.any(String),
      expiresAt: expect.any(String),
    });

    const list = await get("/api/v1/notes/exports");

    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([finished.body]);
  });

  it("refuses a second export while one is in progress", async () => {
    await post("/api/v1/notes/exports").send({ format: "csv" });

    const second = await post("/api/v1/notes/exports").send({
      format: "json",
    });

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("EXPORT_IN_PROGRESS");
  });

  it("validates the format", async () => {
    const response = await post("/api/v1/notes/exports").send({
      format: "xlsx",
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("downloads the CSV through a signed link without an access token", async () => {
    await createNotes(2);
    const { url } = await exportAndLink("csv");

    expect(url).toMatch(
      /^\/api\/v1\/export-files\/[\w-]+\?expires=\d+&signature=/,
    );

    const response = await request(app).get(url).buffer(true);

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(response.headers["content-disposition"]).toMatch(
      /^attachment; filename="notes-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(response.headers["cache-control"]).toBe("private, no-store");

    const lines = response.text
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split("\r\n");

    expect(lines[0]).toBe("id,title,content,createdAt,updatedAt");
    // Oldest first.
    expect(lines.slice(1).map((line) => line.split(",")[1])).toEqual([
      "Note 0",
      "Note 1",
    ]);
    expect(lines[1]).toContain('"Content, ""quoted"" 0"');
  });

  it("downloads the JSON export", async () => {
    await createNotes(2);
    const { url } = await exportAndLink("json");

    const response = await request(app).get(url);

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe(
      "application/json; charset=utf-8",
    );
    const notes = response.body as { title: string }[];

    expect(notes.map((note) => note.title)).toEqual(["Note 0", "Note 1"]);
  });

  it("refuses a download link before the export is ready", async () => {
    const started = await post("/api/v1/notes/exports").send({
      format: "csv",
    });

    const response = await post(
      `/api/v1/notes/exports/${started.body.id}/download-link`,
    );

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("EXPORT_NOT_READY");
  });

  it("refuses a changed download link", async () => {
    const { id, url } = await exportAndLink("csv");

    const response = await request(app).get(
      url.replace(/expires=\d+/, "expires=9999999999"),
    );

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("INVALID_DOWNLOAD_LINK");

    const otherExport = await request(app).get(
      url.replace(id, "3f2b8c1e-6d4a-4e9b-9a7c-2d1e0f5b6a71"),
    );

    expect(otherExport.status).toBe(403);
  });

  it("hides other users' exports", async () => {
    const started = await post("/api/v1/notes/exports").send({
      format: "csv",
    });
    const otherUser = await registerTestUser(app);

    const response = await get(
      `/api/v1/notes/exports/${started.body.id}`,
      otherUser,
    );
    const list = await get("/api/v1/notes/exports", otherUser);

    expect(response.status).toBe(404);
    expect(list.body.items).toEqual([]);
  });

  it("lets viewers export, since exporting is reading", async () => {
    const viewer = await setTestUserRole(
      app,
      container.features.auth.service,
      user,
      "viewer",
    );

    const response = await post("/api/v1/notes/exports", viewer).send({
      format: "json",
    });

    expect(response.status).toBe(202);
  });
});
