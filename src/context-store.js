import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export class ContextError extends Error {
  constructor(message) {
    super(message);
    this.name = "ContextError";
  }
}

function validateContext(context) {
  if (!context || typeof context !== "object") {
    throw new ContextError("Table context must be an object");
  }
  for (const key of ["baseId", "tableId"]) {
    if (
      typeof context[key] !== "string" ||
      context[key].trim() === "" ||
      context[key].length > 200
    ) {
      throw new ContextError(`Table context field "${key}" is invalid`);
    }
  }
  return {
    baseId: context.baseId.trim(),
    tableId: context.tableId.trim(),
    baseName: String(context.baseName ?? "").slice(0, 500),
    tableName: String(context.tableName ?? "").slice(0, 500),
    fields: Array.isArray(context.fields)
      ? context.fields.slice(0, 1000).map((field) => ({
          id: String(field.id ?? "").slice(0, 200),
          name: String(field.name ?? "").slice(0, 500),
          type: Number(field.type ?? 0),
        }))
      : [],
    savedAt: new Date().toISOString(),
  };
}

export class TableContextStore {
  constructor(directory) {
    this.directory = path.resolve(directory);
    this.file = path.join(this.directory, "table-context.json");
    this.scopedDirectory = path.join(this.directory, "contexts");
    this.cached = null;
    this.scopedCache = new Map();
  }

  scopeFile(baseId) {
    const digest = createHash("sha256")
      .update(baseId.trim())
      .digest("hex")
      .slice(0, 32);
    return path.join(this.scopedDirectory, `${digest}.json`);
  }

  async readFile(filePath) {
    try {
      const text = await readFile(filePath, "utf8");
      return validateContext(JSON.parse(text));
    } catch (error) {
      if (error.code === "ENOENT") {
        return null;
      }
      throw new ContextError(
        `Cannot load saved table context: ${error.message}`,
      );
    }
  }

  async writeFile(filePath, context) {
    const normalized = validateContext(context);
    await mkdir(this.directory, { recursive: true });
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, filePath);
    return normalized;
  }

  async load() {
    if (this.cached) {
      return this.cached;
    }
    this.cached = await this.readFile(this.file);
    return this.cached;
  }

  async loadScoped(baseId, { migrateLegacy = false } = {}) {
    if (this.scopedCache.has(baseId)) {
      return this.scopedCache.get(baseId);
    }
    const filePath = this.scopeFile(baseId);
    let context = await this.readFile(filePath);
    if (!context && migrateLegacy) {
      const legacy = await this.load();
      if (legacy?.baseId === baseId) {
        context = await this.writeFile(filePath, legacy);
      }
    }
    if (context) {
      this.scopedCache.set(baseId, context);
    }
    return context;
  }

  async save(context) {
    const normalized = await this.writeFile(this.file, context);
    this.cached = normalized;
    await this.saveScoped(normalized);
    return normalized;
  }

  async saveScoped(context) {
    const normalized = await this.writeFile(
      this.scopeFile(context.baseId),
      context,
    );
    this.scopedCache.set(normalized.baseId, normalized);
    return normalized;
  }
}
