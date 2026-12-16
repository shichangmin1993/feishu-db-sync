import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TableContextStore } from "../src/context-store.js";
import { BaseRuntimeManager } from "../src/runtime-manager.js";
import {
  createRuntimeDefaults,
  SettingsStore,
} from "../src/settings-store.js";

function makeSettings(query) {
  const config = createRuntimeDefaults();
  config.feishu.appId = "cli_test";
  config.feishu.appSecret = "secret";
  config.database.query = query;
  config.mapping = { 同步键: { source: "id", type: "text" } };
  config.schedule.enabled = false;
  config.schedule.runOnStart = false;
  return config;
}

test("keeps runtime configuration isolated per Bitable Base", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-runtime-test-"));
  const logger = { info() {}, warn() {}, error() {} };
  let manager;
  try {
    const settingsStore = new SettingsStore(directory, logger);
    await settingsStore.saveScoped("base-a", makeSettings("SELECT 'a'"));
    await settingsStore.saveScoped("base-b", makeSettings("SELECT 'b'"));
    const contextStore = new TableContextStore(directory);

    manager = new BaseRuntimeManager({
      initialBaseId: "base-a",
      initialConfig: await settingsStore.loadScoped("base-a"),
      settingsStore,
      contextStore,
      logger,
    });

    assert.equal((await manager.getConfig("base-a")).database.query, "SELECT 'a'");
    assert.equal((await manager.getConfig("base-b")).database.query, "SELECT 'b'");

    await manager.saveSettings("base-a", {
      database: { query: "SELECT 'updated-a'" },
    });

    assert.equal(
      (await manager.getConfig("base-a")).database.query,
      "SELECT 'updated-a'",
    );
    assert.equal((await manager.getConfig("base-b")).database.query, "SELECT 'b'");
  } finally {
    await manager?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
