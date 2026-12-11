import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalKey,
  convertValue,
  extractText,
  fieldsEqual,
} from "../src/transform.js";

test("converts common Bitable field types", () => {
  assert.equal(convertValue("12.5", { type: "number" }, "金额"), 12.5);
  assert.equal(convertValue("是", { type: "boolean" }, "已支付"), true);
  assert.equal(
    convertValue("2026-11-21T10:00:00+08:00", { type: "datetime" }, "时间"),
    Date.parse("2026-11-21T10:00:00+08:00"),
  );
  assert.deepEqual(
    convertValue("A, B", { type: "multi_select" }, "标签"),
    ["A", "B"],
  );
  assert.deepEqual(
    convertValue("https://example.com/a", { type: "url" }, "链接"),
    { link: "https://example.com/a", text: "https://example.com/a" },
  );
});

test("rejects invalid numeric and date values", () => {
  assert.throws(
    () => convertValue("not-a-number", { type: "number" }, "金额"),
    /expected a finite number/,
  );
  assert.throws(
    () => convertValue("not-a-date", { type: "datetime" }, "时间"),
    /expected a valid date\/time/,
  );
});

test("extracts keys from rich-text and numeric Bitable values", () => {
  assert.equal(extractText([{ text: "abc", type: "text" }]), "abc");
  assert.equal(canonicalKey(123), "123");
  assert.equal(canonicalKey({ text: "id-1" }), "id-1");
});

test("compares canonical field values", () => {
  const mapping = {
    id: { type: "text" },
    amount: { type: "number" },
    active: { type: "boolean" },
  };
  assert.equal(
    fieldsEqual(
      { id: "1", amount: 12, active: true },
      {
        id: [{ text: "1", type: "text" }],
        amount: 12,
        active: true,
      },
      mapping,
    ),
    true,
  );
  assert.equal(
    fieldsEqual(
      { id: "1", amount: 12, active: true },
      { id: "1", amount: 13, active: true },
      mapping,
    ),
    false,
  );
});
