import { createHash } from "node:crypto";
import {
  canonicalKey,
  convertValue,
  extractText,
  fieldsEqual,
} from "./transform.js";

export class SyncError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "SyncError";
    this.details = details;
  }
}

function chunks(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function normalizeMapping(mapping) {
  return Object.fromEntries(
    Object.entries(mapping).map(([field, config]) => {
      if (typeof config === "string") {
        return [field, { source: config, type: "text" }];
      }
      if (!config || typeof config !== "object") {
        throw new SyncError(`Mapping for "${field}" must be a string or object`);
      }
      if (typeof config.source !== "string" || config.source === "") {
        throw new SyncError(`Mapping for "${field}" requires a source`);
      }
      return [field, { ...config, type: config.type ?? "text" }];
    }),
  );
}

export function mapRow(row, config) {
  const mapping = normalizeMapping(config.mapping);
  const fields = {};
  for (const [field, fieldConfig] of Object.entries(mapping)) {
    let value = row[fieldConfig.source];
    if (value === undefined) {
      if (fieldConfig.optional === true) {
        continue;
      }
      throw new SyncError(
        `Query result is missing source column "${fieldConfig.source}" for field "${field}"`,
        { field, source: fieldConfig.source },
      );
    }
    if (value === null && fieldConfig.default !== undefined) {
      value = fieldConfig.default;
    }
    fields[field] = convertValue(value, fieldConfig, field);
  }
  return fields;
}

export function buildSyncPlan(rows, remoteRecords, config) {
  const mapping = normalizeMapping(config.mapping);
  const keyField = config.feishu.keyField;
  const remoteByKey = new Map();
  const duplicateRemoteKeys = new Set();
  const blankRemoteRecords = [];

  for (const record of remoteRecords) {
    const key = canonicalKey(record.fields?.[keyField]);
    if (!key) {
      blankRemoteRecords.push(record);
      continue;
    }
    if (remoteByKey.has(key)) {
      duplicateRemoteKeys.add(key);
      continue;
    }
    remoteByKey.set(key, record);
  }

  if (duplicateRemoteKeys.size > 0) {
    throw new SyncError(
      `Bitable contains duplicate values in key field "${keyField}"`,
      { keys: [...duplicateRemoteKeys].slice(0, 20) },
    );
  }

  const sourceByKey = new Map();
  const creates = [];
  const updates = [];
  const unchanged = [];

  for (const row of rows) {
    const fields = mapRow(row, config);
    const key = canonicalKey(fields[keyField]);
    if (!key) {
      throw new SyncError(`A source row has an empty key field "${keyField}"`);
    }
    if (sourceByKey.has(key)) {
      throw new SyncError(
        `Database query returned duplicate key "${key}" for field "${keyField}"`,
      );
    }
    sourceByKey.set(key, fields);

    const remote = remoteByKey.get(key);
    if (!remote) {
      creates.push(fields);
      continue;
    }

    if (
      !config.sync.compareBeforeUpdate ||
      !fieldsEqual(fields, remote.fields ?? {}, mapping)
    ) {
      updates.push({ record_id: remote.record_id, fields });
    } else {
      unchanged.push(remote.record_id);
    }
  }

  const deletes = config.sync.deleteMissing
    ? [...remoteByKey.entries()]
        .filter(([key]) => !sourceByKey.has(key))
        .map(([, record]) => record.record_id)
    : [];

  if (
    config.sync.deleteMissing &&
    rows.length === 0 &&
    remoteRecords.length > 0 &&
    config.sync.allowEmptySourceDelete !== true
  ) {
    throw new SyncError(
      "Refusing to delete all Bitable records because the database query returned zero rows",
      {
        hint: "Set sync.allowEmptySourceDelete to true only if an empty source table must clear the Bitable.",
      },
    );
  }

  return {
    creates,
    updates,
    deletes,
    unchanged,
    blankRemoteRecords,
    summary: {
      sourceRows: rows.length,
      remoteRows: remoteRecords.length,
      create: creates.length,
      update: updates.length,
      delete: deletes.length,
      unchanged: unchanged.length,
      blankRemoteKeysSkipped: blankRemoteRecords.length,
    },
  };
}

export function checkFieldNames(remoteFields, config) {
  const available = new Set(remoteFields.map((field) => field.field_name));
  const required = [config.feishu.keyField, ...Object.keys(config.mapping)];
  const missing = [...new Set(required)].filter((field) => !available.has(field));
  if (missing.length > 0) {
    throw new SyncError(
      `Bitable is missing mapped fields: ${missing.map((item) => `"${item}"`).join(", ")}`,
      { missing },
    );
  }
}

export function getMonthKey(value, field) {
  if (value === null || value === undefined || value === "") {
    throw new SyncError(`Partition date field "${field}" is empty`);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new SyncError(`Partition date field "${field}" is invalid`);
    }
    return value.toISOString().slice(0, 7);
  }
  if (typeof value === "number") {
    const timestamp = value < 100_000_000_000 ? value * 1000 : value;
    return new Date(timestamp).toISOString().slice(0, 7);
  }
  const match = String(value).match(/^(\d{4}-\d{2})/);
  if (!match) {
    throw new SyncError(
      `Partition date field "${field}" must contain YYYY-MM: ${JSON.stringify(value)}`,
    );
  }
  return match[1];
}

export function partitionRowsByMonth(rows, dateField) {
  const months = new Map();
  for (const row of rows) {
    const month = getMonthKey(row[dateField], dateField);
    if (!months.has(month)) {
      months.set(month, []);
    }
    months.get(month).push(row);
  }
  return new Map([...months.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function buildMonthlyTableFields(templateFields, config) {
  const byName = new Map(
    templateFields.map((field) => [field.field_name, field]),
  );
  const fieldNames = [
    config.feishu.keyField,
    ...Object.keys(config.mapping).filter(
      (name) => name !== config.feishu.keyField,
    ),
  ];
  return fieldNames.map((name) => {
    const template = byName.get(name);
    if (!template) {
      const mappingType = config.mapping[name]?.type ?? "text";
      const fieldType = {
        text: 1,
        number: 2,
        currency: 2,
        progress: 2,
        rating: 2,
        select: 3,
        single_select: 3,
        multi_select: 4,
        multiselect: 4,
        date: 5,
        datetime: 5,
        timestamp: 5,
        boolean: 7,
        phone: 13,
        url: 15,
        hyperlink: 15,
        email: 99005,
      }[mappingType];
      if (!fieldType) {
        throw new SyncError(
          `Mapping type "${mappingType}" for "${name}" cannot be used to create a field`,
        );
      }
      return {
        field_name: name,
        type: fieldType,
      };
    }
    const spec = {
      field_name: name,
      type: template.type,
    };
    if (template.property && typeof template.property === "object") {
      spec.property = {
        ...template.property,
      };
      if (Array.isArray(spec.property.options)) {
        spec.property.options = spec.property.options.map((option) => ({
          name: option.name,
          color: option.color,
        }));
      }
    }
    return spec;
  });
}

async function syncOneTable({
  config,
  feishu,
  logger,
  rows,
  tableId,
  tableName,
  dryRun,
}) {
  const remoteFields = await feishu.listFields(tableId);
  checkFieldNames(remoteFields, config);
  const remoteRecords = await feishu.listAllRecords(tableId);
  logger.info("Bitable table loaded", {
    tableName,
    tableId,
    rows: remoteRecords.length,
  });

  const plan = buildSyncPlan(rows, remoteRecords, config);
  logger.info("Table sync plan ready", {
    tableName,
    tableId,
    ...plan.summary,
  });

  if (plan.blankRemoteRecords.length > 0) {
    logger.warn("Skipped Bitable records with an empty sync key", {
      tableName,
      count: plan.blankRemoteRecords.length,
      sampleRecordIds: plan.blankRemoteRecords
        .slice(0, 10)
        .map((record) => record.record_id),
    });
  }

  if (!dryRun) {
    const batchSize = config.sync.batchSize;
    for (const batch of chunks(plan.creates, batchSize)) {
      await feishu.batchCreate(batch, tableId);
      logger.info("Created Bitable records", {
        tableName,
        count: batch.length,
      });
    }
    for (const batch of chunks(plan.updates, batchSize)) {
      await feishu.batchUpdate(batch, tableId);
      logger.info("Updated Bitable records", {
        tableName,
        count: batch.length,
      });
    }
    for (const batch of chunks(plan.deletes, batchSize)) {
      await feishu.batchDelete(batch, tableId);
      logger.info("Deleted Bitable records", {
        tableName,
        count: batch.length,
      });
    }
  }

  return plan;
}

export async function synchronize({
  config,
  database,
  feishu,
  logger,
  dryRun = false,
}) {
  const startedAt = Date.now();
  logger.info("Sync started", { dryRun });

  const rows = await database.query(
    config.database.query,
    config.database.params,
  );
  logger.info("Database query completed", { rows: rows.length });

  const plans = [];
  if (config.partition?.enabled) {
    const grouped = partitionRowsByMonth(rows, config.partition.dateField);
    const tables = await feishu.listTables();
    const tablesByName = new Map();
    for (const table of tables) {
      const existing = tablesByName.get(table.name);
      if (existing) {
        throw new SyncError(
          `Bitable contains multiple tables named "${table.name}"`,
        );
      }
      tablesByName.set(table.name, table);
    }

    const targets = [...grouped.entries()].map(([month, monthRows]) => {
      const tableName = `${config.partition.tablePrefix}${month}`;
      const table = tablesByName.get(tableName);
      return { month, tableName, table, rows: monthRows };
    });
    const missingTables = targets
      .filter((target) => !target.table)
      .map((target) => target.tableName);
    if (missingTables.length > 0) {
      const missingTargets = targets.filter((target) => !target.table);

      if (dryRun) {
        for (const target of missingTargets) {
          const plan = buildSyncPlan(target.rows, [], config);
          plans.push({
            ...plan,
            month: target.month,
            tableName: target.tableName,
            tableId: null,
            wouldCreateTable: true,
          });
        }
      } else {
        if (!config.partition.autoCreate) {
          throw new SyncError(
            `Missing monthly Bitable tables: ${missingTables.join(", ")}`,
            {
              missingTables,
              hint: "Duplicate the template table in Feishu or enable partition.autoCreate.",
            },
          );
        }

        const templateFields = await feishu.listFields(config.feishu.tableId);
        checkFieldNames(templateFields, config);
        const monthlyFields = buildMonthlyTableFields(templateFields, config);
        for (const target of missingTargets) {
          logger.info("Creating monthly Bitable table", {
            tableName: target.tableName,
            fieldCount: monthlyFields.length,
          });
          target.table = await feishu.createTable(
            target.tableName,
            monthlyFields,
          );
        }
      }
    }

    for (const target of targets) {
      if (!target.table) {
        continue;
      }
      const plan = await syncOneTable({
        config,
        feishu,
        logger,
        rows: target.rows,
        tableId: target.table.tableId,
        tableName: target.tableName,
        dryRun,
      });
      plans.push({
        ...plan,
        month: target.month,
        tableName: target.tableName,
        tableId: target.table.tableId,
      });
    }
  } else {
    const plan = await syncOneTable({
      config,
      feishu,
      logger,
      rows,
      tableId: config.feishu.tableId,
      tableName: config.feishu.tableId,
      dryRun,
    });
    plans.push(plan);
  }

  const summary = plans.reduce(
    (total, plan) => {
      for (const key of [
        "sourceRows",
        "remoteRows",
        "create",
        "update",
        "delete",
        "unchanged",
        "blankRemoteKeysSkipped",
      ]) {
        total[key] += plan.summary[key];
      }
      return total;
    },
    {
      sourceRows: 0,
      remoteRows: 0,
      create: 0,
      update: 0,
      delete: 0,
      unchanged: 0,
      blankRemoteKeysSkipped: 0,
    },
  );

  const firstPlan = plans[0];
  const result = {
    dryRun,
    ...summary,
    elapsedMs: Date.now() - startedAt,
    partitioned: Boolean(config.partition?.enabled),
    sample: firstPlan
      ? {
          create: summarizeValues(firstPlan.creates),
          update: firstPlan.updates.slice(0, 3).map((item) => item.fields),
          deleteRecordIds: firstPlan.deletes.slice(0, 10),
        }
      : { create: [], update: [], deleteRecordIds: [] },
    partitions: plans.map((plan) => ({
      month: plan.month ?? null,
      tableName: plan.tableName ?? null,
      tableId: plan.tableId ?? null,
      wouldCreateTable: plan.wouldCreateTable === true,
      ...plan.summary,
    })),
  };
  logger.info("Sync completed", result);
  return result;
}

function summarizeValues(records) {
  return records.slice(0, 3).map((fields) => {
    const summary = {};
    for (const [key, value] of Object.entries(fields)) {
      const serialized =
        typeof value === "string" ? value : JSON.stringify(value ?? null);
      summary[key] =
        serialized.length > 120
          ? `${serialized.slice(0, 117)}...`
          : serialized;
    }
    return summary;
  });
}

export function configFingerprint(config) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        appToken: config.feishu.appToken,
        tableId: config.feishu.tableId,
        query: config.database.query,
        mapping: config.mapping,
      }),
    )
    .digest("hex")
    .slice(0, 12);
}

export { extractText };
