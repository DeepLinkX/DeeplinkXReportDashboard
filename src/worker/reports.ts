import { NOISE_TERMS, normalize, semanticText, sha256Hex, stableJson } from "../shared/catalog.js";
import type { RecommendationClass } from "../shared/types.js";
import { storeReportArtifact, loadReportArtifactContent } from "./artifacts.js";
import {
  aggregateCompetitors,
  ensureCompetitorClassifications,
  type CompetitorRow,
} from "./competitors.js";

interface RunRow {
  id: string;
  profile: "pulse" | "full" | "legacy-mixed";
  catalog_version: string;
  report_date: string;
  requested_depth: number;
  status: string;
  query_count: number;
  completed_count: number;
  failed_count: number;
  trigger_source: string;
  created_at: string;
  report_materialized: number;
}

interface QueryRow {
  run_id: string;
  query_id: string;
  query: string;
  lane: string;
  product_area: string;
  expression_type: string;
  product_fit: string;
  tags_json: string;
  sources_json: string;
  definition_hash: string;
  requested_depth: number;
  actual_depth: number;
  rank: number | null;
  pages_scanned: number;
  exhausted: number;
  status: string;
  retry_count: number;
  packages_json: string;
  error_code: string | null;
}

interface SnapshotRow {
  published_version: string | null;
  published_at: string | null;
  published_description: string | null;
  published_topics_json: string;
  repository_version: string | null;
  repository_description: string | null;
  points: number | null;
  max_points: number | null;
  likes: number | null;
  downloads_30d: number | null;
  captured_at: string;
}

interface RecommendationRow {
  query_id: string;
  class: RecommendationClass;
  priority: number;
  rationale: string;
  evidence_json: string;
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function percent(value: number, total: number): string {
  return total ? `${((value / total) * 100).toFixed(1)}%` : "0.0%";
}

function rankLabel(row: QueryRow): string {
  if (row.status === "failed") return "INCOMPLETE";
  if (row.rank !== null) return `#${row.rank}`;
  if (row.exhausted) return `Not found (results exhausted after ${row.actual_depth})`;
  return `Not found in top ${row.requested_depth}`;
}

function phraseCovered(query: string, text: string): boolean {
  const queryTokens = semanticText(query.replace(/\b(?:sdk|topic):\w+\b/gi, ""))
    .split(" ")
    .filter((token) => token.length > 1 && !["app", "link"].includes(token));
  const haystack = new Set(semanticText(text).split(" "));
  return queryTokens.length > 0 && queryTokens.every((token) => haystack.has(token));
}

export function recommendation(
  query: QueryRow,
  publishedText: string,
  repositoryText: string,
): Omit<RecommendationRow, "query_id"> {
  const isNoise = query.product_fit !== "high" || NOISE_TERMS.has(normalize(query.query));
  if (query.rank !== null && query.rank <= 3 && query.product_fit === "high") {
    return {
      class: "protect",
      priority: 10 + query.rank,
      rationale: "High-fit compact query currently ranks in the top three.",
      evidence_json: JSON.stringify({ rank: query.rank, completed_depth: query.requested_depth }),
    };
  }
  if (isNoise) {
    return {
      class: "noise",
      priority: 90,
      rationale: "Broad wording is ambiguous across unrelated package categories.",
      evidence_json: JSON.stringify({ product_fit: query.product_fit, rank: query.rank }),
    };
  }
  if (["provider", "navigation", "action", "store"].includes(query.lane) && !phraseCovered(query.query, repositoryText)) {
    return {
      class: "capability gap",
      priority: query.rank === null ? 30 : 40,
      rationale: "Repository evidence supports this area, but the compact phrase is not covered by package landing metadata.",
      evidence_json: JSON.stringify({ sources: JSON.parse(query.sources_json), rank: query.rank }),
    };
  }
  if (!phraseCovered(query.query, publishedText)) {
    return {
      class: "metadata gap",
      priority: query.rank === null ? 20 : 35,
      rationale: "The compact phrase is absent from the published package name, description, and topics.",
      evidence_json: JSON.stringify({ rank: query.rank, published_metadata_match: false }),
    };
  }
  return {
    class: "authority gap",
    priority: query.rank === null ? 25 : 45 + Math.min(query.rank, 40),
    rationale: "The phrase appears in published metadata, but other packages rank ahead or DeeplinkX is absent at the completed depth.",
    evidence_json: JSON.stringify({ rank: query.rank, completed_depth: query.requested_depth, published_metadata_match: true }),
  };
}

function coverage(queries: QueryRow[]): { total: number; top_1: number; top_3: number; top_10: number } {
  const core = queries.filter((query) => query.lane === "compact-core" && query.status === "complete");
  return {
    total: core.length,
    top_1: core.filter((query) => query.rank === 1).length,
    top_3: core.filter((query) => query.rank !== null && query.rank <= 3).length,
    top_10: core.filter((query) => query.rank !== null && query.rank <= 10).length,
  };
}

function matrixRows(queries: QueryRow[], tagName: "provider" | "store"): Array<{ name: string; visible: number; best: number | null; queries: number }> {
  const grouped = new Map<string, QueryRow[]>();
  for (const query of queries) {
    const tag = (JSON.parse(query.tags_json) as Record<string, string>)[tagName];
    if (!tag) continue;
    grouped.set(tag, [...(grouped.get(tag) ?? []), query]);
  }
  return [...grouped.entries()].map(([name, rows]) => {
    const ranks = rows.flatMap((row) => row.rank === null ? [] : [row.rank]);
    return { name, visible: ranks.length, best: ranks.length ? Math.min(...ranks) : null, queries: rows.length };
  }).sort((left, right) => left.name.localeCompare(right.name));
}

function renderMarkdown(
  run: RunRow,
  queries: QueryRow[],
  snapshot: SnapshotRow | null,
  competitors: CompetitorRow[],
  recommendations: RecommendationRow[],
): string {
  const title = run.profile === "pulse" ? "Release Pulse" : run.profile === "full" ? "Full Audit" : "Legacy Snapshot";
  const counts = coverage(queries);
  const providerRows = matrixRows(queries, "provider");
  const storeRows = matrixRows(queries, "store");
  const lines = [
    `# DeeplinkX pub.dev Visibility ${title} — ${run.report_date}`,
    "",
    `Status: **${run.failed_count ? "Incomplete" : "Complete"}**`,
    "",
    "## Method and boundaries",
    "",
    `- Profile: \`${run.profile}\`; requested depth: top ${run.requested_depth}.`,
    `- Catalog: \`${run.catalog_version}\`; ${run.query_count} compact developer searches.`,
    `- Completed queries: ${run.completed_count}; permanently failed queries: ${run.failed_count}.`,
    "- Rank is bounded pub.dev visibility. It is not search volume, traffic, conversion, popularity, revenue, or business demand.",
    "- Failed queries are marked `INCOMPLETE`; they are never converted into missing ranks.",
    "",
    "## Package snapshot",
    "",
    "| Signal | Published | Repository checkout |",
    "| --- | ---: | ---: |",
    `| Version | \`${snapshot?.published_version ?? "not captured"}\` | \`${snapshot?.repository_version ?? "not captured"}\` |`,
    `| Published at | ${snapshot?.published_at ?? "not captured"} | — |`,
    `| Pub points | ${snapshot?.points ?? "not captured"}${snapshot?.max_points === null || snapshot?.max_points === undefined ? "" : ` / ${snapshot.max_points}`} | — |`,
    `| Likes | ${snapshot?.likes ?? "not captured"} | — |`,
    `| 30-day downloads | ${snapshot?.downloads_30d ?? "not captured"} | — |`,
    "",
    "## Compact-core coverage",
    "",
    "| Threshold | Visible queries | Coverage |",
    "| --- | ---: | ---: |",
    `| Top 1 | ${counts.top_1} / ${counts.total} | ${percent(counts.top_1, counts.total)} |`,
    `| Top 3 | ${counts.top_3} / ${counts.total} | ${percent(counts.top_3, counts.total)} |`,
    `| Top 10 | ${counts.top_10} / ${counts.total} | ${percent(counts.top_10, counts.total)} |`,
    "",
    "## Structured-query visibility",
    "",
    "| Expression | Type | Result |",
    "| --- | --- | ---: |",
    ...queries.filter((query) => query.lane === "structured").map((query) => `| \`${query.query}\` | ${query.expression_type} | ${rankLabel(query)} |`),
    "",
    "## Provider visibility",
    "",
    "| Provider | Visible queries | Best rank | Query count |",
    "| --- | ---: | ---: | ---: |",
    ...(providerRows.length ? providerRows.map((row) => `| ${row.name} | ${row.visible} | ${row.best === null ? "—" : `#${row.best}`} | ${row.queries} |`) : ["| — | 0 | — | 0 |"]),
    "",
    "## Store visibility",
    "",
    "| Store | Visible queries | Best rank | Query count |",
    "| --- | ---: | ---: | ---: |",
    ...(storeRows.length ? storeRows.map((row) => `| ${row.name} | ${row.visible} | ${row.best === null ? "—" : `#${row.best}`} | ${row.queries} |`) : ["| — | 0 | — | 0 |"]),
    "",
    "## Navigation visibility",
    "",
    "| Provider | Capability | Query | Result |",
    "| --- | --- | --- | ---: |",
    ...queries.filter((query) => (JSON.parse(query.tags_json) as Record<string, string>).capability).map((query) => {
      const tags = JSON.parse(query.tags_json) as Record<string, string>;
      return `| ${tags.provider ?? "—"} | ${tags.capability ?? "—"} | \`${query.query}\` | ${rankLabel(query)} |`;
    }),
    "",
    "## Competitor analysis",
    "",
    "Frequency is the number of this run's bounded queries where a package appeared; it is not market share.",
    "",
    "| Package | Query appearances | Best | Median | Relevant category |",
    "| --- | ---: | ---: | ---: | --- |",
    ...competitors.slice(0, 100).map((row) => `| [${row.package_name}](https://pub.dev/packages/${row.package_name}) | ${row.occurrence_count} | #${row.best_rank} | ${row.median_rank} | ${row.category} |`),
    "",
    "## Prioritized recommendations",
    "",
    "| Class | Query | Result | Evidence-based rationale |",
    "| --- | --- | ---: | --- |",
    ...recommendations.slice(0, 100).map((item) => {
      const query = queries.find((row) => row.query_id === item.query_id)!;
      return `| ${item.class} | \`${query.query}\` | ${rankLabel(query)} | ${item.rationale} |`;
    }),
    "",
    "## Complete normalized result appendix",
    "",
    "| Query ID | Query | Lane | Result | Actual depth | Pages | Exhausted |",
    "| --- | --- | --- | ---: | ---: | ---: | --- |",
    ...queries.map((query) => `| \`${query.query_id}\` | \`${query.query.replaceAll("|", "\\|")}\` | ${query.lane} | ${rankLabel(query)} | ${query.actual_depth} | ${query.pages_scanned} | ${query.exhausted ? "yes" : "no"} |`),
    "",
  ];
  return `${lines.join("\n")}\n`;
}

function reportJson(
  run: RunRow,
  queries: QueryRow[],
  snapshot: SnapshotRow | null,
  competitors: CompetitorRow[],
  recommendations: RecommendationRow[],
): string {
  return `${JSON.stringify({
    schema_version: 3,
    run,
    package_snapshot: snapshot ? { ...snapshot, published_topics: JSON.parse(snapshot.published_topics_json) } : null,
    coverage: coverage(queries),
    queries: queries.map((query) => ({
      ...query,
      tags: JSON.parse(query.tags_json),
      sources: JSON.parse(query.sources_json),
      packages: JSON.parse(query.packages_json),
      tags_json: undefined,
      sources_json: undefined,
      packages_json: undefined,
    })),
    competitors,
    recommendations: recommendations.map((item) => ({ ...item, evidence: JSON.parse(item.evidence_json), evidence_json: undefined })),
    interpretation: "Ranks are bounded pub.dev visibility, not volume, traffic, conversion, popularity, revenue, or demand.",
  }, null, 2)}\n`;
}

function reportCsv(queries: QueryRow[]): string {
  const headers = ["query_id", "query", "lane", "product_area", "expression_type", "product_fit", "rank", "requested_depth", "actual_depth", "pages_scanned", "exhausted", "status", "retry_count"];
  const rows = queries.map((query) => headers.map((header) => csvCell(query[header as keyof QueryRow])).join(","));
  return `${headers.join(",")}\n${rows.join("\n")}\n`;
}

async function storeArtifact(
  env: Env,
  runId: string,
  type: "markdown" | "csv" | "json",
  filename: string,
  contentType: string,
  content: string,
): Promise<void> {
  const now = new Date().toISOString();
  await storeReportArtifact(env, {
    id: `${runId}:${type}`, runId, type, filename, contentType, content,
    contentHash: await sha256Hex(content), createdAt: now,
  });
}


type ArtifactType = "markdown" | "csv" | "json";
const formats: ArtifactType[] = ["markdown", "csv", "json"];
type Phase = "fingerprint" | "prepare" | "markdown" | "csv" | "json" | "publish" | "classify" | "intelligence" | "done";
interface FinalizationState {
  version: 1; revision: number; mode: "routine" | "publication_only"; phase: Phase;
  inputHash?: string; preparationHash?: string; publication?: Record<string, unknown>;
  verified: Partial<Record<ArtifactType, string>>; blocked?: string;
}
interface ArtifactRow { id: string; artifact_type: ArtifactType; content: string; content_hash: string; content_storage: "inline" | "chunked"; }
export class FinalizationError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}
class CheckpointConflict extends Error {}
const stateKey = (id: string) => `finalize:${id}`;
async function readState(env: Env, id: string): Promise<FinalizationState | null> {
  const row = await env.DB.prepare("SELECT value_json FROM system_state WHERE key=?").bind(stateKey(id)).first<{value_json:string}>();
  return row ? JSON.parse(row.value_json) as FinalizationState : null;
}
async function initialState(env: Env, id: string): Promise<FinalizationState> {
  await env.DB.prepare("INSERT OR IGNORE INTO system_state(key,value_json,updated_at) VALUES(?,?,?)")
    .bind(stateKey(id), JSON.stringify({version:1,revision:0,mode:"routine",phase:"fingerprint",verified:{}}), new Date().toISOString()).run();
  return (await readState(env,id))!;
}
async function saveState(env: Env, id: string, previous: FinalizationState, next: FinalizationState): Promise<void> {
  next.revision = previous.revision + 1;
  const changed = await env.DB.prepare("UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND json_extract(value_json,'$.revision')=?")
    .bind(JSON.stringify(next),new Date().toISOString(),stateKey(id),previous.revision).run();
  if (!changed.meta.changes) throw new CheckpointConflict("Finalization checkpoint changed; retry the saved phase.");
}
async function inputs(env: Env, id: string) {
  const run = await env.DB.prepare("SELECT * FROM runs WHERE id=?").bind(id).first<RunRow>();
  if (!run) throw new FinalizationError("Unknown run.",404);
  const queries = (await env.DB.prepare("SELECT * FROM run_queries WHERE run_id=? ORDER BY lane,query,query_id").bind(id).all<QueryRow>()).results;
  if (!run.query_count || queries.length !== run.query_count || queries.some(q=> !["complete","failed"].includes(q.status))) throw new FinalizationError("The saved scan has missing or nonterminal queries.");
  const snapshot = await env.DB.prepare("SELECT * FROM package_snapshots WHERE run_id=? ORDER BY captured_at DESC LIMIT 1").bind(id).first<SnapshotRow>();
  const completed = queries.filter(q=>q.status==="complete").length;
  return {run,queries,snapshot,completed,failed:queries.length-completed};
}
async function fingerprint(env: Env, data: Awaited<ReturnType<typeof inputs>>): Promise<string> {
  const {run,queries,snapshot}=data;
  const positions = (await env.DB.prepare("SELECT query_id,package_name,position,page FROM search_positions WHERE run_id=? ORDER BY query_id,package_name").bind(run.id).all()).results;
  const observations = queries.map(q=>Object.fromEntries(Object.entries(q).filter(([key])=> !["retry_count","error_code","error_message","updated_at","started_at","completed_at"].includes(key))));
  return sha256Hex(JSON.stringify({run:{id:run.id,profile:run.profile,report_date:run.report_date,catalog_version:run.catalog_version,requested_depth:run.requested_depth,query_count:run.query_count},observations,positions,snapshot}));
}
async function prepared(env: Env,id:string) {
  const recommendations=(await env.DB.prepare("SELECT query_id,class,priority,rationale,evidence_json FROM recommendations WHERE run_id=? ORDER BY priority,query_id").bind(id).all<RecommendationRow>()).results;
  const competitors=(await env.DB.prepare("SELECT package_name,occurrence_count,best_rank,median_rank,category FROM competitors WHERE run_id=? ORDER BY occurrence_count DESC,best_rank,package_name").bind(id).all<CompetitorRow>()).results;
  return {recommendations,competitors};
}
async function prepare(env: Env, data: Awaited<ReturnType<typeof inputs>>) {
  const {run,queries,snapshot}=data;
  const published=`${env.PACKAGE_NAME} ${snapshot?.published_description ?? ""} ${JSON.parse(snapshot?.published_topics_json ?? "[]").join(" ")}`;
  const repository=`${env.PACKAGE_NAME} ${snapshot?.repository_description ?? ""}`;
  const expected = {recommendations:queries.filter(q=>q.status==="complete").map(q=>({query_id:q.query_id,...recommendation(q,published,repository)})).sort((a,b)=>a.priority-b.priority||a.query_id.localeCompare(b.query_id)),competitors:await aggregateCompetitors(env,run.id)};
  const existing = await prepared(env,run.id);
  for (const [key,idKey] of [["recommendations","query_id"],["competitors","package_name"]] as const) {
    const expectedRows = new Map<string,string>(expected[key].map(row=>[String((row as unknown as Record<string,unknown>)[idKey]),stableJson(row)]));
    for (const row of existing[key]) if (expectedRows.get(String((row as unknown as Record<string,unknown>)[idKey])) !== stableJson(row)) throw new FinalizationError(`Conflicting saved ${key}; historical evidence was preserved.`);
  }
  const recommendationIds=new Set(existing.recommendations.map(row=>row.query_id));
  const competitorIds=new Set(existing.competitors.map(row=>row.package_name));
  const statements = expected.recommendations.filter(row=>!recommendationIds.has(row.query_id)).map(r=>env.DB.prepare("INSERT OR IGNORE INTO recommendations(run_id,query_id,class,priority,rationale,evidence_json) VALUES(?,?,?,?,?,?)").bind(run.id,r.query_id,r.class,r.priority,r.rationale,r.evidence_json));
  statements.push(...expected.competitors.filter(row=>!competitorIds.has(row.package_name)).map(c=>env.DB.prepare("INSERT OR IGNORE INTO competitors(run_id,package_name,occurrence_count,best_rank,median_rank,category) VALUES(?,?,?,?,?,?)").bind(run.id,c.package_name,c.occurrence_count,c.best_rank,c.median_rank,c.category)));
  for(let offset=0;offset<statements.length;offset+=75) await env.DB.batch(statements.slice(offset,offset+75));
  if(stableJson(await prepared(env,run.id))!==stableJson(expected)) throw new FinalizationError("Preparation records do not match the saved scan.");
  return sha256Hex(stableJson(expected));
}

export async function requestFinalization(env: Env, id: string): Promise<"accepted"|"complete"> {
  const run=await env.DB.prepare("SELECT status,report_materialized FROM runs WHERE id=?").bind(id).first<{status:string;report_materialized:number}>();
  if(!run) throw new FinalizationError("Unknown run.",404);
  if(run.status==="complete"&&run.report_materialized) return "complete";
  if(run.report_materialized || !["running","incomplete","finalizing","queued"].includes(run.status)) throw new FinalizationError("This run is not eligible for publication recovery.");
  const data=await inputs(env,id);
  if(data.failed) throw new FinalizationError("Recovery requires every query to be complete.");
  for(let attempt=0;attempt<5;attempt++) {
    const state=await readState(env,id)??await initialState(env,id);
    if(state.blocked) throw new FinalizationError(state.blocked);
    try {await saveState(env,id,state,{...state,mode:"publication_only"});break;}
    catch(error) {if(!(error instanceof CheckpointConflict)||attempt===4)throw error;}
  }
  try {await env.SCAN_QUEUE.send({kind:"finalize-run",runId:id});}
  catch {throw new FinalizationError("Finalization could not be queued. Retry with the same Idempotency-Key.",503);}
  await env.DB.prepare("UPDATE runs SET status='finalizing' WHERE id=? AND report_materialized=0").bind(id).run();
  return "accepted";
}

export async function finalizeRun(env: Env, id: string, attempt = 1): Promise<{pending:boolean;published:boolean;followup?:"intelligence"}> {
  const run=await env.DB.prepare("SELECT report_materialized FROM runs WHERE id=?").bind(id).first<{report_materialized:number}>();
  if(!run) throw new FinalizationError("Unknown run.",404);
  let state=await readState(env,id);
  if(!state&&run.report_materialized) return {pending:false,published:false};
  state??=await initialState(env,id);
  if(state.blocked||state.phase==="done")return {pending:false,published:false};
  const next:FinalizationState={...state,verified:{...state.verified}};
  let bytes:number|undefined;
  console.log(JSON.stringify({event:"finalization-start",run_id:id,phase:state.phase,attempt}));
  try {
    if(state.phase==="classify"||state.phase==="intelligence") {
      // Recheck the monotonic recovery flag immediately before optional scheduling.
      const current=await readState(env,id);
      if(current?.revision!==state.revision)throw new CheckpointConflict("Recovery mode changed.");
      if(state.mode==="routine") {
        if(state.phase==="classify") {
          const profile=await env.DB.prepare("SELECT profile FROM runs WHERE id=?").bind(id).first<{profile:string}>();
          if(profile?.profile==="full")await ensureCompetitorClassifications(env,id);
        } else {
          const published=await env.DB.prepare("SELECT status FROM runs WHERE id=?").bind(id).first<{status:string}>();
          if(published?.status==="complete")return {pending:false,published:false,followup:"intelligence"};
        }
      }
      next.phase=state.mode==="publication_only"||state.phase==="intelligence"?"done":"intelligence";
    } else {
      const data=await inputs(env,id);
      if(state.mode==="publication_only"&&data.failed)throw new FinalizationError("Recovery observations are no longer fully complete.");
      if(state.phase==="fingerprint") {
        const hash=await fingerprint(env,data);
        if(state.inputHash&&state.inputHash!==hash)throw new FinalizationError("Saved report inputs changed.");
        next.inputHash=hash;next.phase="prepare";
      } else if(state.phase==="prepare") {
        next.preparationHash=await prepare(env,data);next.phase="markdown";
      } else if(state.phase==="publish") {
        if(await fingerprint(env,data)!==state.inputHash)throw new FinalizationError("Saved report inputs changed before publication.");
        if(await sha256Hex(stableJson(await prepared(env,id)))!==state.preparationHash)throw new FinalizationError("Prepared report records changed.");
        const manifest=(await env.DB.prepare("SELECT artifact_type,content_hash FROM report_artifacts WHERE run_id=? AND artifact_type IN ('markdown','csv','json')").bind(id).all<{artifact_type:ArtifactType;content_hash:string}>()).results;
        if(formats.some(type=>!state.verified[type]||manifest.find(r=>r.artifact_type===type)?.content_hash!==state.verified[type]))throw new FinalizationError("Verified artifact manifest changed.");
        if(!state.publication)throw new FinalizationError("Publication metadata is missing.");
        next.phase=state.mode==="publication_only"?"done":"classify";next.revision=state.revision+1;
        const p=state.publication;
        const result=await env.DB.batch([
          env.DB.prepare("UPDATE runs SET status=?,effective_depth=?,completed_count=?,failed_count=?,completed_at=?,updated_at=?,error_summary=?,report_materialized=1 WHERE id=? AND report_materialized=0 AND EXISTS(SELECT 1 FROM system_state WHERE key=? AND json_extract(value_json,'$.revision')=?)").bind(p.status,p.effective_depth,p.completed_count,p.failed_count,p.completed_at,p.updated_at,p.error_summary,id,stateKey(id),state.revision),
          env.DB.prepare("UPDATE system_state SET value_json=?,updated_at=? WHERE key=? AND json_extract(value_json,'$.revision')=?").bind(JSON.stringify(next),new Date().toISOString(),stateKey(id),state.revision),
        ]);
        if(!result[1].meta.changes)throw new CheckpointConflict("Publication checkpoint changed.");
        console.log(JSON.stringify({event:"finalization-complete",run_id:id,phase:state.phase,attempt}));
        return {pending:next.phase!=="done",published:true};
      } else {
        const type=state.phase;
        const artifact=await env.DB.prepare("SELECT id,artifact_type,content,content_hash,content_storage FROM report_artifacts WHERE run_id=? AND artifact_type=?").bind(id,type).first<ArtifactRow>();
        if(artifact) {
          const content=await loadReportArtifactContent(env,artifact);bytes=new TextEncoder().encode(content).byteLength;
          next.verified[type]=artifact.content_hash;
          next.phase=formats[formats.indexOf(type)+1]??"publish";
          if(type==="json"&&!next.publication)throw new FinalizationError("Existing JSON has no frozen publication metadata; inspect before recovery.");
        } else {
          if(type==="json"&&!state.publication) {
            const timestamp=new Date().toISOString();
            await saveState(env,id,state,{...next,publication:{report_materialized:1,status:data.failed?"incomplete":"complete",effective_depth:data.run.requested_depth,completed_count:data.completed,failed_count:data.failed,completed_at:timestamp,updated_at:timestamp,error_summary:data.failed?`${data.failed} query messages failed; failed rows remain INCOMPLETE.`:null}});
            return {pending:true,published:false};
          }
          const saved=await prepared(env,id);
          if(await sha256Hex(stableJson(saved))!==state.preparationHash)throw new FinalizationError("Prepared report records changed.");
          const projected={...data.run,...state.publication};
          const content=type==="markdown"?renderMarkdown({...data.run,completed_count:data.completed,failed_count:data.failed},data.queries,data.snapshot,saved.competitors,saved.recommendations):type==="csv"?reportCsv(data.queries):reportJson(projected,data.queries,data.snapshot,saved.competitors,saved.recommendations);
          bytes=new TextEncoder().encode(content).byteLength;
          const base=`pubdev_keyword_visibility_${data.run.profile}_${data.run.report_date}`;
          await storeArtifact(env,id,type,`${base}.${type==="markdown"?"md":type}`,type==="json"?"application/json; charset=utf-8":`text/${type==="markdown"?"markdown":"csv"}; charset=utf-8`,content);
          // Stay on this phase: the next delivery validates the persisted bytes.
        }
      }
    }
    await saveState(env,id,state,next);
    console.log(JSON.stringify({event:"finalization-complete",run_id:id,phase:state.phase,attempt,bytes}));
    return {pending:next.phase!=="done",published:false};
  } catch(error) {
    if(error instanceof FinalizationError || (error instanceof Error&&/hash verification/.test(error.message))) {
      const reason=(error as Error).message;
      await saveState(env,id,state,{...next,blocked:reason});
      await env.DB.prepare("UPDATE runs SET status='incomplete',error_summary=? WHERE id=? AND report_materialized=0").bind(reason,id).run();
    }
    throw error;
  }
}

export async function finishIntelligencePhase(env:Env,id:string):Promise<void> {
  const state=await readState(env,id);
  if(state?.phase==="intelligence")await saveState(env,id,state,{...state,phase:"done"});
}
