import {applyD1Migrations,env} from 'cloudflare:test';
import {beforeAll,afterEach,it,expect,vi} from 'vitest';
import {finalizeRun,requestFinalization} from '../src/worker/reports.js';
import {loadReportArtifactContent} from '../src/worker/artifacts.js';
import {handleUncachedApi} from '../src/worker/api.js';
import {sha256Hex} from '../src/shared/catalog.js';
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);await env.DB.prepare(`INSERT OR IGNORE INTO catalogs(catalog_version,schema_version,catalog_revision,source_commit,source_url,content_hash,content_json,pulse_count,full_count,created_at,is_active) VALUES('final-test',3,'test','c','https://example.test','h','{}',0,1,'2026-11-01',0)`).run();});
afterEach(()=>vi.restoreAllMocks());
let fixtureDate=1;
async function fixture(id:string,count=2){
 await env.DB.prepare(`INSERT INTO runs(id,profile,catalog_version,report_date,requested_depth,trigger_source,idempotency_key,status,query_count,created_at,updated_at,report_materialized) VALUES(?,'full','final-test',?,100,'test',?,'incomplete',?,'2026-11-01','2026-11-01',0)`).bind(id,`2026-11-${String(fixtureDate++).padStart(2,"0")}`,id,count).run();
 const rows=Array.from({length:count},(_,i)=>env.DB.prepare(`INSERT INTO run_queries(run_id,query_id,query,lane,product_area,expression_type,product_fit,tags_json,sources_json,definition_hash,requested_depth,actual_depth,exhausted,status,packages_json,updated_at) VALUES(?,?,?,'compact-core','maps','raw','high','{}','[]','hash',100,0,1,'complete',?,'2026-11-01')`).bind(id,`q${i}`,`map ${i}`,JSON.stringify(Array.from({length:100},(_,n)=>`package_${n}`))));
 for(let i=0;i<rows.length;i+=75)await env.DB.batch(rows.slice(i,i+75));
}
async function finish(id:string){for(let i=0;i<15;i++){const r=await finalizeRun(env,id);if(!r.pending)return;}throw Error('did not finish');}
it.each([642,1500])('publishes %i observations without scheduling enrichment and preserves existing exports',async(count)=>{
 const id=`large-${count}`;await fixture(id,count);const send=vi.spyOn(env.SCAN_QUEUE,'send').mockResolvedValue(undefined);
 expect(await requestFinalization(env,id)).toBe('accepted');
 const content='original historical CSV';const hash=await sha256Hex(content);
 await env.DB.prepare(`INSERT INTO report_artifacts(id,run_id,artifact_type,filename,content_type,content,content_hash,created_at) VALUES(?,?,'csv',?,'text/csv',?,?,'2026-11-01')`).bind(`${id}:csv`,id,`${id}.csv`,content,hash).run();
 await finish(id);expect(send.mock.calls.map(([m])=>m)).toEqual([{kind:'finalize-run',runId:id}]);
 const run=await env.DB.prepare('SELECT * FROM runs WHERE id=?').bind(id).first<any>();expect(run).toMatchObject({status:'complete',effective_depth:100,completed_count:count,failed_count:0,report_materialized:1});
 const row=await env.DB.prepare("SELECT * FROM report_artifacts WHERE run_id=? AND artifact_type='json'").bind(id).first<any>();const json=JSON.parse(await loadReportArtifactContent(env,row));expect(json.run.completed_at).toBe(run.completed_at);expect(json.run.status).toBe('complete');expect(json.run.error_summary).toBeNull();
 expect(await env.DB.prepare("SELECT content_hash FROM report_artifacts WHERE run_id=? AND artifact_type='csv'").bind(id).first()).toEqual({content_hash:hash});
 expect(await requestFinalization(env,id)).toBe('complete');expect((await finalizeRun(env,id)).pending).toBe(false);
});
it('rejects unsuccessful scans and retries a stranded finalizing run only after Queue accepts',async()=>{
 await fixture('dispatch');const send=vi.spyOn(env.SCAN_QUEUE,'send').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
 await expect(requestFinalization(env,'dispatch')).rejects.toMatchObject({status:503});
 await env.DB.prepare("UPDATE runs SET status='finalizing' WHERE id='dispatch'").run();
 expect(await requestFinalization(env,'dispatch')).toBe('accepted');expect(send).toHaveBeenCalledTimes(2);
 await env.DB.prepare("UPDATE run_queries SET status='running' WHERE run_id='dispatch'").run();await expect(requestFinalization(env,'dispatch')).rejects.toThrow(/nonterminal/);
});
it('blocks corruption without replacing bytes or publishing',async()=>{
 await fixture('corrupt');vi.spyOn(env.SCAN_QUEUE,'send').mockResolvedValue(undefined);await requestFinalization(env,'corrupt');await finalizeRun(env,'corrupt');await finalizeRun(env,'corrupt');await finalizeRun(env,'corrupt');
 await env.DB.prepare("UPDATE report_artifacts SET content='corrupt' WHERE run_id='corrupt'").run();await expect(finalizeRun(env,'corrupt')).rejects.toThrow(/hash verification/);
 await expect(requestFinalization(env,'corrupt')).rejects.toThrow(/hash verification/);
 expect(await env.DB.prepare("SELECT report_materialized FROM runs WHERE id='corrupt'").first()).toEqual({report_materialized:0});
});
it('requires authorization and request keys',async()=>{
 const tokenEnv={...env,ADMIN_TOKEN:'test'};
 const request=(headers:Record<string,string>)=>new Request('https://example.test/api/v1/admin/runs/absent/finalize',{method:'POST',headers});
 expect((await handleUncachedApi(request({}),tokenEnv,async()=>{})).status).toBe(401);
 expect((await handleUncachedApi(request({authorization:'Bearer test'}),tokenEnv,async()=>{})).status).toBe(400);
 expect((await handleUncachedApi(request({authorization:'Bearer test','idempotency-key':'key'}),tokenEnv,async()=>{})).status).toBe(404);
});
it('resumes preparation after a partial write and validates a persisted artifact after checkpoint failure',async()=>{
 await fixture('interrupted',100);vi.spyOn(env.SCAN_QUEUE,'send').mockResolvedValue(undefined);await requestFinalization(env,'interrupted');await finalizeRun(env,'interrupted');
 const batch=env.DB.batch.bind(env.DB);let batches=0;const broken=vi.spyOn(env.DB,'batch').mockImplementation(async statements=>{if(++batches===2)throw new Error('interrupted batch');return batch(statements);});
 await expect(finalizeRun(env,'interrupted')).rejects.toThrow('interrupted batch');broken.mockRestore();await finalizeRun(env,'interrupted');
 const original=env.DB.prepare.bind(env.DB);let fail=true;const checkpoint=vi.spyOn(env.DB,'prepare').mockImplementation(sql=>{if(fail&&sql.startsWith('UPDATE system_state SET value_json=')){fail=false;throw new Error('checkpoint lost');}return original(sql);});
 await expect(finalizeRun(env,'interrupted')).rejects.toThrow('checkpoint lost');checkpoint.mockRestore();
 const artifact=await env.DB.prepare("SELECT content_hash FROM report_artifacts WHERE run_id='interrupted' AND artifact_type='markdown'").first();await finish('interrupted');
 expect(await env.DB.prepare("SELECT content_hash FROM report_artifacts WHERE run_id='interrupted' AND artifact_type='markdown'").first()).toEqual(artifact);
});
it('blocks changed inputs before publication and preserves genuine query failures',async()=>{
 await fixture('changed');vi.spyOn(env.SCAN_QUEUE,'send').mockResolvedValue(undefined);await requestFinalization(env,'changed');
 for(let i=0;i<9;i++)await finalizeRun(env,'changed');
 await env.DB.prepare("UPDATE run_queries SET rank=2 WHERE run_id='changed'").run();await expect(finalizeRun(env,'changed')).rejects.toThrow(/inputs changed/);
 await fixture('failed');await env.DB.prepare("UPDATE run_queries SET status='failed' WHERE run_id='failed' AND query_id='q0'").run();await finish('failed');
 expect(await env.DB.prepare("SELECT status,failed_count FROM runs WHERE id='failed'").first()).toEqual({status:'incomplete',failed_count:1});
 expect((await finalizeRun(env,'failed')).followup).toBeUndefined();
 expect(await env.DB.prepare("SELECT json_extract(value_json,'$.phase') AS phase FROM system_state WHERE key='finalize:failed'").first()).toEqual({phase:'done'});
});
it('does not change a published run timestamp when a completed scan message is replayed',async()=>{
 const {enqueueFinalizerIfReady}=await import('../src/worker/run-service.js');
 await fixture('published');vi.spyOn(env.SCAN_QUEUE,'send').mockResolvedValue(undefined);await requestFinalization(env,'published');await finish('published');
 const before=await env.DB.prepare("SELECT updated_at FROM runs WHERE id='published'").first();await enqueueFinalizerIfReady(env,'published');
 expect(await env.DB.prepare("SELECT updated_at FROM runs WHERE id='published'").first()).toEqual(before);
});
