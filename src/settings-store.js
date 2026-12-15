import {
  createCipheriv,
  createDecipheriv,
  createHash,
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

export class SettingsStore {
  constructor(directory, logger) {
    this.directory = path.resolve(directory);
    this.settingsFile = path.join(this.directory, "settings.enc");
    this.scopedDirectory = path.join(this.directory, "settings");
    this.keyFile = path.join(this.directory, "settings.key");
    this.logger = logger;
    this.cached = null;
    this.scopedCache = new Map();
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

  scopedFile(scopeId) {
    if (typeof scopeId !== "string" || scopeId.trim() === "") {
      throw new Error("A non-empty Bitable Base ID is required for scoped settings");
    }
    const digest = createHash("sha256")
      .update(scopeId.trim())
      .digest("hex")
      .slice(0, 32);
    return path.join(this.scopedDirectory, `${digest}.enc`);
  }

  async readEncrypted(filePath) {
    let text;
    try {
      text = await readFile(filePath, "utf8");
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
    const config = validateConfig(JSON.parse(plaintext));
    if (enforceKnownCompositeKey(config)) {
      this.logger?.warn(
        "Corrected sync-key mapping to sync_key because the SQL exposes that alias",
      );
    }
    return config;
  }

  normalize(input) {
    const config = validateConfig(input);
    if (enforceKnownCompositeKey(config)) {
      this.logger?.warn(
        "Corrected sync-key mapping to sync_key because the SQL exposes that alias",
      );
    }
    return config;
  }

  async writeEncrypted(filePath, config) {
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
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temporary, JSON.stringify(envelope), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, filePath);
    return config;
  }

  async load() {
    if (this.cached) {
      return this.cached;
    }
    const config = await this.readEncrypted(this.settingsFile);
    if (!config) {
      return null;
    }
    this.cached = config;
    return this.cached;
  }

  async loadScoped(scopeId, { migrateLegacy = false } = {}) {
    if (this.scopedCache.has(scopeId)) {
      return this.scopedCache.get(scopeId);
    }
    const filePath = this.scopedFile(scopeId);
    let config = await this.readEncrypted(filePath);
    if (!config && migrateLegacy) {
      const legacy = await this.load();
      if (legacy) {
        config = await this.writeEncrypted(filePath, this.normalize(legacy));
        this.logger?.info(
          "Migrated legacy encrypted settings to the active Bitable",
        );
      }
    }
    if (config) {
      this.scopedCache.set(scopeId, config);
    }
    return config;
  }

  async save(input) {
    const config = await this.writeEncrypted(
      this.settingsFile,
      this.normalize(input),
    );
    this.cached = config;
    this.logger?.info("Encrypted plugin settings saved");
    return config;
  }

  async saveScoped(scopeId, input) {
    const config = await this.writeEncrypted(
      this.scopedFile(scopeId),
      this.normalize(input),
    );
    this.scopedCache.set(scopeId, config);
    this.logger?.info("Encrypted per-Bitable plugin settings saved");
    return config;
  }
}
