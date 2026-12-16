import "./style.css";

let base = null;

async function loadBaseSdk() {
  if (base) {
    return base;
  }
  reportDiagnostic("sdk-import-start");
  try {
    const sdk = await import("@lark-base-open/js-sdk");
    base = sdk.bitable?.base ?? sdk.base;
    if (!base) {
      throw new Error("Base SDK did not export a base module");
    }
    reportDiagnostic("sdk-import-success");
    return base;
  } catch (error) {
    reportDiagnostic(
      "sdk-import-error",
      error instanceof Error ? error.message : String(error),
    );
    throw new Error(`飞书 Base SDK 初始化失败：${error.message ?? error}`);
  }
}

const FIELD_TYPES = {
  1: "文本",
  2: "数字",
  3: "单选",
  4: "多选",
  5: "日期",
  7: "复选框",
  11: "人员",
  13: "电话",
  15: "超链接",
  17: "附件",
  18: "单向关联",
  19: "查找引用",
  20: "公式",
  21: "双向关联",
  22: "位置",
  23: "群组",
  1001: "创建时间",
  1002: "修改时间",
  1003: "创建人",
  1004: "修改人",
  1005: "自动编号",
  99002: "进度",
  99003: "货币",
  99004: "评分",
  99005: "邮箱",
};

const elements = {
  connectionBadge: document.querySelector("#connection-badge"),
  baseName: document.querySelector("#base-name"),
  tableName: document.querySelector("#table-name"),
  keyField: document.querySelector("#key-field"),
  fieldCount: document.querySelector("#field-count"),
  configBadge: document.querySelector("#config-badge"),
  syncBadge: document.querySelector("#sync-badge"),
  result: document.querySelector("#result"),
  mappingList: document.querySelector("#mapping-list"),
  settingsForm: document.querySelector("#settings-form"),
  toast: document.querySelector("#toast"),
};

let appConfig = null;
let pollTimer = null;
let pluginAccessKey = "";
let activeTable = null;
let activeTableFields = [];
let activeBaseId = null;
let manualSyncActive = false;
const DEFAULT_API_TIMEOUT_MS = 90_000;
const LONG_API_TIMEOUT_MS = 10 * 60_000;
const SYNC_POLL_INTERVAL_MS = 1_500;
const SYNC_MAX_WAIT_MS = 15 * 60_000;

function readSessionValue(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionValue(key, value) {
  try {
    sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

const incomingUrl = new URL(window.location.href);
pluginAccessKey =
  window.__FEISHU_DB_SYNC_ACCESS_KEY__ ??
  incomingUrl.searchParams.get("key") ??
  readSessionValue("feishuDbSyncAccessKey") ??
  "";
if (pluginAccessKey) {
  const persisted = writeSessionValue(
    "feishuDbSyncAccessKey",
    pluginAccessKey,
  );
  if (persisted) {
    try {
      incomingUrl.searchParams.delete("key");
      history.replaceState(null, "", incomingUrl);
    } catch {
      // Sandboxed Feishu iframes may not expose History API access.
    }
  }
}

function reportDiagnostic(event, detail = "") {
  const payload = {
    event,
    detail: String(detail),
    topLevel: window.parent === window,
    href: window.location.href,
    referer: document.referrer,
    userAgent: navigator.userAgent,
  };
  const fallback = () => {
    const query = new URLSearchParams({
      event: payload.event,
      detail: payload.detail,
      topLevel: String(payload.topLevel),
      href: payload.href,
      referer: payload.referer,
    });
    const image = new Image();
    image.src = `/api/diagnostic?${query.toString()}`;
  };
  fetch("/api/diagnostic", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
    .then((response) => {
      if (!response.ok) {
        fallback();
      }
    })
    .catch(fallback);
}

const seenParentMessages = new Set();

function summarizeSdkMessage(message) {
  if (!message || typeof message !== "object") {
    return String(message).slice(0, 300);
  }
  const summary = {
    type: message.type,
    id: message.id,
  };
  if (message.payload?.key) {
    summary.apiKey = message.payload.key;
  }
  if (message.payload?.prefixId) {
    summary.prefixId = message.payload.prefixId;
  }
  if (message.payload?.res !== undefined) {
    try {
      summary.result = JSON.stringify(message.payload.res).slice(0, 1200);
    } catch {
      summary.result = String(message.payload.res).slice(0, 300);
    }
  }
  return JSON.stringify(summary).slice(0, 1500);
}

function instrumentSdkMessages() {
  try {
    if (window.__feishuDbSyncMessageInstrumented) {
      return;
    }
    const parentWindow = window.parent;
    const originalPostMessage = parentWindow.postMessage;
    parentWindow.postMessage = function instrumentedPostMessage(
      message,
      targetOrigin,
      transfer,
    ) {
      const type =
        message && typeof message === "object"
          ? String(message.type ?? "unknown")
          : "unknown";
      if (["handshake", "invoke", "callback"].includes(type)) {
        reportDiagnostic("sdk-message-out", summarizeSdkMessage(message));
      }
      return originalPostMessage.call(this, message, targetOrigin, transfer);
    };
    window.__feishuDbSyncMessageInstrumented = true;
    reportDiagnostic("sdk-message-instrumented");
  } catch (error) {
    reportDiagnostic("sdk-message-instrument-error", error.message);
  }
}

window.addEventListener("message", (event) => {
  let type = "unknown";
  try {
    type = String(event.data?.type ?? "unknown");
  } catch {
    // Ignore messages that cannot be inspected.
  }
  if (seenParentMessages.size < 10 && !seenParentMessages.has(type)) {
    seenParentMessages.add(type);
    reportDiagnostic("parent-message", type);
  }
  if (["handshake", "invoke", "callback"].includes(type)) {
    reportDiagnostic("sdk-message-in", summarizeSdkMessage(event.data));
  }
});

window.addEventListener("error", (event) => {
  reportDiagnostic("window-error", event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  reportDiagnostic("unhandled-rejection", event.reason?.message ?? event.reason);
});

function setBadge(element, text, tone) {
  element.textContent = text;
  element.className = `badge badge-${tone}`;
}

function showToast(message, tone = "info") {
  elements.toast.textContent = message;
  elements.toast.className = `toast toast-${tone} toast-visible`;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    elements.toast.classList.remove("toast-visible");
  }, 3500);
}

async function api(path, options = {}) {
  if (!pluginAccessKey) {
    throw new Error(
      "插件地址缺少访问密钥。请重新使用后端输出的完整插件 URL 打开扩展。",
    );
  }
  const timeout = options.timeout ?? DEFAULT_API_TIMEOUT_MS;
  const { timeout: _ignoredTimeout, ...fetchOptions } = options;
  let response;
  try {
    response = await fetch(path, {
      ...fetchOptions,
      headers: {
        "content-type": "application/json",
        "x-plugin-key": pluginAccessKey,
        ...(activeBaseId ? { "x-base-id": activeBaseId } : {}),
        ...(options.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      throw new Error(
        `请求超过 ${Math.round(timeout / 1000)} 秒仍未完成。任务可能仍在后台继续，请刷新运行状态。`,
      );
    }
    throw error;
  }
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { message: text };
  }
  if (!response.ok) {
    throw new Error(body.message ?? `请求失败：HTTP ${response.status}`);
  }
  return body;
}

function withTimeout(operation, milliseconds, message) {
  let timer;
  return Promise.race([
    operation,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function identifyCurrentTable() {
  setBadge(elements.connectionBadge, "正在识别", "neutral");
  if (window.parent === window) {
    throw new Error(
      "当前页面不是飞书 iframe 宿主。请在多维表格中通过“扩展脚本 → 新增脚本”打开此地址，不要直接在浏览器地址栏打开。",
    );
  }
  await loadBaseSdk();
  elements.baseName.textContent = "正在连接飞书…";
  elements.tableName.textContent = "正在读取数据表…";
  activeTable = await withTimeout(
    base.getActiveTable(),
    10_000,
    "飞书未响应 getActiveTable，请确认已从多维表格扩展脚本打开插件。",
  );
  const tableMeta = await activeTable.getMeta();
  let tableContext = [];
  if (typeof activeTable.getContext === "function") {
    tableContext = activeTable.getContext() ?? [];
  }
  let tableId = tableContext[0] ?? tableMeta.id;
  let baseId = tableContext[1] ?? null;

  if (!baseId || !tableId) {
    const selection = await withTimeout(
      base.getSelection(),
      10_000,
      "getActiveTable 已返回，但 Base/Table 标识不完整。",
    );
    baseId = baseId ?? selection.baseId;
    tableId = tableId ?? selection.tableId;
  }
  if (!baseId || !tableId) {
    throw new Error("无法获取当前 Base/Table 上下文，请从多维表格中重新打开插件。");
  }

  reportDiagnostic(
    "base-context-resolved",
    `source=${tableContext.length ? "table.getContext" : "getSelection"}`,
  );

  const [tableName, fieldMetas] = await withTimeout(
    Promise.all([
      activeTable.getName(),
      activeTable.getFieldMetaList(),
    ]),
    10_000,
    "飞书 Base 上下文响应超时。请在多维表格内重新打开插件或刷新扩展脚本。",
  );
  activeTableFields = fieldMetas;
  const context = {
    baseId,
    tableId,
    baseName: "当前多维表格",
    tableName,
    fields: fieldMetas.map((field) => ({
      id: field.id,
      name: field.name,
      type: field.type,
    })),
  };

  activeBaseId = baseId;
  await api("/api/context", {
    method: "POST",
    body: JSON.stringify(context),
  });
  await Promise.all([loadConfig(), loadSettings()]);
  elements.baseName.textContent = "当前多维表格";
  elements.tableName.textContent = tableName || "未命名数据表";
  elements.fieldCount.textContent = String(fieldMetas.length);
  setBadge(elements.connectionBadge, "已连接", "success");
  showToast("已自动识别并注册当前数据表", "success");
  await refreshStatus();
}

async function loadConfig() {
  const data = await api("/api/config");
  appConfig = data;
  elements.keyField.textContent = data.keyField;
  elements.mappingList.replaceChildren();
  for (const [field, rule] of Object.entries(data.mapping ?? {})) {
    const row = document.createElement("div");
    row.className = "mapping-row";
    const target = document.createElement("strong");
    target.textContent = field;
    const arrow = document.createElement("span");
    arrow.className = "mapping-arrow";
    arrow.textContent = "←";
    const source = document.createElement("code");
    source.textContent = `${rule.source} · ${rule.type ?? "text"}`;
    row.append(target, arrow, source);
    elements.mappingList.append(row);
  }
}

async function loadSettings() {
  const data = await api("/api/settings");
  const settings = data.settings;
  if (!settings) {
    return;
  }
  document.querySelector("#feishu-app-id").value = settings.feishu.appId ?? "";
  const appSecret = document.querySelector("#feishu-app-secret");
  appSecret.value = "";
  appSecret.placeholder = settings.feishu.appSecretSet
    ? "已加密保存，留空表示不修改"
    : "输入飞书应用 App Secret";

  document.querySelector("#db-host").value =
    settings.database.connection.host ?? "127.0.0.1";
  document.querySelector("#db-port").value =
    settings.database.connection.port ?? 5432;
  document.querySelector("#db-name").value =
    settings.database.connection.database ?? "postgres";
  document.querySelector("#db-user").value =
    settings.database.connection.user ?? "postgres";
  const dbPassword = document.querySelector("#db-password");
  dbPassword.value = "";
  dbPassword.placeholder = settings.database.connection.passwordSet
    ? "已加密保存，留空表示不修改"
    : "输入 PostgreSQL 密码";
  document.querySelector("#key-field").value = settings.feishu.keyField ?? "同步键";
  document.querySelector("#db-query").value = settings.database.query ?? "";
  document.querySelector("#mapping-json").value = JSON.stringify(
    Object.keys(settings.mapping ?? {}).length > 0
      ? settings.mapping
      : { [settings.feishu.keyField ?? "同步键"]: { source: "id", type: "text" } },
    null,
    2,
  );
  document.querySelector("#schedule-cron").value =
    settings.schedule.cron ?? "*/10 * * * *";
  document.querySelector("#schedule-timezone").value =
    settings.schedule.timezone ?? "Asia/Shanghai";
  document.querySelector("#run-on-start").value =
    settings.schedule.runOnStart === false ? "false" : "true";
  document.querySelector("#schedule-enabled").value =
    settings.schedule.enabled === false ? "false" : "true";
  document.querySelector("#partition-enabled").value =
    settings.partition?.enabled === true ? "true" : "false";
  document.querySelector("#partition-date-field").value =
    settings.partition?.dateField ?? "biz_date";
  document.querySelector("#partition-table-prefix").value =
    settings.partition?.tablePrefix ?? "明细_";
  document.querySelector("#partition-auto-create").value =
    settings.partition?.autoCreate === true ? "true" : "false";
  document.querySelector("#sync-mode").value =
    settings.sync.mode === "mirror" ? "mirror" : "upsert";

  setBadge(
    elements.configBadge,
    data.configured ? "已配置" : "待填写",
    data.configured ? "success" : "warning",
  );
}

function collectSettings() {
  let mapping;
  try {
    mapping = JSON.parse(document.querySelector("#mapping-json").value);
  } catch (error) {
    throw new Error(`字段映射不是有效 JSON：${error.message}`);
  }
  const mode = document.querySelector("#sync-mode").value;
  const sync = appConfig?.sync ?? {};
  return {
    feishu: {
      appId: document.querySelector("#feishu-app-id").value.trim(),
      appSecret: document.querySelector("#feishu-app-secret").value,
      keyField: document.querySelector("#key-field").value.trim(),
    },
    database: {
      type: "postgres",
      connection: {
        host: document.querySelector("#db-host").value.trim(),
        port: Number(document.querySelector("#db-port").value),
        database: document.querySelector("#db-name").value.trim(),
        user: document.querySelector("#db-user").value.trim(),
        password: document.querySelector("#db-password").value,
      },
      query: document.querySelector("#db-query").value.trim(),
      params: appConfig?.database?.params ?? {},
    },
    mapping,
    sync: {
      ...sync,
      mode,
      deleteMissing: mode === "mirror",
      compareBeforeUpdate: sync.compareBeforeUpdate !== false,
      batchSize: sync.batchSize ?? 200,
    },
    schedule: {
      cron: document.querySelector("#schedule-cron").value.trim(),
      timezone: document.querySelector("#schedule-timezone").value.trim(),
      enabled: document.querySelector("#schedule-enabled").value === "true",
      runOnStart: document.querySelector("#run-on-start").value === "true",
    },
    partition: {
      enabled: document.querySelector("#partition-enabled").value === "true",
      dateField: document
        .querySelector("#partition-date-field")
        .value.trim(),
      tablePrefix: document
        .querySelector("#partition-table-prefix")
        .value.trim(),
      autoCreate:
        document.querySelector("#partition-auto-create").value === "true",
    },
  };
}

async function saveSettings({ test = false } = {}) {
  const saveButton = document.querySelector("#save-settings");
  const testButton = document.querySelector("#test-settings");
  saveButton.disabled = true;
  testButton.disabled = true;
  setBadge(elements.configBadge, "保存中", "warning");
  try {
    const payload = collectSettings();
    await api("/api/settings", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await Promise.all([loadSettings(), loadConfig()]);
    if (test) {
      const result = await api("/api/validate", {
        method: "POST",
        body: "{}",
        timeout: LONG_API_TIMEOUT_MS,
      });
      elements.result.innerHTML = `
        <div class="result-heading">配置测试通过</div>
        <p>数据库返回 ${result.result.databaseRows} 行；${
          result.result.contextRegistered
            ? `飞书字段 ${result.result.bitableFields} 个。`
            : "尚未注册飞书表格上下文。"
        }</p>
      `;
      showToast("数据库连接和配置验证通过", "success");
    } else {
      showToast("配置已加密保存", "success");
    }
  } catch (error) {
    setBadge(
      elements.configBadge,
      "配置有误",
      "danger",
    );
    elements.result.innerHTML = `<p class="result-error">${escapeHtml(error.message)}</p>`;
    showToast(error.message, "error");
  } finally {
    saveButton.disabled = false;
    testButton.disabled = false;
  }
}

function renderRunResult(result) {
  if (!result) {
    elements.result.innerHTML =
      '<p class="muted">还没有同步记录。建议先点击“试运行”。</p>';
    return;
  }
  if (result.dryRun !== undefined && result.sourceRows !== undefined) {
    const values = [
      ["数据库行数", result.sourceRows],
      ["新增", result.create],
      ["更新", result.update],
      ["不变", result.unchanged],
      ["删除", result.delete],
    ];
    elements.result.innerHTML = `
      <div class="result-heading">${result.dryRun ? "试运行结果" : "同步完成"}</div>
      <div class="metrics">
        ${values
          .map(
            ([label, value]) =>
              `<div><span>${label}</span><strong>${value}</strong></div>`,
          )
          .join("")}
      </div>
      <p class="muted">耗时 ${result.elapsedMs ?? 0} ms</p>
    `;
    return;
  }
  elements.result.innerHTML = `<pre>${escapeHtml(JSON.stringify(result, null, 2))}</pre>`;
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

async function refreshStatus() {
  if (manualSyncActive) {
    return;
  }
  try {
    const status = await api("/api/status");
    if (status.configured) {
      setBadge(elements.configBadge, "已配置", "success");
    }
    if (status.running) {
      setBadge(elements.syncBadge, "同步中", "warning");
      elements.result.innerHTML =
        '<p class="muted">同步正在后台运行。飞书写入较慢时通常需要 1–3 分钟，请保持插件打开。</p>';
      return;
    } else if (status.lastError) {
      setBadge(elements.syncBadge, "最近失败", "danger");
    } else if (status.lastResult) {
      setBadge(elements.syncBadge, "运行正常", "success");
    } else {
      setBadge(elements.syncBadge, "空闲", "neutral");
    }

    if (status.lastError) {
      elements.result.innerHTML = `
        <div class="result-heading result-error">最近一次失败</div>
        <p>${escapeHtml(status.lastError.message ?? "未知错误")}</p>
        <p class="muted">${escapeHtml(status.lastError.time ?? "")}</p>
      `;
    } else if (status.lastResult) {
      renderRunResult(status.lastResult);
    }
  } catch (error) {
    setBadge(elements.syncBadge, "后端离线", "danger");
    elements.result.innerHTML = `<p class="result-error">${escapeHtml(error.message)}</p>`;
  }
}

async function runSync(dryRun) {
  const buttons = document.querySelectorAll("button");
  buttons.forEach((button) => {
    button.disabled = true;
  });
  setBadge(elements.syncBadge, dryRun ? "试运行中" : "同步中", "warning");
  manualSyncActive = true;
  elements.result.innerHTML =
    '<p class="muted">任务已开始，正在读取数据库和飞书记录…</p>';
  try {
    if (!dryRun && appConfig?.partition?.enabled) {
      const prepared = await prepareMonthlyTables({ silent: true });
      if (prepared.created.length > 0) {
        showToast(`已创建 ${prepared.created.length} 张月份表`, "success");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    const data = await api("/api/sync", {
      method: "POST",
      body: JSON.stringify({ dryRun, background: true }),
      timeout: 60_000,
    });
    const result = data.accepted
      ? await waitForSyncCompletion(data.startedAt)
      : data.result;
    renderRunResult(result);
    setBadge(elements.syncBadge, "运行正常", "success");
    showToast(dryRun ? "试运行完成" : "同步完成", "success");
  } catch (error) {
    setBadge(elements.syncBadge, "同步失败", "danger");
    elements.result.innerHTML = `<p class="result-error">${escapeHtml(error.message)}</p>`;
    showToast(error.message, "error");
  } finally {
    manualSyncActive = false;
    buttons.forEach((button) => {
      button.disabled = false;
    });
  }
}

async function waitForSyncCompletion(startedAt) {
  const deadline = Date.now() + SYNC_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) =>
      setTimeout(resolve, SYNC_POLL_INTERVAL_MS),
    );
    const current = await api("/api/status", { timeout: 45_000 });
    if (current.running) {
      elements.result.innerHTML =
        '<p class="muted">同步正在后台运行。飞书写入较慢时通常需要 1–3 分钟，请保持插件打开。</p>';
      continue;
    }
    if (current.lastStartedAt && current.lastStartedAt !== startedAt) {
      continue;
    }
    if (current.lastError) {
      throw new Error(current.lastError.message ?? "同步失败");
    }
    if (current.lastResult) {
      return current.lastResult;
    }
  }
  throw new Error(
    "同步等待超过 15 分钟。任务可能仍在后台运行，请刷新运行状态或查看服务日志。",
  );
}

async function prepareMonthlyTables({ silent = false } = {}) {
  if (!activeTable || activeTableFields.length === 0) {
    throw new Error("请先完成飞书 Base 上下文连接。");
  }
  if (appConfig?.partition?.enabled !== true) {
    throw new Error("请先启用按月分表并保存配置。");
  }

  const plan = await api("/api/partitions", { timeout: LONG_API_TIMEOUT_MS });
  const existingTables = await base.getTableMetaList();
  const existingNames = new Set(existingTables.map((table) => table.name));
  const fieldsByName = new Map(
    activeTableFields.map((field) => [field.name, field]),
  );
  const fieldNames = [
    appConfig.keyField,
    ...Object.keys(appConfig.mapping).filter(
      (name) => name !== appConfig.keyField,
    ),
  ];
  const fieldConfigs = fieldNames.map((name) => {
    const field = fieldsByName.get(name);
    if (!field) {
      throw new Error(`模板表缺少映射字段：${name}`);
    }
    return {
      name,
      type: field.type,
      ...(field.property ? { property: structuredClone(field.property) } : {}),
    };
  });

  const missing = plan.months.filter(
    (month) => !existingNames.has(month.tableName),
  );
  if (missing.length === 0) {
    if (!silent) {
      showToast("所有月份表均已存在", "success");
    }
    return { created: [], missing: [] };
  }

  if (!silent) {
    setBadge(elements.syncBadge, "创建月份表", "warning");
  }
  const created = [];
  for (const month of missing) {
    await base.addTable({
      name: month.tableName,
      fields: fieldConfigs,
    });
    created.push(month.tableName);
    if (!silent) {
      elements.result.innerHTML = `<p class="muted">已创建 ${created.length}/${missing.length}：${escapeHtml(month.tableName)}</p>`;
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }

  if (!silent) {
    setBadge(elements.syncBadge, "准备完成", "success");
    elements.result.innerHTML = `
      <div class="result-heading">月份表准备完成</div>
      <p>新建了 ${created.length} 张表。</p>
      <div class="field-chips">${created
        .map((name) => `<span>${escapeHtml(name)}</span>`)
        .join("")}</div>
    `;
    showToast(`已创建 ${created.length} 张月份表`, "success");
  }
  return { created, missing };
}

async function validateFields() {
  try {
    const data = await api("/api/fields");
    const mapped = new Set(Object.keys(appConfig?.mapping ?? {}));
    const rows = data.fields.filter((field) => mapped.has(field.field_name));
    elements.result.innerHTML = `
      <div class="result-heading">字段检查通过</div>
      <p>已找到全部 ${rows.length} 个映射字段：</p>
      <div class="field-chips">
        ${rows
          .map(
            (field) =>
              `<span>${escapeHtml(field.field_name)} <small>${escapeHtml(field.type?.toString() ?? "")}</small></span>`,
          )
          .join("")}
      </div>
    `;
    showToast("字段名称和类型可访问", "success");
  } catch (error) {
    elements.result.innerHTML = `<p class="result-error">${escapeHtml(error.message)}</p>`;
    showToast(error.message, "error");
  }
}

function bindEvents() {
  elements.settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveSettings();
  });
  document.querySelector("#test-settings").addEventListener("click", () => {
    void saveSettings({ test: true });
  });
  document.querySelector("#prepare-partitions").addEventListener("click", async () => {
    try {
      await loadConfig();
      await prepareMonthlyTables();
      await identifyCurrentTable();
    } catch (error) {
      elements.result.innerHTML = `<p class="result-error">${escapeHtml(error.message)}</p>`;
      showToast(error.message, "error");
    }
  });
  document.querySelector("#refresh-context").addEventListener("click", async () => {
    try {
      await identifyCurrentTable();
      showToast("已重新识别当前表格", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  });
  document.querySelector("#validate-fields").addEventListener("click", () => {
    void validateFields();
  });
  document.querySelector("#dry-run").addEventListener("click", () => {
    void runSync(true);
  });
  document.querySelector("#sync-now").addEventListener("click", () => {
    void runSync(false);
  });
  document.querySelector("#refresh-status").addEventListener("click", () => {
    void refreshStatus();
  });
  document.querySelector("#edit-mapping").addEventListener("click", () => {
    const editor = document.querySelector("#mapping-json");
    editor.scrollIntoView({ behavior: "smooth", block: "center" });
    editor.focus();
  });
}

async function start() {
  bindEvents();
  instrumentSdkMessages();
  reportDiagnostic("plugin-boot");
  const initial = await Promise.allSettled([loadConfig(), loadSettings()]);
  if (initial.every((result) => result.status === "rejected")) {
    const error = initial[0].reason;
    setBadge(elements.connectionBadge, "连接失败", "danger");
    elements.result.innerHTML = `<p class="result-error">${escapeHtml(error.message)}</p>`;
    showToast(error.message, "error");
    return;
  }

  pollTimer = setInterval(() => void refreshStatus(), 5000);
  void refreshStatus();
  void identifyCurrentTable().catch((error) => {
    reportDiagnostic("base-context-timeout", error.message);
    setBadge(elements.connectionBadge, "未连接飞书", "danger");
    elements.baseName.textContent = "未连接";
    elements.tableName.textContent = "未连接";
    elements.fieldCount.textContent = "—";
    elements.result.innerHTML = `<p class="result-error">${escapeHtml(error.message)}</p>`;
    showToast(error.message, "error");
  });
}

window.addEventListener("beforeunload", () => {
  if (pollTimer) {
    clearInterval(pollTimer);
  }
});

void start();
