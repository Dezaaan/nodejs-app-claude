import { mapNoteToResponseDto } from "../notes/notes.mapper.js";
import type { Note } from "../notes/notes.types.js";
import type { ExportFormat } from "./noteExports.types.js";

export const EXPORT_FILE_TYPES: Record<
  ExportFormat,
  { extension: string; contentType: string }
> = {
  csv: { extension: "csv", contentType: "text/csv; charset=utf-8" },
  json: { extension: "json", contentType: "application/json; charset=utf-8" },
};

// "notes-2026-12-02.csv", from the day the export was asked for.
export const exportFileName = (format: ExportFormat, createdAt: Date) =>
  `notes-${createdAt.toISOString().slice(0, 10)}.${EXPORT_FILE_TYPES[format].extension}`;

const CSV_COLUMNS = ["id", "title", "content", "createdAt", "updatedAt"];

// Spreadsheet apps run a cell starting with one of these as a formula, so a
// note titled "=HYPERLINK(...)" could act when the file is opened. A leading
// apostrophe makes the cell plain text (the OWASP advice for CSV exports).
// The JSON export keeps the text exactly as written.
const FORMULA_START = /^[=+\-@\t\r]/;

const csvField = (value: string): string => {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;

  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const csvRow = (fields: string[]) => `${fields.map(csvField).join(",")}\r\n`;

const csvNoteRow = (note: Note) => {
  const dto = mapNoteToResponseDto(note);

  return csvRow([dto.id, dto.title, dto.content, dto.createdAt, dto.updatedAt]);
};

// A byte order mark tells Excel the file is UTF-8; without it, accented
// letters and emoji come out garbled.
const CSV_START = `\uFEFF${csvRow(CSV_COLUMNS)}`;

// Turns batches of notes into the file's text, one chunk per batch, so only
// one batch is ever held in memory. CSV follows RFC 4180 (CRLF line ends,
// quoted fields); JSON is one array of notes shaped like the API's.
export async function* formatNotes(
  format: ExportFormat,
  batches: AsyncIterable<Note[]>,
): AsyncGenerator<string> {
  if (format === "csv") {
    yield CSV_START;

    for await (const notes of batches) {
      yield notes.map(csvNoteRow).join("");
    }

    return;
  }

  let isFirst = true;

  yield "[";

  for await (const notes of batches) {
    if (notes.length === 0) {
      continue;
    }

    const items = notes.map(
      (note) => `\n  ${JSON.stringify(mapNoteToResponseDto(note))}`,
    );

    yield `${isFirst ? "" : ","}${items.join(",")}`;
    isFirst = false;
  }

  yield isFirst ? "]\n" : "\n]\n";
}
