import { describe, it, expect, vi } from "vitest";
import { parsePriorityArguments, runPriorityScoring } from "../scripts/competitor-priority.js";

const request={as_of:"2026-10-06",after:"",dry_run:false};
const batch=(after:string,next_cursor:string|null,processed:number,dry_run=false)=>({as_of:request.as_of,after,next_cursor,processed,updated:dry_run?0:processed,dry_run,packages:[]});

describe("score script", () => {
  it("parses preview and explicit same-date resumption", () => {
    expect(parsePriorityArguments(["--dry-run","--as-of",request.as_of,"--after","open_store"])).toEqual({...request,dry_run:true,after:"open_store"});
    expect(()=>parsePriorityArguments(["--after","open_store"])).toThrow(/original/);
    for(const args of [["--full"],["--as-of"],["--dry-run","--dry-run"],["--as-of","2026-02-30"]])expect(()=>parsePriorityArguments(args)).toThrow();
  });
  it("executes sequential batches and keeps a fixed date and authorization", async () => {
    const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(batch("","candidate_100",100))).mockResolvedValueOnce(Response.json(batch("candidate_100",null,4)));
    const checkpoint=vi.fn();
    expect(await runPriorityScoring("https://test","test-token",request,{fetcher,checkpoint})).toMatchObject({processed:104,updated:104});
    expect(fetcher).toHaveBeenCalledTimes(2);
    const second=fetcher.mock.calls[1][1]!;
    expect(JSON.parse(second.body as string)).toEqual({...request,after:"candidate_100"});
    expect((second.headers as Record<string,string>).authorization).toBe("Bearer test-token");
    expect(checkpoint.mock.calls.map(([cursor])=>cursor.after)).toEqual(["","candidate_100"]);
  });
  it("stops on quota without retrying and can resume the unfinished batch", async () => {
    const failed=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(batch("","candidate_100",100))).mockResolvedValueOnce(new Response("quota",{status:503}));
    const checkpoint=vi.fn();
    await expect(runPriorityScoring("https://test","test-token",request,{fetcher:failed,checkpoint})).rejects.toThrow(/503/);
    expect(failed).toHaveBeenCalledTimes(2);
    const resume=checkpoint.mock.calls.at(-1)![0];
    const recovered=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(batch("candidate_100",null,3)));
    expect(await runPriorityScoring("https://test","test-token",resume,{fetcher:recovered})).toMatchObject({processed:3});
    expect(JSON.parse(recovered.mock.calls[0][1]!.body as string).after).toBe("candidate_100");
  });
  it("preserves dry-run mode across pages and rejects a stalled cursor", async () => {
    const preview={...request,dry_run:true};
    const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(batch("","candidate_100",100,true))).mockResolvedValueOnce(Response.json(batch("candidate_100",null,1,true)));
    expect(await runPriorityScoring("https://test","test-token",preview,{fetcher})).toMatchObject({updated:0,dry_run:true});
    const stalled=vi.fn<typeof fetch>().mockResolvedValue(Response.json(batch("candidate_100","candidate_100",100)));
    await expect(runPriorityScoring("https://test","test-token",{...request,after:"candidate_100"},{fetcher:stalled})).rejects.toThrow(/Invalid/);
    expect(stalled).toHaveBeenCalledOnce();
  });
});
