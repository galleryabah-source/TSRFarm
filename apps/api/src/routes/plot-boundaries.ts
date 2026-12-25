import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type PlotParams = { tenantId: string; plotId: string };
type BoundaryGeometry = { type: "MultiPolygon"; coordinates: number[][][][] };
type BoundaryBody = {
  clientMutationId: string;
  expectedBoundaryRevision: number;
  boundary: BoundaryGeometry;
};

const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object", required: ["tenantId", "plotId"],
  properties: { tenantId: uuid, plotId: uuid }, additionalProperties: false
};
const bodySchema = { body: {
  type: "object", required: ["clientMutationId", "expectedBoundaryRevision", "boundary"],
  properties: {
    clientMutationId: uuid,
    expectedBoundaryRevision: { type: "integer", minimum: 0, maximum: 9007199254740991 },
    boundary: {
      type: "object", required: ["type", "coordinates"], additionalProperties: false,
      properties: {
        type: { type: "string", enum: ["MultiPolygon"] },
        coordinates: { type: "array", minItems: 1, maxItems: 1000 }
      }
    }
  }, additionalProperties: false
} };

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function boundaryRequestHash(body: BoundaryBody): string {
  return createHash("sha256").update(stableJson({
    expectedBoundaryRevision: body.expectedBoundaryRevision,
    boundary: body.boundary
  })).digest("hex");
}

export function boundaryEtag(plotId: string, revision: number | string): string {
  return `"plot-${plotId}-boundary-${revision}"`;
}

const missing = (): TenantResult => ({
  statusCode: 404,
  body: { error: { code: "RESOURCE_NOT_FOUND", message: "Lahan tidak ditemukan." } }
});

export async function registerPlotBoundaryRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: PlotParams }>(
    "/api/v1/tenants/:tenantId/plots/:plotId/boundary",
    { schema: { params: paramsSchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "plot:read", async (client, actor) => {
      const result = await client.query(
        `SELECT id, boundary_revision::text AS "boundaryRevision",
          CASE WHEN boundary IS NULL THEN NULL ELSE ST_AsGeoJSON(boundary, 7, 0)::jsonb END AS boundary
         FROM plots WHERE tenant_id=$1 AND id=$2`,
        [actor.tenantId, req.params.plotId]
      );
      const plot = result.rows[0];
      if (!plot) return missing();
      const etag = boundaryEtag(plot.id, plot.boundaryRevision);
      reply.header("ETag", etag);
      return { body: { data: { plotId: plot.id, boundaryRevision: plot.boundaryRevision, boundary: plot.boundary } } };
    })
  );

  app.put<{ Params: PlotParams; Body: BoundaryBody }>(
    "/api/v1/tenants/:tenantId/plots/:plotId/boundary",
    { schema: { params: paramsSchema, ...bodySchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "plot:write", async (client, actor) => {
      const body = req.body;
      const requestHash = boundaryRequestHash(body);

      const plotResult = await client.query(
        `SELECT id, boundary_revision::text AS "boundaryRevision"
         FROM plots WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
        [actor.tenantId, req.params.plotId]
      );
      const plot = plotResult.rows[0];
      if (!plot) return missing();

      const prior = await client.query(
        `SELECT request_hash, response_payload
         FROM plot_boundary_mutation_receipts
         WHERE tenant_id=$1 AND plot_id=$2 AND client_mutation_id=$3`,
        [actor.tenantId, plot.id, body.clientMutationId]
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== requestHash) {
          return { statusCode: 409, body: { error: {
            code: "IDEMPOTENCY_KEY_REUSED",
            message: "clientMutationId sudah digunakan untuk perubahan batas lahan yang berbeda."
          } } };
        }
        const replay = prior.rows[0].response_payload;
        reply.header("ETag", boundaryEtag(plot.id, replay.boundaryRevision));
        return { body: { data: { ...replay, replayed: true } } };
      }

      const currentRevision = BigInt(plot.boundaryRevision);
      if (BigInt(body.expectedBoundaryRevision) !== currentRevision) {
        const current = await client.query(
          `SELECT boundary_revision::text AS "boundaryRevision",
            CASE WHEN boundary IS NULL THEN NULL ELSE ST_AsGeoJSON(boundary, 7, 0)::jsonb END AS boundary
           FROM plots WHERE tenant_id=$1 AND id=$2`,
          [actor.tenantId, plot.id]
        );
        const latest = current.rows[0];
        return {
          statusCode: 409,
          body: { error: {
            code: "PLOT_BOUNDARY_VERSION_CONFLICT",
            message: "Batas lahan telah berubah. Tinjau geometri lokal dan server sebelum mengirim ulang.",
            currentBoundaryRevision: latest.boundaryRevision,
            currentBoundary: latest.boundary
          } }
        };
      }

      let validation: { valid: boolean; reason: string | null };
      try {
        const checked = await client.query(
          `WITH candidate AS (
             SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom
           )
           SELECT
             ST_GeometryType(geom)='ST_MultiPolygon'
             AND ST_NDims(geom)=2
             AND NOT ST_IsEmpty(geom)
             AND ST_IsValid(geom)
             AND ST_NPoints(geom) BETWEEN 4 AND 10000
             AND ST_XMin(Box3D(geom)) >= -180 AND ST_XMax(Box3D(geom)) <= 180
             AND ST_YMin(Box3D(geom)) >= -90 AND ST_YMax(Box3D(geom)) <= 90 AS valid,
             CASE WHEN NOT ST_IsValid(geom) THEN ST_IsValidReason(geom) ELSE NULL END AS reason
           FROM candidate`,
          [JSON.stringify(body.boundary)]
        );
        validation = checked.rows[0];
      } catch {
        return { statusCode: 400, body: { error: {
          code: "INVALID_PLOT_BOUNDARY",
          message: "Geometri harus berupa GeoJSON MultiPolygon WGS84 yang valid."
        } } };
      }
      if (!validation?.valid) {
        return { statusCode: 400, body: { error: {
          code: "INVALID_PLOT_BOUNDARY",
          message: validation?.reason
            ? `Geometri tidak valid: ${validation.reason}`
            : "Geometri harus berupa MultiPolygon 2D, valid, tidak kosong, berada pada rentang koordinat WGS84, dan maksimal 10.000 titik."
        } } };
      }

      const updated = await client.query(
        `UPDATE plots
         SET boundary=ST_SetSRID(ST_GeomFromGeoJSON($3),4326),
             boundary_revision=boundary_revision+1,
             updated_at=now()
         WHERE tenant_id=$1 AND id=$2
         RETURNING id, boundary_revision::text AS "boundaryRevision",
           ST_AsGeoJSON(boundary, 7, 0)::jsonb AS boundary`,
        [actor.tenantId, plot.id, JSON.stringify(body.boundary)]
      );
      const saved = updated.rows[0];
      const responsePayload = {
        plotId: saved.id,
        boundaryRevision: saved.boundaryRevision,
        boundary: saved.boundary
      };
      await client.query(
        `INSERT INTO plot_boundary_mutation_receipts
          (tenant_id, plot_id, client_mutation_id, request_hash, resulting_revision, response_payload, created_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [actor.tenantId, plot.id, body.clientMutationId, requestHash,
          saved.boundaryRevision, JSON.stringify(responsePayload), actor.membershipId]
      );
      await client.query(
        `INSERT INTO audit_logs
          (tenant_id, actor_user_id, action, resource_type, resource_id, request_id)
         VALUES ($1,$2,'plot.boundary_updated','plot',$3,$4)`,
        [actor.tenantId, actor.userId, plot.id, req.id]
      );
      reply.header("ETag", boundaryEtag(plot.id, saved.boundaryRevision));
      return { statusCode: 200, body: { data: { ...responsePayload, replayed: false } } };
    })
  );
}
