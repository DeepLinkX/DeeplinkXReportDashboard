import {applyD1Migrations,env,SELF} from 'cloudflare:test';
import {beforeAll,it,expect} from 'vitest';
import {handlePublicApi} from '../src/worker/api.js';
import type {MarketingHistoryResponse} from '../src/dashboard/api-client.js';
beforeAll(async()=>{
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);
 await env.DB.prepare(`INSERT INTO catalogs(catalog_version,schema_version,catalog_revision,source_commit,source_url,content_hash,content_json,pulse_count,full_count,created_at,is_active) VALUES('marketing',3,'test','c','https://example.test','h','{}',0,1,'2026-01-01',0)`).run();
 for(const [index,rank] of [8,3,7,null,5].entries()) {
  const id=`marketing-${index}`;const date=`2026-01-0${index+1}`;
  await env.DB.prepare(`INSERT INTO runs(id,profile,catalog_version,report_date,requested_depth,effective_depth,trigger_source,idempotency_key,status,query_count,completed_count,failed_count,created_at,updated_at,report_materialized) VALUES(?,'full','marketing',?,100,100,'test',?,'complete',1,1,0,?,?,1)`).bind(id,date,id,date,date).run();
  await env.DB.prepare(`INSERT INTO run_queries(run_id,query_id,query,lane,product_area,expression_type,product_fit,tags_json,sources_json,definition_hash,requested_depth,actual_depth,rank,exhausted,status,updated_at) VALUES(?,'map','map launcher','core','maps','raw','high','{}','[]','h',100,100,?,0,'complete',?)`).bind(id,rank,date).run();
 }
 await env.DB.prepare(`INSERT INTO runs(id,profile,catalog_version,report_date,requested_depth,effective_depth,trigger_source,idempotency_key,status,query_count,created_at,updated_at,report_materialized) VALUES('skip-marketing','pulse','marketing','2026-01-04',10,10,'cron','skip-marketing','skipped',0,'2026-01-04','2026-01-04',0)`).run();
});
it('serves complete historical metrics through the canonical public gateway with revalidation',async()=>{
 const response=await SELF.fetch('https://example.test/api/v1/history/marketing?ignored=value');expect(response.status).toBe(200);
 expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');expect(response.headers.get('cloudflare-cdn-cache-control')).toContain('max-age=300');
 const data=await response.json() as MarketingHistoryResponse;expect(data.profile).toBe('full');expect(data.analytics.activity.improved).toMatchObject({unique:1,events:1,positions:5});expect(data.analytics.activity.dropped.events).toBe(1);expect(data.analytics.visibility.recovered).toBe(1);expect(data.net?.counts.improved).toBe(1);expect(data.analytics.keywords[0].observations).toHaveLength(5);
 const read=await env.DB.prepare("SELECT COUNT(*) AS count FROM runs WHERE catalog_version='marketing'").first();expect(read).toEqual({count:6});
});
it('keeps Pulse and skipped coverage separate and validates date filters',async()=>{
 const response=await handlePublicApi(new Request('https://example.test/api/v1/history/marketing?profile=pulse'),env);const data=await response.json() as MarketingHistoryResponse;
 expect(data.reports).toEqual([]);expect(data.excluded_runs[0]).toMatchObject({status:'skipped',reason:'skipped'});
 expect((await handlePublicApi(new Request('https://example.test/api/v1/history/marketing?from=2026-02-30'),env)).status).toBe(400);
 const one=await handlePublicApi(new Request('https://example.test/api/v1/history/marketing?from=2026-01-05&to=2026-01-05'),env);const d=await one.json() as MarketingHistoryResponse;expect(d.analytics.comparable).toBe(false);expect(d.analytics.activity.found.events).toBe(0);
});

it("retains pre-range recovery evidence and paginates newest transitions without losing totals",async()=>{
 const get=async(path:string)=>await (await handlePublicApi(new Request("https://example.test/api/v1/history/"+path),env)).json() as any;
 const ranged=await get("marketing?from=2026-01-04");
 expect(ranged.analytics.keywords[0]).toMatchObject({first_tracked:"2026-01-01",recoveries:1});
 const path="events?profile=full&limit=2";
 const first=await get(path);
 const next=await get(path+"&cursor="+first.next_cursor);
 expect(first.total_events).toBe(4);
 expect(next.total_events).toBe(4);
 expect(next.next_cursor).toBeNull();
 expect([...first.events,...next.events].map(e=>e.after.report_date)).toEqual(["2026-01-05","2026-01-04","2026-01-03","2026-01-02"]);
});

it("compares across the 12-run window in both directions, retaining the first baseline",async()=>{
 for(let day=1;day<=14;day++){
  const id="window-"+day,date="2026-02-"+String(day).padStart(2,"0");
  await env.DB.batch([
   env.DB.prepare(`INSERT INTO runs(id,profile,catalog_version,report_date,requested_depth,effective_depth,trigger_source,idempotency_key,status,query_count,completed_count,failed_count,created_at,updated_at,report_materialized)
     VALUES(?,'full','marketing',?,100,100,'test',?,'complete',1,1,0,?,?,1)`).bind(id,date,id,date,date),
   env.DB.prepare(`INSERT INTO run_queries(run_id,query_id,query,lane,product_area,expression_type,product_fit,tags_json,sources_json,definition_hash,requested_depth,actual_depth,rank,exhausted,status,updated_at)
     VALUES(?,'map','map launcher','core','maps','raw','high','{}','[]','h',100,100,?,0,'complete',?)`).bind(id,15-day,date),
  ]);
 }
 const get=async(path:string)=>{
   const response=await handlePublicApi(new Request("https://example.test/api/v1/history/"+path+"?profile=full&from=2026-02-01"),env);
   expect(response.headers.get("cache-tag")).toBe("visibility:history");
   return await response.json() as any;
 };
 const summary=await get("summary");
 expect(summary.timeline).toHaveLength(13);
 expect(summary.timeline[11]).toMatchObject({before:{id:"window-12"},after:{id:"window-13"},counts:{improved:1}});
 expect(summary.net).toMatchObject({before:{id:"window-1"},after:{id:"window-14"},counts:{improved:1}});
 const events=await get("events");
 expect(events.total_events).toBe(13);
 expect(events.events[11]).toMatchObject({before:{id:"window-2"},after:{id:"window-3"}});
});
