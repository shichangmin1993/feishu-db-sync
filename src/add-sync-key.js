import {
  createRuntimeDefaults,
  SettingsStore,
} from "./settings-store.js";

const store = new SettingsStore(createRuntimeDefaults().storage.directory);
const config = await store.load();
if (!config) {
  throw new Error("No saved plugin settings were found.");
}

const marker = `SELECT
  -- 链接及日期
  d.canonical_shop_id AS shop_id,`;
if (!config.database.query.includes(marker)) {
  throw new Error("The expected final SELECT block was not found.");
}

config.database.query = config.database.query.replace(
  marker,
  `SELECT
  -- 链接及日期
  d.canonical_shop_id || ':' || d.item_id || ':' || d.biz_date::text
    AS sync_key,
  d.canonical_shop_id AS shop_id,`,
);
config.mapping[config.feishu.keyField] = {
  source: "sync_key",
  type: "text",
};
await store.save(config);
console.log(
  JSON.stringify({
    updated: true,
    queryHasSyncKey: config.database.query.includes("AS sync_key"),
    keySource: config.mapping[config.feishu.keyField].source,
  }),
);
