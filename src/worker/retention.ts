import { loadReportArtifactContent } from "./artifacts.js";
import { isD1DailyQuotaError } from "./quota.js";

interface RetentionState {
  measured_bytes?: number;
  measured_at?: string;
  projected_growth_bytes?: number;
  retain_raw: boolean;
  pause_full: boolean;
  capacity_ratio: number;
  last_pruned_at?: string;
  warning?: string;
}

const DAY_MS = 86_400_000;

export function expiryIso(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString();
}

export async function retentionState(env: Env): Promise<RetentionState> {
  const row = await env.DB.prepare("SELECT value_json FROM system_state WHERE key = 'retention'").first<{ value_json: string }>();
  if (!row) return { retain_raw: true, pause_full: false, capacity_ratio: 0 };
  return JSON.parse(row.value_json) as RetentionState;
}

export async function storeRawBody(
  env: Env,
  input: {
    runId?: string;
    queryId?: string;
    purpose: string;
    sourceUrl: string;
    response: Response;
    body: string;
  },
): Promise<void> {
  // Reuse metadata from the existing policy read. Large scans may cross the
  // raw-capture threshold between admission and publication.
  const policy = await env.DB.prepare("SELECT value_json FROM system_state WHERE key = 'retention'")
    .all<{value_json:string}>();
  if (policy.results[0] && !JSON.parse(policy.results[0].value_json).retain_raw) return;
  const limit = Number(env.D1_CAPACITY_BYTES);
  const bytes = policy.meta.size_after;
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isSafeInteger(limit) || limit <= 0 || bytes >= limit * 0.85) {
    await enforceRetention(env);
    return;
  }
  const capturedAt = new Date().toISOString();
  const body = input.body.slice(0, 512_000);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const bodyHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const headers = Object.fromEntries([...input.response.headers.entries()].filter(([name]) =>
    ["content-type", "date", "etag", "last-modified", "retry-after"].includes(name.toLowerCase()),
  ));
  await env.DB.prepare(
    `INSERT INTO raw_http_bodies (
      id, run_id, query_id, purpose, source_url, status_code, headers_json,
      body, body_hash, captured_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    input.runId ?? null,
    input.queryId ?? null,
    input.purpose,
    input.sourceUrl,
    input.response.status,
    JSON.stringify(headers),
    body,
    bodyHash,
    capturedAt,
    expiryIso(Number(env.RAW_RETENTION_DAYS)),
  ).run();
}

export async function recordDiagnostic(
  env: Env,
  input: { runId?: string; queryId?: string; severity: string; code: string; detail: string },
): Promise<void> {
  const now = new Date().toISOString();
  if (input.code === "cache-purge-failed") {
    const admitted = await env.DB.prepare(`INSERT INTO system_state(key,value_json,updated_at) VALUES('purge-diagnostic','{}',?)
      ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at WHERE updated_at < ?`)
      .bind(now,new Date(Date.now()-60_000).toISOString()).run();
    if (!admitted.meta.changes) return;
  }
  await env.DB.prepare(
    `INSERT INTO diagnostic_events (
      id, run_id, query_id, severity, code, detail, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    input.runId ?? null,
    input.queryId ?? null,
    input.severity,
    input.code,
    input.detail.slice(0, 4000),
    now,
    expiryIso(Number(env.DIAGNOSTIC_RETENTION_DAYS)),
  ).run();
}

export function capacityState(bytes: number, limit: number, previous: RetentionState, growth: number): RetentionState {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isSafeInteger(limit) || limit <= 0) {
    return { ...previous, pause_full: true, retain_raw: false,
      warning: "D1 capacity could not be measured. Full audits and new raw captures are paused." };
  }
  const ratio = bytes / limit;
  const pause = bytes + growth >= limit * 0.9;
  return {
    measured_bytes: bytes, measured_at: new Date().toISOString(), projected_growth_bytes: growth,
    retain_raw: ratio < 0.85, pause_full: pause, capacity_ratio: Number(ratio.toFixed(4)),
    last_pruned_at: previous.last_pruned_at,
    warning: pause ? "Measured or projected D1 usage reaches 90%. Full audits are paused."
      : ratio >= 0.85 ? "D1 usage reached 85%. New raw captures are disabled."
      : ratio >= 0.7 ? "D1 usage reached 70%. Expired internal data is eligible for verified cleanup." : undefined,
  };
}

export async function enforceRetention(env: Env, afterCleanup = false): Promise<RetentionState> {
  const measurement = await env.DB.prepare(
    "SELECT key,value_json FROM system_state WHERE key IN ('retention','full-growth')",
  ).all<{key:string;value_json:string}>();
  const values = new Map(measurement.results.map(row => [row.key,row.value_json]));
  const previous: RetentionState = JSON.parse(values.get("retention") ?? '{"capacity_ratio":0}');
  const bytes = measurement.meta.size_after;
  const growth = Number(values.get("full-growth"));
  const state = capacityState(bytes, Number(env.D1_CAPACITY_BYTES), previous,
    Number.isSafeInteger(growth) && growth > 0 ? growth : 0);
  const now = new Date().toISOString();
  if (afterCleanup) state.last_pruned_at = now;
  await env.DB.prepare(
    "INSERT INTO system_state(key,value_json,updated_at) VALUES('retention',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at",
  ).bind(JSON.stringify(state),now).run();
  const limit = Number(env.D1_CAPACITY_BYTES);
  if (!afterCleanup && Number.isSafeInteger(limit) && limit > 0 && Number.isSafeInteger(bytes) && bytes >= limit * 0.7) {
    await env.SCAN_QUEUE.send({kind:"prune-retention",cutoff:now});
  }
  return state;
}

// Only a successfully published routine full run supplies a growth sample.
export async function recordFullGrowth(env: Env, runId: string): Promise<void> {
  const sample = await env.DB.prepare("SELECT value_json FROM system_state WHERE key=?")
    .bind("full-start:"+runId).all<{value_json:string}>();
  const start = Number(sample.results[0]?.value_json);
  const growth = sample.meta.size_after - start;
  if (!Number.isSafeInteger(growth) || start <= 0 || growth <= 0) return;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO system_state(key,value_json,updated_at) VALUES('full-growth',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
      .bind(String(growth),new Date().toISOString()),
    env.DB.prepare("DELETE FROM system_state WHERE key=?").bind("full-start:"+runId),
  ]);
  await enforceRetention(env);
}

interface PruneCursor {
  cutoff:string; expires:string; row:number; bytes:number; raw:number; diagnostics:number;
  verifiedRun?:string; eligible?:boolean; done?:boolean;
}

async function exportsIntact(env: Env, runId: string): Promise<boolean> {
  const files = await env.DB.prepare(`SELECT a.id,a.content_hash,a.content_storage,a.content FROM report_artifacts a
    JOIN runs r ON r.id=a.run_id WHERE r.id=? AND r.status='complete' AND r.report_materialized=1
    AND a.artifact_type IN ('markdown','csv','json')`).bind(runId)
    .all<Parameters<typeof loadReportArtifactContent>[1]>();
  if (files.results.length !== 3) return false;
  try {
    for (const file of files.results) await loadReportArtifactContent(env,file);
  } catch (error) {
    if (isD1DailyQuotaError(error) || !(error instanceof Error && error.message.includes("failed hash verification"))) throw error;
    console.warn(JSON.stringify({event:"retention-integrity-blocked",run_id:runId}));
    return false;
  }
  return true;
}

/** One sequential queue consumer. Commit deletion and cursor together before sending the continuation. */
export async function pruneRetention(env: Env, cutoff: string): Promise<boolean> {
  const saved = await env.DB.prepare("SELECT value_json FROM system_state WHERE key='prune-progress'").first<string>("value_json");
  let cursor: PruneCursor = saved ? JSON.parse(saved) : {cutoff,expires:"",row:0,bytes:0,raw:0,diagnostics:0};
  if (cursor.cutoff > cutoff) return false;
  if (cursor.cutoff < cutoff) cursor = {cutoff,expires:"",row:0,bytes:0,raw:0,diagnostics:0};
  if (!cursor.done) {
    const rows = await env.DB.prepare(`SELECT rowid AS rid,run_id,expires_at,length(CAST(body AS BLOB)) AS bytes
      FROM raw_http_bodies WHERE expires_at < ? AND (expires_at,rowid) > (?,?)
      ORDER BY expires_at,rowid LIMIT 100`).bind(cutoff,cursor.expires,cursor.row)
      .all<{rid:number;run_id:string|null;expires_at:string;bytes:number}>();
    const runId = rows.results[0]?.run_id;
    if (runId && cursor.verifiedRun !== runId) {
      cursor.verifiedRun = runId;
      cursor.eligible = await exportsIntact(env,runId);
    }
    const ids:number[] = [];
    for (const row of rows.results) {
      if (row.run_id !== runId) break;
      cursor.expires = row.expires_at;
      cursor.row = row.rid;
      if (runId && cursor.eligible) { ids.push(row.rid); cursor.bytes += row.bytes; }
    }
    const diagnostics = await env.DB.prepare("SELECT rowid AS rid FROM diagnostic_events WHERE expires_at < ? ORDER BY expires_at LIMIT 100")
      .bind(cutoff).all<{rid:number}>();
    cursor.raw += ids.length;
    cursor.diagnostics += diagnostics.results.length;
    cursor.done = !rows.results.length && diagnostics.results.length < 100;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM raw_http_bodies WHERE rowid IN (SELECT value FROM json_each(?)) AND run_id=? AND expires_at<?")
        .bind(JSON.stringify(ids),runId ?? null,cutoff),
      env.DB.prepare("DELETE FROM diagnostic_events WHERE rowid IN (SELECT value FROM json_each(?)) AND expires_at<?")
        .bind(JSON.stringify(diagnostics.results.map(row=>row.rid)),cutoff),
      env.DB.prepare("INSERT INTO system_state(key,value_json,updated_at) VALUES('prune-progress',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
        .bind(JSON.stringify(cursor),new Date().toISOString()),
    ]);
  }
  if (!cursor.done) {
    await env.SCAN_QUEUE.send({kind:"prune-retention",cutoff});
    return false;
  }
  const state = await enforceRetention(env,true);
  console.log(JSON.stringify({event:"retention-complete",...cursor,measured_bytes:state.measured_bytes}));
  return true;
}
