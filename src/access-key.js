import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export async function loadOrCreateAccessKey(directory) {
  const stateDirectory = path.resolve(directory);
  const keyFile = path.join(stateDirectory, "plugin-access.key");
  try {
    const existing = (await readFile(keyFile, "utf8")).trim();
    if (!KEY_PATTERN.test(existing)) {
      throw new Error(`Invalid plugin access key file: ${keyFile}`);
    }
    return existing;
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  const key = randomBytes(32).toString("base64url");
  await mkdir(stateDirectory, { recursive: true });
  await writeFile(keyFile, `${key}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return key;
}

export function isAccessKeyValid(expected, provided) {
  if (typeof expected !== "string" || typeof provided !== "string") {
    return false;
  }
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return (
    expectedBuffer.length === providedBuffer.length &&
    timingSafeEqual(expectedBuffer, providedBuffer)
  );
}
