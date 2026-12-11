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
    this.cached = null;
  }

  async load() {
    if (this.cached) {
      return this.cached;
    }
    try {
      const text = await readFile(this.file, "utf8");
      this.cached = validateContext(JSON.parse(text));
      return this.cached;
    } catch (error) {
      if (error.code === "ENOENT") {
        return null;
      }
      throw new ContextError(
        `Cannot load saved table context: ${error.message}`,
      );
    }
  }

  async save(context) {
    const normalized = validateContext(context);
    await mkdir(this.directory, { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, this.file);
    this.cached = normalized;
    return normalized;
  }
}
