import { readFile } from "node:fs/promises";
import path from "node:path";

const ENV_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::([^}]*))?\}/g;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

function interpolateString(value) {
  return value.replace(ENV_PATTERN, (_, name, fallback) => {
    const envValue = process.env[name];
    if (envValue !== undefined && envValue !== "") {
      return envValue;
    }
    if (fallback !== undefined) {
      return fallback;
    }
    throw new ConfigError(`Missing environment variable: ${name}`);
  });
}

function interpolate(value) {
  if (typeof value === "string") {
    return interpolateString(value);
  }
  if (Array.isArray(value)) {
    return value.map(interpolate);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, interpolate(child)]),
    );
  }
  return value;
}

function parsePort(value, label, fallback) {
  if (value === undefined && fallback !== undefined) {
    return fallback;
  }
  if (value === undefined) {
    return undefined;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`${label} must be an integer between 1 and 65535`);
  }
  return port;
}

function requireString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`${label} is required`);
  }
  return value.trim();
}

function normalizeSchedule(schedule = {}) {
  const cron = schedule.cron ?? "*/10 * * * *";
  const timezone = schedule.timezone ?? "Asia/Shanghai";
  return {
    cron: requireString(cron, "schedule.cron"),
    timezone: requireString(timezone, "schedule.timezone"),
    enabled: schedule.enabled !== false,
    runOnStart: schedule.runOnStart !== false,
  };
}

function normalizePartition(partition = {}) {
  return {
    enabled: partition.enabled === true,
    dateField:
      typeof partition.dateField === "string" && partition.dateField.trim()
        ? partition.dateField.trim()
        : "biz_date",
    tablePrefix:
      typeof partition.tablePrefix === "string" && partition.tablePrefix.trim()
        ? partition.tablePrefix.trim()
        : "明细_",
    autoCreate: partition.autoCreate === true,
  };
}

export function validateConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError("Config root must be a JSON object");
  }

  const database = raw.database;
  if (!database || typeof database !== "object") {
    throw new ConfigError("database is required");
  }
  const dbType = requireString(database.type, "database.type").toLowerCase();
  if (!["mysql", "postgres", "postgresql"].includes(dbType)) {
    throw new ConfigError("database.type must be mysql or postgres");
  }
  requireString(database.query, "database.query");
  if (
    /\bCROSS\s+JOIN\s+params\s+p\b/i.test(database.query) &&
    (!/\bp\.shop_name\b/i.test(database.query) ||
      !/\bp\.item_id\b/i.test(database.query))
  ) {
    throw new ConfigError(
      "Query defines params but does not filter with p.shop_name and p.item_id",
    );
  }
  if (
    database.connection === undefined &&
    database.connectionString === undefined
  ) {
    throw new ConfigError(
      "database.connection or database.connectionString is required",
    );
  }

  const feishu = raw.feishu;
  if (!feishu || typeof feishu !== "object") {
    throw new ConfigError("feishu is required");
  }
  for (const key of ["appId", "appSecret", "keyField"]) {
    requireString(feishu[key], `feishu.${key}`);
  }

  if (
    !raw.mapping ||
    typeof raw.mapping !== "object" ||
    Array.isArray(raw.mapping) ||
    Object.keys(raw.mapping).length === 0
  ) {
    throw new ConfigError("mapping must contain at least one field");
  }
  if (!Object.hasOwn(raw.mapping, feishu.keyField)) {
    throw new ConfigError(
      `mapping must contain the key field "${feishu.keyField}"`,
    );
  }

  const sync = raw.sync ?? {};
  if (!["upsert", "mirror"].includes(sync.mode ?? "upsert")) {
    throw new ConfigError('sync.mode must be "upsert" or "mirror"');
  }
  const batchSize = Number(sync.batchSize ?? 200);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
    throw new ConfigError("sync.batchSize must be between 1 and 500");
  }

  return {
    ...raw,
    database: {
      ...database,
      type: dbType === "postgresql" ? "postgres" : dbType,
      params: database.params ?? {},
    },
    feishu: {
      ...feishu,
      baseUrl:
        feishu.baseUrl ??
        process.env.FEISHU_OPEN_API_BASE_URL ??
        "https://open.feishu.cn/open-apis",
    },
    mapping: raw.mapping,
    sync: {
      mode: sync.mode ?? "upsert",
      deleteMissing: sync.deleteMissing === true || sync.mode === "mirror",
      allowEmptySourceDelete: sync.allowEmptySourceDelete === true,
      compareBeforeUpdate: sync.compareBeforeUpdate !== false,
      batchSize,
    },
    schedule: normalizeSchedule(raw.schedule),
    partition: normalizePartition(raw.partition),
    server: {
      port: parsePort(raw.server?.port, "server.port", undefined),
      host: raw.server?.host ?? "127.0.0.1",
      corsOrigins: Array.isArray(raw.server?.corsOrigins)
        ? raw.server.corsOrigins
        : [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:3100",
            "http://127.0.0.1:3100",
          ],
    },
    logging: {
      level: raw.logging?.level ?? "info",
    },
    storage: {
      directory: raw.storage?.directory ?? ".state",
    },
  };
}

export async function loadConfig(configPath) {
  const absolutePath = path.resolve(configPath);
  let text;
  try {
    text = await readFile(absolutePath, "utf8");
  } catch (error) {
    throw new ConfigError(`Cannot read config file ${absolutePath}: ${error.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Invalid JSON in ${absolutePath}: ${error.message}`);
  }

  return validateConfig(interpolate(parsed));
}
