import { z } from "zod";

import { EXPORT_FORMATS } from "./noteExports.types.js";

export const startExportSchema = z
  .object({
    format: z.enum(EXPORT_FORMATS),
  })
  .strict();

export const exportIdParamsSchema = z.object({
  id: z.uuid(),
});

export const downloadQuerySchema = z.object({
  expires: z.coerce.number().int().positive(),
  signature: z.string().min(1).max(100),
});
