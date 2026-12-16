import path from "node:path";
import { BaseRuntimeManager } from "./runtime-manager.js";
import { startApiServer } from "./server.js";

export async function runWatching({
  config,
  contextStore,
  settingsStore,
  accessKey,
  logger,
}) {
  const manager = new BaseRuntimeManager({
    initialBaseId: contextStore.cached?.baseId ?? null,
    initialConfig: config,
    settingsStore,
    contextStore,
    logger,
  });

  const server = startApiServer({
    host: config.server.host,
    port: config.server.port,
    corsOrigins: config.server.corsOrigins,
    contextStore,
    accessKey,
    pluginDirectory: path.resolve("plugin/dist"),
    getActiveBaseId: () => manager.lastActiveBaseId,
    getConfig: (baseId) => manager.getConfig(baseId),
    saveSettings: (baseId, input) => manager.saveSettings(baseId, input),
    validateSettings: (baseId) => manager.validateSettings(baseId),
    execute: (baseId, options) => manager.execute(baseId, options),
    inspectFields: (baseId) => manager.inspectFields(baseId),
    partitionPlan: (baseId) => manager.partitionPlan(baseId),
    status: (baseId) => manager.status(baseId),
    onContextChanged: (context) => manager.activateContext(context),
    logger,
  });

  const initialRuntime = contextStore.cached?.baseId
    ? await manager.getRuntime(contextStore.cached.baseId)
    : null;
  logger.info("Scheduler and plugin API started", {
    cron: config.schedule.cron,
    timezone: config.schedule.timezone,
    apiPort: config.server.port ?? null,
    pluginUrl: config.server.port
      ? `http://${config.server.host}:${config.server.port}/plugin/`
      : null,
    contextRegistered: contextStore.cached !== null,
  });

  if (
    initialRuntime &&
    initialRuntime.config.schedule.enabled !== false &&
    initialRuntime.config.schedule.runOnStart &&
    initialRuntime.controller.config.feishu.appId &&
    initialRuntime.config.feishu.appSecret &&
    initialRuntime.config.database.query &&
    Object.keys(initialRuntime.config.mapping).length > 0
  ) {
    await manager.runScheduled(initialRuntime, "startup");
  }

  await new Promise((resolve) => {
    let stopping = false;
    const stop = async (signal) => {
      if (stopping) {
        return;
      }
      stopping = true;
      logger.info("Stopping scheduler", { signal });
      if (server) {
        await new Promise((resolveClose) => server.close(resolveClose));
      }
      await manager.close();
      resolve();
    };
    process.once("SIGINT", () => void stop("SIGINT"));
    process.once("SIGTERM", () => void stop("SIGTERM"));
  });
}
