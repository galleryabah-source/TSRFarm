import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { evaluateCostingReadiness } from "../services/costing-readiness.js";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
type PolicyParams = TenantParams & { policyId: string };
type PolicyBody = {
  policyCode: string;
  version: number;
  name: string;
  currency: string;
  effectiveFrom: string;
  effectiveTo?: string;
};
type DecisionEvidenceBody = {
  evidenceKind: "owner_decision" | "accounting_review";
  decision: "approved" | "rejected";
  matrixRevision: string;
  evidenceReference: string;
  decisionNote: string;
  decidedAt: string;
};
type RuleBody = {
  costCategory: string;
  allocationMethod: "direct_source" | "cultivated_area" | "labor_time" |
    "machine_time" | "accepted_output_quantity" | "joint_output";
  denominatorSource?: "none" | "plot_area_snapshot" | "recorded_labor_entries" |
    "recorded_machine_usage" | "accepted_harvest_quantity";
  denominatorUnit?: string;
  ruleConfig?: Record<string, unknown>;
};

const uuid = { type: "string", format: "uuid" };
const tenantParams = {
  type: "object", required: ["tenantId"], additionalProperties: false,
  properties: { tenantId: uuid }
};
const policyParams = {
  type: "object", required: ["tenantId", "policyId"], additionalProperties: false,
  properties: { tenantId: uuid, policyId: uuid }
};
const policyBody = {
  type: "object", required: ["policyCode", "version", "name", "currency", "effectiveFrom"],
  additionalProperties: false,
  properties: {
    policyCode: { type: "string", minLength: 2, maxLength: 64 },
    version: { type: "integer", minimum: 1 },
    name: { type: "string", minLength: 3, maxLength: 180 },
    currency: { type: "string", pattern: "^[A-Z]{3}$" },
    effectiveFrom: { type: "string", format: "date" },
    effectiveTo: { type: "string", format: "date" }
  }
};
const decisionEvidenceBody = {
  type: "object",
  required: ["evidenceKind","decision","matrixRevision","evidenceReference","decisionNote","decidedAt"],
  additionalProperties: false,
  properties: {
    evidenceKind: { type: "string", enum: ["owner_decision","accounting_review"] },
    decision: { type: "string", enum: ["approved","rejected"] },
    matrixRevision: { type: "string", minLength: 1, maxLength: 80 },
    evidenceReference: { type: "string", minLength: 3, maxLength: 500 },
    decisionNote: { type: "string", minLength: 3, maxLength: 2000 },
    decidedAt: { type: "string", format: "date-time" }
  }
};
const ruleBody = {
  type: "object", required: ["costCategory", "allocationMethod"],
  additionalProperties: false,
  properties: {
    costCategory: { type: "string", minLength: 2, maxLength: 64 },
    allocationMethod: { type: "string", enum: [
      "direct_source", "cultivated_area", "labor_time", "machine_time",
      "accepted_output_quantity", "joint_output"
    ] },
    denominatorSource: { type: "string", enum: [
      "none", "plot_area_snapshot", "recorded_labor_entries",
      "recorded_machine_usage", "accepted_harvest_quantity"
    ] },
    denominatorUnit: { type: "string", minLength: 1, maxLength: 32 },
    ruleConfig: { type: "object", additionalProperties: true }
  }
};
const invalid = (code: string, message: string, statusCode = 400): TenantResult => ({
  statusCode, body: { error: { code, message } }
});
const missing = (): TenantResult => ({
  statusCode: 404, body: { error: { code: "RESOURCE_NOT_FOUND", message: "Kebijakan costing tidak ditemukan." } }
});
const conflict = (code: string, message: string): TenantResult => invalid(code, message, 409);

const REQUIRED_DENOMINATOR: Partial<Record<RuleBody["allocationMethod"], string>> = {
  cultivated_area: "plot_area_snapshot",
  labor_time: "recorded_labor_entries",
  machine_time: "recorded_machine_usage",
  accepted_output_quantity: "accepted_harvest_quantity",
  joint_output: "accepted_harvest_quantity"
};

export async function registerProductionCostingPolicyRoutes(
  app: FastifyInstance, pool: Pool
): Promise<void> {
  app.get<{ Params: TenantParams }>(
    "/api/v1/tenants/:tenantId/production-costing-policies",
    { schema: { params: tenantParams } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "ledger:read",
      async (client, actor) => {
        const result = await client.query(`
          SELECT p.id,p.policy_code AS "policyCode",p.version,p.name,p.status,
            p.currency,p.effective_from AS "effectiveFrom",p.effective_to AS "effectiveTo",
            p.approved_at AS "approvedAt",p.created_at AS "createdAt",
            count(r.id)::integer AS "ruleCount"
          FROM production_costing_policies p
          LEFT JOIN production_costing_policy_rules r
            ON r.tenant_id=p.tenant_id AND r.policy_id=p.id
          WHERE p.tenant_id=$1
          GROUP BY p.id
          ORDER BY p.policy_code,p.version DESC
          LIMIT 200`, [actor.tenantId]);
        return { body: { data: result.rows } };
      })
  );

  app.get<{ Params: PolicyParams }>(
    "/api/v1/tenants/:tenantId/production-costing-policies/:policyId",
    { schema: { params: policyParams } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "ledger:read",
      async (client, actor) => {
        const result = await client.query(`
          SELECT p.id,p.policy_code AS "policyCode",p.version,p.name,p.status,
            p.currency,p.effective_from AS "effectiveFrom",p.effective_to AS "effectiveTo",
            p.approved_by_membership_id AS "approvedByMembershipId",
            p.approved_at AS "approvedAt",p.created_at AS "createdAt",
            COALESCE(jsonb_agg(jsonb_build_object(
              'id',r.id,'costCategory',r.cost_category,
              'allocationMethod',r.allocation_method,
              'denominatorSource',r.denominator_source,
              'denominatorUnit',r.denominator_unit,'ruleConfig',r.rule_config
            ) ORDER BY r.cost_category) FILTER (WHERE r.id IS NOT NULL),'[]'::jsonb) AS rules
          FROM production_costing_policies p
          LEFT JOIN production_costing_policy_rules r
            ON r.tenant_id=p.tenant_id AND r.policy_id=p.id
          WHERE p.tenant_id=$1 AND p.id=$2
          GROUP BY p.id`, [actor.tenantId, req.params.policyId]);
        if (!result.rows[0]) return missing();
        return { body: { data: result.rows[0] } };
      })
  );

  app.post<{ Params: TenantParams; Body: PolicyBody }>(
    "/api/v1/tenants/:tenantId/production-costing-policies",
    { schema: { params: tenantParams, body: policyBody } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "costing:manage",
      async (client, actor) => {
        const b = req.body;
        if (b.effectiveTo && b.effectiveTo < b.effectiveFrom) {
          return invalid("INVALID_EFFECTIVE_PERIOD", "Tanggal akhir kebijakan tidak boleh mendahului tanggal mulai.");
        }
        try {
          const result = await client.query(`
            INSERT INTO production_costing_policies
              (tenant_id,policy_code,version,name,currency,effective_from,effective_to,created_by_membership_id)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8)
            RETURNING id,policy_code AS "policyCode",version,name,status,currency,
              effective_from AS "effectiveFrom",effective_to AS "effectiveTo"`,
            [actor.tenantId,b.policyCode.trim(),b.version,b.name.trim(),b.currency,
              b.effectiveFrom,b.effectiveTo??null,actor.membershipId]);
          const policy = result.rows[0];
          await client.query(`
            INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id,metadata)
            VALUES($1,$2,'production_costing_policy.created','production_costing_policy',$3,$4,$5::jsonb)`,
            [actor.tenantId,actor.userId,policy.id,req.id,JSON.stringify({policyCode:policy.policyCode,version:policy.version})]);
          return { statusCode: 201, body: { data: policy } };
        } catch (error) {
          if ((error as { code?: string }).code === "23505") {
            return conflict("COSTING_POLICY_VERSION_EXISTS", "Kode dan versi kebijakan sudah digunakan pada tenant ini.");
          }
          throw error;
        }
      })
  );

  app.post<{ Params: PolicyParams; Body: RuleBody }>(
    "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/rules",
    { schema: { params: policyParams, body: ruleBody } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "costing:manage",
      async (client, actor) => {
        const b = req.body;
        const policy = await client.query(`
          SELECT id,status FROM production_costing_policies
          WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [actor.tenantId,req.params.policyId]);
        if (!policy.rows[0]) return missing();
        if (policy.rows[0].status !== "draft") {
          return conflict("COSTING_POLICY_IMMUTABLE", "Kebijakan yang telah disetujui tidak dapat diubah; buat versi baru.");
        }
        const direct = b.allocationMethod === "direct_source";
        const denominatorSource = b.denominatorSource ?? (direct ? "none" : undefined);
        const denominatorUnit = b.denominatorUnit;
        if (direct && (denominatorSource !== "none" || denominatorUnit !== undefined)) {
          return invalid("INVALID_COSTING_DENOMINATOR", "Metode direct_source harus menggunakan denominator none tanpa satuan.");
        }
        if (!direct && (!denominatorSource || denominatorSource === "none" || !denominatorUnit)) {
          return invalid("COSTING_DENOMINATOR_REQUIRED", "Metode alokasi ini memerlukan sumber denominator dan satuan yang eksplisit.");
        }
        if (!direct && denominatorSource !== REQUIRED_DENOMINATOR[b.allocationMethod]) {
          return invalid(
            "COSTING_METHOD_DENOMINATOR_MISMATCH",
            "Sumber denominator tidak sesuai dengan metode alokasi yang dipilih."
          );
        }
        try {
          const inserted = await client.query(`
            INSERT INTO production_costing_policy_rules
              (tenant_id,policy_id,cost_category,allocation_method,denominator_source,denominator_unit,rule_config)
            VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
            RETURNING id,cost_category AS "costCategory",allocation_method AS "allocationMethod",
              denominator_source AS "denominatorSource",denominator_unit AS "denominatorUnit",
              rule_config AS "ruleConfig"`,
            [actor.tenantId,policy.rows[0].id,b.costCategory.trim(),b.allocationMethod,
              denominatorSource,denominatorUnit??null,JSON.stringify(b.ruleConfig??{})]);
          await client.query(`
            INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id,metadata)
            VALUES($1,$2,'production_costing_policy.rule_created','production_costing_policy',$3,$4,$5::jsonb)`,
            [actor.tenantId,actor.userId,policy.rows[0].id,req.id,JSON.stringify({ruleId:inserted.rows[0].id,costCategory:b.costCategory})]);
          return { statusCode: 201, body: { data: inserted.rows[0] } };
        } catch (error) {
          if ((error as { code?: string }).code === "23505") {
            return conflict("COSTING_CATEGORY_RULE_EXISTS", "Kategori biaya sudah memiliki aturan dalam versi kebijakan ini.");
          }
          if ((error as { code?: string }).code === "23514") {
            return invalid("INVALID_COSTING_RULE", "Kombinasi metode alokasi dan denominator tidak valid.");
          }
          throw error;
        }
      })
  );

  app.post<{ Params: PolicyParams }>(
    "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/approve",
    { schema: { params: policyParams } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "costing:manage",
      async (client, actor) => {
        const policy = await client.query(`
          SELECT p.id,p.status,
            EXISTS (
              SELECT 1 FROM production_costing_policy_rules r
              WHERE r.tenant_id=p.tenant_id AND r.policy_id=p.id
            ) AS has_rules
          FROM production_costing_policies p
          WHERE p.tenant_id=$1 AND p.id=$2
          FOR UPDATE`, [actor.tenantId,req.params.policyId]);
        if (!policy.rows[0]) return missing();
        if (policy.rows[0].status !== "draft") {
          return conflict("COSTING_POLICY_NOT_DRAFT", "Hanya kebijakan draft yang dapat disetujui.");
        }
        if (!policy.rows[0].has_rules) {
          return conflict("COSTING_POLICY_RULE_REQUIRED", "Tambahkan minimal satu aturan costing sebelum menyetujui kebijakan.");
        }
        const result = await client.query(`
          UPDATE production_costing_policies
          SET status='approved',approved_by_membership_id=$3,approved_at=clock_timestamp(),
              updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND id=$2 AND status='draft'
          RETURNING id,policy_code AS "policyCode",version,name,status,currency,
            effective_from AS "effectiveFrom",effective_to AS "effectiveTo",approved_at AS "approvedAt"`,
          [actor.tenantId,req.params.policyId,actor.membershipId]);
        if (!result.rows[0]) {
          return conflict("COSTING_POLICY_NOT_DRAFT", "Kebijakan berubah sebelum proses persetujuan selesai; muat ulang dan periksa statusnya.");
        }
        await client.query(`
          INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id)
          VALUES($1,$2,'production_costing_policy.approved','production_costing_policy',$3,$4)`,
          [actor.tenantId,actor.userId,result.rows[0].id,req.id]);
        return { body: { data: result.rows[0] } };
      })
  );

  app.get<{ Params: PolicyParams }>(
    "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/readiness",
    { schema: { params: policyParams } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "ledger:read",
      async (client, actor) => {
        const result = await client.query(`
          SELECT p.status, count(r.id)::integer AS "ruleCount",
            COALESCE((
              SELECT e.decision='approved'
              FROM costing_decision_evidence e
              WHERE e.tenant_id=p.tenant_id AND e.policy_id=p.id
                AND e.evidence_kind='owner_decision'
              ORDER BY e.registered_at DESC,e.id DESC
              LIMIT 1
            ),false) AS "ownerDecisionEvidenceRegistered",
            COALESCE((
              SELECT e.decision='approved'
              FROM costing_decision_evidence e
              WHERE e.tenant_id=p.tenant_id AND e.policy_id=p.id
                AND e.evidence_kind='accounting_review'
              ORDER BY e.registered_at DESC,e.id DESC
              LIMIT 1
            ),false) AS "accountingReviewEvidenceRegistered"
          FROM production_costing_policies p
          LEFT JOIN production_costing_policy_rules r
            ON r.tenant_id=p.tenant_id AND r.policy_id=p.id
          WHERE p.tenant_id=$1 AND p.id=$2
          GROUP BY p.id,p.status`, [actor.tenantId, req.params.policyId]);
        if (!result.rows[0]) return missing();

        const readiness = evaluateCostingReadiness({
          policyStatus: result.rows[0].status,
          ruleCount: result.rows[0].ruleCount,
          ownerDecisionEvidenceRegistered: result.rows[0].ownerDecisionEvidenceRegistered,
          accountingReviewEvidenceRegistered: result.rows[0].accountingReviewEvidenceRegistered
        });
        reply.header("Cache-Control", "no-store");
        return { body: { data: readiness } };
      })
  );

  app.get<{ Params: PolicyParams }>(
    "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence",
    { schema: { params: policyParams } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "ledger:read",
      async (client, actor) => {
        const policy = await client.query(
          "SELECT id FROM production_costing_policies WHERE tenant_id=$1 AND id=$2",
          [actor.tenantId, req.params.policyId]
        );
        if (!policy.rows[0]) return missing();
        const evidence = await client.query(`
          SELECT id,evidence_kind AS "evidenceKind",decision,matrix_revision AS "matrixRevision",
            evidence_reference AS "evidenceReference",decision_note AS "decisionNote",
            approver_membership_id AS "approverMembershipId",
            registered_by_membership_id AS "registeredByMembershipId",
            decided_at AS "decidedAt",registered_at AS "registeredAt"
          FROM costing_decision_evidence
          WHERE tenant_id=$1 AND policy_id=$2
          ORDER BY registered_at DESC,id DESC
          LIMIT 100`, [actor.tenantId, req.params.policyId]);
        return { body: { data: evidence.rows } };
      })
  );

  app.post<{ Params: PolicyParams; Body: DecisionEvidenceBody }>(
    "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence",
    { schema: { params: policyParams, body: decisionEvidenceBody } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "costing:manage",
      async (client, actor) => {
        const policy = await client.query(
          "SELECT id FROM production_costing_policies WHERE tenant_id=$1 AND id=$2",
          [actor.tenantId, req.params.policyId]
        );
        if (!policy.rows[0]) return missing();

        const evidence = req.body;
        if (evidence.evidenceKind === "owner_decision" && actor.role !== "owner") {
          return invalid(
            "OWNER_DECISION_REQUIRES_TENANT_OWNER",
            "Bukti keputusan pemilik hanya dapat dicatat oleh owner tenant.",
            403
          );
        }
        if (evidence.evidenceKind === "accounting_review") {
          return conflict(
            "ACCOUNTING_REVIEW_AUTHORITY_UNCONFIGURED",
            "Otoritas reviewer akuntansi dan pemisahan tugas belum ditetapkan."
          );
        }

        const inserted = await client.query(`
          INSERT INTO costing_decision_evidence
            (tenant_id,policy_id,evidence_kind,decision,matrix_revision,evidence_reference,
             decision_note,approver_membership_id,registered_by_membership_id,decided_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9)
          RETURNING id,evidence_kind AS "evidenceKind",decision,matrix_revision AS "matrixRevision",
            evidence_reference AS "evidenceReference",decision_note AS "decisionNote",
            approver_membership_id AS "approverMembershipId",
            registered_by_membership_id AS "registeredByMembershipId",
            decided_at AS "decidedAt",registered_at AS "registeredAt"`,
          [actor.tenantId, policy.rows[0].id, evidence.evidenceKind, evidence.decision,
            evidence.matrixRevision.trim(), evidence.evidenceReference.trim(),
            evidence.decisionNote.trim(), actor.membershipId, evidence.decidedAt]
        );
        await client.query(`
          INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id,metadata)
          VALUES($1,$2,'production_costing_policy.decision_evidence_registered',
            'production_costing_policy',$3,$4,$5::jsonb)`,
          [actor.tenantId, actor.userId, policy.rows[0].id, req.id,
            JSON.stringify({ evidenceId: inserted.rows[0].id, evidenceKind: evidence.evidenceKind,
              decision: evidence.decision, matrixRevision: evidence.matrixRevision })]
        );
        return { statusCode: 201, body: { data: inserted.rows[0] } };
      })
  );

}
