import mysql from "mysql2/promise";
import pg from "pg";

const NAMED_PARAM_PATTERN = /(?<!:):([A-Za-z_][A-Za-z0-9_]*)/g;

function compileNamedQuery(query, params, dialect) {
  if (!params || Array.isArray(params) || typeof params !== "object") {
    throw new TypeError("database.params must be an object of named values");
  }

  const values = [];
  const positions = new Map();
  const compiled = query.replace(NAMED_PARAM_PATTERN, (match, name) => {
    if (!Object.hasOwn(params, name)) {
      throw new Error(`Query parameter :${name} is not configured`);
    }
    if (dialect === "mysql") {
      values.push(params[name]);
      return "?";
    }
    if (!positions.has(name)) {
      values.push(params[name]);
      positions.set(name, values.length);
    }
    return `$${positions.get(name)}`;
  });

  return { text: compiled, values };
}

export class Database {
  constructor(config) {
    this.config = config;
    this.client = null;
  }

  async updateConfig(config) {
    await this.close();
    this.config = config;
  }

  async connect() {
    if (this.client) {
      return;
    }

    const { type, connection, connectionString } = this.config;
    if (type === "mysql") {
      this.client = connectionString
        ? mysql.createPool(connectionString)
        : mysql.createPool({
            ...connection,
            port: connection?.port ? Number(connection.port) : 3306,
            dateStrings: false,
            timezone: connection?.timezone ?? "Z",
            supportBigNumbers: connection?.supportBigNumbers ?? true,
            bigNumberStrings: connection?.bigNumberStrings ?? true,
          });
      await this.client.query("SELECT 1");
      return;
    }

    if (type === "postgres") {
      const options = connectionString
        ? { connectionString }
        : {
            ...connection,
            port: connection?.port ? Number(connection.port) : 5432,
          };
      this.client = new pg.Pool(options);
      await this.client.query("SELECT 1");
      return;
    }

    throw new Error(`Unsupported database type: ${type}`);
  }

  async query(query, params = {}) {
    if (!this.client) {
      await this.connect();
    }
    const compiled = compileNamedQuery(query, params, this.config.type);
    const result = await this.client.query(compiled.text, compiled.values);
    return this.config.type === "mysql" ? result[0] : result.rows;
  }

  async close() {
    if (this.client) {
      await this.client.end();
      this.client = null;
    }
  }
}

export { compileNamedQuery };
