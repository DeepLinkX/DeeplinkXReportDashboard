import { calculateReviewPriority, priorityBatchRequest, type PriorityBatchResponse, type ReviewPriority } from "../shared/competitor-priority.js";

interface PriorityRow {
  review_priority_score: number | null;
  package_name: string; downloads_30d: number | null; likes: number | null; published_at: string | null;
  metadata_json: string | null; score_json: string | null; metadata_captured_at: string | null; metrics_captured_at: string | null;
  review_priority_json: string | null;
}
const columns = "review_priority_score,package_name,downloads_30d,likes,published_at,metadata_json,score_json,metadata_captured_at,metrics_captured_at,review_priority_json";
const parse = <T>(value: string | null): Partial<T> => {
  try {
    const result: unknown = value ? JSON.parse(value) : null;
    return result && typeof result === "object" && !Array.isArray(result) ? result as Partial<T> : {};
  } catch { return {}; }
};

function calculate(row: PriorityRow, as_of: string): ReviewPriority {
  const metadata = parse<{ published: string }>(row.metadata_json);
  const score = parse<{ field_observed_at: Record<string, string | null> }>(row.score_json);
  return calculateReviewPriority({
    downloads_30d: row.downloads_30d, likes: row.likes, published_at: row.published_at ?? metadata.published ?? null,
    source_timestamps: {
      downloads_30d: score.field_observed_at?.downloads_30d ?? row.metrics_captured_at,
      likes: score.field_observed_at?.likes ?? row.metrics_captured_at,
      published_at: row.metadata_captured_at,
    },
  }, as_of);
}

/** CAS binds the persisted calculation to the exact inputs read by this batch. */
function statement(env: Env, row: PriorityRow, result: ReviewPriority): D1PreparedStatement {
  // Age-capped scores still need a fresh as_of, but rewriting the indexed
  // numeric column on every pass incurs an unnecessary index write.
  const scoreChanged = row.review_priority_score !== result.score;
  return env.DB.prepare(`UPDATE competitor_registry SET ${scoreChanged ? "review_priority_score=?," : ""}review_priority_json=?
    WHERE package_name=? AND downloads_30d IS ? AND likes IS ? AND published_at IS ? AND
    metadata_json IS ? AND score_json IS ? AND metadata_captured_at IS ? AND metrics_captured_at IS ?
    AND COALESCE(json_extract(review_priority_json,'$.as_of'),'')<=?`)
    .bind(...(scoreChanged ? [result.score] : []), JSON.stringify(result), row.package_name, row.downloads_30d, row.likes, row.published_at,
      row.metadata_json, row.score_json, row.metadata_captured_at, row.metrics_captured_at, result.as_of);
}

export class PriorityConflictError extends Error {}

export async function recalculatePackagePriority(env: Env, name: string): Promise<void> {
  const row = await env.DB.prepare(`SELECT ${columns} FROM competitor_registry WHERE package_name=?`).bind(name).first<PriorityRow>();
  if (!row) return;
  const result = calculate(row, new Date().toISOString().slice(0, 10));
  if (row.review_priority_json === JSON.stringify(result)) return;
  if (!(await statement(env, row, result).run()).meta.changes) throw new PriorityConflictError("Priority inputs changed concurrently; retry the calculation.");
}

/** No upstream requests, classification changes, observations, or report rewrites. */
export async function recalculatePriorityBatch(env: Env, body: unknown): Promise<PriorityBatchResponse> {
  const request = priorityBatchRequest(body);
  const rows = (await env.DB.prepare(`SELECT ${columns} FROM competitor_registry WHERE package_name>? ORDER BY package_name LIMIT 101`).bind(request.after).all<PriorityRow>()).results;
  const selected = rows.slice(0, 100);
  const packages = selected.map(row => ({ package_name: row.package_name, review_priority: calculate(row, request.as_of) }));
  const changes = selected.flatMap((row, index) => {
    const result = packages[index].review_priority;
    // Late deliveries must not regress a calculation made against a newer date.
    if (row.review_priority_json === JSON.stringify(result) || (parse<ReviewPriority>(row.review_priority_json).as_of ?? "") > request.as_of) return [];
    return [statement(env, row, result)];
  });
  let updated = 0;
  if (!request.dry_run && changes.length) {
    const results = await env.DB.batch(changes);
    if (results.some(result => !result.meta.changes)) throw new PriorityConflictError("Priority inputs changed concurrently; resume from the same cursor.");
    updated = results.length;
  }
  return { ...request, next_cursor: rows.length > 100 ? selected[selected.length - 1].package_name : null, processed: selected.length, updated, packages };
}
