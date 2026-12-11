import test from "node:test";
import assert from "node:assert/strict";
import { FeishuBitableClient } from "../src/feishu.js";

test("wraps batch-create field values in the fields property", async () => {
  const client = new FeishuBitableClient({
    appId: "cli_test",
    appSecret: "secret",
    appToken: "base",
    tableId: "table",
    baseUrl: "https://open.feishu.cn/open-apis",
  });
  let request;
  client.request = async (method, pathname, options) => {
    request = { method, pathname, options };
    return { data: { records: [] } };
  };

  await client.batchCreate([
    { 同步键: "shop:item" },
    { 同步键: "shop:item-2" },
  ]);

  assert.equal(request.method, "POST");
  assert.equal(
    request.options.body.records[0].fields.同步键,
    "shop:item",
  );
  assert.equal(request.options.body.records[1].fields.同步键, "shop:item-2");
});
