import path from "node:path";
import cron from "node-cron";
import { startApiServer } from "./server.js";

export async function runWatching({
  config,
  database,
  controller,
  contextStore,
  settingsStore,
  accessKey,
  logger,
  execute,
}) {
  let lastCronStartedAt = null;
  let skippedOverlaps = 0;
  let currentConfig = config;
  let task = null;

  async function runScheduled(trigger) {
    if (!isConfigured(currentConfig)) {
      logger.info("Skipped scheduled sync because plugin settings are incomplete", {
        trigger,
      });
      return;
    }
    if (controller.active) {
      skippedOverlaps += 1;
      logger.warn("Skipped scheduled sync because another sync is active", {
        trigger,
        skippedOverlaps,
      });
      return;
    }
    lastCronStartedAt = new Date().toISOString();
    try {
      await execute();
    } catch (error) {
      logger.error("Scheduled sync failed", { trigger, error });
    }
  }

  function replaceSchedule(schedule) {
    task?.stop();
    task = null;
    if (schedule.enabled === false) {
      return;
    }
    if (!cron.validate(schedule.cron)) {
      throw new Error(`Invalid cron expression: ${schedule.cron}`);
    }
    task = cron.schedule(schedule.cron, () => void runScheduled("cron"), {
      timezone: schedule.timezone,
      noOverlap: true,
    });
  }

  function isConfigured(value) {
    return Boolean(
      value.feishu.appId &&
        value.feishu.appSecret &&
        value.database.query &&
        Object.keys(value.mapping).length > 0,
    );
  }

  async function validateSettings() {
    await database.connect();
    const rows = await database.query(
      currentConfig.database.query,
      currentConfig.database.params,
    );
    let fieldCount = null;
    if (contextStore.cached) {
      const inspection = await controller.inspectFields();
      fieldCount = inspection.fields.length;
    }
    return {
      databaseRows: rows.length,
      bitableFields: fieldCount,
      contextRegistered: Boolean(contextStore.cached),
    };
  }

  async function applySettings(saved) {
    if (controller.active) {
      const error = new Error("Cannot change settings while a sync is running");
      error.statusCode = 409;
      throw error;
    }
    await database.updateConfig(saved.database);
    controller.updateConfig(saved);
    currentConfig = saved;
    replaceSchedule(saved.schedule);
  }

  async function saveSettings(input) {
    if (controller.active) {
      const error = new Error("Cannot change settings while a sync is running");
      error.statusCode = 409;
      throw error;
    }
    const { mergeSettings } = await import("./settings-store.js");
    const merged = mergeSettings(currentConfig, input);
    return settingsStore.save(merged);
  }

  replaceSchedule(currentConfig.schedule);

  const server = startApiServer({
    host: currentConfig.server.host,
    port: currentConfig.server.port,
    corsOrigins: currentConfig.server.corsOrigins,
    contextStore,
    execute,
    inspectFields: () => controller.inspectFields(),
    partitionPlan: () => controller.partitionPlan(),
    pluginDirectory: path.resolve("plugin/dist"),
    accessKey,
    getConfig: () => currentConfig,
    saveSettings,
    validateSettings,
    onSettingsSaved: applySettings,
    onContextChanged: () => controller.resetStatus(),
    logger,
    status: () => ({
      ...controller.status(),
      configured: isConfigured(currentConfig),
      context: contextStore.cached
        ? {
            baseName: contextStore.cached.baseName,
            tableName: contextStore.cached.tableName,
            savedAt: contextStore.cached.savedAt,
          }
        : null,
      cron: currentConfig.schedule.cron,
      timezone: currentConfig.schedule.timezone,
      lastCronStartedAt,
      skippedOverlaps,
    }),
  });

  await contextStore.load();
  logger.info("Scheduler and plugin API started", {
    cron: currentConfig.schedule.cron,
    timezone: currentConfig.schedule.timezone,
    apiPort: currentConfig.server.port ?? null,
    pluginUrl: currentConfig.server.port
      ? `http://${currentConfig.server.host}:${currentConfig.server.port}/plugin/`
      : null,
    contextRegistered: contextStore.cached !== null,
  });

  if (
    currentConfig.schedule.enabled !== false &&
    currentConfig.schedule.runOnStart &&
    isConfigured(currentConfig)
  ) {
    await runScheduled("startup");
  }

  await new Promise((resolve) => {
    let stopping = false;
    const stop = async (signal) => {
      if (stopping) {
        return;
      }
      stopping = true;
      logger.info("Stopping scheduler", { signal });
      task?.stop();
      if (server) {
        await new Promise((resolveClose) => server.close(resolveClose));
      }
      await database.close();
      resolve();
    };
    process.once("SIGINT", () => void stop("SIGINT"));
    process.once("SIGTERM", () => void stop("SIGTERM"));
  });
}
