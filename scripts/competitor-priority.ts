import { priorityBatchRequest, type PriorityBatchRequest, type PriorityBatchResponse } from "../src/shared/competitor-priority.js";

export function parsePriorityArguments(args: string[]): PriorityBatchRequest {
  const body: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (seen.has(option)) throw new Error(`Duplicate option: ${option}`);
    seen.add(option);
    if (option === "--dry-run") body.dry_run = true;
    else if (option === "--after" || option === "--as-of") {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`${option} requires a value.`);
      body[option === "--after" ? "after" : "as_of"] = value;
    } else throw new Error(`Unknown scoring option: ${option}`);
  }
  if (body.after && !body.as_of) throw new Error("Resume with both --after and the original --as-of date.");
  return priorityBatchRequest(body);
}

export async function runPriorityScoring(base: string, token: string, request: PriorityBatchRequest, options: {
  fetcher?: typeof fetch;
  checkpoint?: (request: PriorityBatchRequest) => void;
  batch?: (response: PriorityBatchResponse) => void;
} = {}): Promise<{ processed: number; updated: number; as_of: string; dry_run: boolean }> {
  let after = request.after;
  let processed = 0;
  let updated = 0;
  for (;;) {
    const body = { ...request, after };
    // Print the uncompleted cursor before sending: an uncertain response is safe to replay.
    options.checkpoint?.(body);
    const response = await (options.fetcher ?? fetch)(`${base}/api/v1/admin/competitors/priority/recalculate`, {
      method: "POST", signal: AbortSignal.timeout(60000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json",
        "idempotency-key": `competitors:priority:${request.as_of}:${request.dry_run ? "preview" : "write"}:${after || "start"}` },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}. Stop here; resume using the last printed checkpoint.`);
    const result = await response.json() as PriorityBatchResponse;
    if (result.as_of !== request.as_of || result.after !== after || result.dry_run !== request.dry_run
      || !Number.isInteger(result.processed) || result.processed < 0 || result.processed > 100
      || !Number.isInteger(result.updated) || result.updated < 0 || result.updated > result.processed
      || result.next_cursor !== null && (typeof result.next_cursor !== "string" || !/^[a-z][a-z0-9_]{0,99}$/.test(result.next_cursor) || result.next_cursor <= after || result.processed !== 100)) {
      throw new Error("Invalid scoring response; resume using the last printed checkpoint.");
    }
    processed += result.processed;
    updated += result.updated;
    options.batch?.(result);
    if (result.next_cursor === null) return { processed, updated, as_of: request.as_of, dry_run: request.dry_run };
    after = result.next_cursor;
  }
}
