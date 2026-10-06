import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, afterEach } from "vitest";
import { calculateReviewPriority, priorityBatchRequest, priorityDate } from "../src/shared/competitor-priority.js";
import { directoryOptions, filterDirectory } from "../src/worker/intelligence.js";
import { canonicalPublicRequest } from "../src/worker/cache.js";
import type { IntelligencePackage } from "../src/shared/intelligence.js";
import { ReviewPriorityCell, ReviewPriorityBreakdown } from "../src/dashboard/ReviewPriority.js";

const date = "2026-10-06";
const input = { downloads_30d: 83616, likes: 295, published_at: "2025-02-13T23:41:15.141104Z" };
afterEach(() => vi.restoreAllMocks());

describe("calibrated review priority", () => {
  it.each([
    ["store_redirect", 83616, 295, "2025-02-13T23:41:15.141104Z", 92.86],
    ["maps_launcher", 12202, 472, "2024-12-27T16:54:39.864148Z", 89.42],
    ["open_store", 27227, 116, "2022-12-01T04:51:24.374481Z", 85.10],
    ["map_launcher", 185997, 963, "2026-07-27T22:22:11.421116Z", 81.19],
    ["whatsapp_unilink", 4788, 341, "2022-11-20T16:10:39.084344Z", 80.86],
    ["whatsapp_share", 143, 40, "2023-09-10T18:27:17.006052Z", 34.09],
  ])("reproduces the D1 calibration for %s", (_name, downloads, likes, published, expected) => {
    expect(calculateReviewPriority({downloads_30d: downloads as number, likes: likes as number, published_at: published as string}, date).score).toBe(expected);
  });

  it("uses half-maximum references and caps age after one year", () => {
    const result = calculateReviewPriority({downloads_30d:1813,likes:75,published_at:"2025-10-06T00:00:00Z"}, date);
    expect(result.components).toEqual({downloads:25,likes:15,release_age:20});
    expect(result.score).toBe(60);
    expect(calculateReviewPriority({...input,published_at:"2026-10-06"},date).components.release_age).toBe(0);
    expect(calculateReviewPriority({...input,published_at:"2027-01-01"},date).components.release_age).toBe(0);
  });

  it("distinguishes zero, invalid and missing inputs without redistributing weights", () => {
    expect(calculateReviewPriority({downloads_30d:0,likes:0,published_at:date},date)).toMatchObject({score:0,status:"complete",missing_inputs:[]});
    expect(calculateReviewPriority({downloads_30d:1813,likes:null,published_at:null},date)).toMatchObject({score:25,status:"partial",missing_inputs:["likes","published_at"]});
    expect(calculateReviewPriority({downloads_30d:NaN,likes:-1,published_at:"invalid"},date)).toMatchObject({score:null,status:"unavailable"});
    expect(calculateReviewPriority({downloads_30d:Infinity,likes:null,published_at:null},date).score).toBeNull();
  });

  it("is monotonic and stable independent of wall clock or other packages", () => {
    const low=calculateReviewPriority({...input,downloads_30d:100,likes:10},date);
    expect(calculateReviewPriority({...input,downloads_30d:1000,likes:10},date).score!).toBeGreaterThan(low.score!);
    expect(calculateReviewPriority({...input,downloads_30d:100,likes:100},date).score!).toBeGreaterThan(low.score!);
    const before=calculateReviewPriority(input,date);
    vi.spyOn(Date,"now").mockReturnValue(Date.parse("2030-01-01"));
    expect(calculateReviewPriority(input,date)).toEqual(before);
    expect(calculateReviewPriority({...input,downloads_30d:Number.MAX_VALUE,likes:Number.MAX_VALUE},date).score).toBe(100);
  });

  it("preserves per-field provenance and validates batch cursors/dates", () => {
    const source_timestamps={downloads_30d:"2026-09-30",likes:"2026-09-01",published_at:"2026-09-30"};
    expect(calculateReviewPriority({...input,source_timestamps},date).source_timestamps).toEqual(source_timestamps);
    expect(()=>priorityDate("2026-02-30")).toThrow();
    expect(()=>priorityDate("not-a-date")).toThrow();
    expect(()=>priorityBatchRequest({as_of:date,after:"a' OR 1=1"})).toThrow();
    expect(()=>priorityBatchRequest({as_of:date,dry_run:"true"})).toThrow();
    expect(priorityBatchRequest({as_of:date})).toEqual({as_of:date,after:"",dry_run:false});
  });
});

describe("priority directory sorting", () => {
  const item={relationship:"direct",providers:[],actions:[],platforms:[],review_status:"reviewed",description:"",published_at:null,review_priority_score:92.86} as IntelligencePackage;
  const rows=[{...item,package_name:"b"},{...item,package_name:"a"},{...item,package_name:"c",review_priority_score:34.09},{...item,package_name:"d",review_priority_score:null}];
  it("keeps unavailable values last in both directions with name tie-breaking", () => {
    const opts=directoryOptions(new URL("https://test/api/v1/competitors?sort=priority"));
    expect(filterDirectory(rows,opts).map(r=>r.package_name)).toEqual(["a","b","c","d"]);
    expect(filterDirectory(rows,{...opts,order:"asc"}).map(r=>r.package_name)).toEqual(["c","a","b","d"]);
    expect(directoryOptions(new URL("https://test/api/v1/competitors")).sort).toBe("downloads");
    expect(new URL(canonicalPublicRequest(new Request("https://test/api/v1/competitors?sort=priority&order=asc"))!.url).search).toBe("?sort=priority&order=asc");
  });
});

describe("priority presentation", () => {
  it("shows the score, weights, partial inputs, calculation date and stale provenance", () => {
    vi.spyOn(Date,"now").mockReturnValue(Date.parse(date));
    const priority=calculateReviewPriority({...input,likes:null,source_timestamps:{downloads_30d:"2026-08-01",likes:null,published_at:"2026-09-30"}},date);
    expect(renderToStaticMarkup(createElement(ReviewPriorityCell,{priority}))).toContain("Partial inputs");
    const html=renderToStaticMarkup(createElement(ReviewPriorityBreakdown,{priority}));
    expect(html).toContain("up to 50 points");
    expect(html).toContain("likes up to 30");
    expect(html).toContain("Missing inputs: likes");
    expect(html).toContain("Metrics are stale");
    expect(html).toContain("review-priority-v1");
    expect(html).toContain("2026");
    expect(renderToStaticMarkup(createElement(ReviewPriorityCell,{}))).toContain("Not calculated");
  });
});
