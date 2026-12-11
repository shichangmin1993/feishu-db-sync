import test from "node:test";
import assert from "node:assert/strict";
import { compileNamedQuery } from "../src/database.js";

test("compiles named parameters for MySQL", () => {
  assert.deepEqual(
    compileNamedQuery(
      "SELECT * FROM orders WHERE updated_at >= :since AND id > :id",
      { since: "2026-01-01", id: 10 },
      "mysql",
    ),
    {
      text: "SELECT * FROM orders WHERE updated_at >= ? AND id > ?",
      values: ["2026-01-01", 10],
    },
  );
});

test("reuses PostgreSQL placeholders for duplicate parameter names", () => {
  assert.deepEqual(
    compileNamedQuery(
      "SELECT * FROM t WHERE a = :value OR b = :value",
      { value: 7 },
      "postgres",
    ),
    {
      text: "SELECT * FROM t WHERE a = $1 OR b = $1",
      values: [7],
    },
  );
});

test("does not treat a PostgreSQL cast as a named parameter", () => {
  assert.deepEqual(
    compileNamedQuery(
      "SELECT created_at::date FROM t WHERE value = :value",
      { value: 1 },
      "postgres",
    ),
    {
      text: "SELECT created_at::date FROM t WHERE value = $1",
      values: [1],
    },
  );
});

test("rejects an unconfigured query parameter", () => {
  assert.throws(
    () => compileNamedQuery("SELECT :missing", {}, "mysql"),
    /not configured/,
  );
});
