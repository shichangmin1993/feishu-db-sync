import { withRetry } from "./retry.js";

const RECORD_PAGE_SIZE = 500;
const RETRYABLE_NOT_READY_CODE = 1254607;

export class FeishuApiError extends Error {
  constructor(message, { status, code, requestId, body } = {}) {
    super(message);
    this.name = "FeishuApiError";
    this.status = status;
    this.code = code ?? body?.code;
    this.requestId = requestId;
    this.body = body;
  }
}

function responseIsRetryable(error, retryMode) {
  if (!(error instanceof FeishuApiError)) {
    return retryMode === "safe";
  }
  if (retryMode === "rate-limit") {
    return (
      error.status === 429 ||
      error.code === 99991400 ||
      error.code === 1254291 ||
      error.code === RETRYABLE_NOT_READY_CODE
    );
  }
  return (
    error.status === 429 ||
    error.status >= 500 ||
    [99991400, 1254291, RETRYABLE_NOT_READY_CODE].includes(error.code)
  );
}

export class FeishuBitableClient {
  constructor(config, logger) {
    this.config = config;
    this.logger = logger;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
  }

  async fetchJson(url, options, retryOptions = {}) {
    const retryMode = retryOptions.retryMode ?? "safe";
    return withRetry(
      async () => {
        const response = await fetch(url, {
          ...options,
          signal: AbortSignal.timeout(30_000),
        });
        const requestId =
          response.headers.get("x-request-id") ??
          response.headers.get("x-tt-logid");
        const text = await response.text();
        let body;
        try {
          body = text ? JSON.parse(text) : {};
        } catch {
          body = { raw: text };
        }
        if (!response.ok) {
          throw new FeishuApiError(
            `Feishu HTTP ${response.status}: ${text.slice(0, 300)}`,
            {
              status: response.status,
              code: body.code,
              requestId,
              body,
            },
          );
        }
        if (body.code !== undefined && body.code !== 0) {
          throw new FeishuApiError(
            `Feishu API ${body.code}: ${body.msg ?? "unknown error"}`,
            {
              status: response.status,
              code: body.code,
              requestId,
              body,
            },
          );
        }
        return body;
      },
      {
        ...retryOptions,
        getAttempts: (error) =>
          error instanceof FeishuApiError &&
          error.code === RETRYABLE_NOT_READY_CODE
            ? 12
            : undefined,
        shouldRetry: (error) => responseIsRetryable(error, retryMode),
        onRetry: ({ attempt, delay, error }) =>
          this.logger?.warn("Retrying Feishu API request", {
            attempt,
            delayMs: delay,
            status: error.status,
            code: error.code,
          }),
      },
    );
  }

  async getAccessToken(forceRefresh = false) {
    if (
      !forceRefresh &&
      this.token &&
      Date.now() < this.tokenExpiresAt - 60_000
    ) {
      return this.token;
    }

    const body = await this.fetchJson(
      `${this.baseUrl}/auth/v3/tenant_access_token/internal`,
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          app_id: this.config.appId,
          app_secret: this.config.appSecret,
        }),
      },
    );
    if (!body.tenant_access_token) {
      throw new FeishuApiError("Feishu did not return a tenant access token", {
        body,
      });
    }
    this.token = body.tenant_access_token;
    this.tokenExpiresAt =
      Date.now() + Number(body.expire ?? 7200) * 1000;
    return this.token;
  }

  async request(method, pathname, { query, body, retryMode } = {}) {
    let token = await this.getAccessToken();
    const url = new URL(`${this.baseUrl}${pathname}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
    const options = {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json; charset=utf-8",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    };
    try {
      return await this.fetchJson(url, options, { retryMode });
    } catch (error) {
      const tokenRefreshCodes = new Set([
        99991661,
        99991663,
        99991668,
        99991671,
      ]);
      if (
        error instanceof FeishuApiError &&
        (error.status === 401 || tokenRefreshCodes.has(error.code))
      ) {
        token = await this.getAccessToken(true);
        options.headers.authorization = `Bearer ${token}`;
        return this.fetchJson(url, options, { retryMode });
      }
      throw error;
    }
  }

  tablePath(suffix = "", tableId = this.config.tableId) {
    const { appToken } = this.config;
    return `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}${suffix}`;
  }

  async listTables() {
    const tables = [];
    let pageToken;
    do {
      const response = await this.request(
        "GET",
        `/bitable/v1/apps/${encodeURIComponent(this.config.appToken)}/tables`,
        { query: { page_size: 100, page_token: pageToken } },
      );
      tables.push(...(response.data?.items ?? []));
      pageToken = response.data?.has_more
        ? response.data?.page_token
        : undefined;
    } while (pageToken);
    return tables.map((table) => ({
      ...table,
      tableId: table.table_id ?? table.id,
    }));
  }

  async createTable(name, fields) {
    try {
      const response = await this.request(
        "POST",
        `/bitable/v1/apps/${encodeURIComponent(this.config.appToken)}/tables`,
        {
          body: {
            table: {
              name,
              default_view_name: "表格",
              fields,
            },
          },
        },
      );
      const tableId = response.data?.table_id ?? response.data?.table?.table_id;
      if (!tableId) {
        throw new FeishuApiError(
          "Feishu created a table but did not return a table_id",
          { body: response },
        );
      }
      return {
        name,
        tableId,
        ...response.data,
      };
    } catch (error) {
      if (error instanceof FeishuApiError && error.code === 91403) {
        throw new FeishuApiError(
          "Feishu forbids creating monthly tables. Grant the app editable Base access and table-management scopes.",
          {
            status: error.status,
            code: error.code,
            requestId: error.requestId,
            body: error.body,
          },
        );
      }
      throw error;
    }
  }

  async listFields(tableId = this.config.tableId) {
    const fields = [];
    let pageToken;
    do {
      const response = await this.request("GET", this.tablePath("/fields", tableId), {
        query: { page_size: 100, page_token: pageToken },
      });
      fields.push(...(response.data?.items ?? []));
      pageToken = response.data?.has_more
        ? response.data?.page_token
        : undefined;
    } while (pageToken);
    return fields;
  }

  async listAllRecords(tableId = this.config.tableId) {
    const records = [];
    let pageToken;
    do {
      const response = await this.request("GET", this.tablePath("/records", tableId), {
        query: { page_size: RECORD_PAGE_SIZE, page_token: pageToken },
      });
      records.push(...(response.data?.items ?? []));
      pageToken = response.data?.has_more
        ? response.data?.page_token
        : undefined;
    } while (pageToken);
    return records;
  }

  async batchCreate(records, tableId = this.config.tableId) {
    if (records.length === 0) {
      return [];
    }
    let response;
    try {
      response = await this.request(
        "POST",
        this.tablePath("/records/batch_create", tableId),
        // A lost create response is ambiguous. Re-running the next sync is safer
        // than retrying in-flight and accidentally inserting duplicates.
        {
          body: {
            records: records.map((fields) => ({ fields })),
          },
          retryMode: "rate-limit",
        },
      );
    } catch (error) {
      if (error instanceof FeishuApiError && error.code === 91403) {
        throw new FeishuApiError(
          "Feishu forbids creating records. Add the app as an editable Base collaborator and enable Bitable record write scopes in the published app version.",
          {
            status: error.status,
            code: error.code,
            requestId: error.requestId,
            body: error.body,
          },
        );
      }
      throw error;
    }
    return response.data?.records ?? [];
  }

  async batchUpdate(records, tableId = this.config.tableId) {
    if (records.length === 0) {
      return [];
    }
    let response;
    try {
      response = await this.request(
        "POST",
        this.tablePath("/records/batch_update", tableId),
        { body: { records } },
      );
    } catch (error) {
      if (error instanceof FeishuApiError && error.code === 91403) {
        throw new FeishuApiError(
          "Feishu forbids updating records. Add the app as an editable Base collaborator and enable Bitable record write scopes in the published app version.",
          {
            status: error.status,
            code: error.code,
            requestId: error.requestId,
            body: error.body,
          },
        );
      }
      throw error;
    }
    return response.data?.records ?? [];
  }

  async batchDelete(recordIds, tableId = this.config.tableId) {
    if (recordIds.length === 0) {
      return [];
    }
    let response;
    try {
      response = await this.request(
        "POST",
        this.tablePath("/records/batch_delete", tableId),
        { body: { records: recordIds } },
      );
    } catch (error) {
      if (error instanceof FeishuApiError && error.code === 91403) {
        throw new FeishuApiError(
          "Feishu forbids deleting records. Add the app as an editable Base collaborator and enable Bitable record write scopes in the published app version.",
          {
            status: error.status,
            code: error.code,
            requestId: error.requestId,
            body: error.body,
          },
        );
      }
      throw error;
    }
    return response.data?.records ?? [];
  }
}
