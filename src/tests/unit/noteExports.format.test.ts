import { describe, expect, it } from "vitest";

import {
  exportFileName,
  formatNotes,
} from "../../features/noteExports/noteExports.format.js";
import type { Note } from "../../features/notes/notes.types.js";

const note = (overrides: Partial<Note> = {}): Note => ({
  id: "3f2b8c1e-6d4a-4e9b-9a7c-2d1e0f5b6a71",
  userId: "user-1",
  title: "Title",
  content: "Content",
  createdAt: new Date("2026-12-01T10:00:00.000Z"),
  updatedAt: new Date("2026-12-01T11:00:00.000Z"),
  ...overrides,
});

async function* batches(...lists: Note[][]): AsyncGenerator<Note[]> {
  for (const list of lists) {
    yield list;
  }
}

const collect = async (chunks: AsyncIterable<string>) => {
  let text = "";

  for await (const chunk of chunks) {
    text += chunk;
  }

  return text;
};

describe("formatNotes", () => {
  it("writes CSV with a byte order mark, a header and CRLF rows", async () => {
    const text = await collect(formatNotes("csv", batches([note()])));

    expect(text).toBe(
      "\uFEFFid,title,content,createdAt,updatedAt\r\n" +
        "3f2b8c1e-6d4a-4e9b-9a7c-2d1e0f5b6a71,Title,Content,2026-12-01T10:00:00.000Z,2026-12-01T11:00:00.000Z\r\n",
    );
  });

  it("quotes CSV fields with commas, quotes or line breaks", async () => {
    const text = await collect(
      formatNotes(
        "csv",
        batches([note({ title: 'Say "hi", please', content: "One\ntwo" })]),
      ),
    );

    expect(text).toContain(',"Say ""hi"", please","One\ntwo",');
  });

  it.each(["=SUM(A1)", "+1", "-1", "@cmd", "\tx"])(
    "makes a CSV cell starting with %j plain text",
    async (title) => {
      const text = await collect(
        formatNotes("csv", batches([note({ title })])),
      );
      const row = text.split("\r\n")[1]!;

      expect(row.split(",")[1]).toMatch(/^"?'/);
    },
  );

  it("keeps JSON text exactly as written", async () => {
    const notes = [
      note({ title: "=SUM(A1)", content: 'Quotes " and\nlines' }),
      note({ id: "8c1e3f2b-6d4a-4e9b-9a7c-2d1e0f5b6a72" }),
      note({ id: "1e3f2b8c-6d4a-4e9b-9a7c-2d1e0f5b6a73" }),
    ];

    const text = await collect(
      formatNotes("json", batches(notes.slice(0, 2), [], notes.slice(2))),
    );

    expect(JSON.parse(text)).toEqual(
      notes.map((item) => ({
        id: item.id,
        title: item.title,
        content: item.content,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
      })),
    );
  });

  it("writes an empty export as a header or an empty array", async () => {
    expect(await collect(formatNotes("csv", batches()))).toBe(
      "\uFEFFid,title,content,createdAt,updatedAt\r\n",
    );
    expect(JSON.parse(await collect(formatNotes("json", batches())))).toEqual(
      [],
    );
  });
});

describe("exportFileName", () => {
  it("names the file after the day it was asked for", () => {
    expect(exportFileName("csv", new Date("2026-12-02T23:00:00.000Z"))).toBe(
      "notes-2026-12-02.csv",
    );
    expect(exportFileName("json", new Date("2026-12-02T23:00:00.000Z"))).toBe(
      "notes-2026-12-02.json",
    );
  });
});
