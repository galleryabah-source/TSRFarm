"use client";

import { useCallback,useEffect,useMemo,useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { PlantAnalysisAdvisoryPanel } from "./plant-analysis-advisory-panel";

type Envelope<T> = { data:T; error?:{code?:string;message?:string} };
type RunSummary = {
  id:string;
  cycleId:string;
  snapshotId:string;
  asOfDate:string;
  engineVersion:string;
  analysisStatus:"differential_available"|"insufficient_evidence"|"conflicted"|"not_applicable"|"no_rules_available";
  snapshotSha256:string;
  inputSha256:string;
  a2ResultSha256:string;
  ruleSetManifestSha256:string;
  resultSha256:string;
  createdAt:string;
};
type Candidate = {
  causeCode:string;
  causeCategory:string;
  label:string;
  status:string;
  evidenceStrength:string;
  ruleIds:string[];
  evidenceFor:string[];
  evidenceAgainst:string[];
  sourceClaimIds:string[];
  reasonCodes:string[];
};
type StageEvaluation = {
  historicalStageId:string|null;
  a2:{
    fingerprint:string;
    coverage:{status:string;hasKnowledgeConflict:boolean;matchedClaimCount?:number;excludedClaimCount?:number};
    matchedClaims:Array<{claimId:string;revisionId:string;claimType?:string;statement?:string}>;
    excludedClaims:Array<{claimId:string;revisionId?:string;reasonCode:string}>;
  };
  result:{
    analysisStatus:string;
    candidates:Candidate[];
    ruleEvaluations:Array<{ruleCode:string;state:string;reasonCodes:string[];evidenceFor:string[];evidenceAgainst:string[]}>;
    abstentionReasons:string[];
    ruleSetVersion:string;
    engineVersion:string;
    asOfDate:string;
  };
};
type RunResult = {
  schemaVersion:string;
  tenantId:string;
  cycleId:string;
  snapshotId:string;
  snapshotSha256:string;
  snapshotSchemaVersion:string;
  snapshotAssemblerVersion:string;
  asOfDate:string;
  a2ContractVersion:string;
  engineVersion:string;
  analysisStatus:string;
  inputSha256:string;
  a2ResultSha256:string;
  ruleSetManifestSha256:string;
  resultSha256:string;
  availablePublishedRuleSetVersions:string[];
  evidenceValidation:{
    contractVersion:string;
    valid:boolean;
    canonicalEvidenceCount:number;
    checkedEvidenceReferences:number;
    checkedRuleReferences:number;
    checkedSourceReferences:number;
    issues:Array<{stageIndex:number;code:string;reference?:string}>;
  };
  stageEvaluations:StageEvaluation[];
  inputQuality:{
    observationCount:number;
    metricCount:number;
    plantHealthCaseCount:number;
    evidenceCount:number;
    historicalStageCount:number;
    claimsEvaluated:number;
    ruleSetsEvaluated:number;
    knowledgeInputTruncated:boolean;
  };
  limitations:string[];
};
type RunDetail = RunSummary & {
  runContractVersion:string;
  a2ResultDocument:unknown;
  ruleSetManifest:unknown[];
  result:RunResult;
  reviewEligibility:{canReview:boolean;reason:string};
};
type ReviewRecord = {
  id:string;
  analysisRunId:string;
  reviewedResultSha256:string;
  decision:"differential_accepted"|"differential_rejected"|"more_evidence_required"|"escalated_for_expert";
  rationale:string;
  candidateCodes:string[];
  evidenceIds:string[];
  reviewSha256:string;
  reviewerRole:string;
  reviewedAt:string;
};

const uid=()=>crypto.randomUUID();
const todayJakarta=()=>{
  const parts=new Intl.DateTimeFormat("en-CA",{
    timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"
  }).formatToParts(new Date());
  const part=(type:string)=>parts.find(item=>item.type===type)?.value??"";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const dateLabel=(value:string)=>new Date(value).toLocaleString("id-ID",{
  dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"
});
const statusLabel=(value:string)=>{
  const labels:Record<string,string>={
    differential_available:"Differential tersedia · perlu tinjauan ahli",
    insufficient_evidence:"Bukti belum mencukupi",
    conflicted:"Konflik pengetahuan perlu ditinjau",
    not_applicable:"Rule tidak berlaku untuk konteks",
    no_rules_available:"Belum ada rule diagnosis yang dipublikasikan",
    differential_accepted:"Differential diterima sebagai shortlist",
    differential_rejected:"Differential ditolak",
    more_evidence_required:"Memerlukan bukti tambahan",
    escalated_for_expert:"Dieskalasikan ke ahli",
    supported:"Didukung oleh bukti",
    contradicted:"Bertentangan dengan bukti"
  };
  return labels[value]??value.replaceAll("_"," ");
};

export function PlantAnalysisRunPanel({
  tenantId,cycleId,role
}:{tenantId:string;cycleId:string;role:string}){
  const [asOfDate,setAsOfDate]=useState(todayJakarta);
  const [runs,setRuns]=useState<RunSummary[]>([]);
  const [selectedRun,setSelectedRun]=useState<RunDetail|null>(null);
  const [reviews,setReviews]=useState<ReviewRecord[]>([]);
  const [reviewDecision,setReviewDecision]=useState<ReviewRecord["decision"]>("more_evidence_required");
  const [reviewRationale,setReviewRationale]=useState("");
  const [selectedCandidateCodes,setSelectedCandidateCodes]=useState<string[]>([]);
  const [reviewBusy,setReviewBusy]=useState(false);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const canAssess=["owner","admin","agronomist"].includes(role);
  const canReview=role==="agronomist";

  const request=useCallback(async<T,>(path:string,init:RequestInit={}):Promise<T>=>{
    const supabase=createSupabaseBrowserClient();
    const {data,error:authError}=await supabase.auth.getSession();
    if(authError)throw authError;
    const token=data.session?.access_token;
    if(!token)throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
    const response=await fetch(path,{
      ...init,
      headers:{
        Authorization:`Bearer ${token}`,
        ...(init.body?{"Content-Type":"application/json"}:{}),
        ...init.headers
      }
    });
    const payload=await response.json().catch(()=>({})) as Envelope<T>;
    if(!response.ok)throw new Error(payload.error?.message??`Permintaan gagal (HTTP ${response.status}).`);
    return payload as T;
  },[]);

  const base=useMemo(()=>`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis`,[tenantId,cycleId]);
  const loadHistory=useCallback(async()=>{
    const result=await request<Envelope<RunSummary[]>>(`${base}/runs?limit=10`);
    setRuns(result.data);
    if(selectedRun&&!result.data.some(item=>item.id===selectedRun.id))setSelectedRun(null);
  },[base,request,selectedRun]);

  const loadRun=useCallback(async(run:RunSummary)=>{
    const [result,reviewResult]=await Promise.all([
      request<Envelope<RunDetail>>(`${base}/evidence-snapshots/${run.snapshotId}/runs/${run.id}`),
      request<Envelope<ReviewRecord[]>>(`${base}/runs/${run.id}/reviews`)
    ]);
    setSelectedRun(result.data);
    setReviews(reviewResult.data);
    setSelectedCandidateCodes([]);
    setReviewDecision("more_evidence_required");
    setReviewRationale("");
  },[base,request]);

  useEffect(()=>{
    let live=true;
    setLoading(true);
    setError("");
    request<Envelope<RunSummary[]>>(`${base}/runs?limit=10`)
      .then(result=>{if(live)setRuns(result.data);})
      .catch(e=>{if(live)setError(e instanceof Error?e.message:"Riwayat analisis gagal dimuat.");})
      .finally(()=>{if(live)setLoading(false);});
    return()=>{live=false;};
  },[base,request]);

  async function createRun(){
    setBusy(true);setError("");setNotice("");
    try{
      const snapshot=await request<Envelope<{
        id:string;contentSha256:string;replayed:boolean;
      }>>(`${base}/evidence-snapshots`,{
        method:"POST",
        body:JSON.stringify({clientMutationId:uid(),asOfDate})
      });
      const run=await request<Envelope<RunDetail>>(
        `${base}/evidence-snapshots/${snapshot.data.id}/runs`,
        {method:"POST",body:JSON.stringify({clientMutationId:uid()})}
      );
      await loadHistory();
      await loadRun(run.data as RunSummary);
      setNotice("Snapshot bukti dan analysis run berhasil disimpan secara immutable.");
    }catch(e){
      setError(e instanceof Error?e.message:"Analisis gagal dijalankan.");
    }finally{
      setBusy(false);
    }
  }

  async function submitReview(){
    if(!selectedRun)return;
    setReviewBusy(true);setError("");setNotice("");
    try{
      const candidates=selectedRun.result.stageEvaluations.flatMap(stage=>stage.result.candidates)
        .filter(candidate=>selectedCandidateCodes.includes(candidate.causeCode));
      const evidenceIds=[...new Set(candidates.flatMap(candidate=>[
        ...candidate.evidenceFor,...candidate.evidenceAgainst
      ]))].sort();
      const response=await request<Envelope<ReviewRecord&{replayed:boolean}>>(
        `${base}/runs/${selectedRun.id}/reviews`,
        {method:"POST",body:JSON.stringify({
          clientMutationId:uid(),decision:reviewDecision,rationale:reviewRationale,
          candidateCodes:selectedCandidateCodes,evidenceIds
        })}
      );
      const history=await request<Envelope<ReviewRecord[]>>(`${base}/runs/${selectedRun.id}/reviews`);
      setReviews(history.data);
      setReviewRationale("");
      setSelectedCandidateCodes([]);
      setNotice(response.data.replayed?"Review sebelumnya berhasil dipulihkan.":"Review agronomi berhasil dicatat secara immutable.");
    }catch(e){
      setError(e instanceof Error?e.message:"Review agronomi gagal disimpan.");
    }finally{
      setReviewBusy(false);
    }
  }

  return <section className="plant-analysis-run-panel" aria-labelledby="plant-analysis-run-heading">
    <div className="plant-analysis-run-heading">
      <div>
        <p className="eyebrow">PLANT ANALYSIS ENGINE · A1 → A2 → A3</p>
        <h4 id="plant-analysis-run-heading">Analisis tanaman berbasis bukti</h4>
        <p className="muted">Setiap run memakai snapshot bukti immutable dan menyimpan versi pengetahuan, rule, engine, serta hash hasil.</p>
      </div>
      <button type="button" className="button-quiet" disabled={loading||busy} onClick={()=>loadHistory().catch(e=>setError(e instanceof Error?e.message:"Riwayat gagal diperbarui."))}>Perbarui riwayat</button>
    </div>
    {error&&<p className="error" role="alert">{error}</p>}
    {notice&&<p className="success-note" role="status">{notice}</p>}
    {canAssess&&<div className="plant-analysis-run-action">
      <label htmlFor="plant-analysis-as-of">Tanggal acuan analisis</label>
      <div className="plant-analysis-run-controls">
        <input id="plant-analysis-as-of" type="date" value={asOfDate} onChange={event=>setAsOfDate(event.target.value)} disabled={busy}/>
        <button type="button" disabled={busy||!asOfDate} onClick={()=>void createRun()}>
          {busy?"Menyusun bukti dan menjalankan…":"Buat snapshot & jalankan analisis"}
        </button>
      </div>
      <small className="muted">Hanya owner, admin, dan agronomist yang dapat membuat snapshot dan menjalankan analisis.</small>
    </div>}
    <div className="plant-analysis-run-history">
      <h5>Riwayat analysis run <span>{runs.length}</span></h5>
      {loading?<p className="muted">Memuat riwayat analisis…</p>:runs.length===0?
        <p className="muted">Belum ada analysis run tersimpan untuk siklus ini.</p>:
        <div className="plant-analysis-run-list">
          {runs.map(run=><button type="button" key={run.id}
            className={selectedRun?.id===run.id?"plant-analysis-run-item active":"plant-analysis-run-item"}
            onClick={()=>loadRun(run).catch(e=>setError(e instanceof Error?e.message:"Detail analysis run gagal dimuat."))}>
            <span><strong>{statusLabel(run.analysisStatus)}</strong><small>{dateLabel(run.createdAt)} · Acuan {run.asOfDate}</small></span>
            <span className="state-pill">{run.engineVersion}</span>
          </button>)}
        </div>}
    </div>
    {selectedRun&&<div className="plant-analysis-run-detail">
      <div className="plant-analysis-run-status">
        <div><small>Status run</small><strong>{statusLabel(selectedRun.analysisStatus)}</strong></div>
        <span className="state-pill">{selectedRun.engineVersion}</span>
      </div>
      <div className="plant-analysis-run-quality">
        <article><small>Observasi</small><strong>{selectedRun.result.inputQuality.observationCount}</strong></article>
        <article><small>Metrik</small><strong>{selectedRun.result.inputQuality.metricCount}</strong></article>
        <article><small>Kasus tanaman</small><strong>{selectedRun.result.inputQuality.plantHealthCaseCount}</strong></article>
        <article><small>Klaim A2</small><strong>{selectedRun.result.inputQuality.claimsEvaluated}</strong></article>
        <article><small>Rule set</small><strong>{selectedRun.result.inputQuality.ruleSetsEvaluated}</strong></article>
      </div>
      <div className="plant-analysis-run-provenance">
        <h5>Provenance dan integritas</h5>
        <div className="plant-analysis-evidence-validation" role="status">
          <strong>{selectedRun.result.evidenceValidation.valid?"A5 evidence validation: valid":"A5 evidence validation: invalid"}</strong>
          <small>{selectedRun.result.evidenceValidation.canonicalEvidenceCount} bukti kanonis · {selectedRun.result.evidenceValidation.checkedEvidenceReferences} referensi bukti · {selectedRun.result.evidenceValidation.checkedRuleReferences} referensi rule · {selectedRun.result.evidenceValidation.checkedSourceReferences} referensi sumber</small>
          {selectedRun.result.evidenceValidation.issues.length>0&&
            <ul>{selectedRun.result.evidenceValidation.issues.map((issue,index)=>
              <li key={index}>{issue.code}{issue.reference?": "+issue.reference:""}</li>)}</ul>}
        </div>
        <dl>
          <dt>Snapshot</dt><dd>{selectedRun.snapshotId}</dd>
          <dt>SHA-256 snapshot</dt><dd><code>{selectedRun.snapshotSha256}</code></dd>
          <dt>Input SHA-256</dt><dd><code>{selectedRun.inputSha256}</code></dd>
          <dt>A2 result SHA-256</dt><dd><code>{selectedRun.a2ResultSha256}</code></dd>
          <dt>Rule manifest SHA-256</dt><dd><code>{selectedRun.ruleSetManifestSha256}</code></dd>
          <dt>Result SHA-256</dt><dd><code>{selectedRun.resultSha256}</code></dd>
          <dt>Kontrak</dt><dd>{selectedRun.runContractVersion} · {selectedRun.result.snapshotSchemaVersion} · {selectedRun.result.snapshotAssemblerVersion} · {selectedRun.result.a2ContractVersion}</dd>
        </dl>
      </div>
      <div className="plant-analysis-run-stages">
        <h5>Evaluasi fase historis</h5>
        {selectedRun.result.stageEvaluations.map((stage,index)=><article key={stage.historicalStageId??"unknown-"+index}>
          <h6>{stage.historicalStageId??"Fase historis tidak tercatat"}</h6>
          <p className="muted">A2: {stage.a2.coverage.status} · klaim cocok {stage.a2.matchedClaims.length} · klaim dikecualikan {stage.a2.excludedClaims.length}</p>
          {stage.result.abstentionReasons.length>0&&<p className="plant-analysis-abstention">Abstention: {stage.result.abstentionReasons.map(statusLabel).join(", ")}</p>}
          {stage.result.candidates.length===0?<p className="muted">Belum ada kandidat diferensial yang dapat ditampilkan.</p>:
            <div className="plant-analysis-candidates">
              {stage.result.candidates.map(candidate=><div className="plant-analysis-candidate" key={candidate.causeCode}>
                <div><strong>{candidate.label}</strong><span className="state-pill">{statusLabel(candidate.status)}</span></div>
                <small>{candidate.causeCategory.replaceAll("_"," ")} · kekuatan bukti: {candidate.evidenceStrength}</small>
                {candidate.evidenceFor.length>0&&<p><b>Bukti mendukung:</b> {candidate.evidenceFor.join(", ")}</p>}
                {candidate.evidenceAgainst.length>0&&<p><b>Bukti berlawanan:</b> {candidate.evidenceAgainst.join(", ")}</p>}
                {candidate.reasonCodes.length>0&&<small className="muted">Kode alasan: {candidate.reasonCodes.join(", ")}</small>}
              </div>)}
            </div>}
        </article>)}
      </div>
      {selectedRun.result.limitations.length>0&&<div className="plant-analysis-run-limitations">
        <h5>Batas interpretasi</h5>
        <ul>{selectedRun.result.limitations.map((item,index)=><li key={index}>{item}</li>)}</ul>
      </div>}
      <div className="plant-analysis-review-section">
        <div className="plant-analysis-review-heading">
          <div><h5>Human review &amp; agronomy governance</h5><p>Review dicatat terpisah dari hasil engine dan tidak mengonfirmasi diagnosis atau mengizinkan treatment.</p></div>
          <span className="state-pill">{reviews.length} review</span>
        </div>
        {reviews.length===0?<p className="muted">Belum ada review agronomi untuk run ini.</p>:
          <div className="plant-analysis-review-history">
            {reviews.map(review=><article key={review.id}>
              <div><strong>{statusLabel(review.decision)}</strong><small>{dateLabel(review.reviewedAt)} · {review.reviewerRole}</small></div>
              <p>{review.rationale}</p>
              {review.candidateCodes.length>0&&<small>Kandidat: {review.candidateCodes.join(", ")}</small>}
              <small className="muted">Review SHA-256: <code>{review.reviewSha256}</code></small>
            </article>)}
          </div>}
        {canReview&&selectedRun.reviewEligibility.canReview&&<div className="plant-analysis-review-form">
          <label htmlFor="plant-analysis-review-decision">Keputusan agronom</label>
          <select id="plant-analysis-review-decision" value={reviewDecision}
            onChange={event=>setReviewDecision(event.target.value as ReviewRecord["decision"])} disabled={reviewBusy}>
            <option value="more_evidence_required">Perlu bukti tambahan</option>
            <option value="differential_accepted">Terima differential sebagai shortlist</option>
            <option value="differential_rejected">Tolak differential saat ini</option>
            <option value="escalated_for_expert">Eskalasi ke ahli</option>
          </select>
          {selectedRun.result.stageEvaluations.some(stage=>stage.result.candidates.length>0)&&
            <fieldset><legend>Kandidat yang ditinjau</legend>
              {[...new Map(selectedRun.result.stageEvaluations.flatMap(stage=>stage.result.candidates)
                .map(candidate=>[candidate.causeCode,candidate])).values()].map(candidate=>
                <label key={candidate.causeCode} className="plant-analysis-review-candidate">
                  <input type="checkbox" checked={selectedCandidateCodes.includes(candidate.causeCode)}
                    disabled={reviewBusy}
                    onChange={event=>setSelectedCandidateCodes(current=>event.target.checked
                      ?[...current,candidate.causeCode]:current.filter(code=>code!==candidate.causeCode))}/>
                  <span><strong>{candidate.label}</strong><small>{candidate.causeCode} · {statusLabel(candidate.status)}</small></span>
                </label>
              )}
            </fieldset>}
          <label htmlFor="plant-analysis-review-rationale">Alasan dan catatan lapangan (minimal 30 karakter)</label>
          <textarea id="plant-analysis-review-rationale" rows={4} minLength={30} maxLength={4000}
            value={reviewRationale} onChange={event=>setReviewRationale(event.target.value)}
            placeholder="Tuliskan dasar penilaian, keterbatasan bukti, dan tindak lanjut verifikasi yang diperlukan."
            disabled={reviewBusy}/>
          <button type="button" disabled={reviewBusy||reviewRationale.trim().length<30||
            (reviewDecision==="differential_accepted"&&selectedCandidateCodes.length===0)}
            onClick={()=>void submitReview()}>{reviewBusy?"Menyimpan review…":"Simpan review agronomi"}</button>
          <small className="muted">Hanya agronomist aktif yang bukan pembuat run dapat mengirim review. Keputusan review tidak mengonfirmasi diagnosis.</small>
        </div>}
        {canReview&&!selectedRun.reviewEligibility.canReview&&
          <p className="muted">Review tidak dapat dikirim: {selectedRun.reviewEligibility.reason==="RUN_CREATOR_CANNOT_REVIEW"
            ?"pembuat analysis run tidak boleh meninjau run miliknya sendiri."
            :"peran reviewer tidak memenuhi persyaratan."}</p>}
      </div>
      <PlantAnalysisAdvisoryPanel tenantId={tenantId} cycleId={cycleId} runId={selectedRun.id} snapshotId={selectedRun.snapshotId} role={role} review={reviews[0]??null}/>
      <p className="plant-analysis-run-disclaimer">Hasil ini adalah dukungan keputusan berbasis bukti, bukan diagnosis final. Review agronomi bukan persetujuan treatment dan tidak membuat perubahan otomatis pada data tanaman.</p>
    </div>}
  </section>;
}
