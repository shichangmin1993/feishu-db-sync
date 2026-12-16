import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TableContextStore } from "../src/context-store.js";
import {
  SyncController,
  TableContextMissingError,
} from "../src/sync-controller.js";

test("stores and reloads the automatically detected table context", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-context-test-"));
  try {
    const store = new TableContextStore(directory);
    assert.equal(await store.load(), null);

    const saved = await store.save({
      baseId: "bascnExample",
      tableId: "tblExample",
      baseName: "销售",
      tableName: "订单",
      fields: [{ id: "fld1", name: "同步键", type: 1 }],
    });
    assert.equal(saved.baseId, "bascnExample");
    assert.equal(saved.fields[0].name, "同步键");

    const reloaded = new TableContextStore(directory);
    assert.equal((await reloaded.load()).tableId, "tblExample");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects a sync before the plugin registers a table", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-context-test-"));
  try {
    const controller = new SyncController({
      config: {},
      database: {},
      contextStore: new TableContextStore(directory),
      logger: {},
    });
    await assert.rejects(
      () => controller.execute(),
      (error) => error instanceof TableContextMissingError,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("stores independent table contexts for each Bitable Base", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-context-test-"));
  try {
    const store = new TableContextStore(directory);
    await store.save({
      baseId: "base-a",
      tableId: "table-a",
      baseName: "A",
      tableName: "A表",
      fields: [],
    });
    await store.save({
      baseId: "base-b",
      tableId: "table-b",
      baseName: "B",
      tableName: "B表",
      fields: [],
    });

    const reloaded = new TableContextStore(directory);
    assert.equal((await reloaded.loadScoped("base-a")).tableId, "table-a");
    assert.equal((await reloaded.loadScoped("base-b")).tableId, "table-b");
    assert.equal(await reloaded.loadScoped("base-c"), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
