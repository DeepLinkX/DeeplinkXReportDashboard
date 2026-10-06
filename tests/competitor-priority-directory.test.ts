import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompetitorDirectory } from "../src/dashboard/CompetitorDirectory.js";
import { useApi } from "../src/dashboard/api-client.js";
import { calculateReviewPriority } from "../src/shared/competitor-priority.js";

vi.mock("../src/dashboard/api-client.js",async(importOriginal)=>({
  ...await importOriginal<typeof import("../src/dashboard/api-client.js")>(),useApi:vi.fn(),
}));
afterEach(()=>vi.resetAllMocks());

describe("competitor directory review priority",()=>{
  it("renders a calibrated score, distinct sort labels, and keeps server sorting parameters",()=>{
    const priority=calculateReviewPriority({downloads_30d:83616,likes:295,published_at:"2025-02-13T23:41:15.141104Z"},"2026-10-06");
    vi.mocked(useApi).mockReturnValue({loading:false,error:null,data:{
      competitors:[{package_name:"store_redirect",providers:["Play Store"],actions:["openAppPage"],relationship:"direct",migration_status:"partial",downloads_30d:83616,likes:295,points:160,max_points:160,metrics_captured_at:"2026-09-30",published_version:"2.0.4",published_at:"2025-02-13",relevant_occurrence_count:5,relevant_best_rank:1,review_priority:priority,review_priority_score:priority.score}],
      total:1,page:1,limit:50,coverage:{registered:1,classified:1,unresolved:0,partial:0,jobs:[],supplemental_queries:0,deferred_queries:0},facets:{providers:["Play Store"],actions:["openAppPage"],platforms:[]},
    }});
    const html=renderToStaticMarkup(createElement(MemoryRouter,{initialEntries:["/competitors?sort=priority&order=asc"]},createElement(CompetitorDirectory)));
    expect(html).toContain("<th>Review priority</th>");
    expect(html).toContain("92.86 / 100");
    expect(html).toContain('<option value="priority" selected="">Review priority</option>');
    expect(html).toContain('<option value="score">Pub points</option>');
    expect(html).toContain("Evidence and comparison");
    expect(useApi).toHaveBeenCalledWith("/api/v1/competitors?sort=priority&order=asc");
  });
});
