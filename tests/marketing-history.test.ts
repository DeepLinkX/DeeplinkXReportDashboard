import {describe,it,expect} from 'vitest';
import {aggregateMarketingHistory,type MarketingQuery} from '../src/shared/marketing-history.js';
import {canonicalizeHistoricalRuns,type HistoricalRun} from '../src/shared/movement.js';
import {filterKeywords,keywordCsv,type KeywordFilters} from '../src/dashboard/marketing-state.js';
const run=(day:number):HistoricalRun=>({id:`r${day}`,report_date:`2026-01-${String(day).padStart(2,'0')}`,profile:'full',catalog_version:'v1',requested_depth:100,effective_depth:100,trigger_source:'test',status:'complete',completed_at:null,created_at:'2026-01-01',report_materialized:1});
const q=(id:string,rank:number|null,overrides:Partial<MarketingQuery>={}):MarketingQuery=>({query_id:id,query:id,rank,definition_hash:'hash',requested_depth:100,actual_depth:100,exhausted:false,status:'complete',lane:'core',product_area:'maps',product_fit:'high',...overrides});
function analyze(rows:MarketingQuery[][],from:string|null=null,to:string|null=null){const runs=rows.map((_,i)=>run(i+1));return aggregateMarketingHistory(runs,new Map(runs.map((r,i)=>[r.id,rows[i]])),from,to);}
const filters:KeywordFilters={search:'',lane:'all',area:'all',fit:'all',preset:'all',sort:'query'};
describe('marketer history metrics',()=>{
 it('counts unique keywords separately from repeated events and endpoint change',()=>{
  const d=analyze([8,3,7,null,5,2,6].map(rank=>[q('a',rank)]));
  expect(d.activity.improved).toEqual({unique:1,events:2,positions:8});expect(d.activity.dropped).toEqual({unique:1,events:2,positions:8});
  expect(d.activity.lost_visibility).toMatchObject({unique:1,events:1});expect(d.visibility.recovered).toBe(1);expect(d.keywords[0].net).toMatchObject({delta:2,outcome:'improved'});
 });
 it('separates first tracking, resumption, retirement, and definition changes',()=>{
  const d=analyze([[q('a',4)],[q('a',3),q('b',5)],[q('a',null,{definition_hash:'new'})],[q('a',2,{definition_hash:'new'}),q('b',6)]]);
  expect(d.activity.newly_tracked.unique).toBe(1);expect(d.visibility.introduced_visible).toBe(1);expect(d.tracking.timeline[2].resumed).toEqual(['b']);
  expect(d.tracking.timeline[1].stopped).toEqual(['b']);expect(d.tracking.timeline[1].redefined).toEqual(['a']);expect(d.tracking.stable_cohort).toBe(0);
  expect(d.visibility.recovered).toBe(0);expect(d.visibility.insufficient_context).toBe(1);
 });
 it('does not manufacture rank gains for newly tracked visible keywords or losses for retirement',()=>{
  const d=analyze([[q('old',3)],[q('new',5)]]);expect(d.activity.found.unique).toBe(0);expect(d.activity.lost_visibility.unique).toBe(0);
  const old=d.keywords.find(k=>k.query_id==='old')!;expect(old).toMatchObject({tracking_status:'stopped',latest_rank:null,last_recorded_rank:3});
  expect(filterKeywords(d.keywords,{...filters,preset:'protect'})).toHaveLength(0);
 });
 it('uses earlier context for recovery but counts only transitions within the selected dates and ignores the future',()=>{
  const rows=[[q('a',4)],[q('a',null)],[q('a',null)],[q('a',5)],[q('future',1)]];
  const d=analyze(rows,'2026-01-03','2026-01-04');expect(d.visibility.recovered).toBe(1);expect(d.activity.lost_visibility.events).toBe(0);expect(d.activity.newly_tracked.unique).toBe(0);expect(d.keywords.map(k=>k.query_id)).toEqual(['a']);
  const one=analyze(rows,'2026-01-04','2026-01-04');expect(one.comparable).toBe(false);expect(one.activity.found.events).toBe(0);expect(one.tracking.current).toBe(1);
 });
 it('breaks recovery at unusable observations and does not call an unproven disappearance a loss',()=>{
  const d=analyze([[q('a',80)],[q('a',null,{actual_depth:10})],[q('a',null,{status:'failed'})],[q('a',5)]]);
  expect(d.activity.lost_visibility.unique).toBe(0);expect(d.visibility.recovered).toBe(0);expect(d.keywords[0].net).toBeNull();
 });
 it('distinguishes skipped and pending observations from incomplete reports',()=>{
  const rows=canonicalizeHistoricalRuns([{...run(1),status:'skipped',report_materialized:0},{...run(2),status:'finalizing',report_materialized:0},{...run(3),status:'incomplete',report_materialized:0}], 'full');
  expect(rows.excluded.map(r=>r.exclusion_reason)).toEqual(['skipped','pending','incomplete']);expect(rows.reports).toEqual([]);
 });
 it('reconciles action filters and all filtered CSV rows',()=>{
  const d=analyze([[q('a',8),q('b',1)],[q('a',null),q('b',12),q('=unsafe',5)]]);
  expect(filterKeywords(d.keywords,{...filters,preset:'lost_now'}).map(r=>r.query_id)).toEqual(['a']);expect(filterKeywords(d.keywords,{...filters,preset:'recent_declines'}).map(r=>r.query_id)).toEqual(['b']);
  const near=filterKeywords(d.keywords,{...filters,preset:'near_3'});expect(near.map(r=>r.query_id)).toEqual(['=unsafe']);
  const csv=keywordCsv(near,'full','2026-01-01','2026-01-02');expect(csv).toContain("'=unsafe");expect(csv.split('\r\n')).toHaveLength(3);expect(csv).toContain('metric_definition');expect(csv).toContain('latest_observation_status');expect(csv).toContain('"complete"');
 });
 it('aggregates 1,500 keywords across 24 reports without truncation',()=>{
  const rows=Array.from({length:24},(_,day)=>Array.from({length:1500},(_,i)=>q(`q${i}`,day%2?10:20)));
  const start=performance.now();const data=analyze(rows);console.log(JSON.stringify({benchmark:'1500-keywords-24-reports',ms:performance.now()-start,payload_bytes:Buffer.byteLength(JSON.stringify(data))}));
  expect(data.keywords).toHaveLength(1500);expect(data.tracking.stable_cohort).toBe(1500);expect(data.activity.improved).toMatchObject({unique:1500,events:18000});expect(data.activity.dropped).toMatchObject({unique:1500,events:16500});
 });
});
