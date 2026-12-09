import { Pool } from "pg";

export function createPool(connectionString: string): Pool {
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    application_name: "tsrfarm-api",
    ssl: process.env.DATABASE_SSL === "true"
      ? { rejectUnauthorized: true }
      : undefined
  });
}
