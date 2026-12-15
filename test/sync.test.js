import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSyncPlan,
  buildMonthlyTableFields,
  checkFieldNames,
  getMonthKey,
  mapRow,
  partitionRowsByMonth,
  synchronize,
} from "../src/sync.js";
import { fieldsEqual } from "../src/transform.js";

function makeConfig(overrides = {}) {
  return {
    feishu: { keyField: "同步键" },
    mapping: {
      同步键: { source: "id", type: "text" },
      金额: { source: "amount", type: "number" },
    },
    sync: {
      compareBeforeUpdate: true,
      deleteMissing: false,
    },
    ...overrides,
  };
}

test("maps query columns and validates required columns", () => {
  assert.deepEqual(
    mapRow({ id: 1, amount: "8.5" }, makeConfig()),
    { 同步键: "1", 金额: 8.5 },
  );
  assert.throws(
    () => mapRow({ id: 1 }, makeConfig()),
    /missing source column "amount"/,
  );
});

test("ignores optional mapped fields that were omitted from a row", () => {
  const config = makeConfig({
    mapping: {
      同步键: { source: "id", type: "text" },
      备注: { source: "note", type: "text", optional: true },
    },
  });
  assert.deepEqual(mapRow({ id: 1 }, config), { 同步键: "1" });
  assert.equal(
    fieldsEqual(
      { 同步键: "1" },
      { 同步键: "1", 备注: "old remote value" },
      config.mapping,
    ),
    true,
  );
});

test("plans creates, updates, and unchanged records", () => {
  const plan = buildSyncPlan(
    [
      { id: 1, amount: 10 },
      { id: 2, amount: 20 },
      { id: 3, amount: 30 },
    ],
    [
      {
        record_id: "rec1",
        fields: { 同步键: "1", 金额: 10 },
      },
      {
        record_id: "rec2",
        fields: { 同步键: "2", 金额: 21 },
      },
    ],
    makeConfig(),
  );

  assert.equal(plan.summary.create, 1);
  assert.equal(plan.summary.update, 1);
  assert.equal(plan.summary.unchanged, 1);
  assert.equal(plan.deletes.length, 0);
  assert.equal(plan.updates[0].record_id, "rec2");
});

test("mirror mode plans deletion only for remote records with keys", () => {
  const config = makeConfig({
    sync: { compareBeforeUpdate: true, deleteMissing: true },
  });
  const plan = buildSyncPlan(
    [{ id: 1, amount: 10 }],
    [
      { record_id: "rec1", fields: { 同步键: "1", 金额: 10 } },
      { record_id: "rec2", fields: { 同步键: "2", 金额: 20 } },
      { record_id: "rec3", fields: { 金额: 30 } },
    ],
    config,
  );

  assert.deepEqual(plan.deletes, ["rec2"]);
  assert.equal(plan.blankRemoteRecords.length, 1);
});

test("refuses to clear a non-empty table from an empty source by default", () => {
  const config = makeConfig({
    sync: { compareBeforeUpdate: true, deleteMissing: true },
  });
  assert.throws(
    () =>
      buildSyncPlan(
        [],
        [{ record_id: "rec1", fields: { 同步键: "1", 金额: 10 } }],
        config,
      ),
    /returned zero rows/,
  );

  assert.doesNotThrow(() =>
    buildSyncPlan(
      [],
      [{ record_id: "rec1", fields: { 同步键: "1", 金额: 10 } }],
      makeConfig({
        sync: {
          compareBeforeUpdate: true,
          deleteMissing: true,
          allowEmptySourceDelete: true,
        },
      }),
    ),
  );
});

test("rejects duplicate keys before writing", () => {
  assert.throws(
    () =>
      buildSyncPlan(
        [
          { id: 1, amount: 10 },
          { id: 1, amount: 11 },
        ],
        [],
        makeConfig(),
      ),
    /duplicate key/,
  );

  assert.throws(
    () =>
      buildSyncPlan(
        [],
        [
          { record_id: "rec1", fields: { 同步键: "1" } },
          { record_id: "rec2", fields: { 同步键: "1" } },
        ],
        makeConfig(),
      ),
    /duplicate values/,
  );
});

test("checks Bitable field names", () => {
  assert.doesNotThrow(() =>
    checkFieldNames(
      [{ field_name: "同步键" }, { field_name: "金额" }],
      makeConfig(),
    ),
  );
  assert.throws(
    () => checkFieldNames([{ field_name: "同步键" }], makeConfig()),
    /missing mapped fields: "金额"/,
  );
});

test("partitions rows by biz_date month", () => {
  assert.equal(getMonthKey("2026-11-22", "biz_date"), "2026-11");
  assert.equal(
    getMonthKey(new Date("2026-10-01T00:00:00Z"), "biz_date"),
    "2026-10",
  );
  const grouped = partitionRowsByMonth(
    [
      { id: 1, biz_date: "2026-11-22" },
      { id: 2, biz_date: "2026-10-24" },
      { id: 3, biz_date: "2026-11-01" },
    ],
    "biz_date",
  );
  assert.deepEqual([...grouped.keys()], ["2026-10", "2026-11"]);
  assert.equal(grouped.get("2026-11").length, 2);
});

test("builds monthly table fields from the mapped template fields", () => {
  const config = makeConfig({
    mapping: {
      同步键: { source: "sync_key", type: "text" },
      店铺: { source: "shop_name", type: "text" },
      数据来源: { source: "sources", type: "multi_select" },
    },
  });
  const fields = buildMonthlyTableFields(
    [
      { field_name: "数据来源", type: 4, property: { options: [{ id: "x", name: "wdt", color: 1 }] } },
      { field_name: "店铺", type: 1, property: null },
      { field_name: "同步键", type: 1, property: null },
    ],
    config,
  );
  assert.deepEqual(fields.map((field) => field.field_name), [
    "同步键",
    "店铺",
    "数据来源",
  ]);
  assert.deepEqual(fields[2].property.options, [{ name: "wdt", color: 1 }]);
});

test("infers monthly table fields absent from the template from mapping types", () => {
  const config = makeConfig({
    mapping: {
      同步键: { source: "sync_key", type: "text" },
      日期: { source: "日期", type: "date" },
      销售额: { source: "销售额", type: "number" },
    },
  });
  const fields = buildMonthlyTableFields(
    [{ field_name: "同步键", type: 1, property: null }],
    config,
  );
  assert.deepEqual(
    fields.map((field) => [field.field_name, field.type]),
    [
      ["同步键", 1],
      ["日期", 5],
      ["销售额", 2],
    ],
  );
});

test("dry-run plans missing monthly tables without requiring autoCreate", async () => {
  const config = makeConfig({
    feishu: { keyField: "同步键", tableId: "template" },
    database: { query: "SELECT 1", params: {} },
    sync: {
      batchSize: 200,
      compareBeforeUpdate: true,
      deleteMissing: false,
    },
    partition: {
      enabled: true,
      dateField: "日期",
      tablePrefix: "明细_",
      autoCreate: false,
    },
  });
  const feishu = {
    async listTables() {
      return [];
    },
    async listFields() {
      throw new Error("dry-run should not inspect or create tables");
    },
  };
  const logger = { info() {}, warn() {} };
  const database = {
    async query() {
      return [
        { id: "1", amount: 10, 日期: "2026-01-01" },
        { id: "2", amount: 20, 日期: "2026-02-01" },
      ];
    },
  };

  const result = await synchronize({
    config,
    database,
    feishu,
    logger,
    dryRun: true,
  });

  assert.equal(result.sourceRows, 2);
  assert.equal(result.create, 2);
  assert.equal(result.partitions.length, 2);
  assert.equal(result.partitions[0].wouldCreateTable, true);
});
