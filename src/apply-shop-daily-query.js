import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  createRuntimeDefaults,
  SettingsStore,
} from "./settings-store.js";

const projectRoot = path.resolve(".");
const outputsDirectory = path.resolve(projectRoot, "..");
const query = await readFile(
  path.join(outputsDirectory, "shop-daily-query.sql"),
  "utf8",
);
const mapping = JSON.parse(
  await readFile(
    path.join(outputsDirectory, "shop-daily-feishu-mapping.json"),
    "utf8",
  ),
);

const store = new SettingsStore(createRuntimeDefaults().storage.directory);
const config = await store.load();
if (!config) {
  throw new Error("No saved plugin settings were found.");
}

config.database.query = query.trim();
config.mapping = mapping;
config.feishu.keyField = "同步键";
await store.save(config);
console.log(
  JSON.stringify({
    updated: true,
    mappingFields: Object.keys(mapping).length,
    queryHasSyncKey: query.includes("AS sync_key"),
  }),
);
