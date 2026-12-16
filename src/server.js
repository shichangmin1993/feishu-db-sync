import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { redactSettings } from "./settings-store.js";
import { isAccessKeyValid } from "./access-key.js";

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function readJsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) {
      const error = new Error("Request body exceeds 1 MB");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Request body must be valid JSON");
    error.statusCode = 400;
    throw error;
  }
}

function applyCors(request, response) {
  const origin = request.headers.origin;
  if (!origin) {
    return true;
  }
  response.setHeader("access-control-allow-origin", origin);
  response.setHeader("vary", "origin");
  response.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
  response.setHeader(
    "access-control-allow-headers",
    "content-type,x-plugin-key,x-base-id",
  );
  response.setHeader("access-control-allow-private-network", "true");
  return true;
}

function applyPluginAssetCors(request, response) {
  const origin = request.headers.origin;
  response.setHeader("access-control-allow-origin", origin ?? "*");
  response.setHeader("cross-origin-resource-policy", "cross-origin");
  response.setHeader("access-control-allow-private-network", "true");
  response.setHeader("vary", "origin");
}

function hasApiAccess(request, url, accessKey) {
  const headerKey = request.headers["x-plugin-key"];
  const queryKey = url.searchParams.get("key");
  return isAccessKeyValid(
    accessKey,
    Array.isArray(headerKey) ? headerKey[0] : headerKey ?? queryKey,
  );
}

async function servePluginAsset(pathname, response, pluginDirectory, accessKey) {
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice("/plugin/".length)) || "index.html";
  } catch {
    sendJson(response, 400, { error: "invalid_path" });
    return;
  }

  const absolute = path.resolve(pluginDirectory, relative);
  const root = `${path.resolve(pluginDirectory)}${path.sep}`;
  if (absolute !== path.resolve(pluginDirectory) && !absolute.startsWith(root)) {
    sendJson(response, 403, { error: "forbidden" });
    return;
  }

  let filePath = absolute;
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) {
      filePath = path.join(filePath, "index.html");
    }
    let content = await readFile(filePath);
    const extension = path.extname(filePath).toLowerCase();
    if (extension === ".html" && accessKey) {
      content = Buffer.from(
        content
          .toString("utf8")
          .replaceAll("__PLUGIN_ACCESS_KEY__", accessKey),
        "utf8",
      );
    }
    response.writeHead(200, {
      "content-type": CONTENT_TYPES[extension] ?? "application/octet-stream",
      "cache-control":
        path.basename(filePath) === "index.html"
          ? "no-cache"
          : "public, max-age=3600",
    });
    response.end(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      sendJson(response, 404, {
        error: "plugin_not_built",
        hint: "Run npm run build inside the plugin directory.",
      });
      return;
    }
    throw error;
  }
}

export function startApiServer({
  host = "127.0.0.1",
  port,
  corsOrigins = [],
  status,
  contextStore,
  execute,
  inspectFields,
  partitionPlan,
  getConfig,
  saveSettings,
  validateSettings,
  onContextChanged,
  getActiveBaseId,
  pluginDirectory,
  accessKey,
  logger,
}) {
  if (!port) {
    return null;
  }

  async function resolveBaseId(
    request,
    explicitBaseId,
    { requireExplicit = false } = {},
  ) {
    const headerValue = request.headers["x-base-id"];
    const headerBaseId = Array.isArray(headerValue)
      ? headerValue[0]
      : headerValue;
    const explicit = explicitBaseId ?? headerBaseId;
    if (requireExplicit && !explicit) {
      const error = new Error("A Bitable Base ID is required");
      error.statusCode = 409;
      throw error;
    }
    const selected = explicit ?? (await getActiveBaseId?.()) ?? null;
    if (typeof selected !== "string" || selected.trim() === "") {
      const error = new Error("A Bitable Base ID is required");
      error.statusCode = 409;
      throw error;
    }
    return selected.trim();
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(
        request.url,
        `http://${request.headers.host ?? "localhost"}`,
      );
      const pathname = url.pathname;
      if (pathname.startsWith("/plugin/")) {
        applyPluginAssetCors(request, response);
      } else {
        applyCors(request, response);
      }
      if (request.method === "OPTIONS") {
        response.writeHead(204);
        response.end();
        return;
      }

      if (request.method === "GET" && pathname.startsWith("/plugin/")) {
        logger?.info("Plugin resource requested", {
          path: pathname,
          remoteAddress: request.socket.remoteAddress,
          origin: request.headers.origin ?? null,
          referer: request.headers.referer ?? null,
          userAgent: String(request.headers["user-agent"] ?? "").slice(0, 300),
        });
      }
      if (
        request.method === "GET" &&
        pathname.startsWith("/api/") &&
        pathname !== "/api/status"
      ) {
        logger?.info("API request", {
          method: request.method,
          path: pathname,
          origin: request.headers.origin ?? null,
          referer: request.headers.referer ?? null,
        });
      }
      if (request.method === "GET" && pathname === "/health") {
        sendJson(response, 200, {
          ok: true,
          time: new Date().toISOString(),
        });
        return;
      }
      if (
        pathname.startsWith("/api/") &&
        pathname !== "/api/diagnostic" &&
        !hasApiAccess(request, url, accessKey)
      ) {
        sendJson(response, 401, {
          error: "unauthorized",
          message: "A valid plugin access key is required",
        });
        return;
      }
      if (request.method === "GET" && pathname === "/api/status") {
        const baseId = await resolveBaseId(request);
        sendJson(response, 200, await status(baseId));
        return;
      }
      if (request.method === "GET" && pathname === "/status") {
        const baseId = await resolveBaseId(request);
        sendJson(response, 200, await status(baseId));
        return;
      }
      if (request.method === "GET" && pathname === "/api/context") {
        const baseId = await resolveBaseId(request);
        sendJson(response, 200, {
          context: (await contextStore.loadScoped(baseId, {
            migrateLegacy: true,
          })) ?? null,
        });
        return;
      }
      if (request.method === "POST" && pathname === "/api/diagnostic") {
        const body = await readJsonBody(request);
        logger?.info("Plugin runtime diagnostic", {
          event: String(body.event ?? "unknown").slice(0, 100),
          topLevel: body.topLevel === true,
          href: String(body.href ?? "").slice(0, 1000),
          referer: String(body.referer ?? "").slice(0, 1000),
          userAgent: String(body.userAgent ?? "").slice(0, 500),
          detail: String(body.detail ?? "").slice(0, 1000),
          origin: request.headers.origin ?? null,
        });
        sendJson(response, 200, { ok: true });
        return;
      }
      if (request.method === "GET" && pathname === "/api/diagnostic") {
        logger?.info("Plugin runtime diagnostic", {
          event: String(url.searchParams.get("event") ?? "unknown").slice(0, 100),
          topLevel: url.searchParams.get("topLevel") === "true",
          href: String(url.searchParams.get("href") ?? "").slice(0, 1000),
          referer: String(url.searchParams.get("referer") ?? "").slice(0, 1000),
          userAgent: String(request.headers["user-agent"] ?? "").slice(0, 500),
          detail: String(url.searchParams.get("detail") ?? "").slice(0, 1000),
          origin: request.headers.origin ?? null,
          transport: "image-get",
        });
        response.writeHead(204);
        response.end();
        return;
      }
      if (request.method === "POST" && pathname === "/api/context") {
        const body = await readJsonBody(request);
        const baseId = await resolveBaseId(request, body.baseId);
        if ((await status(baseId)).running) {
          const error = new Error("Cannot change Bitable while a sync is running");
          error.name = "SyncBusyError";
          error.statusCode = 409;
          throw error;
        }
        const context = await contextStore.save(body);
        await onContextChanged?.(context);
        logger?.info("Bitable context registered by plugin", {
          baseName: context.baseName,
          tableName: context.tableName,
          fieldCount: context.fields.length,
        });
        sendJson(response, 200, { ok: true, context });
        return;
      }
      if (request.method === "GET" && pathname === "/api/fields") {
        const baseId = await resolveBaseId(request, undefined, {
          requireExplicit: true,
        });
        sendJson(response, 200, await inspectFields(baseId));
        return;
      }
      if (request.method === "GET" && pathname === "/api/partitions") {
        const baseId = await resolveBaseId(request, undefined, {
          requireExplicit: true,
        });
        sendJson(response, 200, await partitionPlan(baseId));
        return;
      }
      if (request.method === "POST" && pathname === "/api/sync") {
        const body = await readJsonBody(request);
        const baseId = await resolveBaseId(request, undefined, {
          requireExplicit: true,
        });
        if (body.background === true) {
          if ((await status(baseId)).running) {
            const error = new Error("A sync is already running");
            error.name = "SyncBusyError";
            error.statusCode = 409;
            throw error;
          }
          const operation = execute(baseId, { dryRun: body.dryRun === true });
          const startedAt = (await status(baseId)).lastStartedAt;
          sendJson(response, 202, {
            ok: true,
            accepted: true,
            startedAt,
          });
          void operation.catch((error) => {
            logger?.error("Background sync failed", { error });
          });
          return;
        }
        const result = await execute(baseId, { dryRun: body.dryRun === true });
        sendJson(response, 200, { ok: true, result });
        return;
      }
      if (request.method === "GET" && pathname === "/api/config") {
        const baseId = await resolveBaseId(request);
        const config = await getConfig(baseId);
        sendJson(response, 200, {
          keyField: config.feishu.keyField,
          mapping: config.mapping,
          sync: config.sync,
          schedule: config.schedule,
          partition: config.partition,
        });
        return;
      }
      if (request.method === "GET" && pathname === "/api/settings") {
        const baseId = await resolveBaseId(request);
        const config = await getConfig(baseId);
        sendJson(response, 200, {
          configured: Boolean(config.feishu.appId && config.feishu.appSecret),
          settings: redactSettings(config),
        });
        return;
      }
      if (request.method === "POST" && pathname === "/api/settings") {
        const body = await readJsonBody(request);
        const baseId = await resolveBaseId(request, undefined, {
          requireExplicit: true,
        });
        const saved = await saveSettings(baseId, body);
        sendJson(response, 200, {
          ok: true,
          configured: Boolean(saved.feishu.appId && saved.feishu.appSecret),
          settings: redactSettings(saved),
        });
        return;
      }
      if (request.method === "POST" && pathname === "/api/validate") {
        const baseId = await resolveBaseId(request, undefined, {
          requireExplicit: true,
        });
        sendJson(response, 200, {
          ok: true,
          result: await validateSettings(baseId),
        });
        return;
      }
      if (request.method === "GET" && pathname === "/") {
        response.writeHead(302, { location: "/plugin/" });
        response.end();
        return;
      }
      if (request.method === "GET" && pathname.startsWith("/plugin/")) {
        await servePluginAsset(pathname, response, pluginDirectory, accessKey);
        return;
      }
      sendJson(response, 404, { error: "not_found" });
    } catch (error) {
      const statusCode = error.statusCode ?? 500;
      if (statusCode >= 500) {
        logger?.error("API request failed", {
          method: request.method,
          url: request.url,
          error,
        });
      }
      sendJson(response, statusCode, {
        error: error.name ?? "Error",
        message: error.message,
        details: error.details,
      });
    }
  });

  server.listen(port, host);
  return server;
}
