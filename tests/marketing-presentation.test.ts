import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {describe,it,expect} from 'vitest';
import {MarketingActivity} from '../src/dashboard/MarketingActivity.js';
import {aggregateMarketingHistory} from '../src/shared/marketing-history.js';
import {MetricChart} from '../src/dashboard/charts.js';
import {HistoryCoverage} from '../src/dashboard/HistoryCoverage.js';
import type {MarketingHistoryResponse} from '../src/dashboard/api-client.js';
const empty:MarketingHistoryResponse={profile:'full',range:{from:null,to:null,first_report_date:null,last_report_date:null,snapshot_count:0},reports:[],net:null,timeline:[],excluded_runs:[],interpretation:'',analytics:aggregateMarketingHistory([],new Map(),null,null)};
describe('marketing presentation',()=>{
 it('renders explicit insufficient-comparison states and keyboard controls',()=>{
  const html=renderToStaticMarkup(createElement(MemoryRouter,null,createElement(MarketingActivity,{data:empty})));
  expect(html).toContain('Not enough comparisons');expect(html).toContain('Near top 10');expect(html).toContain('Download filtered CSV');expect(html).toContain('aria-pressed');
 });
 it('does not warn that a skipped Pulse observation is an incomplete scan',()=>{
  const html=renderToStaticMarkup(createElement(HistoryCoverage,{summary:{...empty,profile:'pulse',excluded_runs:[{id:'skipped',profile:'pulse',report_date:'2026-11-01',depth:10,status:'skipped',trigger_source:'cron',reason:'skipped'}]}}));
  expect(html).not.toContain('Incomplete pulse runs excluded');expect(html).not.toContain('Widening the range');
 });
 it('uses calendar spacing and breaks rank lines at definition changes',()=>{
  const html=renderToStaticMarkup(createElement(MetricChart,{labels:['2026-01-01','2026-01-02','2026-02-01'],values:[8,3,7],breakBefore:[false,false,true],calendar:true,reverse:true,label:'Rank',color:'#fff'}));
  expect(html.match(/data-segment="observed"/g)).toHaveLength(1);expect(html).toContain('2026-02-01');expect(html).toContain('tabindex="0"');
 });
});
