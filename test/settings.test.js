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

test("stores independent encrypted settings for each Bitable Base", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-settings-test-"));
  try {
    const store = new SettingsStore(directory);
    const baseA = completeSettings();
    baseA.database.query = "SELECT 'base-a' AS id";
    const baseB = completeSettings();
    baseB.database.query = "SELECT 'base-b' AS id";

    await store.saveScoped("base-a", baseA);
    await store.saveScoped("base-b", baseB);

    const reloaded = new SettingsStore(directory);
    assert.equal((await reloaded.loadScoped("base-a")).database.query, baseA.database.query);
    assert.equal((await reloaded.loadScoped("base-b")).database.query, baseB.database.query);
    assert.equal(await reloaded.loadScoped("base-c"), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("migrates legacy settings into the active Bitable without deleting them", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-settings-test-"));
  try {
    const store = new SettingsStore(directory);
    const legacy = completeSettings();
    legacy.database.query = "SELECT 'legacy' AS id";
    await store.save(legacy);

    const migrated = await new SettingsStore(directory).loadScoped("base-active", {
      migrateLegacy: true,
    });
    assert.equal(migrated.database.query, legacy.database.query);
    assert.equal((await store.load()).database.query, legacy.database.query);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

