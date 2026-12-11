import { createLogger } from "./logger.js";
import { Database } from "./database.js";
import {
  createRuntimeDefaults,
  SettingsStore,
} from "./settings-store.js";

const defaults = createRuntimeDefaults();
const logger = createLogger(defaults.logging.level);
const store = new SettingsStore(defaults.storage.directory, logger);
const config = await store.load();

if (!config) {
  throw new Error("No saved plugin settings were found.");
}

const keyConfig = config.mapping[config.feishu.keyField];
if (!keyConfig?.source) {
  throw new Error(`Key field "${config.feishu.keyField}" has no source column.`);
}
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyConfig.source)) {
  throw new Error(`Unsupported key source column: ${keyConfig.source}`);
}

const sourceQuery = config.database.query.trim().replace(/;$/, "");
const duplicateQuery = `
WITH sync_source AS (
${sourceQuery}
)
SELECT
  "${keyConfig.source}" AS sync_key,
  COUNT(*) AS occurrences
FROM sync_source
GROUP BY "${keyConfig.source}"
HAVING COUNT(*) > 1
ORDER BY COUNT(*) DESC, 1
LIMIT 50`;

const database = new Database(config.database);
try {
  const duplicates = await database.query(duplicateQuery, {});
  console.log(
    JSON.stringify(
      {
        keyField: config.feishu.keyField,
        sourceColumn: keyConfig.source,
        duplicateGroups: duplicates.length,
        duplicates,
      },
      null,
      2,
    ),
  );
} finally {
  await database.close();
}
