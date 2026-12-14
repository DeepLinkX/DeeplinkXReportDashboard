import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { recalculatePackagePriority, recalculatePriorityBatch } from "../src/worker/competitor-priority.js";
import { handleUncachedApi } from "../src/worker/api.js";
import { processIntelligenceJob, startIntelligence, registerPackage } from "../src/worker/intelligence.js";
import { syncEvidence } from "../src/worker/evidence-sync.js";
import { sha256Hex } from "../src/shared/catalog.js";
import catalog from "../catalog/catalog-v3.json";

beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});
beforeEach(async()=>{
  await env.DB.batch(["competitor_metric_observations","competitor_discoveries","competitor_review_policies","intelligence_jobs","competitor_registry"]
    .map(table=>env.DB.prepare(`DELETE FROM ${table}`)));
});
afterEach(()=>vi.restoreAllMocks());
const date="2026-10-06";
const analysis=JSON.stringify({relationship:"direct",providers:["Play Store"],actions:["openAppPage"],capabilities:[],migration_status:"partial",review_status:"reviewed",expansion:false,capability_category:"stores",rationale:"saved evidence"});

async function seed(name="store_redirect") {
  await registerPackage(env,name);
  await env.DB.prepare(`UPDATE competitor_registry SET relationship='direct',analysis_json=?,downloads_30d=83616,likes=295,
    published_at='2025-02-13T23:41:15.141104Z',metadata_json=?,score_json=?,metadata_captured_at='2026-09-30',metrics_captured_at='2026-09-30' WHERE package_name=?`)
    .bind(analysis,JSON.stringify({version:"2.0.4",published:"2025-02-13T23:41:15.141104Z",description:"Open store page"}),JSON.stringify({downloads_30d:83616,likes:295,field_observed_at:{likes:"2026-09-01"}}),name).run();
}

async function bulk(count=210) {
  await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<?)
    INSERT INTO competitor_registry(package_name,relationship,analysis_json,downloads_30d,likes,published_at,first_seen_at,updated_at)
    SELECT 'priority_'||printf('%03d',x),'direct',?,x*100,75,'2025-01-01','2026-09-30','2026-09-30' FROM n`)
    .bind(count,analysis).run();
}

describe("durable competitor priority",()=>{
  it("previews without writes or upstream requests, then stores and replays the calculation",async()=>{
    await seed();
    const fetcher=vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("No upstream requests allowed"));
    const preview=await recalculatePriorityBatch(env,{as_of:date,dry_run:true});
    expect(preview.packages[0].review_priority).toMatchObject({score:92.86,source_timestamps:{likes:"2026-09-01",downloads_30d:"2026-09-30"}});
    expect(preview.updated).toBe(0);
    expect((await env.DB.prepare("SELECT review_priority_score FROM competitor_registry").first())?.review_priority_score).toBeNull();
    expect((await recalculatePriorityBatch(env,{as_of:date})).updated).toBe(1);
    expect((await recalculatePriorityBatch(env,{as_of:date})).updated).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM competitor_metric_observations").first())?.count).toBe(0);
  });

  it("invalidates interrupted input changes and recalculates against current saved values",async()=>{
    await seed();await recalculatePriorityBatch(env,{as_of:date});
    await env.DB.prepare("UPDATE competitor_registry SET likes=75 WHERE package_name='store_redirect'").run();
    expect((await env.DB.prepare("SELECT review_priority_score,review_priority_json FROM competitor_registry").first())).toMatchObject({review_priority_score:null,review_priority_json:null});
    await recalculatePackagePriority(env,"store_redirect");
    const row=await env.DB.prepare("SELECT review_priority_score,review_priority_json FROM competitor_registry").first<{review_priority_score:number;review_priority_json:string}>();
    expect(row!.review_priority_score).toBeLessThan(92.86);
    expect(JSON.parse(row!.review_priority_json).inputs.likes).toBe(75);
  });

  it("refuses a calculation if its inputs change before the batch writes",async()=>{
    await seed();
    const original=env.DB.batch.bind(env.DB);
    vi.spyOn(env.DB,"batch").mockImplementationOnce(async statements=>{
      await env.DB.prepare("UPDATE competitor_registry SET likes=75 WHERE package_name='store_redirect'").run();
      return original(statements);
    });
    await expect(recalculatePriorityBatch(env,{as_of:date})).rejects.toThrow(/concurrently/);
    expect((await env.DB.prepare("SELECT review_priority_score FROM competitor_registry").first())?.review_priority_score).toBeNull();
    expect((await recalculatePriorityBatch(env,{as_of:date})).updated).toBe(1);
    const row=await env.DB.prepare("SELECT review_priority_json FROM competitor_registry").first<{review_priority_json:string}>();
    expect(JSON.parse(row!.review_priority_json).inputs.likes).toBe(75);
  });

  it("updates release-date inputs during evidence imports",async()=>{
    const name="import_priority";await registerPackage(env,name);
    await env.DB.prepare("UPDATE competitor_registry SET downloads_30d=1813,likes=75 WHERE package_name=?").bind(name).run();
    const metadata={name,version:"1.0.0",published:"2025-01-01T00:00:00Z",description:"Open store pages",topics:[],repository:null};
    const observed_at=new Date().toISOString();
    const result=await syncEvidence(env,{dry_run:false,packages:[{package_name:name,expected_evidence_hash:"",product_commit:catalog.source_commit,metadata,documentation:"Open Play Store page",observed_at,sources:[{url:`https://pub.dev/api/packages/${name}`,sha256:await sha256Hex("evidence"),observed_at,reason:"fixture"}]}]}) as {results:Array<{status:string}>};
    expect(result.results[0].status).toBe("synced");
    expect((await env.DB.prepare("SELECT review_priority_score FROM competitor_registry WHERE package_name=?").bind(name).first())?.review_priority_score).toBe(60);
  });

  it("bounds batches and supports same-cursor replay and resumption",async()=>{
    await bulk();
    const first=await recalculatePriorityBatch(env,{as_of:date});
    expect(first).toMatchObject({processed:100,updated:100,next_cursor:"priority_100"});
    expect((await recalculatePriorityBatch(env,{as_of:date})).updated).toBe(0);
    const second=await recalculatePriorityBatch(env,{as_of:date,after:first.next_cursor});
    expect(second).toMatchObject({processed:100,next_cursor:"priority_200"});
    expect(await recalculatePriorityBatch(env,{as_of:date,after:second.next_cursor})).toMatchObject({processed:10,next_cursor:null});
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM competitor_registry WHERE review_priority_score IS NOT NULL").first())?.count).toBe(210);
  });

  it("sorts the complete filtered registry before pagination in both directions",async()=>{
    await bulk();
    let after="";
    for(;;){const result=await recalculatePriorityBatch(env,{as_of:date,after});if(result.next_cursor===null)break;after=result.next_cursor;}
    await env.DB.prepare("UPDATE competitor_registry SET review_priority_score=NULL,review_priority_json=NULL WHERE package_name='priority_005'").run();
    await env.DB.prepare("UPDATE competitor_registry SET review_priority_score=90 WHERE package_name IN ('priority_001','priority_002')").run();
    const directory=async(query:string)=>(await (await SELF.fetch(`https://test/api/v1/competitors?sort=priority&provider=Play%20Store&q=priority_&${query}`)).json()) as {total:number;competitors:Array<{package_name:string;review_priority_score:number|null}>};
    const descending=await directory("limit=10&page=2");
    expect(descending.total).toBe(210);expect(descending.competitors[0].package_name).toBe("priority_202");
    const ascending=await directory("order=asc&limit=10");
    expect(ascending.competitors[0].package_name).toBe("priority_003");
    const last=await directory("order=asc&limit=10&page=21");
    expect(last.competitors.slice(-3).map(r=>r.package_name)).toEqual(["priority_001","priority_002","priority_005"]);
    expect(last.competitors.at(-1)!.review_priority_score).toBeNull();
  });

  it("refreshes age on existing workflows and resumes after queue interruption",async()=>{
    await bulk();
    const send=vi.spyOn(env.SCAN_QUEUE,"send").mockResolvedValue(undefined);
    await startIntelligence(env,"priority_cycle",undefined,false);
    const jobId="priority_cycle:review-priority";
    expect(send.mock.calls.some(([body])=>body.kind==="intelligence"&&body.jobId===jobId)).toBe(true);
    send.mockRejectedValueOnce(new Error("Queue temporarily unavailable"));
    await expect(processIntelligenceJob(env,jobId,1)).rejects.toThrow(/Queue/);
    const job=await env.DB.prepare("SELECT subject,result_count FROM intelligence_jobs WHERE id=?").bind(jobId).first<{subject:string;result_count:number}>();
    expect(JSON.parse(job!.subject).after).toBe("priority_100");expect(job!.result_count).toBe(100);
    await processIntelligenceJob(env,jobId,2);await processIntelligenceJob(env,jobId,3);
    const complete=await env.DB.prepare("SELECT status,result_count FROM intelligence_jobs WHERE id=?").bind(jobId).first();
    expect(complete).toMatchObject({status:"complete",result_count:210});
    await processIntelligenceJob(env,jobId,4);
    expect((await env.DB.prepare("SELECT result_count FROM intelligence_jobs WHERE id=?").bind(jobId).first())?.result_count).toBe(210);
  });

  it("protects the endpoint, separates previews from cache invalidation and reports quotas",async()=>{
    await seed();
    const testEnv={...env,ADMIN_TOKEN:"test-token"};const invalidate=vi.fn().mockResolvedValue(undefined);
    const request=(body:unknown,authorized=true,key=true)=>new Request("https://test/api/v1/admin/competitors/priority/recalculate",{method:"POST",headers:{...(authorized?{authorization:"Bearer test-token"}:{}),...(key?{"idempotency-key":"priority-test"}:{})},body:JSON.stringify(body)});
    expect((await handleUncachedApi(request({},false),testEnv,invalidate)).status).toBe(401);
    expect((await handleUncachedApi(request({},true,false),testEnv,invalidate)).status).toBe(400);
    expect((await handleUncachedApi(request({dry_run:"yes"}),testEnv,invalidate)).status).toBe(400);
    const preview=await handleUncachedApi(request({as_of:date,dry_run:true}),testEnv,invalidate);
    expect(preview.status).toBe(200);expect(preview.headers.get("cache-control")).toBe("no-store");expect(invalidate).not.toHaveBeenCalled();
    expect((await handleUncachedApi(request({as_of:date}),testEnv,invalidate)).status).toBe(200);
    expect(invalidate).toHaveBeenCalledWith(["visibility:competitors"]);
    const prepare=vi.spyOn(env.DB,"prepare").mockImplementation(()=>{throw new Error("D1 free tier daily row write limit exceeded");});
    const quota=await handleUncachedApi(request({}),testEnv,invalidate);
    expect(quota.status).toBe(503);expect(quota.headers.get("cache-control")).toBe("no-store");expect(Number(quota.headers.get("retry-after"))).toBeGreaterThan(0);
    prepare.mockRestore();
  });

  it("does not let an older-dated pass overwrite a newer stored calculation",async()=>{
    await seed();await recalculatePriorityBatch(env,{as_of:date});
    expect((await recalculatePriorityBatch(env,{as_of:"2026-10-01"})).updated).toBe(0);
    const row=await env.DB.prepare("SELECT review_priority_json FROM competitor_registry").first<{review_priority_json:string}>();
    expect(JSON.parse(row!.review_priority_json).as_of).toBe(date);
  });
});
