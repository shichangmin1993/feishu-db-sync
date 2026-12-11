import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isAccessKeyValid,
  loadOrCreateAccessKey,
} from "../src/access-key.js";

test("persists a generated plugin access key", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "feishu-access-test-"));
  try {
    const first = await loadOrCreateAccessKey(directory);
    const second = await loadOrCreateAccessKey(directory);
    assert.equal(first, second);
    assert.match(first, /^[A-Za-z0-9_-]{32,128}$/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("compares access keys safely", () => {
  const key = "a".repeat(43);
  assert.equal(isAccessKeyValid(key, key), true);
  assert.equal(isAccessKeyValid(key, `${"a".repeat(42)}b`), false);
  assert.equal(isAccessKeyValid(key, undefined), false);
});
