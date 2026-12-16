import cron from "node-cron";
import { Database } from "./database.js";
import {
  createRuntimeDefaults,
  mergeSettings,
} from "./settings-store.js";
import { SyncController } from "./sync-controller.js";

function isConfigured(value) {
  return Boolean(
    value.feishu.appId &&
      value.feishu.appSecret &&
      value.database.query &&
      Object.keys(value.mapping).length > 0,
  );
}

function createEmptyConfig() {
  const empty = createRuntimeDefaults();
  empty.schedule.enabled = false;
  empty.schedule.runOnStart = false;
  return empty;
}

export class BaseRuntimeManager {
  constructor({
    initialBaseId = null,
    initialConfig = null,
    settingsStore,
    contextStore,
    logger,
  }) {
    this.settingsStore = settingsStore;
    this.contextStore = contextStore;
    this.logger = logger;
    this.initialBaseId = initialBaseId;
    this.lastActiveBaseId = initialBaseId;
    this.legacyBaseId = initialBaseId;
    this.runtimes = new Map();

    if (initialBaseId) {
      this.registerRuntime(
        initialBaseId,
        initialConfig ?? createEmptyConfig(),
      );
    }
  }

  createRuntime(baseId, config) {
    const database = new Database(config.database);
    const scopedContextStore = {
      load: () =>
        this.contextStore.loadScoped(baseId, {
          migrateLegacy: this.legacyBaseId === baseId,
        }),
    };
    const controller = new SyncController({
      config,
      database,
      contextStore: scopedContextStore,
      logger: this.logger,
    });
    return {
      baseId,
      config,
      database,
      controller,
      task: null,
      lastCronStartedAt: null,
      skippedOverlaps: 0,
    };
  }

  registerRuntime(baseId, config) {
    const runtime = this.createRuntime(baseId, config);
    this.runtimes.set(baseId, runtime);
    this.replaceSchedule(runtime);
    return runtime;
  }

  resolveBaseId(baseId) {
    const resolved =
      typeof baseId === "string" && baseId.trim()
        ? baseId.trim()
        : this.lastActiveBaseId;
    if (!resolved) {
      const error = new Error("Connect a Bitable before using this API");
      error.statusCode = 409;
      throw error;
    }
    return resolved;
  }

  async getRuntime(baseId) {
    const resolved = this.resolveBaseId(baseId);
    const existing = this.runtimes.get(resolved);
    if (existing) {
      return existing;
    }

    const migrateLegacy = this.legacyBaseId === null;
    if (migrateLegacy) {
      this.legacyBaseId = resolved;
    }
    const saved = await this.settingsStore.loadScoped(resolved, {
      migrateLegacy,
    });
    return this.registerRuntime(resolved, saved ?? createEmptyConfig());
  }

  replaceSchedule(runtime) {
    runtime.task?.stop();
    runtime.task = null;
    const schedule = runtime.config.schedule;
    if (schedule.enabled === false) {
      return;
    }
    if (!cron.validate(schedule.cron)) {
      throw new Error(`Invalid cron expression: ${schedule.cron}`);
    }
    runtime.task = cron.schedule(
      schedule.cron,
      () => void this.runScheduled(runtime, "cron"),
      {
        timezone: schedule.timezone,
        noOverlap: true,
      },
    );
  }

  async runScheduled(runtime, trigger) {
    if (!isConfigured(runtime.config)) {
      this.logger.info(
        "Skipped scheduled sync because plugin settings are incomplete",
        { trigger, baseId: runtime.baseId },
      );
      return;
    }
    if (runtime.controller.active) {
      runtime.skippedOverlaps += 1;
      this.logger.warn("Skipped scheduled sync because another sync is active", {
        trigger,
        baseId: runtime.baseId,
        skippedOverlaps: runtime.skippedOverlaps,
      });
      return;
    }
    runtime.lastCronStartedAt = new Date().toISOString();
    try {
      await runtime.controller.execute();
    } catch (error) {
      this.logger.error("Scheduled sync failed", {
        trigger,
        baseId: runtime.baseId,
        error,
      });
    }
  }

  async updateRuntimeConfig(runtime, saved) {
    if (runtime.controller.active) {
      const error = new Error("Cannot change settings while a sync is running");
      error.statusCode = 409;
      throw error;
    }
    await runtime.database.updateConfig(saved.database);
    runtime.controller.updateConfig(saved);
    runtime.config = saved;
    this.replaceSchedule(runtime);
  }

  async activateContext(context) {
    this.lastActiveBaseId = context.baseId;
    const runtime = await this.getRuntime(context.baseId);
    runtime.controller.resetStatus();
    return runtime;
  }

  async getConfig(baseId) {
    return (await this.getRuntime(baseId)).config;
  }

  async saveSettings(baseId, input) {
    const runtime = await this.getRuntime(baseId);
    if (runtime.controller.active) {
      const error = new Error("Cannot change settings while a sync is running");
      error.statusCode = 409;
      throw error;
    }
    const merged = mergeSettings(runtime.config, input);
    const saved = await this.settingsStore.saveScoped(runtime.baseId, merged);
    await this.updateRuntimeConfig(runtime, saved);
    return saved;
  }

  async execute(baseId, options = {}) {
    const runtime = await this.getRuntime(baseId);
    return runtime.controller.execute(options);
  }

  async inspectFields(baseId) {
    return (await this.getRuntime(baseId)).controller.inspectFields();
  }

  async partitionPlan(baseId) {
    return (await this.getRuntime(baseId)).controller.partitionPlan();
  }

  async validateSettings(baseId) {
    const runtime = await this.getRuntime(baseId);
    await runtime.database.connect();
    const rows = await runtime.database.query(
      runtime.config.database.query,
      runtime.config.database.params,
    );
    const context = await this.contextStore.loadScoped(runtime.baseId, {
      migrateLegacy: this.legacyBaseId === runtime.baseId,
    });
    let fieldCount = null;
    if (context) {
      const inspection = await runtime.controller.inspectFields();
      fieldCount = inspection.fields.length;
    }
    return {
      databaseRows: rows.length,
      bitableFields: fieldCount,
      contextRegistered: Boolean(context),
    };
  }

  async status(baseId) {
    const runtime = await this.getRuntime(baseId);
    const context = await this.contextStore.loadScoped(runtime.baseId, {
      migrateLegacy: this.legacyBaseId === runtime.baseId,
    });
    return {
      ...runtime.controller.status(),
      configured: isConfigured(runtime.config),
      context: context
        ? {
            baseName: context.baseName,
            tableName: context.tableName,
            savedAt: context.savedAt,
          }
        : null,
      cron: runtime.config.schedule.cron,
      timezone: runtime.config.schedule.timezone,
      lastCronStartedAt: runtime.lastCronStartedAt,
      skippedOverlaps: runtime.skippedOverlaps,
    };
  }

  async close() {
    await Promise.all(
      [...this.runtimes.values()].map(async (runtime) => {
        runtime.task?.stop();
        await runtime.database.close();
      }),
    );
    this.runtimes.clear();
  }
}
