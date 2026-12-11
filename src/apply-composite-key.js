import {
  createRuntimeDefaults,
  SettingsStore,
} from "./settings-store.js";

const defaults = createRuntimeDefaults();
const store = new SettingsStore(defaults.storage.directory);
const config = await store.load();
if (!config) {
  throw new Error("No saved plugin settings were found.");
}

const keyField = config.feishu.keyField;
const currentKey = config.mapping[keyField];
if (currentKey?.source !== "item_id") {
  throw new Error(
    `Expected "${keyField}" to use item_id, got ${currentKey?.source ?? "none"}.`,
  );
}

const marker = "SELECT\n  canonical_shop_id AS shop_id,";
if (!config.database.query.includes(marker)) {
  throw new Error("Current query does not match the expected grouped shop/item query.");
}

config.database.query = config.database.query.replace(
  marker,
  `SELECT
  canonical_shop_id || ':' || item_id AS sync_key,
  canonical_shop_id AS shop_id,`,
);
config.mapping[keyField] = {
  source: "sync_key",
  type: "text",
};
await store.save(config);
console.log(
  JSON.stringify({
    updated: true,
    keyField,
    keySource: config.mapping[keyField].source,
  }),
);
