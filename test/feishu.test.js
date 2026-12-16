import test from "node:test";
import assert from "node:assert/strict";
import {
  FeishuApiError,
  FeishuBitableClient,
} from "../src/feishu.js";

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

test("preserves the Feishu error code returned in an HTTP error body", () => {
  const error = new FeishuApiError("Feishu HTTP 403", {
    status: 403,
    body: { code: 91403, msg: "Forbidden" },
  });

  assert.equal(error.code, 91403);
});

test("explains that batch create needs Bitable write permission", async () => {
  const client = new FeishuBitableClient({
    appId: "cli_test",
    appSecret: "secret",
    appToken: "base",
    tableId: "table",
    baseUrl: "https://open.feishu.cn/open-apis",
  });
  client.request = async () => {
    throw new FeishuApiError("Feishu HTTP 403", {
      status: 403,
      code: 91403,
      body: { code: 91403, msg: "Forbidden" },
    });
  };

  await assert.rejects(
    () => client.batchCreate([{ 同步键: "shop:item" }]),
    /Feishu forbids creating records/,
  );
});

test("retries Feishu 1254607 while new table data becomes ready", async () => {
  const client = new FeishuBitableClient({
    appId: "cli_test",
    appSecret: "secret",
    appToken: "base",
    tableId: "table",
    baseUrl: "https://open.feishu.cn/open-apis",
  });
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          code: 1254607,
          msg: "Data not ready, please try again later",
        }),
        {
          status: 400,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return new Response(JSON.stringify({ code: 0, data: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await client.fetchJson(
      "https://example.test/records",
      { method: "GET" },
      { baseDelayMs: 1, maxDelayMs: 2 },
    );
    assert.equal(response.code, 0);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
