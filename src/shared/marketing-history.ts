import { classifyMovement, compareQuerySets, movementCounts, type HistoricalRun, type MovementQuery, type QueryMovement } from './movement.js';

export interface MarketingQuery extends MovementQuery { lane: string; product_area: string; product_fit: string; }
export type ActivityKey = 'improved' | 'dropped' | 'found' | 'lost_visibility' | 'newly_tracked';
export interface MarketingEvent extends QueryMovement {
  before_date: string; after_date: string; before_run: string; after_run: string;
  visibility_kind: 'first_observed' | 'recovered' | 'insufficient_context' | null;
  exited_top_3: boolean; exited_top_10: boolean;
}
export interface KeywordObservation {
  date: string; run_id: string; rank: number | null; status: string; definition_hash: string | null;
  actual_depth: number | null; segment: number;
}
export interface KeywordSummary {
  query_id: string; query: string; lane: string; product_area: string; product_fit: string;
  first_tracked: string; tracking_status: 'tracked' | 'stopped'; latest_observation: string | null;
  first_rank: number | null; latest_rank: number | null; last_recorded_rank: number | null;
  net: QueryMovement | null; definition_changed: boolean; currently_lost: boolean; newly_tracked: boolean;
  became_visible_when_tracked: boolean; observations: KeywordObservation[]; events: MarketingEvent[];
  counts: ReturnType<typeof movementCounts>; recoveries: number;
}
export interface CoveragePoint {
  date: string; run_id: string; tracked: number; top_1: number; top_3: number; top_10: number; top_100: number;
}
export interface CatalogStep { date: string; newly_tracked: string[]; resumed: string[]; stopped: string[]; redefined: string[]; }
export interface MarketingAnalytics {
  comparable: boolean; keywords: KeywordSummary[];
  activity: Record<ActivityKey, { unique: number; events: number; positions: number }>;
  visibility: { first_observed: number; recovered: number; insufficient_context: number; still_lost: number; introduced_visible: number };
  tracking: { baseline: number; current: number; stable_cohort: number; timeline: CatalogStep[] };
  series: { all: CoveragePoint[]; stable: CoveragePoint[] };
}

/** Aggregate saved observations; catalog membership is never a rank movement. */
/** Carries only the last snapshot and the minimum evidence for earlier segments. */
export function marketingTracker() {
  const seen = new Map<string, string>(); const everRanked = new Set<string>();
  const segments = new Map<string, { number: number; hash: string; lost: boolean }>();
  return {
    seen, previous: new Map<string, MovementQuery>(),
    observe(q: MovementQuery, date: string) {
      const previous = this.previous;
      const id = q.query_id;
      const before = previous.get(id);
      const firstSeen = seen.get(id);
      if (!firstSeen) seen.set(id, date);
      const oldSegment = segments.get(id);
      const continuous = !!before && before.definition_hash === q.definition_hash && before.status === 'complete' && q.status === 'complete';
      const segment = continuous && oldSegment ? oldSegment : { number: (oldSegment?.number ?? -1) + 1, hash: q.definition_hash, lost: false };
      segments.set(id, segment);
      const movement = before && before.definition_hash === q.definition_hash ? classifyMovement(before, q) : null;
      const visibilityKind: MarketingEvent["visibility_kind"] = movement?.outcome === 'found'
        ? segment.lost ? 'recovered' : !everRanked.has(id) ? 'first_observed' : 'insufficient_context'
        : null;
      if (movement?.outcome === 'withheld') segment.lost = false;
      if (movement?.outcome === 'lost_visibility') segment.lost = true;
      if (q.rank !== null && q.status === 'complete') { everRanked.add(id); segment.lost = false; }
      return {before,firstSeen,segment,movement,visibilityKind};
    },
  };
}

export function aggregateMarketingHistory(
  runs: HistoricalRun[], queryMaps: Map<string, MarketingQuery[]>, from: string | null, to: string | null, tracking = marketingTracker(),
): MarketingAnalytics {
  // Defensively exclude future context even for callers that loaded a wider interval.
  runs = runs.filter(r => !to || r.report_date <= to);
  const indexed = new Map(runs.map(run => [run.id,new Map((queryMaps.get(run.id) ?? []).map(q => [q.query_id,q]))]));
  const selected = runs.filter(r => !from || r.report_date >= from);
  const selectedIds = new Set(selected.map(r => r.id));
  const firstSelected = selected[0]; const lastSelected = selected.at(-1);
  const summaries = new Map<string, KeywordSummary>();
  const { seen } = tracking;
  const timelines: CatalogStep[] = [];
  let previousRun: HistoricalRun | undefined;
  for (const run of runs) {
    const current = new Map((queryMaps.get(run.id) ?? []).map(q => [q.query_id, q]));
    const included = selectedIds.has(run.id);
    const countTransition = included && previousRun !== undefined && selectedIds.has(previousRun.id);
    const step: CatalogStep = { date: run.report_date, newly_tracked: [], resumed: [], stopped: [], redefined: [] };
    for (const [id, q] of current) {
      const {before,firstSeen,segment,movement,visibilityKind} = tracking.observe(q,run.report_date);
      if (countTransition) {
        if (!before) (firstSeen ? step.resumed : step.newly_tracked).push(id);
        else if (before.definition_hash !== q.definition_hash) step.redefined.push(id);
      }
      if (!included) continue;
      let row = summaries.get(id);
      if (!row) {
        row = { query_id: id, query: q.query, lane: q.lane, product_area: q.product_area, product_fit: q.product_fit,
          first_tracked: seen.get(id)!, tracking_status: 'stopped', latest_observation: null,
          first_rank: null, latest_rank: null, last_recorded_rank: null, net: null, definition_changed: false,
          currently_lost: false, newly_tracked: false, became_visible_when_tracked: false, observations: [], events: [],
          counts: movementCounts([]), recoveries: 0 };
        summaries.set(id, row);
      }
      row.query = q.query; row.lane = q.lane; row.product_area = q.product_area; row.product_fit = q.product_fit;
      row.definition_changed ||= !!before && before.definition_hash !== q.definition_hash;
      if (countTransition && !before && !firstSeen) {
        row.newly_tracked = true; row.became_visible_when_tracked = q.rank !== null && q.status === 'complete';
      }
      row.observations.push({ date: run.report_date, run_id: run.id, rank: q.rank, status: q.status,
        definition_hash: q.definition_hash, actual_depth: q.actual_depth, segment: segment.number });
      row.latest_observation = run.report_date; row.last_recorded_rank = q.rank;
      if (run.id === lastSelected?.id) { row.tracking_status = 'tracked'; row.latest_rank = q.rank; row.currently_lost = segment.lost && q.status === 'complete'; }
      if (countTransition && movement) {
        row.counts[movement.outcome]++;
        row.counts.positions_gained += movement.positions_gained; row.counts.positions_lost += movement.positions_lost;
        if (!["unchanged","not_visible"].includes(movement.outcome)) row.events.push({ ...movement, before_date: previousRun!.report_date, after_date: run.report_date,
          before_run: previousRun!.id, after_run: run.id, visibility_kind: visibilityKind,
          exited_top_3: movement.outcome === 'dropped' && before!.rank! <= 3 && q.rank! > 3,
          exited_top_10: movement.outcome === 'dropped' && before!.rank! <= 10 && q.rank! > 10 });
      }
    }
    if (countTransition) {
      for (const id of tracking.previous.keys()) if (!current.has(id)) step.stopped.push(id);
      timelines.push(step);
    }
    if (included) for (const [id, row] of summaries) if (!current.has(id)) {
      row.observations.push({ date: run.report_date, run_id: run.id, rank: null, status: 'not_tracked', definition_hash: null, actual_depth: null, segment: -1 });
    }
    tracking.previous = current; previousRun = run;
  }
  const keywords = [...summaries.values()].sort((a,b) => a.query.localeCompare(b.query));
  // Fill earlier selected slots for keywords introduced after the selected baseline.
  for (const row of keywords) {
    const byDate = new Map(row.observations.map(o => [o.run_id, o]));
    row.observations = selected.map(run => byDate.get(run.id) ?? { date: run.report_date, run_id: run.id, rank: null, status: 'not_tracked', definition_hash: null, actual_depth: null, segment: -1 });
    const last = row.observations.filter(o => o.status !== 'not_tracked').at(-1);
    const sameSegment = last ? row.observations.filter(o => o.segment === last.segment && o.status === 'complete') : [];
    row.first_rank = sameSegment[0]?.rank ?? null;
    row.recoveries = row.events.filter(e => e.visibility_kind === 'recovered').length;
    if (row.tracking_status === 'tracked' && sameSegment.length >= 2) {
      const first = sameSegment[0]; const end = sameSegment.at(-1)!;
      const observation = (o: KeywordObservation): MovementQuery => ({ query_id: row.query_id, query: row.query, definition_hash: o.definition_hash!, rank: o.rank,
        requested_depth: lastSelected!.requested_depth, actual_depth: o.actual_depth!, exhausted: indexed.get(o.run_id)?.get(row.query_id)?.exhausted ?? false, status: o.status });
      row.net = classifyMovement(observation(first), observation(end));
    }
  }
  const activity = Object.fromEntries((['improved','dropped','found','lost_visibility','newly_tracked'] as ActivityKey[]).map(key => {
    const matching = keywords.filter(row => key === 'newly_tracked' ? row.newly_tracked : row.counts[key] > 0);
    return [key, { unique: matching.length, events: key === 'newly_tracked' ? matching.length : matching.reduce((n,row) => n + row.counts[key],0),
      positions: key === 'improved' || key === 'dropped' ? matching.reduce((n,row) => n + (key === 'improved' ? row.counts.positions_gained : row.counts.positions_lost),0) : 0 }];
  })) as MarketingAnalytics['activity'];
  const stableIds = new Set<string>();
  for (const q of queryMaps.get(firstSelected?.id ?? '') ?? []) if (selected.every(run => indexed.get(run.id)?.get(q.query_id)?.definition_hash === q.definition_hash && indexed.get(run.id)?.get(q.query_id)?.status === 'complete')) stableIds.add(q.query_id);
  const series = (stable: boolean): CoveragePoint[] => selected.map(run => {
    const rows = (queryMaps.get(run.id) ?? []).filter(q => !stable || stableIds.has(q.query_id));
    const count = (threshold: number) => rows.filter(q => q.status === 'complete' && q.rank !== null && q.rank <= threshold).length;
    return { date: run.report_date, run_id: run.id, tracked: rows.length, top_1: count(1), top_3: count(3), top_10: count(10), top_100: count(100) };
  });
  const events = keywords.flatMap(row => row.events);
  return { comparable: selected.length >= 2, keywords, activity,
    visibility: { first_observed: events.filter(e => e.visibility_kind === 'first_observed').length,
      recovered: events.filter(e => e.visibility_kind === 'recovered').length,
      insufficient_context: events.filter(e => e.visibility_kind === 'insufficient_context').length,
      still_lost: keywords.filter(row => row.currently_lost && row.counts.lost_visibility > 0).length,
      introduced_visible: keywords.filter(row => row.became_visible_when_tracked).length },
    tracking: { baseline: queryMaps.get(firstSelected?.id ?? '')?.length ?? 0, current: queryMaps.get(lastSelected?.id ?? '')?.length ?? 0, stable_cohort: stableIds.size, timeline: timelines },
    series: { all: series(false), stable: series(true) } };
}
