/** Frozen v1 references: direct-competitor p90 in production D1 on 2026-10-06. */
export const PRIORITY_VERSION = "review-priority-v1";
export const PRIORITY_REFERENCES = { downloads_30d: 1813, likes: 75, release_age_days: 365 } as const;

export interface PriorityInput {
  downloads_30d: number | null;
  likes: number | null;
  published_at: string | null;
  source_timestamps?: { downloads_30d: string | null; likes: string | null; published_at: string | null };
}

export interface ReviewPriority {
  score: number | null;
  version: typeof PRIORITY_VERSION;
  as_of: string;
  status: "complete" | "partial" | "unavailable";
  components: { downloads: number | null; likes: number | null; release_age: number | null };
  inputs: { downloads_30d: number | null; likes: number | null; published_at: string | null; release_age_days: number | null };
  source_timestamps: NonNullable<PriorityInput["source_timestamps"]>;
  missing_inputs: Array<"downloads_30d" | "likes" | "published_at">;
}

export function priorityDate(value = new Date().toISOString().slice(0, 10)): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error("as_of must be a valid UTC date (YYYY-MM-DD).");
  }
  return value;
}

const count = (value: number | null) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const round = (value: number) => Math.round(value * 100) / 100;

/** Scores observed metrics only. Features, pub points and review status are not inputs. */
export function calculateReviewPriority(input: PriorityInput, date = priorityDate()): ReviewPriority {
  const as_of = priorityDate(date);
  const downloads = count(input.downloads_30d);
  const likes = count(input.likes);
  const published = typeof input.published_at === "string" && Number.isFinite(Date.parse(input.published_at)) ? input.published_at : null;
  const age = published === null ? null : Math.max(0, (Date.parse(`${as_of}T00:00:00Z`) - Date.parse(published)) / 86400000);
  const raw = {
    downloads: downloads === null ? null : 50 * (downloads / (downloads + PRIORITY_REFERENCES.downloads_30d)),
    likes: likes === null ? null : 30 * (likes / (likes + PRIORITY_REFERENCES.likes)),
    release_age: age === null ? null : 20 * Math.min(age / PRIORITY_REFERENCES.release_age_days, 1),
  };
  const missing_inputs: ReviewPriority["missing_inputs"] = [];
  if (downloads === null) missing_inputs.push("downloads_30d");
  if (likes === null) missing_inputs.push("likes");
  if (published === null) missing_inputs.push("published_at");
  return {
    score: missing_inputs.length === 3 ? null : round((raw.downloads ?? 0) + (raw.likes ?? 0) + (raw.release_age ?? 0)),
    version: PRIORITY_VERSION, as_of,
    status: missing_inputs.length === 3 ? "unavailable" : missing_inputs.length ? "partial" : "complete",
    components: { downloads: raw.downloads === null ? null : round(raw.downloads), likes: raw.likes === null ? null : round(raw.likes), release_age: raw.release_age === null ? null : round(raw.release_age) },
    inputs: { downloads_30d: downloads, likes, published_at: published, release_age_days: age },
    source_timestamps: input.source_timestamps ?? { downloads_30d: null, likes: null, published_at: null },
    missing_inputs,
  };
}

export interface PriorityBatchRequest { as_of: string; after: string; dry_run: boolean }
export interface PriorityBatchResponse {
  as_of: string; after: string; next_cursor: string | null; dry_run: boolean;
  processed: number; updated: number;
  packages: Array<{ package_name: string; review_priority: ReviewPriority }>;
}

export function priorityBatchRequest(body: unknown): PriorityBatchRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a priority batch object.");
  const value = body as Record<string, unknown>;
  if (value.as_of !== undefined && typeof value.as_of !== "string") throw new Error("as_of must be a UTC date.");
  if (value.after !== undefined && (typeof value.after !== "string" || value.after !== "" && !/^[a-z][a-z0-9_]{0,99}$/.test(value.after))) throw new Error("Invalid priority cursor.");
  if (value.dry_run !== undefined && typeof value.dry_run !== "boolean") throw new Error("dry_run must be boolean.");
  return { as_of: priorityDate(value.as_of as string | undefined), after: (value.after as string | undefined) ?? "", dry_run: value.dry_run === true };
}
