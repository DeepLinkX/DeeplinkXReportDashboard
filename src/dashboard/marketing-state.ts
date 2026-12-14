import type { ActivityKey, KeywordSummary } from '../shared/marketing-history.js';
export type KeywordPreset = 'all' | ActivityKey | 'lost_now' | 'recent_declines' | 'near_3' | 'near_10' | 'protect' | 'stopped';
export type KeywordSort = 'query' | 'rank' | 'improved' | 'dropped' | 'latest' | 'net';
export interface KeywordFilters { search: string; lane: string; area: string; fit: string; preset: KeywordPreset; sort: KeywordSort; }
export function filterKeywords(rows: KeywordSummary[], filters: KeywordFilters): KeywordSummary[] {
  const selected = rows.filter(row => {
    if (!row.query.toLowerCase().includes(filters.search.trim().toLowerCase())) return false;
    if (filters.lane !== 'all' && row.lane !== filters.lane || filters.area !== 'all' && row.product_area !== filters.area || filters.fit !== 'all' && row.product_fit !== filters.fit) return false;
    const active = row.tracking_status === 'tracked'; const rank = active ? row.latest_rank : null;
    switch (filters.preset) {
      case 'newly_tracked': return row.newly_tracked;
      case 'improved': case 'dropped': case 'found': case 'lost_visibility': return row.counts[filters.preset] > 0;
      case 'lost_now': return active && row.currently_lost;
      case 'recent_declines': return active && row.counts.dropped > 0;
      case 'near_3': return rank !== null && rank >= 4 && rank <= 10;
      case 'near_10': return rank !== null && rank >= 11 && rank <= 20;
      case 'protect': return rank !== null && rank <= 3;
      case 'stopped': return !active;
      default: return true;
    }
  });
  const date = (row: KeywordSummary) => row.events.filter(e => e.outcome === 'dropped').at(-1)?.after_date ?? '';
  return selected.sort((a,b) => {
    let order = 0;
    if (filters.sort === 'query') order = a.query.localeCompare(b.query);
    if (filters.sort === 'rank') order = (a.latest_rank ?? Infinity) - (b.latest_rank ?? Infinity);
    if (filters.sort === 'improved') order = b.counts.improved - a.counts.improved;
    if (filters.sort === 'dropped') order = filters.preset === 'recent_declines' ? date(b).localeCompare(date(a)) || b.counts.dropped - a.counts.dropped : b.counts.dropped - a.counts.dropped;
    if (filters.sort === 'latest') order = (b.latest_observation ?? '').localeCompare(a.latest_observation ?? '');
    if (filters.sort === 'net') order = (b.net?.delta ?? -Infinity) - (a.net?.delta ?? -Infinity);
    return (Number.isNaN(order) ? 0 : order) || a.query.localeCompare(b.query);
  });
}
function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"','""')}"`;
}
export function keywordCsv(rows: KeywordSummary[], profile: string, from: string | null, to: string | null): string {
  const columns = ['profile','from_report','to_report','query_id','keyword','area','lane','fit','tracking_status','first_tracked','latest_observation','latest_observation_status','first_comparable_rank','latest_rank','last_recorded_rank','net_outcome','net_positions','improvement_events','positions_gained','decline_events','positions_lost','visibility_gain_events','recoveries','loss_events','lost_now','newly_tracked','definition_changed','metric_definition'];
  return [columns,...rows.map(r => [profile,from,to,r.query_id,r.query,r.product_area,r.lane,r.product_fit,r.tracking_status,r.first_tracked,r.latest_observation,r.observations.at(-1)?.status,r.first_rank,r.latest_rank,r.last_recorded_rank,r.net?.outcome,r.net?.delta,r.counts.improved,r.counts.positions_gained,r.counts.dropped,r.counts.positions_lost,r.counts.found,r.recoveries,r.counts.lost_visibility,r.currently_lost,r.newly_tracked,r.definition_changed,'Events compare compatible adjacent reports inside the range; unique metrics count each query ID once per outcome; new tracking is not a rank gain.'])].map(row => row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
