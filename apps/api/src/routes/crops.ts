import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

const CROP_GROUPS = new Set([
  "cereal", "pseudocereal", "legume", "vegetable", "fruit", "root_tuber",
  "oilseed", "plantation", "spice", "medicinal_aromatic", "ornamental",
  "forage", "forestry", "aquatic", "mushroom", "other"
]);

type CropQuery = {
  query?: string;
  group?: string;
  limit?: string;
  offset?: string;
};

type CropCodeParams = { code: string };

function parseInteger(value: string | undefined, fallback: number, min: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (!/^(0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

export async function registerCropRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Querystring: CropQuery }>("/api/v1/crops", async (request, reply) => {
    const rawQuery = request.query.query?.trim() ?? "";
    const group = request.query.group?.trim() ?? "";
    const limit = parseInteger(request.query.limit, 20, 1, 50);
    const offset = parseInteger(request.query.offset, 0, 0, 10_000);

    if (rawQuery.length > 120) {
      return reply.code(400).send({ error: { code: "INVALID_QUERY", message: "Parameter query maksimal 120 karakter." } });
    }
    if (group && !CROP_GROUPS.has(group)) {
      return reply.code(400).send({ error: { code: "INVALID_GROUP", message: "Kelompok tanaman tidak dikenal." } });
    }
    if (limit === null || offset === null) {
      return reply.code(400).send({ error: { code: "INVALID_PAGINATION", message: "Limit atau offset tidak valid." } });
    }

    const search = rawQuery || null;
    const pattern = search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : null;
    const result = await pool.query(
      `SELECT
         crop_id, code, name, accepted_scientific_name, family, genus, crop_group,
         life_cycle, growth_habit, common_names, edible_or_useful_parts, use_categories,
         profile_summary, cultivation_overview, offline_content, content_version,
         reviewed_at, sources,
         CASE WHEN $1::text IS NULL THEN 0
              ELSE ts_rank_cd(search_document, plainto_tsquery('simple', $1)) END AS rank,
         count(*) OVER()::int AS total
       FROM published_crop_encyclopedia
       WHERE ($1::text IS NULL
          OR search_document @@ plainto_tsquery('simple', $1)
          OR code ILIKE $2 ESCAPE E'\\\\'
          OR name ILIKE $2 ESCAPE E'\\\\'
          OR EXISTS (
            SELECT 1 FROM unnest(common_names) AS alias
            WHERE alias ILIKE $2 ESCAPE E'\\\\'
          ))
         AND ($3::text IS NULL OR crop_group = $3)
       ORDER BY
         CASE WHEN $1::text IS NULL THEN 0
              WHEN lower(code) = lower($1) OR lower(name) = lower($1) THEN 0
              ELSE 1 END,
         rank DESC, name ASC
       LIMIT $4 OFFSET $5`,
      [search, pattern, group || null, limit, offset]
    );

    const total = result.rows.length > 0 ? Number(result.rows[0].total) : 0;
    const data = result.rows.map(({ total: _total, rank: _rank, ...crop }) => crop);
    return {
      data,
      pagination: { limit, offset, total, hasMore: offset + data.length < total }
    };
  });

  app.get<{ Params: CropCodeParams }>("/api/v1/crops/:code", async (request, reply) => {
    const code = request.params.code.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(code)) {
      return reply.code(400).send({ error: { code: "INVALID_CROP_CODE", message: "Kode tanaman tidak valid." } });
    }

    const result = await pool.query(
      `SELECT
         crop_id, code, name, accepted_scientific_name, family, genus, crop_group,
         life_cycle, growth_habit, common_names, edible_or_useful_parts, use_categories,
         profile_summary, cultivation_overview, offline_content, content_version,
         reviewed_at, sources
       FROM published_crop_encyclopedia
       WHERE code = $1
       LIMIT 1`,
      [code]
    );

    if (result.rows.length === 0) {
      return reply.code(404).send({ error: { code: "CROP_NOT_FOUND", message: "Profil tanaman tidak ditemukan atau belum dipublikasikan." } });
    }
    return { data: result.rows[0] };
  });
}
