import "dotenv/config";
import { buildApp } from "./app.js";
import { createPool } from "./db.js";
import { loadEngineAdmissionGate } from "./plant-analysis/engine-admission-gate.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL wajib diatur.");
}

const port = Number(process.env.PORT ?? "8080");
const host = process.env.HOST ?? "0.0.0.0";
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT tidak valid.");
}

const pool = createPool(connectionString);
const engineAdmissionGate = await loadEngineAdmissionGate(pool);
const app = buildApp(pool, engineAdmissionGate);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await pool.end();
  process.exit(0);
};

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  await pool.end();
  process.exit(1);
}
