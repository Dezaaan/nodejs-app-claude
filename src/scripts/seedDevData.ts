// Fills the development database with notes to try the app with:
//   npm run db:seed                                   20,000 notes for demo@example.com
//   npm run db:seed -- --notes 60000                  a heavier user
//   npm run db:seed -- --email you@example.com        add notes to your own account
//
// A new account is registered with the password "demo-password". Running it
// again adds more notes. It refuses to run outside development, and against
// the test and load-test databases.
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import { createContainer } from "../app/container.js";
import { createConfig } from "../config/config.js";
import { createEnv } from "../config/env.js";

const DEFAULT_EMAIL = "demo@example.com";
const DEFAULT_PASSWORD = "demo-password";
const DEFAULT_NOTES = 20_000;
const MAX_NOTES = 500_000;
const BATCH_SIZE = 5_000;

const WORDS = (
  "meeting project budget review plan idea draft list travel recipe book " +
  "garden invoice report design sprint release bug feature customer team " +
  "weekly monthly quarter goal summary notes call email follow up deadline " +
  "shopping groceries workout health doctor appointment birthday gift " +
  "security password backup migration index query performance latency"
).split(" ");

// Titles and contents a CSV export must get right: commas, quotes, line
// breaks, accents and emoji, and text a spreadsheet would run as a formula.
const TRICKY = [
  { title: 'Quotes "and", commas', content: 'She said "hi", then left.' },
  { title: "Multi-line note", content: "First line\nSecond line\nThird line" },
  { title: "Café menu ☕", content: "Crème brûlée, jalapeño, naïve 🎉" },
  { title: "=SUM(A1:A9)", content: "+1 starts like a formula" },
  { title: "- Packing list", content: "- passport\n- charger\n- tickets" },
];

const pick = <T>(items: readonly T[]): T =>
  items[Math.floor(Math.random() * items.length)]!;

const words = (count: number) =>
  Array.from({ length: count }, () => pick(WORDS)).join(" ");

const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const { values } = parseArgs({
  options: {
    email: { type: "string", default: DEFAULT_EMAIL },
    notes: { type: "string", default: String(DEFAULT_NOTES) },
  },
});

const noteCount = Number(values.notes);

if (!Number.isInteger(noteCount) || noteCount < 1 || noteCount > MAX_NOTES) {
  console.error(`--notes must be a whole number from 1 to ${MAX_NOTES}`);
  process.exit(1);
}

const config = createConfig(createEnv());
const databaseName = new URL(config.database.url).pathname.slice(1);

if (
  config.app.environment !== "development" ||
  databaseName.endsWith("_test") ||
  databaseName.endsWith("_load")
) {
  console.error(
    `Refusing to seed "${databaseName}" (NODE_ENV=${config.app.environment}): only the development database`,
  );
  process.exit(1);
}

const container = createContainer(config);
const { database } = container.infrastructure;
const email = values.email.trim().toLowerCase();

try {
  const existing = await database.query<{ id: string }>(
    "SELECT id FROM users WHERE email = $1",
    [email],
  );

  let userId = existing.rows[0]?.id;

  if (userId) {
    console.log(`Adding notes to ${email}`);
  } else {
    const session = await container.features.auth.service.register({
      email,
      password: DEFAULT_PASSWORD,
    });

    userId = session.user.id;
    console.log(`Registered ${email} with the password "${DEFAULT_PASSWORD}"`);
  }

  // Spread over the last two years, so sorting and dates look real.
  const now = Date.now();
  const twoYearsMs = 2 * 365 * 24 * 60 * 60 * 1000;
  const startedAt = performance.now();

  for (let done = 0; done < noteCount; done += BATCH_SIZE) {
    const size = Math.min(BATCH_SIZE, noteCount - done);
    const ids: string[] = [];
    const titles: string[] = [];
    const contents: string[] = [];
    const createdAts: Date[] = [];
    const updatedAts: Date[] = [];

    for (let index = 0; index < size; index += 1) {
      const tricky = (done + index) % 500 === 0 ? pick(TRICKY) : undefined;
      const createdAt = now - Math.floor(Math.random() * twoYearsMs);
      const edited = Math.random() < 0.3;

      ids.push(randomUUID());
      titles.push(tricky?.title ?? capitalize(words(2 + (index % 5))));
      contents.push(
        tricky?.content ?? `${capitalize(words(10 + (index % 40)))}.`,
      );
      createdAts.push(new Date(createdAt));
      updatedAts.push(
        new Date(
          edited ? createdAt + Math.random() * (now - createdAt) : createdAt,
        ),
      );
    }

    // One statement per batch: arrays in, rows out.
    await database.query(
      `
        INSERT INTO notes (id, user_id, title, content, created_at, updated_at)
        SELECT id, $2, title, content, created_at, updated_at
        FROM unnest($1::uuid[], $3::text[], $4::text[], $5::timestamptz[], $6::timestamptz[])
          AS batch(id, title, content, created_at, updated_at)
      `,
      [ids, userId, titles, contents, createdAts, updatedAts],
    );

    process.stdout.write(`\r${(done + size).toLocaleString("en-US")} notes`);
  }

  const total = await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM notes WHERE user_id = $1",
    [userId],
  );

  console.log(
    `\nAdded ${noteCount.toLocaleString("en-US")} notes in ${((performance.now() - startedAt) / 1000).toFixed(1)} s; ${email} now has ${total.rows[0]!.count.toLocaleString("en-US")}`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await database.close();
}
