export class TransformError extends Error {
  constructor(message, field) {
    super(message);
    this.name = "TransformError";
    this.field = field;
  }
}

const BOOLEAN_TRUE = new Set(["true", "1", "yes", "y", "是", "已支付"]);
const BOOLEAN_FALSE = new Set(["false", "0", "no", "n", "否", "未支付"]);

function asText(value) {
  if (value === null || value === undefined) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    if (typeof value.text === "string") {
      return value.text;
    }
    return JSON.stringify(value);
  }
  return String(value);
}

function asNumber(value, field) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new TransformError(
      `Field "${field}" expected a finite number, got ${JSON.stringify(value)}`,
      field,
    );
  }
  return number;
}

function asBoolean(value, field) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  const normalized = String(value).trim().toLowerCase();
  if (BOOLEAN_TRUE.has(normalized)) {
    return true;
  }
  if (BOOLEAN_FALSE.has(normalized)) {
    return false;
  }
  throw new TransformError(
    `Field "${field}" expected a boolean, got ${JSON.stringify(value)}`,
    field,
  );
}

function asTimestamp(value, field) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  let timestamp;
  if (value instanceof Date) {
    timestamp = value.getTime();
  } else if (typeof value === "number" || /^\d+$/.test(String(value))) {
    const numeric = Number(value);
    // Accept PostgreSQL seconds-based epoch values as well as milliseconds.
    timestamp = numeric < 100_000_000_000 ? numeric * 1000 : numeric;
  } else {
    timestamp = Date.parse(String(value));
  }

  if (!Number.isFinite(timestamp)) {
    throw new TransformError(
      `Field "${field}" expected a valid date/time, got ${JSON.stringify(value)}`,
      field,
    );
  }
  return Math.trunc(timestamp);
}

function asUrl(value, field) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value === "object" && typeof value.link === "string") {
    return {
      link: value.link,
      text: String(value.text ?? value.link),
    };
  }
  const text = String(value);
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new TransformError(
      `Field "${field}" expected an absolute URL, got ${JSON.stringify(value)}`,
      field,
    );
  }
  return { link: parsed.href, text };
}

function asMultiSelect(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item));
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [String(value)];
}

function applyAffixes(value, config) {
  if (value === null || value === undefined || typeof value !== "string") {
    return value;
  }
  return `${config.prefix ?? ""}${value}${config.suffix ?? ""}`;
}

export function convertValue(value, config, field) {
  let converted;
  switch (config.type ?? "text") {
    case "text":
      converted = value instanceof Date ? value.toISOString() : asText(value);
      break;
    case "number":
    case "currency":
    case "progress":
      converted = asNumber(value, field);
      break;
    case "boolean":
      converted = asBoolean(value, field);
      break;
    case "date":
    case "datetime":
    case "timestamp":
      converted = asTimestamp(value, field);
      break;
    case "url":
    case "hyperlink":
      converted = asUrl(value, field);
      break;
    case "multi_select":
    case "multiselect":
      converted = asMultiSelect(value);
      break;
    case "select":
    case "single_select":
    case "phone":
    case "email":
      converted = asText(value);
      break;
    default:
      throw new TransformError(
        `Field "${field}" has unsupported type "${config.type}"`,
        field,
      );
  }
  return applyAffixes(converted, config);
}

export function extractText(value) {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim();
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (Array.isArray(value)) {
    return value.map(extractText).filter(Boolean).join("");
  }
  if (typeof value === "object") {
    if (typeof value.text === "string") {
      return value.text.trim();
    }
    if (typeof value.link === "string") {
      return value.link.trim();
    }
    if (value.value !== undefined) {
      return extractText(value.value);
    }
    return JSON.stringify(value);
  }
  return String(value);
}

export function canonicalKey(value) {
  const text = extractText(value);
  if (text !== "") {
    return text;
  }
  if (value === null || value === undefined) {
    return "";
  }
  return JSON.stringify(value);
}

function canonicalValue(value, type) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  switch (type) {
    case "number":
    case "currency":
    case "progress":
    case "date":
    case "datetime":
    case "timestamp":
      return Number(value);
    case "boolean":
      return Boolean(value);
    case "url":
    case "hyperlink":
      if (value && typeof value === "object") {
        return {
          link: value.link ?? null,
          text: value.text ?? value.link ?? null,
        };
      }
      return { link: String(value), text: String(value) };
    case "multi_select":
    case "multiselect":
      return Array.isArray(value) ? value.map(String) : [String(value)];
    default:
      return extractText(value);
  }
}

export function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function fieldsEqual(expected, remote, mapping) {
  for (const [field, config] of Object.entries(mapping)) {
    if (!Object.hasOwn(expected, field)) {
      continue;
    }
    const expectedValue = canonicalValue(expected[field], config.type);
    const remoteValue = canonicalValue(remote[field], config.type);
    if (stableStringify(expectedValue) !== stableStringify(remoteValue)) {
      return false;
    }
  }
  return true;
}
