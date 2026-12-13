import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateConfig } from "./config.js";

export function createRuntimeDefaults() {
  return {
    database: {
      type: "postgres",
      connection: {
        host: "127.0.0.1",
        port: 5432,
        user: "postgres",
        password: "",
        database: "postgres",
      },
      query: "",
      params: {},
    },
    feishu: {
      appId: "",
      appSecret: "",
      keyField: "同步键",
      baseUrl: "https://open.feishu.cn/open-apis",
    },
    mapping: {},
    sync: {
      mode: "upsert",
      deleteMissing: false,
      allowEmptySourceDelete: false,
      compareBeforeUpdate: true,
      batchSize: 200,
    },
    schedule: {
      cron: "*/10 * * * *",
      timezone: "Asia/Shanghai",
      enabled: true,
      runOnStart: true,
    },
    partition: {
      enabled: false,
      dateField: "biz_date",
      tablePrefix: "明细_",
      autoCreate: false,
    },
    server: {
      host: process.env.SERVER_HOST || "127.0.0.1",
      port: Number(process.env.SERVER_PORT || 3100),
      corsOrigins: [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3100",
        "http://127.0.0.1:3100",
      ],
    },
    logging: { level: "info" },
    storage: { directory: ".state" },
  };
}

function mergeObjects(base, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return patch;
  }
  const output = {
    ...(base && typeof base === "object" && !Array.isArray(base) ? base : {}),
  };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      output[key] = mergeObjects(output[key], value);
    } else {
      output[key] = value;
    }
  }
  return output;
}

export function mergeSettings(current, patch) {
  const merged = mergeObjects(current ?? createRuntimeDefaults(), patch);
  if (patch?.mapping !== undefined) {
    merged.mapping = patch.mapping;
  }
  if (patch?.feishu?.appSecret === "") {
    merged.feishu.appSecret = current?.feishu?.appSecret ?? "";
  }
  if (patch?.database?.connection?.password === "") {
    merged.database.connection.password =
      current?.database?.connection?.password ?? "";
  }
  return merged;
}

export function redactSettings(config) {
  if (!config) {
    return null;
  }
  return {
    database: {
      type: config.database.type,
      connection: {
        host: config.database.connection?.host ?? "",
        port: config.database.connection?.port ?? 5432,
        user: config.database.connection?.user ?? "",
        database: config.database.connection?.database ?? "",
        passwordSet: Boolean(config.database.connection?.password),
      },
      query: config.database.query ?? "",
      params: config.database.params ?? {},
    },
    feishu: {
      appId: config.feishu.appId ?? "",
      appSecretSet: Boolean(config.feishu.appSecret),
      keyField: config.feishu.keyField ?? "同步键",
    },
    mapping: config.mapping ?? {},
    sync: config.sync,
    schedule: config.schedule,
    partition: config.partition,
  };
}

function enforceKnownCompositeKey(config) {
  if (!/\bAS\s+sync_key\b/i.test(config.database.query ?? "")) {
    return false;
  }
  const keyMapping = config.mapping?.[config.feishu.keyField];
  if (!keyMapping || keyMapping.source === "sync_key") {
    return false;
  }
  keyMapping.source = "sync_key";
  keyMapping.type = keyMapping.type ?? "text";
  return true;
}

function enforceKnownParamsFilter(config) {
  const query = config.database?.query;
  if (
    typeof query !== "string" ||
    !/\bCROSS\s+JOIN\s+params\s+p\b/i.test(query) ||
    (/\bp\.shop_name\b/i.test(query) && /\bp\.item_id\b/i.test(query))
  ) {
    return false;
  }

  const filter =
    "WHERE f.canonical_shop_name = p.shop_name\n    AND f.item_id = p.item_id";
  if (/\bCROSS\s+JOIN\s+params\s+p\s+(?=GROUP\s+BY\b)/i.test(query)) {
    config.database.query = query.replace(
      /(\bCROSS\s+JOIN\s+params\s+p)\s+(?=GROUP\s+BY\b)/i,
      `$1\n  ${filter}\n  `,
    );
    return true;
  }

  config.database.query = `${query.trimEnd()}\n${filter}`;
  return true;
}

export class SettingsStore {
  constructor(directory, logger) {
    this.directory = path.resolve(directory);
    this.settingsFile = path.join(this.directory, "settings.enc");
    this.keyFile = path.join(this.directory, "settings.key");
    this.logger = logger;
    this.cached = null;
  }

  async ensureKey() {
    try {
      return await readFile(this.keyFile);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
    await mkdir(this.directory, { recursive: true });
    const key = randomBytes(32);
    await writeFile(this.keyFile, key, { mode: 0o600 });
    return key;
  }

  async load() {
    if (this.cached) {
      return this.cached;
    }
    let text;
    try {
      text = await readFile(this.settingsFile, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") {
        return null;
      }
      throw error;
    }

    const key = await this.ensureKey();
    const envelope = JSON.parse(text);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(envelope.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const parsed = JSON.parse(plaintext);
    if (enforceKnownParamsFilter(parsed)) {
      this.logger?.warn(
        "Restored the shop and item filters required by the params query",
      );
    }
    const config = validateConfig(parsed);
    if (enforceKnownCompositeKey(config)) {
      this.logger?.warn(
        "Corrected sync-key mapping to sync_key because the SQL exposes that alias",
      );
    }
    this.cached = config;
    return this.cached;
  }

  async save(input) {
    if (enforceKnownParamsFilter(input)) {
      this.logger?.warn(
        "Restored the shop and item filters required by the params query",
      );
    }
    const config = validateConfig(input);
    if (enforceKnownCompositeKey(config)) {
      this.logger?.warn(
        "Corrected sync-key mapping to sync_key because the SQL exposes that alias",
      );
    }
    const key = await this.ensureKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(config), "utf8"),
      cipher.final(),
    ]);
    const envelope = {
      version: 1,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: encrypted.toString("base64"),
    };
    await mkdir(this.directory, { recursive: true });
    const temporary = `${this.settingsFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(envelope), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, this.settingsFile);
    this.cached = config;
    this.logger?.info("Encrypted plugin settings saved");
    return config;
  }
}
