import { createHmac, timingSafeEqual } from "node:crypto";

export type DownloadLink = {
  url: string;
  expiresAt: Date;
};

// Short-lived links that let a browser download a finished export without
// an access token, the way S3 presigned URLs work: a plain link can't send
// an Authorization header, and a link opened by the browser shows its own
// download progress.
//
// The signature covers the export id and the expiry, so changing either
// one breaks it. Only someone who received the link can use it, and only
// until it expires.
export type DownloadLinks = {
  create(exportId: string, now: Date): DownloadLink;

  verify(
    exportId: string,
    expires: number,
    signature: string,
    now: Date,
  ): boolean;
};

type CreateDownloadLinksOptions = {
  // The app's JWT secret. A key derived from it signs the links, so a link
  // signature can never pass as a token signature or the other way round.
  secret: string;
  ttlMs: number;
  // Where the API serves export files.
  basePath: string;
};

export const createDownloadLinks = ({
  secret,
  ttlMs,
  basePath,
}: CreateDownloadLinksOptions): DownloadLinks => {
  const key = createHmac("sha256", secret)
    .update("note-export-downloads")
    .digest();

  const sign = (exportId: string, expires: number) =>
    createHmac("sha256", key)
      .update(`${exportId}.${expires}`)
      .digest("base64url");

  const create = (exportId: string, now: Date): DownloadLink => {
    // Unix seconds keep the URL short.
    const expires = Math.floor((now.getTime() + ttlMs) / 1000);
    const query = new URLSearchParams({
      expires: String(expires),
      signature: sign(exportId, expires),
    });

    return {
      url: `${basePath}/${exportId}?${query.toString()}`,
      expiresAt: new Date(expires * 1000),
    };
  };

  const verify = (
    exportId: string,
    expires: number,
    signature: string,
    now: Date,
  ): boolean => {
    if (!Number.isInteger(expires) || expires * 1000 <= now.getTime()) {
      return false;
    }

    const expected = Buffer.from(sign(exportId, expires));
    const given = Buffer.from(signature);

    // Compared in constant time, so the response time doesn't reveal how
    // much of a guessed signature was right.
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  return { create, verify };
};
