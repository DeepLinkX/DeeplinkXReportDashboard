import { isD1DailyQuotaError } from "./quota.js";
import { sha256Hex, stableJson } from "../shared/catalog.js";
import catalog from "../../catalog/catalog-v3.json";
import { kickReviewResources, recoverReviewResource } from "./review-operations.js";

const staleBefore = () => new Date(Date.now() - 86_400_000).toISOString();
const unfinished = "('planned','queued','running')";
const superseded = `EXISTS(SELECT 1 FROM intelligence_jobs newer
  WHERE newer.kind=j.kind AND newer.subject=j.subject AND newer.created_at>j.created_at
  AND newer.status='complete' AND j.kind IN ('package','search'))`;
const blocked = `EXISTS(SELECT 1 FROM competitor_review_policies p WHERE p.package_name=j.subject
  AND p.state='confirmed_noise' AND j.kind='package')`;

/** Bounded, authenticated drill-down. Never return payloads, tokens or evidence bodies. */
export async function workflowPage(env: Env, list: string, after: number) {
  if (!Number.isSafeInteger(after) || after<0) throw new RecoveryInputError("Invalid cursor.");
  let statement: D1PreparedStatement;
  if (list==="decisions") {
    statement=env.DB.prepare(`SELECT rowid AS cursor,package_name,product_commit,confirmed_at
      FROM competitor_review_policies WHERE rowid>? AND state='active' AND product_commit!=?
      ORDER BY rowid LIMIT 101`).bind(after,catalog.source_commit);
  } else if (list==="resources") {
    statement=env.DB.prepare(`SELECT rowid AS cursor,operation_id,package_name,kind,version,attempts
      FROM review_operation_resources WHERE rowid>? AND status='unavailable' ORDER BY rowid LIMIT 101`).bind(after);
  } else if (list==="jobs") {
    statement=env.DB.prepare(`SELECT rowid AS cursor,id,run_id,kind,status,updated_at
      FROM intelligence_jobs WHERE rowid>? AND status IN ${unfinished} AND updated_at<? ORDER BY rowid LIMIT 101`)
      .bind(after,staleBefore());
  } else throw new RecoveryInputError("Unknown workflow list.");
  const rows=await statement.all<{cursor:number}>();
  return {list,items:rows.results.slice(0,100),next_cursor:rows.results.length>100 ? rows.results[99].cursor : null};
}

export async function workflowHealth(env: Env) {
  const cutoff = staleBefore();
  const [runs, jobs, reviews, resources, gate, policies, maintenance] = await env.DB.batch([
    env.DB.prepare(`SELECT r.id,r.profile,r.report_date,r.status,r.completed_count,r.query_count,r.failed_count,
      r.report_materialized,r.updated_at,json_extract(s.value_json,'$.phase') AS finalization,
      (SELECT COUNT(*) FROM competitor_classifications c WHERE c.run_id=r.id AND c.status!='complete') AS classification_gaps
      FROM runs r LEFT JOIN system_state s ON s.key='finalize:'||r.id ORDER BY r.created_at DESC LIMIT 30`),
    env.DB.prepare(`SELECT run_id,kind,status,count(*) AS jobs,min(updated_at) AS oldest_progress,max(updated_at) AS latest_progress,
      sum(updated_at<?) AS stale_candidates FROM intelligence_jobs WHERE status IN ${unfinished} GROUP BY run_id,kind,status`).bind(cutoff),
    env.DB.prepare(`SELECT id,status,resource_dispatch,updated_at,retry_at,stop_on_quota,
      COALESCE(json_extract(counters_json,'$.pending_questions'),0) AS human_questions,
      COALESCE(json_extract(counters_json,'$.pending_resources'),0) AS resources,
      CASE WHEN status='quota_deferred' THEN 'quota_deferred' WHEN retry_at>? THEN 'cooldown'
        WHEN COALESCE(json_extract(counters_json,'$.pending_resources'),0)>0 THEN
          CASE WHEN updated_at<? THEN 'stale_candidate' ELSE 'processing' END
        WHEN COALESCE(json_extract(counters_json,'$.pending_questions'),0)>0 THEN 'human_review'
        ELSE 'inspect' END AS reason
      FROM review_operations WHERE status NOT IN ('complete','complete_with_gaps') ORDER BY updated_at DESC LIMIT 100`)
      .bind(new Date().toISOString(),cutoff),
    env.DB.prepare("SELECT kind,status,attempts,COUNT(*) AS resources FROM review_operation_resources GROUP BY kind,status,attempts"),
    env.DB.prepare("SELECT json_extract(value_json,'$.not_before') AS cooldown_until_ms FROM system_state WHERE key='pubdev_request_gate'"),
    env.DB.prepare("SELECT state,COUNT(*) AS prior_product_decisions FROM competitor_review_policies WHERE product_commit!=? GROUP BY state")
      .bind(catalog.source_commit),
    env.DB.prepare("SELECT key,value_json,updated_at FROM system_state WHERE key IN ('retention','full-growth','prune-progress','competitor-purge')"),
  ]);
  return { stale_before: cutoff, runs:runs.results, intelligence:jobs.results, reviews:reviews.results,
    resources:resources.results, gate:gate.results[0] ?? null, policy_review:policies.results, maintenance:maintenance.results };
}

export class RecoveryInputError extends Error {}
export async function recoverWorkflow(env: Env, body: Record<string,unknown>, key: string) {
  if (!body || typeof body !== "object" || typeof body.type !== "string" || !["job","review","resource"].includes(body.type) ||
      typeof body.id !== "string" || !body.id.trim() || body.id.length>512 ||
      (body.dry_run !== undefined && typeof body.dry_run !== "boolean")) throw new RecoveryInputError("Select one job, review or resource.");
  const {id,type} = body;
  const preview = body.dry_run !== false;
  const receipt = "recovery:"+await sha256Hex(key);
  const hash = await sha256Hex(stableJson(body));
  if (!preview) {
    const prior = await env.DB.prepare("SELECT value_json FROM system_state WHERE key=?").bind(receipt).first<string>("value_json");
    if (prior) {
      const saved = JSON.parse(prior);
      if (saved.hash!==hash) throw new RecoveryInputError("Recovery key belongs to a different request.");
      if (saved.result) return saved.result;
    }
  }
  const wait = await env.DB.prepare("SELECT json_extract(value_json,'$.not_before') AS until_ms FROM system_state WHERE key='pubdev_request_gate'").first<number>("until_ms");
  if (wait && wait>Date.now()) return {eligible:false,reason:"shared_cooldown",until_ms:wait};
  const cutoff = staleBefore();
  let recoveryId: string | undefined;
  // Reserve the key before any dispatch. Reclaim only a stale in-flight attempt,
  // and allow a caller to retry immediately if the queue rejected the request.
  const dispatch = async (send:()=>Promise<unknown>) => {
    const claim = await env.DB.prepare(`INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at
      WHERE json_extract(value_json,'$.hash')=? AND json_extract(value_json,'$.result') IS NULL AND updated_at<?`)
      .bind(receipt,JSON.stringify({hash}),new Date().toISOString(),hash,new Date(Date.now()-300_000).toISOString()).run();
    if (!claim.meta.changes) throw new RecoveryInputError("Recovery already in progress.");
    try { await send(); }
    catch (error) {
      if (!isD1DailyQuotaError(error)) await env.DB.prepare("DELETE FROM system_state WHERE key=? AND value_json=?").bind(receipt,JSON.stringify({hash})).run();
      throw error;
    }
  };
  if (type==="job") {
    const job = await env.DB.prepare(`SELECT j.status,j.kind,j.run_id,j.updated_at,${superseded} AS superseded,${blocked} AS excluded
      FROM intelligence_jobs j WHERE j.id=? AND j.status IN ${unfinished}`).bind(id).first<{updated_at:string;kind:string;superseded:number;excluded:number}>();
    if (!job || job.excluded || job.superseded || job.updated_at>=cutoff) return {eligible:false,reason:!job?"not_pending":job.excluded?"excluded_noise":job.superseded?"superseded":"recent_progress"};
    if (preview) return {eligible:true,dry_run:true,job};
    await dispatch(async()=>{
      await env.SCAN_QUEUE.send({kind:"intelligence",jobId:id});
      await env.DB.prepare("UPDATE intelligence_jobs SET status='queued',updated_at=? WHERE id=? AND updated_at=? AND status IN ('planned','queued','running')")
        .bind(new Date().toISOString(),id,job.updated_at).run();
    });
  } else if (type==="review") {
    const review = await env.DB.prepare(`SELECT id FROM review_operations o WHERE id=? AND status IN ('running','blocked')
      AND updated_at<? AND (retry_at IS NULL OR retry_at<=?) AND EXISTS (
      SELECT 1 FROM review_operation_resources r WHERE r.operation_id=o.id AND r.status IN ('pending','captured'))`)
      .bind(id,cutoff,new Date().toISOString()).first();
    if (!review) return {eligible:false,reason:"no_stale_dispatch"};
    if (!preview) await dispatch(()=>kickReviewResources(env,id,true));
  } else {
    if (typeof body.package_name!=="string" || typeof body.kind!=="string" || typeof body.version!=="string")
      throw new RecoveryInputError("Select the exact failed package, kind and version.");
    const candidate = await env.DB.prepare(`SELECT r.package_name,r.kind,r.version,c.relationship
      FROM review_operation_resources r JOIN competitor_registry c ON c.package_name=r.package_name
      JOIN review_operations o ON o.id=r.operation_id
      WHERE r.operation_id=? AND r.package_name=? AND r.kind=? AND r.version=? AND r.status='unavailable'
      AND o.evidence_mode='cloudflare_first' AND r.kind IN ('metrics','changelog','metadata','documentation')
      AND ((r.kind='metrics' AND c.relationship IN ('direct','adjacent') AND
       (c.metrics_captured_at IS NULL OR c.metrics_captured_at<?)) OR
       (r.kind!='metrics' AND r.version=json_extract(c.metadata_json,'$.version')))
      AND NOT EXISTS(SELECT 1 FROM competitor_review_policies p WHERE p.package_name=r.package_name AND p.state='confirmed_noise')
      AND NOT EXISTS(SELECT 1 FROM review_operation_resources other JOIN review_operations repair ON repair.id=other.operation_id
       WHERE other.package_name=r.package_name AND other.kind=r.kind AND other.version=r.version AND (
        (other.status IN ('pending','captured') AND NOT (repair.idempotency_key LIKE 'resource-repair:%' AND repair.resource_dispatch='idle' AND repair.status='running'))
        OR (other.status='complete' AND other.observed_at>=o.created_at)
        OR (repair.idempotency_key LIKE 'resource-repair:%' AND other.status NOT IN ('pending','captured'))))`)
      .bind(id,body.package_name,body.kind,body.version,new Date(Date.now()-30*86_400_000).toISOString())
      .first<{package_name:string;kind:string;version:string;relationship:string}>();
    if (!candidate) return {eligible:false,reason:"excluded_current_or_already_scheduled"};
    if (preview) return {eligible:true,dry_run:true,candidate};
    await dispatch(async()=>{ recoveryId = await recoverReviewResource(env,candidate); });
  }
  const result = {eligible:true,dry_run:preview,recovery_id:recoveryId};
  if (!preview) await env.DB.prepare("UPDATE system_state SET value_json=?,updated_at=? WHERE key=?")
    .bind(JSON.stringify({hash,result}),new Date().toISOString(),receipt).run();
  return result;
}
