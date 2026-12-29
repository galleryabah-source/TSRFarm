import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { registerCropRoutes } from "./routes/crops.js";
import { registerIdentityRoutes } from "./routes/identity.js";
import { registerTenantRoutes } from "./routes/tenants.js";
import { registerCultivationRoutes } from "./routes/cultivation.js";
import { registerOperationsRoutes } from "./routes/operations.js";
import { registerCareOutcomeRoutes } from "./routes/care-outcomes.js";
import { registerCareCalendarRoutes } from "./routes/care-calendar.js";
import { registerRecoveryTimelineRoutes } from "./routes/recovery-timeline.js";
import { registerRecoveryIntelligenceRoutes } from "./routes/recovery-intelligence.js";
import { registerAgriculturalDecisionEvidenceRoutes } from "./routes/decision-support-evidence.js";
import { registerFarmInputRoutes } from "./routes/farm-inputs.js";
import { registerProductionCostingPolicyRoutes } from "./routes/production-costing-policies.js";
import { registerCommandCenterRoutes } from "./routes/command-center.js";
import { registerCareTaskMediaRoutes } from "./routes/care-task-media.js";
import { registerCareTemplateRoutes } from "./routes/care-templates.js";
import { registerPlantHealthRoutes } from "./routes/plant-health.js";
import { registerPlantAnalysisEvidenceRoutes } from "./routes/plant-analysis-evidence-snapshot.js";
import { registerPlantAnalysisKnowledgeRoutes } from "./routes/plant-analysis-knowledge-matches.js";
import { registerPlantAnalysisDifferentialRoutes } from "./routes/plant-analysis-differential.js";
import { registerPlantAnalysisSnapshotRegistryRoutes } from "./routes/plant-analysis-snapshot-registry.js";
import { registerPlantAnalysisRunLedgerRoutes } from "./routes/plant-analysis-run-ledger.js";
import { registerPlantAnalysisReviewRoutes } from "./routes/plant-analysis-review-ledger.js";
import { registerPlantAnalysisAdvisoryRoutes } from "./routes/plant-analysis-advisory-ledger.js";
import { registerPlantAnalysisAdvisoryFollowupRoutes } from "./routes/plant-analysis-advisory-followups.js";
import { registerPlantAnalysisIntegrityMonitoringRoutes } from "./routes/plant-analysis-integrity-monitoring.js";
import { registerPlantAnalysisVerificationAuditRoutes } from "./routes/plant-analysis-verification-audits.js";
import { registerSoilHealthRoutes } from "./routes/soil-health.js";
import { registerSyncRoutes } from "./routes/sync.js";
import { registerDeviceRoutes } from "./routes/devices.js";
import { registerBootstrapRoutes } from "./routes/bootstrap.js";
import { ProcessLocalRateLimiter, rateLimitPolicy } from "./security-controls.js";
import type { EngineAdmissionGate } from "./plant-analysis/engine-admission-gate.js";

export function buildApp(pool: Pool, configuredAdmissionGate?: EngineAdmissionGate): FastifyInstance {
  const testAdmissionGate: EngineAdmissionGate = {
    status: () => ({ status: "verified", attestationId: "00000000-0000-4000-8000-000000000000", buildArtifactSha256: "0".repeat(64), signerKeyId: "test-only" }),
    checkForNewRun: async () => ({
      allowed: true,
      attestationId: "00000000-0000-4000-8000-000000000000",
      buildArtifactSha256: "0".repeat(64),
      sourceCommitSha: "0".repeat(40),
      sourceTreeSha: "0".repeat(40),
      dependencyLockSha256: "0".repeat(64),
      runtimeContractSha256: "0".repeat(64),
      attestationSha256: "0".repeat(64),
      signerKeyId: "test-only"
    })
  };
  const blockedAdmissionGate: EngineAdmissionGate = {
    status: () => ({ status: "blocked", reasonCode: "ADMISSION_CONFIGURATION_MISSING" }),
    checkForNewRun: async () => ({ allowed: false, reasonCode: "ENGINE_BUILD_NOT_ATTESTED" })
  };
  const admissionGate = configuredAdmissionGate ??
    (process.env.NODE_ENV === "test" ? testAdmissionGate : blockedAdmissionGate);
  const limiter = new ProcessLocalRateLimiter();
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test" ? {
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          'req.headers["set-cookie"]',
          "req.body.password",
          "req.body.access_token",
          "req.body.refresh_token",
          "req.body.client_secret",
          "req.body.enrollmentCode",
          "req.headers.x-device-credential"
        ],
        censor: "[REDACTED]"
      }
    } : false,
    bodyLimit: 1_048_576,
    requestTimeout: 10_000,
    requestIdHeader: false,
    genReqId: () => randomUUID()
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("X-Request-ID", request.id);
    return payload;
  });

  app.addHook("onRequest", async (request, reply) => {
    const route = request.routeOptions.url ?? request.url.split("?")[0] ?? "/";
    const policy = rateLimitPolicy(request.method, route);
    if (!policy) return;

    // Fastify trustProxy remains disabled. request.ip therefore uses the
    // direct socket peer and cannot be overridden by caller-supplied XFF.
    const decision = limiter.consume(`${policy.name}:${request.ip}`, policy);
    reply.header("X-RateLimit-Limit", String(decision.limit));
    reply.header("X-RateLimit-Remaining", String(decision.remaining));
    reply.header("X-RateLimit-Reset", String(Math.ceil(decision.resetAt / 1000)));

    if (!decision.allowed) {
      reply.header("Cache-Control", "no-store");
      reply.header("Pragma", "no-cache");
      reply.header("Retry-After", String(decision.retryAfterSeconds));
      request.log.info({
        eventCode: "RATE_LIMIT_REJECTED",
        rateLimitClass: policy.name,
        requestId: request.id,
        route,
        statusCode: 429
      }, "request rejected by rate limit");
      reply.code(429).send({
        error: { code: "RATE_LIMITED", message: "Terlalu banyak permintaan. Coba kembali setelah beberapa saat." }
      });
      return;
    }
  });

  app.get("/healthz", async () => ({
    status: "ok",
    service: "tsrfarm-api"
  }));

  app.get("/readyz", async (_request, reply) => {
    try {
      await pool.query("SELECT 1");
      return { status: "ready", dependencies: { postgres: "ok" },\n        capabilities: { plantAnalysisEngine: admissionGate.status().status } };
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
  app.register(async (instance) => registerOperationsRoutes(instance, pool));
  app.register(async (instance) => registerCareCalendarRoutes(instance, pool));
  app.register(async (instance) => registerCareOutcomeRoutes(instance, pool));
  app.register(async (instance) => registerRecoveryTimelineRoutes(instance, pool));
  app.register(async (instance) => registerRecoveryIntelligenceRoutes(instance, pool));
  app.register(async (instance) => registerAgriculturalDecisionEvidenceRoutes(instance, pool));
  app.register(async (instance) => registerFarmInputRoutes(instance, pool));
  app.register(async (instance) => registerProductionCostingPolicyRoutes(instance, pool));
  app.register(async (instance) => registerCommandCenterRoutes(instance, pool));
  app.register(async (instance) => registerCareTaskMediaRoutes(instance, pool));
  app.register(async (instance) => registerCareTemplateRoutes(instance, pool));
  app.register(async (instance) => registerPlantHealthRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisEvidenceRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisKnowledgeRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisDifferentialRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisSnapshotRegistryRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisRunLedgerRoutes(instance, pool, admissionGate));
  app.register(async (instance) => registerPlantAnalysisReviewRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisAdvisoryRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisAdvisoryFollowupRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisIntegrityMonitoringRoutes(instance, pool));
  app.register(async (instance) => registerPlantAnalysisVerificationAuditRoutes(instance, pool));
  app.register(async (instance) => registerSoilHealthRoutes(instance, pool));
  app.register(async (instance) => registerSyncRoutes(instance, pool));
  app.register(async (instance) => registerDeviceRoutes(instance, pool));
  app.register(async (instance) => registerBootstrapRoutes(instance, pool));
  app.setErrorHandler((error, request, reply) => {
    request.log.error({
      eventCode: "UNHANDLED_REQUEST_ERROR",
      requestId: request.id,
      route: request.routeOptions.url ?? "unmatched",
      method: request.method,
      errorName: error instanceof Error ? error.name : "UnknownError"
    }, "request failed");
    return reply
      .header("Cache-Control", "no-store")
      .header("Pragma", "no-cache")
      .code(500)
      .send({
        error: { code: "INTERNAL_ERROR", message: "Terjadi kesalahan pada layanan." }
      });
  });

  return app;
}
