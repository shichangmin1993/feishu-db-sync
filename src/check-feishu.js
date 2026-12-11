import { createLogger } from "./logger.js";
import { FeishuApiError, FeishuBitableClient } from "./feishu.js";
import { TableContextStore } from "./context-store.js";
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
const contextStore = new TableContextStore(config.storage.directory);
const context = await contextStore.load();
if (!context) {
  throw new Error("No Bitable table context was found.");
}

const client = new FeishuBitableClient(
  {
    ...config.feishu,
    appToken: context.baseId,
    tableId: context.tableId,
  },
  logger,
);

try {
  const tables = await client.listTables();
  console.log(
    JSON.stringify(
      {
        tables: tables.map((table) => ({
          id: table.tableId,
          name: table.name,
        })),
      },
      null,
      2,
    ),
  );
  const fields = await client.listFields();
  console.log(JSON.stringify({ fields }, null, 2));
  const records = await client.listAllRecords();
  console.log(
    JSON.stringify(
      {
        recordCount: records.length,
        sampleRecords: records.slice(0, 2),
      },
      null,
      2,
    ),
  );
} catch (error) {
  if (error instanceof FeishuApiError) {
    console.error(
      JSON.stringify(
        {
          name: error.name,
          status: error.status,
          code: error.code,
          requestId: error.requestId,
          body: error.body,
        },
        null,
        2,
      ),
    );
  }
  throw error;
}
