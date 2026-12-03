import { describe, expect, it } from "vitest";

import { createDownloadLinks } from "../../features/noteExports/noteExports.links.js";

const EXPORT_ID = "3f2b8c1e-6d4a-4e9b-9a7c-2d1e0f5b6a71";
const NOW = new Date("2026-12-02T12:00:00.000Z");

const links = createDownloadLinks({
  secret: "a-secret-of-at-least-thirty-two-characters",
  ttlMs: 5 * 60 * 1000,
  basePath: "/api/v1/export-files",
});

const parse = (url: string) => {
  const parsed = new URL(url, "http://localhost");

  return {
    path: parsed.pathname,
    expires: Number(parsed.searchParams.get("expires")),
    signature: parsed.searchParams.get("signature")!,
  };
};

describe("download links", () => {
  it("creates a link that verifies until it expires", () => {
    const link = links.create(EXPORT_ID, NOW);
    const { path, expires, signature } = parse(link.url);

    expect(path).toBe(`/api/v1/export-files/${EXPORT_ID}`);
    expect(link.expiresAt).toEqual(new Date("2026-12-02T12:05:00.000Z"));
    expect(links.verify(EXPORT_ID, expires, signature, NOW)).toBe(true);
    expect(links.verify(EXPORT_ID, expires, signature, link.expiresAt)).toBe(
      false,
    );
  });

  it("rejects a link for another export, a changed expiry or signature", () => {
    const { expires, signature } = parse(links.create(EXPORT_ID, NOW).url);

    expect(
      links.verify(
        "8c1e3f2b-6d4a-4e9b-9a7c-2d1e0f5b6a72",
        expires,
        signature,
        NOW,
      ),
    ).toBe(false);
    expect(links.verify(EXPORT_ID, expires + 3600, signature, NOW)).toBe(false);
    const changed = `${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;

    expect(links.verify(EXPORT_ID, expires, changed, NOW)).toBe(false);
    expect(links.verify(EXPORT_ID, expires, "short", NOW)).toBe(false);
  });

  it("rejects links signed with another secret", () => {
    const other = createDownloadLinks({
      secret: "another-secret-of-at-least-thirty-two-chars",
      ttlMs: 5 * 60 * 1000,
      basePath: "/api/v1/export-files",
    });
    const { expires, signature } = parse(other.create(EXPORT_ID, NOW).url);

    expect(links.verify(EXPORT_ID, expires, signature, NOW)).toBe(false);
  });
});
