import { Pool } from "pg";

export function createPool(connectionString: string): Pool {
  const useTls = process.env.DATABASE_SSL === "true";
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    application_name: "tsrfarm-api",
    options: "-c search_path=tsrfarm,pg_catalog",
    ...(useTls ? { ssl: { rejectUnauthorized: true } } : {})
  });
}
