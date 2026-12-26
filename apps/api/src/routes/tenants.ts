import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
type FarmParams = TenantParams & { farmId: string };
type PlotParams = TenantParams & { farmId: string; plotId: string };
type FarmBody = {
  name: string; timezone?: string; province?: string; regency?: string;
  district?: string; village?: string; address?: string; latitude?: number;
  longitude?: number; areaValue?: number; areaUnit?: "m2" | "ha" | "acre"; notes?: string;
};
type FarmPatch = Partial<FarmBody>;
type PlotBody = {
  name: string; areaValue?: number; areaUnit?: "m2" | "ha" | "acre";
  soilType?: string; cultivationSystem?: string; irrigationType?: string; notes?: string;
};
type PlotPatch = Partial<PlotBody> & { boundary?: { type: "MultiPolygon"; coordinates: number[][][][] }; expectedBoundaryRevision?: number; clientMutationId?: string };

const uuidSchema = { type: "string", format: "uuid" };
const tenantParamsSchema = {
  type: "object", required: ["tenantId"],
  properties: { tenantId: uuidSchema }, additionalProperties: false
};
const farmParamsSchema = {
  type: "object", required: ["tenantId", "farmId"],
  properties: { tenantId: uuidSchema, farmId: uuidSchema }, additionalProperties: false
};
const plotParamsSchema = {
  type: "object", required: ["tenantId", "farmId", "plotId"],
  properties: { tenantId: uuidSchema, farmId: uuidSchema, plotId: uuidSchema }, additionalProperties: false
};
const areaFields = {
  areaValue: { type: "number", exclusiveMinimum: 0 },
  areaUnit: { type: "string", enum: ["m2", "ha", "acre"] }
};
const farmProperties = {
  name: { type: "string", minLength: 1, maxLength: 160 },
  timezone: { type: "string", minLength: 1, maxLength: 80 },
  province: { type: "string", maxLength: 120 },
  regency: { type: "string", maxLength: 120 },
  district: { type: "string", maxLength: 120 },
  village: { type: "string", maxLength: 120 },
  address: { type: "string", maxLength: 500 },
  latitude: { type: "number", minimum: -90, maximum: 90 },
  longitude: { type: "number", minimum: -180, maximum: 180 },
  ...areaFields,
  notes: { type: "string", maxLength: 4000 }
};
const plotProperties = {
  name: { type: "string", minLength: 1, maxLength: 160 },
  ...areaFields,
  soilType: { type: "string", maxLength: 120 },
  cultivationSystem: { type: "string", maxLength: 120 },
  irrigationType: { type: "string", maxLength: 120 },
  notes: { type: "string", maxLength: 4000 },
  expectedBoundaryRevision: { type: "integer", minimum: 0 },
  clientMutationId: { type: "string", format: "uuid" },
  boundary: {
    type: "object", required: ["type", "coordinates"], additionalProperties: false,
    properties: {
      type: { const: "MultiPolygon" },
      coordinates: { type: "array", minItems: 1, maxItems: 1000, items: {
        type: "array", minItems: 1, maxItems: 1000, items: {
          type: "array", minItems: 4, maxItems: 10000, items: {
            type: "array", minItems: 2, maxItems: 2, items: { type: "number" }
          }
        }
      } }
    }
  }
};
const farmCreateSchema = {
  body: { type: "object", required: ["name"], properties: farmProperties, additionalProperties: false }
};
const farmPatchSchema = {
  body: { type: "object", minProperties: 1, properties: farmProperties, additionalProperties: false }
};
const plotCreateSchema = {
  body: { type: "object", required: ["name"], properties: plotProperties, additionalProperties: false }
};
const plotPatchSchema = {
  body: { type: "object", minProperties: 1, properties: plotProperties, additionalProperties: false }
};

function audit(client: import("pg").PoolClient, actor: { userId: string; tenantId: string }, action: string, resourceType: string, resourceId: string, requestId: string) {
  return client.query(
    `INSERT INTO audit_logs (tenant_id, actor_user_id, action, resource_type, resource_id, request_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [actor.tenantId, actor.userId, action, resourceType, resourceId, requestId]
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function plotBoundaryEtag(plotId: string, revision: number | string): string {
  return `"plot-${plotId}-boundary-${revision}"`;
}

function missing(resource: string): TenantResult {
  return { statusCode: 404, body: { error: { code: "RESOURCE_NOT_FOUND", message: `${resource} tidak ditemukan.` } } };
}

export async function registerTenantRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: TenantParams }>("/api/v1/tenants/:tenantId/farms", {
    schema: { params: tenantParamsSchema }
  }, (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "farm:read",
    async (client) => {
      const result = await client.query(
        `SELECT id, name, timezone, province, regency, district, village, address,
                latitude, longitude, area_value AS "areaValue", area_unit AS "areaUnit",
                notes, created_at AS "createdAt", updated_at AS "updatedAt"
         FROM farms ORDER BY name ASC, id ASC LIMIT 100`
      );
      return { body: { data: result.rows } };
    }));

  app.post<{ Params: TenantParams; Body: FarmBody }>("/api/v1/tenants/:tenantId/farms", {
    schema: { params: tenantParamsSchema, ...farmCreateSchema }
  }, (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "farm:write",
    async (client, actor) => {
      const b = request.body;
      const result = await client.query(
        `INSERT INTO farms
         (tenant_id, name, timezone, province, regency, district, village, address,
          latitude, longitude, area_value, area_unit, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING id, name, timezone, province, regency, district, village, address,
                   latitude, longitude, area_value AS "areaValue", area_unit AS "areaUnit",
                   notes, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [actor.tenantId, b.name.trim(), b.timezone ?? "Asia/Jakarta", b.province ?? null,
          b.regency ?? null, b.district ?? null, b.village ?? null, b.address ?? null,
          b.latitude ?? null, b.longitude ?? null, b.areaValue ?? null, b.areaUnit ?? null,
          b.notes ?? null, actor.userId]
      );
      const farm = result.rows[0];
      await audit(client, actor, "farm.created", "farm", farm.id, request.id);
      return { statusCode: 201, body: { data: farm } };
    }));

  app.patch<{ Params: FarmParams; Body: FarmPatch }>("/api/v1/tenants/:tenantId/farms/:farmId", {
    schema: { params: farmParamsSchema, ...farmPatchSchema }
  }, (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "farm:write",
    async (client, actor) => {
      const b = request.body;
      const result = await client.query(
        `UPDATE farms SET
           name = COALESCE($3, name), timezone = COALESCE($4, timezone),
           province = COALESCE($5, province), regency = COALESCE($6, regency),
           district = COALESCE($7, district), village = COALESCE($8, village),
           address = COALESCE($9, address), latitude = COALESCE($10, latitude),
           longitude = COALESCE($11, longitude), area_value = COALESCE($12, area_value),
           area_unit = COALESCE($13, area_unit), notes = COALESCE($14, notes),
           updated_at = now()
         WHERE id = $1 AND tenant_id = $2
         RETURNING id, name, timezone, province, regency, district, village, address,
                   latitude, longitude, area_value AS "areaValue", area_unit AS "areaUnit",
                   notes, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [request.params.farmId, actor.tenantId, b.name?.trim() ?? null, b.timezone ?? null,
          b.province ?? null, b.regency ?? null, b.district ?? null, b.village ?? null,
          b.address ?? null, b.latitude ?? null, b.longitude ?? null, b.areaValue ?? null,
          b.areaUnit ?? null, b.notes ?? null]
      );
      if (!result.rows[0]) return missing("Farm");
      await audit(client, actor, "farm.updated", "farm", request.params.farmId, request.id);
      return { body: { data: result.rows[0] } };
    }));

  app.get<{ Params: FarmParams }>("/api/v1/tenants/:tenantId/farms/:farmId/plots", {
    schema: { params: farmParamsSchema }
  }, (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "plot:read",
    async (client, actor) => {
      const farm = await client.query("SELECT id FROM farms WHERE id = $1 AND tenant_id = $2", [request.params.farmId, actor.tenantId]);
      if (!farm.rows[0]) return missing("Farm");
      const result = await client.query(
        `SELECT id, farm_id AS "farmId", name, area_value AS "areaValue",
                area_unit AS "areaUnit", soil_type AS "soilType",
                cultivation_system AS "cultivationSystem", irrigation_type AS "irrigationType",
                CASE WHEN boundary IS NULL THEN NULL ELSE public.ST_AsGeoJSON(boundary)::jsonb END AS boundary,
                boundary_revision AS "boundaryRevision", status, notes, created_at AS "createdAt", updated_at AS "updatedAt"
         FROM plots WHERE farm_id = $1 ORDER BY name ASC, id ASC LIMIT 200`,
        [request.params.farmId]
      );
      return { body: { data: result.rows } };
    }));

  app.post<{ Params: FarmParams; Body: PlotBody }>("/api/v1/tenants/:tenantId/farms/:farmId/plots", {
    schema: { params: farmParamsSchema, ...plotCreateSchema }
  }, (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "plot:write",
    async (client, actor) => {
      const farm = await client.query("SELECT id FROM farms WHERE id = $1 AND tenant_id = $2", [request.params.farmId, actor.tenantId]);
      if (!farm.rows[0]) return missing("Farm");
      const b = request.body;
      const result = await client.query(
        `INSERT INTO plots
         (tenant_id, farm_id, name, area_value, area_unit, soil_type, cultivation_system, irrigation_type, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, farm_id AS "farmId", name, area_value AS "areaValue",
                   area_unit AS "areaUnit", soil_type AS "soilType",
                   cultivation_system AS "cultivationSystem", irrigation_type AS "irrigationType",
                   status, notes, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [actor.tenantId, request.params.farmId, b.name.trim(), b.areaValue ?? null,
          b.areaUnit ?? null, b.soilType ?? null, b.cultivationSystem ?? null,
          b.irrigationType ?? null, b.notes ?? null]
      );
      const plot = result.rows[0];
      await audit(client, actor, "plot.created", "plot", plot.id, request.id);
      return { statusCode: 201, body: { data: plot } };
    }));

  app.patch<{ Params: PlotParams; Body: PlotPatch }>("/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId", {
    schema: { params: plotParamsSchema, ...plotPatchSchema }
  }, (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "plot:write",
    async (client, actor) => {
      const b = request.body;
      if (b.boundary) {
        const lockedPlot = await client.query(
          "SELECT id FROM plots WHERE id=$1 AND farm_id=$2 AND tenant_id=$3 FOR UPDATE",
          [request.params.plotId, request.params.farmId, actor.tenantId]
        );
        if (!lockedPlot.rows[0]) return missing("Plot");
      }
      if (b.boundary && (b.expectedBoundaryRevision === undefined || !b.clientMutationId)) {
        return { statusCode: 400, body: { error: { code: "BOUNDARY_REVISION_REQUIRED", message: "expectedBoundaryRevision dan clientMutationId wajib disertakan saat mengubah batas petak." } } };
      }
      // Idempotency must cover every field this PATCH can mutate, not only geometry.
      // Normalize omitted metadata to null because the SQL update treats omission and
      // null identically through COALESCE; normalize names exactly as the write does.
      const boundaryMutationPayload = b.boundary ? {
        expectedBoundaryRevision: b.expectedBoundaryRevision,
        boundary: b.boundary,
        name: b.name?.trim() ?? null,
        areaValue: b.areaValue ?? null,
        areaUnit: b.areaUnit ?? null,
        soilType: b.soilType ?? null,
        cultivationSystem: b.cultivationSystem ?? null,
        irrigationType: b.irrigationType ?? null,
        notes: b.notes ?? null
      } : null;
      const requestHash = boundaryMutationPayload
        ? createHash("sha256").update(stableJson(boundaryMutationPayload)).digest("hex")
        : null;
      // Older receipts hashed only revision + geometry. Accept that legacy hash
      // only for geometry-only retries; never let it mask changed plot metadata.
      const hasPlotMetadataMutation = b.name !== undefined || b.areaValue !== undefined ||
        b.areaUnit !== undefined || b.soilType !== undefined ||
        b.cultivationSystem !== undefined || b.irrigationType !== undefined ||
        b.notes !== undefined;
      const legacyRequestHash = b.boundary && !hasPlotMetadataMutation
        ? createHash("sha256").update(JSON.stringify({
            expectedBoundaryRevision: b.expectedBoundaryRevision,
            boundary: b.boundary
          })).digest("hex")
        : null;
      if (b.boundary && b.clientMutationId) {
        const prior = await client.query(
          `SELECT request_hash AS "requestHash", response_payload AS response
           FROM plot_boundary_mutation_receipts
           WHERE tenant_id=$1 AND plot_id=$2 AND client_mutation_id=$3`,
          [actor.tenantId, request.params.plotId, b.clientMutationId]
        );
        if (prior.rows[0]) {
          if (prior.rows[0].requestHash !== requestHash && prior.rows[0].requestHash !== legacyRequestHash) {
            return { statusCode: 409, body: { error: { code: "IDEMPOTENCY_KEY_REUSED", message: "clientMutationId telah digunakan untuk payload yang berbeda." } } };
          }
          const replay = prior.rows[0].response;
          reply.header("ETag", plotBoundaryEtag(request.params.plotId, replay.boundaryRevision));
          return { statusCode: 200, body: { data: replay, replayed: true } };
        }
      }
      if (b.boundary) {
        const geometryCheck = await client.query(
          `SELECT public.ST_GeometryType(g.geom)='ST_MultiPolygon' AND public.ST_NDims(g.geom)=2 AS type_valid,
                  public.ST_IsValid(g.geom) AS valid, public.ST_IsEmpty(g.geom) AS empty,
                  public.ST_NPoints(g.geom) AS points,
                  public.ST_XMin(public.Box3D(g.geom)) >= -180 AND public.ST_XMax(public.Box3D(g.geom)) <= 180
                    AND public.ST_YMin(public.Box3D(g.geom)) >= -90 AND public.ST_YMax(public.Box3D(g.geom)) <= 90 AS in_range
           FROM (SELECT public.ST_SetSRID(public.ST_GeomFromGeoJSON($1),4326) AS geom) g`,
          [JSON.stringify(b.boundary)]
        );
        const check = geometryCheck.rows[0];
        if (!check?.type_valid || !check.valid || check.empty || check.points < 4 || check.points > 10000 || !check.in_range) {
          return { statusCode: 400, body: { error: { code: "INVALID_PLOT_BOUNDARY", message: "Batas petak harus berupa MultiPolygon WGS84 yang valid, tidak kosong, dan memiliki maksimal 10.000 titik." } } };
        }
      }
      const result = await client.query(
        `UPDATE plots SET name = COALESCE($4, name),
           area_value = COALESCE($5, area_value), area_unit = COALESCE($6, area_unit),
           soil_type = COALESCE($7, soil_type), cultivation_system = COALESCE($8, cultivation_system),
           irrigation_type = COALESCE($9, irrigation_type), notes = COALESCE($10, notes),
           boundary = CASE WHEN $11::jsonb IS NULL THEN boundary
             ELSE public.ST_Multi(public.ST_SetSRID(public.ST_GeomFromGeoJSON($11::text),4326)) END,
           boundary_revision = CASE WHEN $11::jsonb IS NULL THEN boundary_revision ELSE boundary_revision + 1 END,
           updated_at = now()
         WHERE id = $1 AND farm_id = $2 AND tenant_id = $3
           AND ($11::jsonb IS NULL OR boundary_revision = $12)
         RETURNING id, farm_id AS "farmId", name, area_value AS "areaValue",
                   area_unit AS "areaUnit", soil_type AS "soilType",
                   cultivation_system AS "cultivationSystem", irrigation_type AS "irrigationType",
                   CASE WHEN boundary IS NULL THEN NULL ELSE public.ST_AsGeoJSON(boundary)::jsonb END AS boundary,
                   boundary_revision AS "boundaryRevision", status, notes, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [request.params.plotId, request.params.farmId, actor.tenantId, b.name?.trim() ?? null,
          b.areaValue ?? null, b.areaUnit ?? null, b.soilType ?? null,
          b.cultivationSystem ?? null, b.irrigationType ?? null, b.notes ?? null,
          b.boundary ? JSON.stringify(b.boundary) : null, b.expectedBoundaryRevision ?? null]
      );
      if (!result.rows[0]) {
        const current = await client.query(
          `SELECT boundary_revision AS "boundaryRevision",
            CASE WHEN boundary IS NULL THEN NULL ELSE public.ST_AsGeoJSON(boundary)::jsonb END AS boundary
           FROM plots WHERE id=$1 AND farm_id=$2 AND tenant_id=$3`,
          [request.params.plotId, request.params.farmId, actor.tenantId]
        );
        if (!current.rows[0]) return missing("Plot");
        return { statusCode: 409, body: { error: { code: "PLOT_BOUNDARY_VERSION_CONFLICT", message: "Batas petak telah berubah. Tinjau geometri terbaru sebelum mengirim perubahan.", currentBoundaryRevision: current.rows[0].boundaryRevision, currentBoundary: current.rows[0].boundary } } };
      }
      if (b.boundary && b.clientMutationId && requestHash) {
        await client.query(
          `INSERT INTO plot_boundary_mutation_receipts
            (tenant_id,plot_id,client_mutation_id,request_hash,resulting_revision,response_payload,created_by_membership_id)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
          [actor.tenantId, request.params.plotId, b.clientMutationId, requestHash,
            result.rows[0].boundaryRevision, JSON.stringify(result.rows[0]), actor.membershipId]
        );
      }
      await audit(client, actor, b.boundary ? "plot.boundary_updated" : "plot.updated", "plot", request.params.plotId, request.id);
      if (b.boundary) reply.header("ETag", plotBoundaryEtag(request.params.plotId, result.rows[0].boundaryRevision));
      return { body: { data: result.rows[0] } };
    }));

  app.post<{ Params: PlotParams }>("/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId/archive", {
    schema: { params: plotParamsSchema }
  }, (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "plot:archive",
    async (client, actor) => {
      const result = await client.query(
        `UPDATE plots SET status = 'archived', updated_at = now()
         WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 AND status <> 'archived'
         RETURNING id`,
        [request.params.plotId, request.params.farmId, actor.tenantId]
      );
      if (!result.rows[0]) return missing("Plot aktif");
      await audit(client, actor, "plot.archived", "plot", request.params.plotId, request.id);
      return { body: { data: { id: request.params.plotId, status: "archived" } } };
    }));
}
