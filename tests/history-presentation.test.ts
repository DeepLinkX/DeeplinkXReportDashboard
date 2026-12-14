import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HistoryCoverage } from "../src/dashboard/HistoryCoverage.js";
import type { HistorySummary } from "../src/dashboard/api-client.js";

function summary(overrides: Partial<HistorySummary> = {}): HistorySummary {
  return {
    profile: "full",
    range: { from: "2026-07-01", to: "2026-11-08", first_report_date: "2026-07-06", last_report_date: "2026-09-19", snapshot_count: 5 },
    reports: [], net: null, timeline: [], excluded_runs: [], interpretation: "",
    ...overrides,
  };
}

describe("history coverage explanation", () => {
  it("distinguishes the requested dates from the available comparison endpoints", () => {
    const html = renderToStaticMarkup(createElement(HistoryCoverage, { summary: summary() }));
    expect(html).toContain("Selected range (UTC)");
    expect(html).toContain("Available report dates:");
    for (const date of ["2026-07-01", "2026-11-08", "2026-07-06", "2026-09-19"]) {
      const formatted = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(date));
      expect(html).toContain(formatted);
    }
    expect(html).toContain("Activity covers every compatible adjacent report");
    expect(html).not.toContain("Incomplete full runs excluded");
  });

  it("shows incomplete dates even when the selected range has no compatible reports", () => {
    const html = renderToStaticMarkup(createElement(HistoryCoverage, { summary: summary({
      range: { from: "2026-11-01", to: "2026-11-08", first_report_date: null, last_report_date: null, snapshot_count: 0 },
      excluded_runs: [{ id: "incomplete", profile: "full", report_date: "2026-11-01", depth: null, status: "incomplete", trigger_source: "cron", reason: "incomplete" }],
    }) }));
    expect(html).toContain("No compatible reports in this range");
    expect(html).toContain("Incomplete full runs excluded");
    expect(html).toContain("2026-11-01");
    expect(html).not.toContain("Not captured");
  });

  it("labels unbounded history without inventing selected endpoints", () => {
    const data = summary();
    data.range.from = null;
    data.range.to = null;
    const html = renderToStaticMarkup(createElement(HistoryCoverage, { summary: data }));
    expect(html).toContain("All history");
    expect(html).not.toContain("Not captured");
  });
});
