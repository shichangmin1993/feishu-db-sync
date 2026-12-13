import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createRuntimeDefaults,
  mergeSettings,
  redactSettings,
  SettingsStore,
} from "../src/settings-store.js";
import { validateConfig } from "../src/config.js";

function completeSettings() {
  const settings = createRuntimeDefaults();
  settings.feishu = {
    ...settings.feishu,
    appId: "cli_test",
    appSecret: "feishu-secret",
  };
  settings.database.connection.password = "database-secret";
  settings.database.query = "SELECT id FROM orders";
  settings.mapping = {
    同步键: { source: "id", type: "text" },
  };
  return settings;
}

test("encrypts plugin settings and never stores plaintext secrets", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-settings-test-"));
  try {
    const store = new SettingsStore(directory);
    await store.save(completeSettings());
    const encryptedFile = await readFile(
      path.join(directory, "settings.enc"),
      "utf8",
    );
    assert.equal(encryptedFile.includes("feishu-secret"), false);
    assert.equal(encryptedFile.includes("database-secret"), false);

    const reloaded = await new SettingsStore(directory).load();
    assert.equal(reloaded.feishu.appSecret, "feishu-secret");
    assert.equal(reloaded.database.connection.password, "database-secret");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("redacts secrets and preserves them when the UI sends blank values", () => {
  const settings = completeSettings();
  const patch = {
    feishu: { appSecret: "" },
    database: { connection: { password: "" } },
  };
  const merged = mergeSettings(settings, patch);
  assert.equal(merged.feishu.appSecret, "feishu-secret");
  assert.equal(merged.database.connection.password, "database-secret");

  const redacted = redactSettings(merged);
  assert.equal(redacted.feishu.appSecret, undefined);
  assert.equal(redacted.feishu.appSecretSet, true);
  assert.equal(redacted.database.connection.password, undefined);
  assert.equal(redacted.database.connection.passwordSet, true);
});

test("enforces the sync_key alias for composite-key queries", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-settings-test-"));
  try {
    const settings = completeSettings();
    settings.database.query = `
SELECT canonical_shop_id || ':' || item_id AS sync_key
FROM grouped`;
    settings.mapping = {
      同步键: { source: "shop_id", type: "text" },
    };

    const store = new SettingsStore(directory);
    const saved = await store.save(settings);
    assert.equal(saved.mapping.同步键.source, "sync_key");

    const reloaded = await new SettingsStore(directory).load();
    assert.equal(reloaded.mapping.同步键.source, "sync_key");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("replaces mapping objects instead of retaining removed fields", () => {
  const current = completeSettings();
  current.mapping = {
    同步键: { source: "sync_key", type: "text" },
    旧字段: { source: "old_value", type: "text" },
  };
  const merged = mergeSettings(current, {
    mapping: {
      同步键: { source: "sync_key", type: "text" },
      新字段: { source: "new_value", type: "text" },
    },
  });
  assert.deepEqual(Object.keys(merged.mapping), ["同步键", "新字段"]);
});

test("rejects a params query that does not use its shop and item filters", () => {
  const settings = completeSettings();
  settings.database.query = `
WITH params AS (SELECT 'shop' AS shop_name, 'item' AS item_id)
SELECT f.* FROM source f CROSS JOIN params p`;

  assert.throws(
    () => validateConfig(settings),
    /does not filter with p\.shop_name and p\.item_id/,
  );
});

test("restores missing params filters before saving plugin settings", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-settings-test-"));
  try {
    const settings = completeSettings();
    settings.database.query = `
SELECT f.*
FROM source f
CROSS JOIN params p
GROUP BY f.biz_date`;
    const saved = await new SettingsStore(directory).save(settings);
    assert.match(saved.database.query, /f\.canonical_shop_name = p\.shop_name/);
    assert.match(saved.database.query, /f\.item_id = p\.item_id/);
    assert.match(saved.database.query, /WHERE[\s\S]+GROUP BY/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
