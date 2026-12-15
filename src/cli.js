#!/usr/bin/env node

import { createLogger } from "./logger.js";
import { Database } from "./database.js";
import { TableContextStore } from "./context-store.js";
import { loadOrCreateAccessKey } from "./access-key.js";
import {
  createRuntimeDefaults,
  SettingsStore,
} from "./settings-store.js";
import { SyncController } from "./sync-controller.js";
import { runWatching } from "./watch.js";

const HELP = `
Feishu Bitable database sync

Usage:
  node src/cli.js <command>

Commands:
  validate   Check saved settings, database connectivity, and Bitable fields
  dry-run    Compare source and Bitable without writing changes
  sync       Synchronize once
  watch      Run immediately (optional) and on a cron schedule
`.trim();

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (rest.length > 0) {
    throw new Error(`Unknown argument: ${rest[0]}`);
  }
  return { command };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }

  if (!args.command || ["help", "-h", "--help"].includes(args.command)) {
    console.log(HELP);
    return;
  }
  if (!["validate", "dry-run", "sync", "watch"].includes(args.command)) {
    console.error(`Unknown command: ${args.command}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }

  const defaults = createRuntimeDefaults();
  const logger = createLogger(defaults.logging.level);
  const settingsStore = new SettingsStore(defaults.storage.directory, logger);
  const accessKey = await loadOrCreateAccessKey(defaults.storage.directory);
  const contextStore = new TableContextStore(defaults.storage.directory);
  await contextStore.load();
  const savedConfig = contextStore.cached?.baseId
    ? await settingsStore.loadScoped(contextStore.cached.baseId, {
        migrateLegacy: true,
      })
    : await settingsStore.load();
  const config = savedConfig ?? defaults;
  const database = new Database(config.database);
  const controller = new SyncController({
    config,
    database,
    contextStore,
    logger,
  });

  try {
    if (args.command === "validate") {
      if (!savedConfig) {
        throw new Error(
          "No plugin settings have been saved. Start the service and configure them in the Base plugin.",
        );
      }
      await database.connect();
      const rows = await database.query(
        config.database.query,
        config.database.params,
      );
      const context = await contextStore.load();
      let fieldCount = null;
      if (context) {
        const inspection = await controller.inspectFields();
        fieldCount = inspection.fields.length;
      }
      logger.info("Validation succeeded", {
        settings: "encrypted-plugin-settings",
        queryRows: rows.length,
        context: context
          ? {
              baseName: context.baseName,
              tableName: context.tableName,
            }
          : null,
        bitableFields: fieldCount,
      });
      return;
    }

    const execute = (options = {}) =>
      controller.execute({ dryRun: false, ...options });

    if (args.command === "dry-run") {
      if (!savedConfig) {
        throw new Error(
          "No plugin settings have been saved. Start the service and configure them in the Base plugin.",
        );
      }
      await controller.execute({ dryRun: true });
      return;
    }

    if (args.command === "sync") {
      if (!savedConfig) {
        throw new Error(
          "No plugin settings have been saved. Start the service and configure them in the Base plugin.",
        );
      }
      await execute();
      return;
    }

    await runWatching({
      config,
      database,
      controller,
      contextStore,
      settingsStore,
      accessKey,
      logger,
      execute,
    });
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        time: new Date().toISOString(),
        level: "fatal",
        message: error.message,
        name: error.name,
        details: error.details,
        stack: error.stack,
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
});
