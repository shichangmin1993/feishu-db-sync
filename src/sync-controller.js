import { FeishuBitableClient } from "./feishu.js";
import {
  checkFieldNames,
  partitionRowsByMonth,
  synchronize,
} from "./sync.js";

export class SyncBusyError extends Error {
  constructor() {
    super("A sync is already running");
    this.name = "SyncBusyError";
  }
}

export class TableContextMissingError extends Error {
  constructor() {
    super(
      "No Bitable context has been registered. Open the Feishu Base plugin and click Connect.",
    );
    this.name = "TableContextMissingError";
  }
}

export class SyncController {
  constructor({ config, database, contextStore, logger }) {
    this.config = config;
    this.database = database;
    this.contextStore = contextStore;
    this.logger = logger;
    this.active = false;
    this.lastStartedAt = null;
    this.lastFinishedAt = null;
    this.lastResult = null;
    this.lastError = null;
  }

  updateConfig(config) {
    if (this.active) {
      throw new SyncBusyError();
    }
    this.config = config;
    this.resetStatus();
  }

  resetStatus() {
    if (this.active) {
      return false;
    }
    this.lastStartedAt = null;
    this.lastFinishedAt = null;
    this.lastResult = null;
    this.lastError = null;
    return true;
  }

  async effectiveConfig(context) {
    const selected = context ?? (await this.contextStore.load());
    if (!selected) {
      throw new TableContextMissingError();
    }
    return {
      config: {
        ...this.config,
        feishu: {
          ...this.config.feishu,
          appToken: selected.baseId,
          tableId: selected.tableId,
        },
      },
      context: selected,
    };
  }

  async execute({ dryRun = false, context } = {}) {
    if (this.active) {
      throw new SyncBusyError();
    }
    this.active = true;
    this.lastStartedAt = new Date().toISOString();
    this.lastError = null;
    try {
      const effective = await this.effectiveConfig(context);
      const feishu = new FeishuBitableClient(effective.config.feishu, this.logger);
      this.lastResult = await synchronize({
        config: effective.config,
        database: this.database,
        feishu,
        logger: this.logger,
        dryRun,
      });
      return {
        ...this.lastResult,
        context: {
          baseName: effective.context.baseName,
          tableName: effective.context.tableName,
        },
      };
    } catch (error) {
      this.lastError = {
        name: error.name,
        message: error.message,
        details: error.details,
        time: new Date().toISOString(),
      };
      throw error;
    } finally {
      this.lastFinishedAt = new Date().toISOString();
      this.active = false;
    }
  }

  async inspectFields() {
    const effective = await this.effectiveConfig();
    const feishu = new FeishuBitableClient(effective.config.feishu, this.logger);
    const fields = await feishu.listFields();
    checkFieldNames(fields, effective.config);
    return {
      context: effective.context,
      fields,
    };
  }

  async partitionPlan() {
    const effective = await this.effectiveConfig();
    if (effective.config.partition?.enabled !== true) {
      return { enabled: false, months: [] };
    }
    const rows = await this.database.query(
      effective.config.database.query,
      effective.config.database.params,
    );
    const grouped = partitionRowsByMonth(
      rows,
      effective.config.partition.dateField,
    );
    return {
      enabled: true,
      dateField: effective.config.partition.dateField,
      tablePrefix: effective.config.partition.tablePrefix,
      months: [...grouped.entries()].map(([month, monthRows]) => ({
        month,
        count: monthRows.length,
        tableName: `${effective.config.partition.tablePrefix}${month}`,
      })),
    };
  }

  status() {
    return {
      running: this.active,
      lastStartedAt: this.lastStartedAt,
      lastFinishedAt: this.lastFinishedAt,
      lastResult: this.lastResult,
      lastError: this.lastError,
    };
  }
}
