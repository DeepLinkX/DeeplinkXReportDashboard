import { formatDate, type HistorySummary } from "./api-client";

export function HistoryCoverage({ summary }: { summary: HistorySummary }) {
  const { range, profile } = summary;
  const incomplete = summary.excluded_runs.filter((run) => run.reason === "incomplete" && run.status !== "skipped");
  const selected = range.from && range.to
    ? `${formatDate(range.from)} → ${formatDate(range.to)}`
    : "All history";
  const available = range.first_report_date && range.last_report_date
    ? `${formatDate(range.first_report_date)} → ${formatDate(range.last_report_date)}`
    : "No compatible reports in this range";

  return <>
    <div className="range-context"><span>Selected range (UTC)</span><strong>{selected}</strong></div>
    <div className="range-context"><span>{range.snapshot_count} compatible {profile} snapshots</span><strong>Available report dates: {available}</strong></div>
    <p className="muted">Activity covers every compatible adjacent report in this range. The endpoint comparison below uses only the first and last reports.</p>
    {incomplete.length > 0 && <div className="warning-banner" role="status"><strong>Incomplete {profile} runs excluded</strong><span>{incomplete.map((run) => run.report_date).join(", ")}. No comparable report is available for these observations. Open the report details below for its status.</span></div>}
  </>;
}
