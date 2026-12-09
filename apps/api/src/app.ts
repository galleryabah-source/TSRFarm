import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { registerCropRoutes } from "./routes/crops.js";
import { registerIdentityRoutes } from "./routes/identity.js";
import { registerTenantRoutes } from "./routes/tenants.js";
import { registerCultivationRoutes } from "./routes/cultivation.js";
import { registerSyncRoutes } from "./routes/sync.js";
import { registerBootstrapRoutes } from "./routes/bootstrap.js";

export function buildApp(pool: Pool): FastifyInstance {
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
    bodyLimit: 1_048_576,
    requestTimeout: 10_000
  });

  app.get("/healthz", async () => ({
    status: "ok",
    service: "tsrfarm-api"
  }));

  app.get("/readyz", async (_request, reply) => {
    try {
      await pool.query("SELECT 1");
      return { status: "ready", dependencies: { postgres: "ok" } };
    } catch {
      return reply.code(503).send({
        status: "not_ready",
        dependencies: { postgres: "unavailable" }
      });
    }
  });

  app.register(async (instance) => registerCropRoutes(instance, pool));
  app.register(async (instance) => registerIdentityRoutes(instance, pool));
  app.register(async (instance) => registerTenantRoutes(instance, pool));
  app.register(async (instance) => registerCultivationRoutes(instance, pool));
  app.register(async (instance) => registerSyncRoutes(instance, pool));
  app.register(async (instance) => registerBootstrapRoutes(instance, pool));
  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "request failed");
    return reply.code(500).send({
      error: { code: "INTERNAL_ERROR", message: "Terjadi kesalahan pada layanan." }
    });
  });

  return app;
}
