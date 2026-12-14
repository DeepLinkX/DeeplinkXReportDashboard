import {applyD1Migrations,env} from "cloudflare:test";
import {beforeAll,afterEach,it,expect,vi} from "vitest";
import {capacityState,enforceRetention,pruneRetention,recordDiagnostic} from "../src/worker/retention.js";
import {sha256Hex} from "../src/shared/catalog.js";
import {scanQuery} from "../src/worker/scanner.js";
import {markDeadLetter} from "../src/worker/run-service.js";
import {markCompetitorsDirty,consumeCompetitorPurge} from "../src/worker/cache.js";
import {handleUncachedApi} from "../src/worker/api.js";
import {recoverWorkflow,workflowHealth} from "../src/worker/workflows.js";
import {storeCatalog} from "../src/worker/catalog-store.js";
import catalog from "../catalog/catalog-v3.json";

vi.mock("../src/worker/pubdev.js",async original=>({...await original<typeof import("../src/worker/pubdev.js")>(),beforePubdevRequest:vi.fn()}));
beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);
  await storeCatalog(env,catalog,true);
});
afterEach(()=>vi.restoreAllMocks());

async function run(id:string,published:boolean) {
  await env.DB.prepare(`INSERT INTO runs(id,profile,catalog_version,report_date,requested_depth,trigger_source,idempotency_key,status,query_count,created_at,updated_at,report_materialized)
    VALUES(?,'pulse',?,'2026-01-01',10,'test',?,?,2,'2026-01-01','2026-01-01',?)`)
    .bind(id,catalog.catalog_version,id,published?"complete":"queued",Number(published)).run();
}

it("uses measured storage, projects growth, and fails closed on missing metadata",async()=>{
  const initial={capacity_ratio:0,retain_raw:true,pause_full:false};
  const state=capacityState(413507584,524288000,initial,0);
  expect(state).toMatchObject({capacity_ratio:0.7887,pause_full:false,retain_raw:true});
  expect(capacityState(850,1000,state,0)).toMatchObject({retain_raw:false,pause_full:false});
  expect(capacityState(800,1000,state,100)).toMatchObject({pause_full:true});
  expect(capacityState(0,1000,state,0)).toMatchObject({capacity_ratio:0.7887,pause_full:true,retain_raw:false});
  const result=await enforceRetention(env);
  expect(result.measured_bytes).toBeGreaterThan(0);
  expect(result.pause_full).toBe(false);
});

it("only prunes expired raw rows backed by three verified exports, preserving unassociated and active work",async()=>{
  const send=vi.spyOn(env.SCAN_QUEUE,"send").mockResolvedValue(undefined);
  for(const id of ["good","bad","active","unassociated"]) {
    if(id!=="unassociated") await run(id,id!=="active");
    if(id==="good"||id==="bad")for(const type of ["json","csv","markdown"]){
      const hash=await sha256Hex(id==="bad" && type==="csv"?"wrong":"ok");
      await env.DB.prepare(`INSERT INTO report_artifacts(id,run_id,artifact_type,filename,content_type,content,content_hash,created_at)
        VALUES(?,?,?,?,'text/plain','ok',?,'2025-01-01')`).bind(id+type,id,type,id+type,hash).run();
    }
    await env.DB.prepare(`INSERT INTO raw_http_bodies(id,run_id,purpose,source_url,status_code,headers_json,body,body_hash,captured_at,expires_at)
      VALUES(?,?,'test','url',200,'{}','ok','hash','2025-01-01','2025-02-01')`).bind(id,id==="unassociated"?null:id).run();
  }
  const cutoff="2026-01-01";
  send.mockRejectedValueOnce(new Error("temporary dispatch failure"));
  await expect(pruneRetention(env,cutoff)).rejects.toThrow("temporary");
  for(let i=0;i<6 && !await pruneRetention(env,cutoff);i++) { /* replay checkpoint */ }
  expect((await env.DB.prepare("SELECT id FROM raw_http_bodies WHERE purpose='test' ORDER BY id").all()).results)
    .toEqual([{id:"active"},{id:"bad"},{id:"unassociated"}]);
  const progress=await env.DB.prepare("SELECT value_json FROM system_state WHERE key='prune-progress'").first<string>("value_json");
  expect(JSON.parse(progress!)).toMatchObject({raw:1,bytes:2,done:true});
});

it("leaves malformed pages retryable, counts each terminal transition once, and resumes finalization",async()=>{
  await run("scan",false);
  const send=vi.spyOn(env.SCAN_QUEUE,"send").mockResolvedValue(undefined);
  for (const id of ["ok","fail"]) {
    await env.DB.prepare(`INSERT INTO run_queries(run_id,query_id,query,lane,product_area,expression_type,product_fit,tags_json,sources_json,definition_hash,requested_depth,status,updated_at)
      VALUES('scan',?,'maps','core','maps','raw','high','{}','[]','hash',10,'queued','2026-01-01')`).bind(id).run();
  }
  const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(Response.json({packages:[{},null]}))
    .mockResolvedValueOnce(Response.json({packages:[{package:"deeplink_x"}]}));
  await expect(scanQuery(env,"scan","ok",1)).rejects.toMatchObject({code:"invalid-payload"});
  expect(await env.DB.prepare("SELECT pages_scanned,exhausted FROM run_queries WHERE run_id='scan' AND query_id='ok'").first()).toEqual({pages_scanned:0,exhausted:0});
  await scanQuery(env,"scan","ok",2);
  await scanQuery(env,"scan","ok",3);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
  const dead={kind:"scan-query" as const,runId:"scan",queryId:"fail"};
  send.mockRejectedValueOnce(new Error("busy"));
  await expect(markDeadLetter(env,dead,"failure")).rejects.toThrow("busy");
  await markDeadLetter(env,dead,"failure");
  expect(await env.DB.prepare("SELECT completed_count,failed_count,status FROM runs WHERE id='scan'").first())
    .toEqual({completed_count:1,failed_count:1,status:"finalizing"});
  expect(send).toHaveBeenLastCalledWith({kind:"finalize-run",runId:"scan"});
});

it("uses the partial snapshot index and skips identical catalog writes",async()=>{
  const plan=await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT body,status_code FROM raw_http_bodies WHERE run_id=? AND purpose=?
    AND status_code BETWEEN 200 AND 299 AND purpose IN ('package-metadata','score-metadata','package-page','score-page')
    ORDER BY captured_at DESC LIMIT 1`).bind("run","package-metadata").all();
  expect(JSON.stringify(plan.results)).toContain("raw_snapshot_lookup");
  const prepare=vi.spyOn(env.DB,"prepare");
  await storeCatalog(env,catalog,true);
  expect(prepare.mock.calls.some(([sql])=>sql.includes("INSERT INTO queries"))).toBe(false);
});

it("coalesces bulk invalidations and repeated purge diagnostics",async()=>{
  const send=vi.spyOn(env.SCAN_QUEUE,"send").mockResolvedValue(undefined);
  for(let n=0;n<4;n++) {
    await markCompetitorsDirty(env);
    await recordDiagnostic(env,{severity:"warning",code:"cache-purge-failed",detail:"1134"});
  }
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]).toEqual({delaySeconds:60});
  expect(await consumeCompetitorPurge(env,send.mock.calls[0][0].token)).toBe(true);
  expect(await consumeCompetitorPurge(env,"old")).toBe(false);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM diagnostic_events WHERE code='cache-purge-failed'").first("n")).toBe(1);
});

it("protects recovery, previews by default and sends only the selected stale job once",async()=>{
  const send=vi.spyOn(env.SCAN_QUEUE,"send").mockResolvedValue(undefined);
  const path="https://example.test/api/v1/admin/workflows";
  const e={...env,ADMIN_TOKEN:"test"};
  expect((await handleUncachedApi(new Request(path),e,async()=>{})).status).toBe(401);
  await env.DB.prepare("INSERT INTO intelligence_jobs(id,kind,subject,status,created_at,updated_at) VALUES('stale','package','maps','queued','2025-01-01','2025-01-01')").run();
  const listing=await workflowHealth(env);
  expect(listing.intelligence).toContainEqual(expect.objectContaining({stale_candidates:1}));
  const body={type:"job",id:"stale"};
  expect(await recoverWorkflow(env,body,"preview")).toMatchObject({dry_run:true,eligible:true});
  expect(send).not.toHaveBeenCalled();
  for(let i=0;i<2;i++)await recoverWorkflow(env,{...body,dry_run:false},"repair");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({kind:"intelligence",jobId:"stale"});
  expect(await recoverWorkflow(env,{...body,dry_run:false},"another-key")).toMatchObject({eligible:false,reason:"recent_progress"});
  await expect(recoverWorkflow(env,{...body,id:"another",dry_run:false},"repair")).rejects.toThrow(/different request/);
});

it("processes the delayed purge once without evicting report history",async()=>{
  const {default:worker}=await import("../src/worker/index.js");
  const token=await env.DB.prepare("SELECT value_json FROM system_state WHERE key='competitor-purge'").first<string>("value_json");
  if (token) await env.DB.prepare("DELETE FROM system_state WHERE key='competitor-purge'").run();
  const send=vi.spyOn(env.SCAN_QUEUE,"send").mockResolvedValue(undefined);
  await markCompetitorsDirty(env);
  const ack=vi.fn();
  const purge=vi.fn().mockResolvedValue({success:true});
  const batch={queue:"test",messages:[{body:send.mock.calls[0][0],ack}]};
  for(let i=0;i<2;i++)await worker.queue(batch as any,env,{exports:{PublicAPI:{purge}}} as any);
  expect(purge).toHaveBeenCalledExactlyOnceWith(["visibility:competitors"]);
  expect(ack).toHaveBeenCalledTimes(2);
  expect(await env.DB.prepare("SELECT key FROM system_state WHERE key='competitor-purge'").first()).toBeNull();
});

it("keeps measurements private and lists authenticated health without caching or dispatch",async()=>{
  const {handlePublicApi}=await import("../src/worker/api.js");
  await enforceRetention(env);
  const summary=await handlePublicApi(new Request("https://example.test/api/v1/summary"),env);
  const {storage}=await summary.json() as any;
  expect(storage).toHaveProperty("capacity_ratio");
  expect(storage).not.toHaveProperty("measured_bytes");
  const send=vi.spyOn(env.SCAN_QUEUE,"send");
  for(const suffix of ["","?list=decisions","?list=resources","?list=jobs","?list=jobs&after=-1"]){
    const request=new Request("https://example.test/api/v1/admin/workflows"+suffix,{headers:{authorization:"Bearer test"}});
    const response=await handleUncachedApi(request,{...env,ADMIN_TOKEN:"test"},async()=>{});
    expect(response.status).toBe(suffix.endsWith("-1")?400:200);
    expect(response.headers.get("cache-control")).toContain("no-store");
  }
  expect(send).not.toHaveBeenCalled();
});

it("stops optional raw writes when a running scan crosses the guard and schedules bounded cleanup",async()=>{
  const {storeRawBody,retentionState}=await import("../src/worker/retention.js");
  const send=vi.spyOn(env.SCAN_QUEUE,"send").mockResolvedValue(undefined);
  await enforceRetention(env);
  await storeRawBody({...env,D1_CAPACITY_BYTES:"1024"} as Env,{
    purpose:"over-threshold",sourceUrl:"https://pub.dev/api/search",response:new Response("sample"),body:"sample",
  });
  expect(await env.DB.prepare("SELECT id FROM raw_http_bodies WHERE purpose='over-threshold'").first()).toBeNull();
  expect(await retentionState(env)).toMatchObject({retain_raw:false,pause_full:true});
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({kind:"prune-retention"}));
  await enforceRetention(env);
});

it("uses the resource identity index across operations without scanning all evidence",async()=>{
  const plan=await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM review_operation_resources other
    JOIN review_operations repair ON repair.id=other.operation_id
    WHERE other.package_name=? AND other.kind=? AND other.version=?
      AND (other.status='pending' OR repair.idempotency_key LIKE 'resource-repair:%')`)
    .bind("maps","metrics","").all();
  expect(JSON.stringify(plan.results)).toContain("review_resource_identity");
});
