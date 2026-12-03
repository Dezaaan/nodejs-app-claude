import type { AppConfig } from "../config/config.js";
import type { Infrastructure } from "../infrastructure/createInfrastructure.js";
import { createAuthFeature } from "./auth/auth.feature.js";
import { createNoteExportsFeature } from "./noteExports/noteExports.feature.js";
import { createNotesFeature } from "./notes/notes.feature.js";

export const createFeatures = (
  infrastructure: Infrastructure,
  config: AppConfig,
) => {
  const auth = createAuthFeature({
    database: infrastructure.database,
    logger: infrastructure.logger,
    config: config.auth,
  });

  const notes = createNotesFeature({
    database: infrastructure.database,
    logger: infrastructure.logger,
  });

  const noteExports = createNoteExportsFeature({
    database: infrastructure.database,
    storage: infrastructure.storage,
    logger: infrastructure.logger,
    queueUrl: config.queue.url,
    jwtSecret: config.auth.jwtSecret,
  });

  return {
    auth,
    notes,
    noteExports,
  };
};
