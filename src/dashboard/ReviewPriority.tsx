import type { ReviewPriority } from "../shared/competitor-priority.js";
import { formatDate } from "./api-client.js";

const points = (value: number | null) => value === null ? "Missing" : value.toFixed(2);

export function ReviewPriorityCell({ priority }: { priority?: ReviewPriority | null }) {
  if (!priority) return <><span>—</span><small>Not calculated</small></>;
  return <><span>{priority.score === null ? "—" : `${priority.score.toFixed(2)} / 100`}</span>
    <small>{priority.status === "complete" ? "Calculated" : priority.status === "partial" ? "Partial inputs" : "Inputs unavailable"} · {formatDate(priority.as_of)}</small></>;
}

export function ReviewPriorityBreakdown({ priority, metricsError }: { priority?: ReviewPriority | null; metricsError?: string | null }) {
  if (!priority) return <p>Review priority has not been calculated.</p>;
  const timestamps = priority.source_timestamps;
  const stale = metricsError || [timestamps.downloads_30d, timestamps.likes].some(value => value && Date.now() - Date.parse(value) > 8 * 86400000);
  return <section aria-label="Review priority breakdown">
    <h3>Review priority · {priority.score === null ? "Unavailable" : `${priority.score.toFixed(2)} / 100`}</h3>
    <p>Higher scores prioritize manual examination. Downloads contribute up to 50 points, likes up to 30, and release age up to 20 after one year.</p>
    <dl><dt>30-day downloads</dt><dd>{points(priority.components.downloads)} / 50 · Observed {formatDate(timestamps.downloads_30d)}</dd>
      <dt>Likes</dt><dd>{points(priority.components.likes)} / 30 · Observed {formatDate(timestamps.likes)}</dd>
      <dt>Release age</dt><dd>{points(priority.components.release_age)} / 20 · Release metadata observed {formatDate(timestamps.published_at)}</dd></dl>
    <p>Calculated for {formatDate(priority.as_of)} · {priority.version}.</p>
    {priority.missing_inputs.length > 0 && <p>Missing inputs: {priority.missing_inputs.map(value => value.replaceAll("_", " ")).join(", ")}. Missing inputs contribute no points; weights are not redistributed.</p>}
    {stale && <p>Metrics are stale or their latest refresh failed. The score uses the saved observations.</p>}
    <p>Examine the action evidence and migration caveats before choosing a replacement candidate. Release age alone does not establish abandonment.</p>
  </section>;
}
