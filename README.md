# DeeplinkX Report Dashboard

The canonical DeeplinkX pub.dev visibility history is the public, read-only dashboard:

- Dashboard: <https://deeplinkx-visibility.parham-dev.workers.dev>
- DeeplinkX live demo: <https://deeplinkx.github.io/DeeplinkX/>
- Dashboard source: <https://github.com/DeepLinkX/DeeplinkXReportDashboard>
- Product source: <https://github.com/DeepLinkX/DeeplinkX>

The dashboard measures where `deeplink_x` appears in bounded pub.dev result sets. It is a marketing-maintenance tool for the package owner, not user-installable automation. Visitors can view reports, trends, comparisons, competitors, matrices, legacy sources, and Markdown/CSV/JSON exports without authentication. Administrative actions remain private.

This is a standalone maintainer project. It owns the Worker, dashboard, schema-v3 catalog, D1 migrations, reporting logic, and operational documentation. The DeeplinkX package repository supplies product evidence only and contains no report/dashboard implementation. Keep this guide current whenever the public URL, schedules, schema, commands, storage policy, or maintenance workflow changes.

## Audit profiles

| Profile | Schedule (UTC) | Depth | Selection | Purpose |
| --- | --- | ---: | --- | --- |
| `pulse` | Sunday at 06:00 | Top 10 (one page) | Fixed 48 compact terms, 10 structured expressions, and the four-query matrix for six hero apps | Fast weekly release visibility pulse |
| `full` | First day of each month at 00:00 | Top 100 (up to ten pages or result exhaustion) | Complete app, store, action, and navigation catalog | Broad monthly portfolio audit |

A scheduled pulse is skipped when a full audit is active or already completed on the same UTC date. Cron only creates an idempotent run and enqueues work. A single Queue consumer scans one query at a time, validates package entries and rejects duplicate pages before checkpointing, honors `Retry-After`, and retries transient failures with bounded exponential backoff and jitter. Permanently failed search messages go to the dead-letter queue and make the run incomplete; they are never converted into false “not found” results.

After a full scan completes, the same Queue enriches every raw competitor candidate one package at a time from pub.dev metadata and bounded published README evidence. Dispatches use resumable batches of 100; candidates are not excluded by a global frequency cutoff. The raw report and its immutable exports materialize without waiting for this derived work. A permanent metadata failure leaves that package classified as `unknown` and marks competitor classification partial; pending or failed classification never turns a complete search scan into an incomplete one.

Every weekly snapshot captures the published version and date, description, topics, pub points, likes, 30-day downloads, rendered package page, and rendered score page. Local and published metadata are kept separate so an unpublished checkout is never described as live.

## Schema-v3 catalog

The checked-in catalog is [catalog-v3.json](catalog/catalog-v3.json). Its generator and validator live in this repository alongside the Worker, D1 migrations, dashboard, tests, and migration tooling.

Each query has a stable `query_id`, compact query text, lane, product area, expression type, profiles, product fit, source evidence, definition hash inputs, and catalog version. The catalog includes:

- 48 fixed compact raw terms, including `deeplink`, `deep link`, map launching, store redirects/fallbacks, installation checks, and package alternatives;
- 10 documented `sdk:flutter` and `topic:` expressions;
- four compact terms for every supported app;
- store launcher/redirect terms;
- navigation-provider terms only for documented capabilities;
- existing compact action phrases plus short and verb-based variants for every public app/store action, including `WhatsApp share`, `Telegram profile`, `Telegram open profile`, and `Play Store open app page`.

Pub.dev-channel queries intentionally exclude sentence templates, “how to” searches, Medium titles, and Stack Overflow questions. Those belong to a separate source-backed content-discovery dataset and are not scanned as pub.dev keywords. Duplicate normalized terms share one stable definition rather than expanding across multiple stages.

The Worker refreshes the catalog from the repository default branch before scheduled runs, validates schema, hash, and budgets, and retains the last valid catalog if synchronization fails. It refuses catalogs above 120 pulse or 1,500 full queries before creating a partial run.

Generate a catalog from an explicit, committed DeeplinkX checkout. The generator rejects dirty `pubspec.yaml`, `README.md`, `doc/apps/`, or `lib/src/apps/` evidence so `source_commit` remains reproducible:

```bash
npm run catalog -- --source-repo ../deeplink_x
```

Existing fixed-catalog evidence locations are stable schema-v3 provenance identifiers. They intentionally retain their original value after this repository extraction so moving source code does not redefine historical query hashes. The catalog's top-level `source_url` points to the immutable DeeplinkX product commit used for generation.

## What the numbers mean

Rank is bounded visibility inside one completed pub.dev scan. It is not search volume, traffic, popularity, conversion, revenue, market share, or business demand. Raw competitor frequency is recurrence across this explicit query catalog, not popularity.

Competitor relationships use a versioned deterministic classifier over each package's published name, description, topics, and bounded published README evidence:

- `direct`: evidence establishes overlapping external/provider/map actions, outbound link construction, application-store launching, or fallback behavior;
- `adjacent`: general URL launching, explicit inbound/dynamic-link handling, system sharing, expansion-only actions, or standalone application-availability checks; universal-link terminology alone does not establish inbound behavior;
- `noise`: published metadata establishes unrelated icon, font, UI, theme, or similar functionality;
- `unknown`: metadata is missing or does not establish a relationship; the service never guesses that it is a competitor.

The classifier version is stored per package and run. A future version bump resets only stale candidate rows to planned state so the protected backfill can re-enrich them without touching raw search evidence.

The dashboard shows direct and adjacent packages separately and collapses noise/unknown rows by default. Relevant appearances, best rank, and median rank use only query families compatible with the classified capability. The original raw occurrence, best-rank, median-rank, and dominant-query category remain available as unchanged audit evidence.

Classification is an additive mutable view. It does not change or regenerate the raw competitor sections already stored in immutable Markdown, CSV, or JSON report exports.

Pulse and full series remain separate. Comparisons require the same profile and effective depth and operate only on unchanged stable query IDs. Added, retired, and redefined queries are catalog changes, not rank movement. `LOST` is reported only when the later completed scan reached sufficient depth, or exhausted its results, to establish the absence. A shallower observation cannot establish a loss.

## Historical analytics

The dashboard's [History page](https://deeplinkx-visibility.parham-dev.workers.dev/history?profile=full&range=all) is the canonical view of changes over time. It defaults to the broader `full` top-100 profile and all available history. The selected profile and range stay in the URL so a filtered view can be shared directly.

Available ranges are rolling 30 days, rolling 90 days, one year, all history, and an inclusive custom UTC start/end range. Rolling presets are calculated from the latest available package snapshot rather than the viewer's local date. Pulse/top-10 and full/top-100 histories are never mixed.

The page labels the selected UTC range separately from the available compatible report dates. Ranges containing the same reports produce the same comparison. Incomplete runs in the selected range are called out above the comparison; selecting a later end date does not complete those runs. Package metrics use the selected dates across all profiles, so their coverage may extend beyond the selected profile's rank reports.

The marketer view leads with historical activity across **every compatible adjacent transition**, not just the endpoints. Headline counts are distinct stable keyword IDs per outcome; a keyword can appear in several cards. Each card also shows repeated event counts. Improved/declined cards sum numeric positions gained/lost. Visibility gains/losses do not receive invented numeric rank deltas. The first-to-last comparison remains below the performance table and is explicitly an endpoint comparison.

The five cards show keywords improved, declined, became visible, experienced visibility loss, and newly tracked after the comparison baseline. A keyword introduced already ranked contributes to tracking growth and current coverage, not an invented rank gain. First tracking uses earlier saved profile history through the selected end date; removed and reintroduced keywords are tracking resumptions, not new keywords. Both report endpoints must be in the selected range for a movement or catalog transition to count. One report provides inventory, but the activity cards say “Not enough comparisons.”

Confirmed recovery requires a prior ranking, proven loss, and reappearance within an uninterrupted compatible tracking segment. Definition changes, missing tracking and unusable observations break that continuity. Other returning observations have uncertain prior context. Removed keywords remain visible as “Tracking stopped”; their last recorded rank is not presented as current. First/latest rank and per-keyword net change refer to the latest compatible tracking segment. Earlier segments remain in the evidence table.

Visibility charts use dated observations and show top-1/3/10 percentages (and top-100 for Full), with a separate tracked-count chart and count/denominator tables. The chart-only stable-cohort toggle includes unchanged definitions present in every selected report. Package metrics remain separate. Table search, area/lane/fit/outcome filters, sorting, action presets and CSV downloads do not change the profile/date headline totals. CSV includes all filtered rows, not just the current 50-row page, and never replaces permanent report exports.

For a marketing review: select Full and the reporting dates, review historical activity, inspect coverage growth versus the stable cohort, then work through Lost visibility now, Recent declines, Near top 3, Near top 10 (Full only), and Protect visibility. Open a keyword to inspect dated rank and event evidence before deciding what to change. These are review priorities from observed ranks, not demand or conversion estimates.

Movement terms have exact meanings:

- `improved`: the numeric rank became better; for example, `#7 → #2` gained five positions;
- `dropped`: the numeric rank became worse; for example, `#2 → #7` lost five positions;
- `found`: a previously unranked query entered the completed scan depth;
- `lost visibility`: a previously ranked query disappeared and the later completed depth or result exhaustion proves the absence;
- `withheld`: the observations cannot establish a comparable result, including an incomplete query or a later scan too shallow to prove disappearance;
- `unchanged` and `not visible`: the stable query stayed at the same numeric rank or remained absent at both compatible endpoints.

Skipped scheduled runs have reason `skipped` and appear as informational coverage, not failed scans. Creating/queued/running/finalizing observations have reason `pending`; genuine unfinished failures retain `incomplete`. These are additive exclusion-reason enum values; existing response fields and legacy endpoint defaults remain unchanged. The November 1 skipped Pulse observation reflects a Full audit being active/completed, not an incomplete Pulse search.

Incomplete runs and July 1's `legacy-mixed` observations remain visible in the archive but are excluded from rank movement. When more than one complete report exists for one UTC date, the dashboard selects one canonical observation and prefers live/non-migration evidence over a migrated duplicate. Added, retired, and definition-changed queries remain catalog events rather than rank movement.

Package metrics are independent of the selected rank profile and are canonicalized to one observation per UTC date. Rolling 30-day downloads, likes, and pub points use separate scales and separate charts. Missing observations remain visible gaps; the dashboard never interpolates them. “Rolling 30-day downloads” is the pub.dev snapshot label and is not cumulative downloads, traffic, conversions, or demand.

Public historical interfaces use five-minute Workers Cache entries and tag-based invalidation whenever a report is materialized. Marketing/summary/event responses require browser revalidation (`max-age=0, must-revalidate`) while retaining the existing edge policy. Marketing cache keys contain only profile/from/to; omitted profile and `full` share a key. History response and event cursors are cleared when the view changes, and superseded responses are ignored:

- `GET /api/v1/history/marketing?profile=full|pulse&from=YYYY-MM-DD&to=YYYY-MM-DD` defaults to Full and returns historical unique/event metrics, tracking changes, both cohort series, keyword summaries and dated evidence, endpoint comparison, and classified coverage. It loads only saved report observations and never starts scans or enrichment.
- `GET /api/v1/history/summary?profile=pulse|full&from=YYYY-MM-DD&to=YYYY-MM-DD` returns first-to-last movement, query-level results, catalog changes, adjacent transition summaries, and excluded-run reasons;
- `GET /api/v1/history/events` returns cursor-paginated adjacent-snapshot events and accepts an outcome filter and a maximum page size of 250;
- `GET /api/v1/stats?canonical=1&from=YYYY-MM-DD&to=YYYY-MM-DD` returns one package snapshot per UTC date, preferring non-migration evidence.
- `GET /api/v1/runs/:runId/competitors?relationship=direct,adjacent` returns additive metadata classification, relevant metrics, raw metrics, and classification completeness. Omit the filter or use `all` to preserve the complete bounded candidate response.

## Public API caching

The Worker uses a cache-enabled `PublicAPI` entrypoint behind an uncached gateway. Only canonical public `GET` requests enter that cache. Static Assets, health checks, protected maintainer endpoints, errors, Cron, Queue processing, and outbound pub.dev scans bypass it. New audits always fetch fresh pub.dev pages; successful page checkpoints are resume state, not cross-audit cache entries.

Cache keys contain only validated parameters that affect a response, in a fixed order. Ignored parameters, caller cookies, and authorization headers never create public variants. Profile, date range, outcome, cursor, lane, provider, product area, competitor relationship, run ID, and query ID values remain distinct where they change results.

| Response class | Examples | Browser policy | Edge policy |
| --- | --- | --- | --- |
| Live | Overview summary, run list, active run detail/results | 30 seconds | 30 seconds |
| Historical analytics | Marketing history, history summary/events | Revalidate | 5 minutes plus 60-second stale-while-revalidate |
| Mutable history and derived views | Package statistics, query history, competitor classification, legacy index | 60 seconds | 5 minutes plus 60-second stale-while-revalidate |
| Immutable | Materialized run data, recommendations, compatible comparisons, legacy documents, exports | One year, immutable | One year, immutable |
| Uncached | Health, admin, non-GET, incomplete/error responses | `no-store` | `no-store` |

Overview and live runs use `visibility:mutable`. History, competitors, the directory, classifications, individual packages and active runs have separate tags. Publication invalidates the affected report and derived views. Review imports target the directory, classifications and reviewed packages. Background competitor updates share a delayed purge scheduled for 60 seconds later on the existing Queue. A stale marker can be replaced after five minutes. Directory statistics are reusable within one isolate for up to 60 seconds, keyed by the shared revision. Purge failures leave durable data intact, with at most one private failure diagnostic per minute and bounded cache TTLs as fallback. Every deployment starts with a cold API cache.

To inspect caching without credentials or starting an audit, request the same canonical endpoint twice and inspect `Cf-Cache-Status`:

```bash
curl -sS -D - -o /dev/null \
  'https://deeplinkx-visibility.parham-dev.workers.dev/api/v1/history/summary?profile=pulse'
```

The first request after deployment, expiry, or purge is normally `MISS`; a repeated request is `HIT`. `BYPASS` is expected for health, protected APIs, and `no-store` responses. When investigating stale data, first compare the browser `Cache-Control` and edge `Cloudflare-CDN-Cache-Control` headers, then check private diagnostics for `cache-purge-failed`. Never purge permanent D1 history to correct an edge-cache issue.

Recommendations are deterministic evidence classes:

- `protect`: a high-fit query ranks in the top three;
- `metadata gap`: a relevant phrase is absent from the published name, description, and topics;
- `authority gap`: published metadata contains the phrase, but other results outrank DeeplinkX or DeeplinkX is absent at the completed depth;
- `capability gap`: repository-supported behavior lacks corresponding package-landing wording;
- `noise`: a broad or lower-fit query is dominated by unrelated package categories.

## Permanent history and retention

Public history is permanent. The service never automatically deletes visible reports, normalized ranks, charts, compatible comparisons, package statistics, aggregates, recommendations, exports, or migrated legacy sources.

The guard reads D1 query metadata (`size_after`) against `D1_CAPACITY_BYTES` (524,288,000 bytes). Full-run admission includes the last positive measured increase between full-run startup and post-publication processing. With no sample, admission uses measured bytes alone. A missing or invalid measurement retains the last known ratio and pauses new full runs and raw captures. Inspect the protected workflow health report for measurement time, bytes and the growth sample.

- At 70% measured usage, queue bounded cleanup of expired raw HTTP bodies (90 days) and diagnostics (30 days).
- At 85% measured usage, suspend new raw HTTP captures. Each raw capture checks current size so a long run can cross this threshold safely.
- At 90% measured or projected usage, pause full audits. Pulse still uses its own depth and schedule.

Cleanup processes up to 100 raw rows from one run and 100 diagnostics per delivery. Raw rows require a complete, materialized report and successful SHA-256 verification of all three exports. Unassociated raw data, incomplete runs, missing or corrupt exports, checkpoints, review evidence and public history stay intact. Cleanup saves the cursor and deletions in one D1 batch, tracks logical bytes removed and measures the database again at completion. Logical deletion may leave allocated database pages available for reuse. Compare measured bytes and growth after cleanup before considering external object storage. No R2 binding is required.

## Maintainer operations

Run commands from this repository root. Use the authenticated Cloudflare account that owns Worker `deeplinkx-visibility`, its canonical D1 database `deeplinkx-visibility-v2`, and the scan/dead-letter queues.

### Install, verify, migrate, and deploy

```bash
npm ci
npm run types
npm run typecheck
npm test
npm run test:python
npm run build
git diff --check
```

Use Node.js 22.12 or later. The verification workflow uses Node.js 24, placeholder local bindings, pinned dependencies and the Worker's 2026-08-27 compatibility date. It checks generated types for drift and runs a Vite build and Wrangler dry run. It has no deployment step. `npm run types` also normalizes whitespace in the generated declarations.

For an authorized release, verify an external backup, review pending migrations and available quota, then run `npm run db:migrate:remote` before `npm run deploy`. Migration `0011_raw_snapshot_lookup.sql` indexes successful package snapshot lookups while excluding search pages. Migration `0012_review_resource_identity.sql` indexes package, kind and version so recovery can find related operations without reading the entire resource table. Both indexes are additive. Deployment records the source commit and marks local changes in the version message. Save the printed Worker version ID. Verify health, report hashes, catalog, capacity and Queue progress. A code-only release starts no manual audit, backfill or repair. Preserve both existing Cron expressions (`0 6 * * 1` and `0 0 1 * *`).

### Inspect and recover workflows

Set `DEEPLINKX_VISIBILITY_ADMIN_TOKEN` in the shell from the maintainer secret store. The CLI targets the canonical Worker. `GET /api/v1/admin/workflows` reports recent runs, classification gaps, unfinished intelligence and reviews, cooldowns, resource outcomes, decision counts by state and storage maintenance. Lists use up to 100 rows per page. Pass the returned `next_cursor` to `--after` until null.

```bash
npm run workflows -- health
npm run workflows -- health --list decisions
npm run workflows -- health --list jobs
npm run workflows -- health --list resources --after 0
npm run workflows -- job JOB_ID --dry-run
npm run workflows -- review REVIEW_ID --dry-run
npm run workflows -- resource REVIEW_ID --package PACKAGE --kind metrics --dry-run
npm run workflows -- resource REVIEW_ID --package PACKAGE --kind changelog --version VERSION --dry-run
```

`POST /api/v1/admin/workflows/recover` requires authorization and an idempotency key. The body selects a single `type` and `id`, with `package_name`, `kind` and `version` for a resource (empty version for metrics). Preview is the default. After checking eligibility and obtaining authorization, replace `--dry-run` with `--apply --key UNIQUE_KEY`. Reuse that key and exact selection after an uncertain response. Inspect the returned operation and its progress before proceeding.

A job or review dispatcher needs 24 hours without progress. Human questions alone do not qualify. Review operations stopped on quota retain their explicit resume procedure. A selected unavailable resource is repaired separately, preserving its original outcome. Shared cooldowns, confirmed noise, active duplicate work, recent metric observations and obsolete versions can prevent recovery. Decision lists show active policies from a previous product commit for human re-evaluation. Listing and previewing never reclassify packages or launch audits.

Each new resource repair freezes one package. Repairs, routine metrics and observed updates share the capability inventory for the same catalog and product commit. Preserve all `review-inventory:<sha256>` records in `system_state` during backup and restore. The Worker checks the content hash and product identity before using a referenced inventory. A missing or corrupt snapshot blocks use of its capabilities. Restore the exact snapshot from a verified backup before retrying. An operation-specific inventory extension remains local to that operation. Older inline inventories remain readable.

### Restore and move a D1 snapshot without a second full export

For the September 22 recovery snapshot, use the existing external `pre-policy-backup.sql`; do not make another full export just to replay it. Keep the backup, migrated SQLite file, manifests, chunks, progress files, and temporary credentials outside this repository. `scripts/prepare-d1-backup.py prepare` imports the SQL locally, applies migrations absent from that snapshot, chunks oversized immutable report artifacts while preserving their original hashes, and checks SQLite and foreign-key integrity. `verify` repeats the integrity and artifact-hash checks and exits with a nonzero status on failure. Preparation, verification and chunk export also check shared review inventory references, review chunk order and individual chunk hashes. `chunks` creates deterministic, individually hashed batches for a fresh D1. It refuses output inside a Git checkout and never replaces an existing database or non-empty chunk directory.

Run `python3 scripts/test_prepare_d1_backup.py` to exercise UTF-8 splitting, foreign-key ordering, deterministic chunk hashes, artifact integrity detection, and repository-path protection before preparing a snapshot.

**Do not use the checked-in importer binding for a restore.** It names the canonical production database. Use a separate importer configuration pointing at a fresh staging D1 and verify the destination UUID before deploying the temporary importer. Apply the current migrations there first. The allowlist includes review policies, operations, membership, questions, resources, review receipts, events and artifacts. It accepts an allowlist of tables, validates each payload hash, writes a receipt in the same D1 batch as its rows, and makes uncertain-response retries idempotent. Resume with the same manifest and progress file; the importer checks its receipt if a response was saved before the local checkpoint. Import chunks run sequentially and stop on Cloudflare's quota-exhausted response, preserving the checkpoint for the next UTC reset. D1 quotas are account-wide: creating another database does not reset daily read/write quotas. Check live usage before starting and do not retry a quota-deferred chunk until its recorded reset time.

Do not change the production Worker binding until the staging database passes row-count reconciliation, SQLite-to-D1 artifact hash checks, migration checks, and API smoke tests. During cutover, update only the D1 binding and retain the Worker, database history, queues, schedule, public URL, and cron expressions. Keep the previous D1 available for rollback until the new binding passes production health and report-history checks. Exclude source `backup_import_receipts` from the transfer. The destination generates these independently. Preserve `review_operation_receipts` with the original review history.

Reports larger than 1.5 MB are stored as ordered 256 KB UTF-8 chunks. API exports reconstruct the original content and verify its stored SHA-256 before returning it, so public filenames, content types, and immutable hashes remain stable. The 2 MB D1 value limit applies to individual values; chunking allows the existing larger report exports to remain available.

The review skill can use the same frozen snapshot in read-only mode with `review.py collect --sqlite-db ...` and `review.py prepare --sqlite-db ...`. This mode makes no Cloudflare or pub.dev requests and must label the September 22 evidence as a frozen snapshot, not current live data.

For a competitor-classification release, create and verify an external D1 backup first, apply pending migrations, and deploy. Start audits only when explicitly requested. When both profiles are requested for one UTC date, complete the pulse first: an active/completed full run makes a later pulse skip. Then enqueue the idempotent derived-data backfill; this does not rescan historical pub.dev results or rewrite immutable exports:

```bash
curl --fail-with-body \
  -X POST \
  -H "Authorization: Bearer ${DEEPLINKX_VISIBILITY_ADMIN_TOKEN}" \
  -H "Idempotency-Key: competitor-backfill-YYYY-MM-DD" \
  -H "Content-Type: application/json" \
  --data '{}' \
  https://deeplinkx-visibility.parham-dev.workers.dev/api/v1/admin/competitors/backfill
```

Pass `{"run_id":"RUN_ID"}` only to resume or verify one materialized full report. Reusing an idempotency key returns the original bounded result. Backfill operates only on preserved `search_positions`; reports without non-DeeplinkX positions are returned under `unavailable_runs`.

Regenerate the checked-in catalog after provider, action, store, documentation, or package metadata changes, then review its source commit, hash, profile counts, and evidence before deployment:

```bash
npm run catalog -- --source-repo ../deeplink_x
npm test
```

Historical migration is intentionally explicit and writes outside this repository:

```bash
npm run migrate:legacy -- \
  --source-dir /absolute/path/to/historical-markdown \
  --output-dir /absolute/path/outside/repositories/deeplinkx-migration
```

### Secret handling

Set or rotate the Worker secret interactively; never place it in `wrangler.jsonc`, `.dev.vars`, shell history, browser code, documentation, or a URL:

```bash
npx wrangler secret put ADMIN_TOKEN
```

Maintainer commands read the token from `DEEPLINKX_VISIBILITY_ADMIN_TOKEN`. On this maintainer machine it may be loaded from macOS Keychain without printing it:

```bash
export DEEPLINKX_VISIBILITY_ADMIN_TOKEN="$(security find-generic-password \
  -a parhamhatanian \
  -s deeplinkx-visibility-admin-token \
  -w)"
```

Unset it after maintenance:

```bash
unset DEEPLINKX_VISIBILITY_ADMIN_TOKEN
```

### Personal-skill commands

The personal skill remains private at `~/.codex/skills/audit-deeplinkx-keywords/` and is not part of this public repository. It preserves local `discover`, `scan`, `report`, and `run` commands for temporary, checkpointed audits. Its Cloudflare helpers are:

```bash
python3 ~/.codex/skills/audit-deeplinkx-keywords/scripts/keyword_audit.py cloudflare-status

python3 ~/.codex/skills/audit-deeplinkx-keywords/scripts/keyword_audit.py \
  cloudflare-catalog-sync \
  --idempotency-key catalog-sync-YYYY-MM-DD

python3 ~/.codex/skills/audit-deeplinkx-keywords/scripts/keyword_audit.py \
  cloudflare-trigger \
  --profile pulse \
  --idempotency-key manual-pulse-YYYY-MM-DD

python3 ~/.codex/skills/audit-deeplinkx-keywords/scripts/keyword_audit.py \
  cloudflare-migrate \
  --payload /absolute/path/outside/repository/legacy-payload.json

python3 ~/.codex/skills/audit-deeplinkx-keywords/scripts/keyword_audit.py \
  cloudflare-export \
  --run-id RUN_ID \
  --format markdown \
  --output /absolute/path/outside/repository/report.md
```

Protected commands require the token environment variable. Status and export retrieval are public. Every mutation requires a bounded idempotency key; never reuse a key for different work.

Use `cloudflare-catalog-sync --bundled` only to activate an explicitly reviewed catalog packaged in a new Worker deployment before that same catalog reaches the repository default branch. Normal and scheduled synchronization must use the default branch; on failure the service retains its last valid active catalog and shows a freshness warning.

### D1 backup

Create backups outside the repository and verify that the output exists and is non-empty:

```bash
npx wrangler d1 export deeplinkx-visibility-v2 \
  --remote \
  --output /absolute/path/outside/repository/deeplinkx-visibility-YYYY-MM-DD.sql
```

Keep dated backups outside the Dart package and worktree. Do not copy live D1 files or commit exports.

### Competitor review reconciliation

The local `review-deeplinkx-competitors` skill writes frozen decisions and evidence outside both repositories. Reconcile those records through `scripts/reconcile-competitor-reviews.py`, which reads Cloudflare first, validates the exact deployed product commit, and keeps a response cache and phase checkpoint outside Git. Example:

```bash
python3 scripts/reconcile-competitor-reviews.py preview \
  --manifest /absolute/path/outside/repository/manifest.json \
  --output /absolute/path/outside/repository/reconciliation \
  --secrets-file .dev.vars
python3 scripts/reconcile-competitor-reviews.py sync --manifest /absolute/path/outside/repository/manifest.json --output /absolute/path/outside/repository/reconciliation --secrets-file .dev.vars --apply
python3 scripts/reconcile-competitor-reviews.py import --manifest /absolute/path/outside/repository/manifest.json --output /absolute/path/outside/repository/reconciliation --secrets-file .dev.vars --limit 10 --apply
python3 scripts/reconcile-competitor-reviews.py metrics --manifest /absolute/path/outside/repository/manifest.json --output /absolute/path/outside/repository/reconciliation --cloudflare-only
python3 scripts/reconcile-competitor-reviews.py report --manifest /absolute/path/outside/repository/manifest.json --output /absolute/path/outside/repository/reconciliation
```

Preview is read-only; sync and import default to dry-run and require `--apply` for mutations. Use `--packages` or `--limit` for bounded batches. Protected Cloudflare requests use the system `curl` client; pub.dev score requests remain sequential and two-second-spaced. Review imports use the protected ten-package batch limit. Metrics read the paginated Cloudflare directory first, then package details only for missing rows, matching frozen local observations, and finally missing pub.dev score fields. `--cloudflare-only` leaves missing values explicit; resuming without it reuses the saved observations. Confirmed noise is omitted from metric collection. The helper checkpoints each resource response before phase aggregation, refuses redirects and untrusted URLs, retries transient read-only connection failures up to three times, records rate-limit cooldowns, and stops the phase on D1 quota exhaustion. Resume after the recorded deadline; reuse the same output directory only while the frozen manifest and evidence hashes remain unchanged.

### Daily quota recovery

The 1,500-query ceiling is a coverage bound, not a guarantee that a full audit and competitor enrichment fit in a free D1 day. D1 Free currently allows 100,000 rows written and 5 million rows read per account per UTC day; indexes also contribute writes. Scans, checkpoints, registry discovery, metrics, and classification share that allowance. A large run can span multiple daily resets. See [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) for current limits and paid-plan terms.

When D1 reports a daily read/write quota error, the consumer reschedules the original message before acknowledging it, without consuming its retry allowance. It waits until 00:01 UTC after the next reset, in chunks of at most 12 hours (the Queue delay limit). Existing run dates, query progress, and public history stay intact; quota diagnostics go to Worker logs because D1 cannot accept them. Affected API requests return `503`, `Retry-After`, and `Cache-Control: no-store`. Successful read-only endpoints may remain available during a write-only limit. Quota waits are not completed scans or evidence of package absence.

During snapshot recovery, `D1_WRITES_PAUSED=true` blocks ordinary mutating HTTP methods and reschedules both scan and dead-letter Queue messages without touching D1. The protected review-policy preview, bounded evidence-sync, and validated review-import endpoints remain available for reconciliation; they still require `ADMIN_TOKEN` and idempotency keys. Cron schedules and the public read surface remain available; scheduled work stays queued until the pause flag is removed. The normal deployment uses `D1_WRITES_PAUSED=false` only after the replacement database is validated and bound to the Worker and protected review decisions are reconciled, so queued noise work is skipped before enrichment resumes.

Inspect Worker logs for `d1-daily-quota-deferred`, verify that the original run resumes after reset, and let its enrichment finish before assessing completeness. Never delete history or invent a new run date to bypass quota or daily report conflicts. A paid-plan change requires separate billing authorization; deployment does not authorize it.

For quota attribution, start with `npx wrangler d1 info deeplinkx-visibility-v2` and `npx wrangler d1 insights deeplinkx-visibility-v2 --time-period 1d --sort-by reads --sort-type sum --sort-direction DESC --limit 20 --json`. The insights endpoint reports query patterns and aggregate rows scanned without issuing SQL against D1. Follow the largest repeated scans before retrying migration or report work. In particular, avoid running a full-table status aggregate once per package job; use an indexed pending-row existence check when the caller only needs readiness.

### Automatic startup recovery

Weekly and monthly cron events first enqueue a `start-operation` intent containing the original scheduled time, profile and idempotency key, before catalog synchronization or any D1 access. The same queue then initializes the report. Manual report, competitor refresh and backfill requests retain their normal successful response fields; if D1 quota or a temporary upstream/dispatch delay interrupts startup, they return `202` only after the original intent is accepted by Queue. The additive deferred response contains `operation_id`, `status: "deferred"`, `resume_after`, `status_url`, and `dashboard_url`. Queue rejection returns a retryable `503`; retry with the same idempotency key. Authentication and scope validation happen before accepting manual work.

`GET /api/v1/operations/:operation_id` and `/operations/:operation_id` show a sanitized startup status without exposing request keys, payloads or internal errors. Status responses use `Cache-Control: no-store` and bypass Workers Caching. If quota prevented the first D1 write, the operation endpoint honestly returns `404` until its first database checkpoint exists; a missing status record alone does not establish absence from Queue. Keep the accepted response and operation ID. The dashboard does not poll continuously. `started` means initialization finished, not that the report or competitor enrichment is complete; follow the report link for progress.

Startup records and report-initialization cursors use namespaced `startup:` and `run-init:` entries in the existing `system_state` table. They are retained for idempotency and recovery, covered by the D1 size measurement, and require no schema migration. Initialization fills only missing query rows, reuses the run's selected catalog and successful package-snapshot resources, and checkpoints each dispatch batch. Replayed deliveries skip completed evidence. Original requested dates and existing profile/date conflict rules remain authoritative across resets; catalog selection is recorded when creation actually becomes possible. A startup that exhausts non-quota retries is recorded as failed for maintainer review.

No additional schedule, recurring LLM call, paid-plan change, or assistant automation is required for future queued report processing to resume. This is recovery for resettable D1 quotas and temporary upstream delays; capacity limits and permanent errors still need intervention. A Cloudflare Queue outage that prevents initial acceptance is reported explicitly rather than promising automatic recovery.

### Dead-letter and incomplete-run recovery

1. Inspect Worker logs and the private `diagnostic_events` rows without copying credentials or raw responses into an issue.
2. Confirm whether the dead letter represents a scan query, competitor metadata enrichment, or report finalization. Dead scan queries remain failed and the report remains incomplete. Dead competitor enrichment becomes an explicit `unknown` row and partial classification. A finalizer failure can be resumed after its cause is corrected.
3. Finalization uses durable `finalize:<runId>` checkpoints in `system_state`. Preparation, each export's generation and hash validation, publication, and routine follow-ups run as separate queue phases. Large exports use UTF-8-safe chunks. Existing exports are validated and preserved; conflicts block publication instead of overwriting history. Frozen JSON publication fields match the published run. Quota waits retain the phase and normal retry handling.

   After deploying a verified fix, recover one fully successful saved scan with the protected, targeted endpoint:

   ```bash
   curl --fail-with-body -X POST \
     -H "Authorization: Bearer ${DEEPLINKX_VISIBILITY_ADMIN_TOKEN}" \
     -H "Idempotency-Key: finalize-RUN_ID" \
     https://deeplinkx-visibility.parham-dev.workers.dev/api/v1/admin/runs/RUN_ID/finalize
   ```

   The empty-body request requires all query observations to be complete. It returns `202` only after Queue accepts work, including when an earlier attempt left the run marked finalizing. Retry failed dispatch with the same key. Already published successful runs return `200` without writes; ineligible or integrity-blocked runs return `409`. This durable publication-only mode schedules no search, enrichment, or discovery jobs and performs no retention cleanup. Existing unrelated queued jobs are unaffected. Ordinary reports retain classification and intelligence in separate post-publication phases.

   Follow the run through `GET /api/v1/runs/RUN_ID` and its three exports. Verify saved query/snapshot fingerprints and original export hashes, JSON/database publication fields, history membership, and `finalization-start`/`finalization-complete` logs before recovering another run. Stop on an integrity conflict or CPU/dead-letter failure. Do not manually mark a report complete. The broader maintenance endpoint still performs retention and resumes eligible finalizers; do not use it for targeted publication recovery.

4. If a scan query permanently failed, create a new manual run with a new idempotency key after the cause is fixed. Do not edit an immutable public report to pretend the failed observation completed.
5. Verify the replacement run, exports, and public dashboard before any manual cleanup. Never purge permanent report history.

The public summary exposes bounded storage status and catalog freshness. Private warnings and internal errors must not be returned through public endpoints.

## Historical migration

Six dated visibility reports and five comparison documents from July–August 2026 were imported with source hashes and provenance. July 1 retains row-level mixed depths; July 6, 10, and 19 are full/top-100; August 10 and 27 are pulse/top-10. `baseline-only` observations stay tied to their original snapshots, and unmatched sentence-style or retired terms remain in the legacy archive without entering future catalogs.

Dashboard comparisons are recomputed from normalized visibility snapshots; the original comparison Markdown is retained only as migration evidence. After production hashes, row counts, representative ranks, exports, compatible comparisons, and an external D1 backup were verified, the dated package-repository files were removed. The D1-backed dashboard remains the permanent public archive, and this README is the canonical operations guide.

Migrated July full reports preserve DeeplinkX ranks but not the other packages returned for each query. Their competitor classification is therefore shown as unavailable rather than reconstructed from current search results. Automated full reports with preserved package positions can be classified or backfilled without changing their immutable exports.


## Competitor directory and capability coverage

`/competitors` is a persistent directory independent of individual reports. The schema-v3 catalog now also carries a `capabilities` inventory: public API, app/store, source file, documentation, native platform declarations, action aliases, documentation warnings, and contributing query IDs. The committed product baseline [9018ee5](https://github.com/DeepLinkX/DeeplinkX/tree/9018ee5ad0cf25a7fe4386410df3eef3d40469db) (2.0.1) produces 185 actions, 719 full queries and 82 pulse queries in `clean-room-v1-a93ec0d67ccb2acd`. The 642 previous full definitions remain compatible. The overview flags version differences using the published and repository versions at capture. These are snapshot counts, not hard-coded provider coverage rules.

The inventory reads public provider declarations from an explicit clean product checkout. Every public action must have a mapped vocabulary and at least one query. Unsupported/new actions fail generation. Documentation mismatches are recorded instead of inventing APIs. `Available Actions`, `Usage`, and `Basic Usage` sections contribute action wording; platform/configuration headings do not. Short and verb-based queries run in full/top-100; they do not inflate pulse/top-10. The 1,500 full limit is enforced in both catalog validation and Worker configuration.

The deterministic `capabilities-v2.4` classifier records multiple provider/action matches, source excerpts and URLs, migration caveats, and expansion flags. Automatic matches are provisional (`rule_matched`), not device-tested compatibility guarantees. Migration statuses are `supported`, `partial`, `unsupported`, and `needs_review`; automatic overlaps remain partial until reviewed. Plain-Dart URL construction, input normalization, platform-specific APIs, file/media sharing, and fallback behavior require distinct comparisons. The directory never infers unique users, conversions, or abandonment from downloads or release age.

### Metrics and interfaces

- `GET /api/v1/competitors` accepts `view=direct|adjacent|expansion|unresolved|noise|all`, `provider`, `action`, `platform`, `relationship`, `migration`, `review`, `age_months`, and `q`.
- `sort=downloads|likes|score|published|appearances|rank|name`, `order=asc|desc`, `page` (one-based), and `limit` (default 50, maximum 100) control database-side ordering/pagination. Filtering precedes pagination; missing sort values always come last; package name breaks ties. Defaults are direct competitors, downloads descending.
- `GET /api/v1/competitors/:package` includes comparisons, discovery evidence, and timestamped metric observations. Discovery details are bounded to 200 recent observations and metrics to 100 recent observations; permanent underlying history remains stored.
- Existing per-run competitor fields and immutable exports are preserved. The per-run competitor endpoint now returns the entire observed candidate set, with relationship filtering; the new directory is paginated.
- Downloads are pub.dev's rolling 30-day download count; likes and points/max points come from the score API. Publication date/version come from the package API. Missing metrics are null; failed refreshes retain previous observations and expose partial/stale status. Historical reports are never assigned newly captured metrics as if observed on their original date.

### Refresh, expansion discovery, and review

Complete full reports trigger registry import, all-candidate classification, and supplemental discovery. Complete pulse reports refresh the relevant directory plus selected review candidates. Eligible metadata and score resources are shared for thirty days; routine score refresh does not fetch metadata or documentation. Usable README evidence is reused for its recorded version regardless of age. Each successful resource is checkpointed before the next request; all outbound requests in the enrichment/discovery pipeline are sequential and honor `Retry-After`. Semantic evidence and scope changes reopen reviewed decisions. Product or mapping-policy changes invalidate affected relevant comparisons; they do not reopen unchanged confirmed noise.

Each pulse or explicit metrics refresh captures a score observation after its job was created, even when the previous score is less than seven days old. Retries reuse a successful observation from that same job; monthly discovery reuses fresh weekly metrics.

The scan and enrichment consumer spaces pub.dev requests by at least two seconds. HTTP 429 establishes a shared durable cooldown for all queued pub.dev work (at least 60 seconds, or the longer `Retry-After`). Waiting jobs are rescheduled without consuming their failure retry allowance, and saved page/resource checkpoints remain intact. Changed evidence and reviewed decisions also refresh derived per-run comparisons without rewriting immutable report exports.

`catalog/discovery.json` contains explicit package seeds and compact exploratory queries. It is separate from the supported-product rank catalog, capped at 200 supplemental queries and top 100 per query. Already completed matching full queries are reused for that monthly discovery; normal audit queries always fetch fresh results. Overflow is visible as deferred coverage. Package/query/page observations and manual seeds are retained, and jobs distinguish planned, queued, running, complete, and failed states.

No scheduled LLM requests occur. Maintainers can export up to ten selected packages with bounded evidence and import a reviewed decision tied to the exact `evidence_hash` and `product_commit`:

```bash
node --import tsx scripts/competitors.ts export whatsapp_unilink whatsapp_share > /tmp/competitor-review.json
node --import tsx scripts/competitors.ts import /tmp/reviewed-competitor.json
node --import tsx scripts/competitors.ts refresh
node --import tsx scripts/competitors.ts refresh --full
```

These commands read `DEEPLINKX_VISIBILITY_ADMIN_TOKEN` from the environment and use protected `/api/v1/admin/competitors/review/export`, `/review/import`, and `/refresh` endpoints. Review import expects `package_name`, `evidence_hash`, `product_commit`, `reviewed_by`, and a complete `decision` containing evidence-backed capabilities and migration caveats. Keep packets outside the repository. `refresh --full` explicitly requests supplemental searches; omit it for relevant-package metric refresh only.

### Manual-examination priority

The directory exposes a script-calculated **Review priority** from 0–100. Higher scores prioritize examination as a potential replacement or expansion candidate. Reviewed packages remain eligible. Feature gaps, pub points, classification, and search recurrence are not scoring inputs; inspect action evidence and migration caveats separately before deciding what DeeplinkX can replace. An old release does not establish abandonment, and downloads are package downloads over 30 days, not users or demand.

Version `review-priority-v1` uses:

```text
50 × downloads_30d / (downloads_30d + 1813)
+ 30 × likes / (likes + 75)
+ 20 × min(max(release_age_days, 0) / 365, 1)
```

The fixed references **1,813 downloads and 75 likes** are the nearest-rank 90th percentiles among 240 direct competitors with stored metrics in production D1 on October 6, 2026. They earn half of their respective component maximums; increasing counts keep adding points with diminishing increases. These references do not change with filters, package arrivals, or refreshes. Any future recalibration must use a new calculation version. Age is calculated against UTC midnight of the scoring date, and the total is rounded to two decimals after summing unrounded components.

At that date, `store_redirect` (83,616 downloads, 295 likes, latest release February 13, 2025) scores **92.86**, first among 242 registered direct competitors. Other saved-observation examples: `maps_launcher` 89.42, `open_store` 85.10, `map_launcher` 81.19, `whatsapp_unilink` 80.86, and `whatsapp_share` 34.09. This is a dated calibration example, not a permanent ranking. `store_redirect` has saved Android/iOS store-page overlap; automatic current-app identification and parameter differences still require examination.

Migration `0010_competitor_review_priority.sql` adds stored totals/details and a sorting index. Input changes invalidate older calculations, preventing interrupted collectors from serving a score bound to obsolete data. Metadata, metric, evidence-sync, review-import and legacy-metric updates recalculate scores from the saved inputs. Existing competitor refresh workflows also enqueue bounded score-only dispatch jobs on the same Queue to update release age, including packages whose metrics are reused. Cron expressions and upstream freshness windows remain unchanged.

To preview or recalculate all registered candidates, with the normal admin token already loaded:

```bash
npx tsx scripts/competitors.ts score --dry-run
npx tsx scripts/competitors.ts score
```

The script calls `POST /api/v1/admin/competitors/priority/recalculate` sequentially. Each request accepts `{ "as_of": "YYYY-MM-DD", "after": "package_name", "dry_run": true }` (all optional), examines at most 100 packages ordered by name, and returns `next_cursor` or `null` when complete. It uses existing observations only: no pub.dev fetches, new audits, semantic reviews, or immutable-report changes. Dry runs write nothing and return calculation previews. Real runs return counts and invalidate mutable public caches. Replaying the same cursor/date is safe; older-dated passes cannot overwrite newer calculations. Concurrent input changes stop the batch with `409`; replay that batch from its checkpoint. Daily quota exhaustion stops the script with `503`, without an automatic retry.

Before each request, the script prints a credential-free resume command to stderr. After a failure or interruption, resume with the last printed cursor and the same date/mode, for example:

```bash
npx tsx scripts/competitors.ts score --as-of 2026-10-06 --after open_store
```

If retaining output or checkpoints, keep them outside the repository. `--after` requires `--as-of` to avoid silently changing the scoring date on resumption. Queue batches preserve their cursor in the existing intelligence job and use normal quota/retry recovery.

`GET /api/v1/competitors?sort=priority&order=desc` sorts the full filtered registry before pagination; ascending also works. Missing scores sort last, with package-name tie-breaking. The existing default remains descending downloads, and `sort=score` still means normalized pub points. Directory/detail responses add `review_priority_score` and `review_priority`, including component points, input values, missing inputs, calculation version/date, and individual source-observation timestamps. Missing inputs contribute no points and mark the result partial without redistributing weights; all inputs missing yields an unavailable score. Stale observations remain labeled and do not apply an extra penalty.

Migration `0004_competitor_intelligence.sql` adds the registry, permanent metric observations/discoveries/reviews, and durable background jobs. Public evidence is permanent. Raw pub.dev bodies follow the existing 90-day internal retention policy; they are never committed. The D1 size measurement includes these tables. Admission and post-publication checks avoid repeated table scans during dispatch.

Migration `0005_competitor_lookup_index.sql` indexes package/status lookups so shared evidence updates do not repeatedly scan the complete classification history.

After a deployment, synchronize the committed catalog from GitHub main and check its hash/counts before manual runs. Publish the reviewed catalog commit to main so a later scheduled sync cannot reactivate an older bundled catalog. Use unique idempotency keys for the weekly and monthly manual runs and wait for both report materialization and separate classification/job completion. For historical derived views, use the existing protected backfill without rewriting raw reports or exports.


### Confirmed-noise policy and reconciliation

Migration `0006_competitor_review_policy.sql` persists reviewed scope, semantic identity, provenance, reopening state, and processing outcomes. Only evidence-backed reviewed noise is a confirmed exclusion; automatic noise remains provisional. Confirmed noise receives no scheduled metadata, README, score, semantic review, or random sampling. Full/pulse admission, supplemental discovery, seeds, backfills, retries, and stale queued jobs apply the exclusion. Name-only discoveries remain recorded, and reusable decisions contribute to per-run classification totals. Existing metrics retain their timestamps; skipping collection is not a failure.

Already-observed material capability/purpose contradictions, review-scope changes, or explicit maintainer reopening enter pending review. Version-number changes alone do not reopen confirmed noise. Downloads, likes, timestamps, repeated appearances, release age, seed membership, classifier versions, and product commits do not reopen confirmed noise. Ordinary refresh cannot bypass an exclusion. Non-noise direct/adjacent packages qualify for metrics; pulse additionally selects at most 100 unresolved candidates using capability evidence, uncertainty, recorded downloads (missing last), and name. Newly classified noise never requests scores. Reviewed decisions are resolved before metric eligibility.

Protected POST operations require bearer authorization and an `Idempotency-Key`:

- `/api/v1/admin/competitors/policy/preview`: `{ "packages": ["draggable_menu"] }`, at most ten unique package names; read-only evidence bindings and policy states.
- `/api/v1/admin/competitors/policy/reopen`: the same names plus a nonempty `reason`; changes eligibility without starting a search audit.
- `/api/v1/admin/competitors/evidence/sync`: at most ten `packages`, default `dry_run: true`. Each entry supplies package identity, expected current evidence hash (or null), product commit, normalized metadata, versioned documentation, observation date, and HTTPS source provenance with content hashes. Hashes are computed server-side; submitted URLs are never fetched. Conflicting versions, changed bindings, newer conflicting evidence, and attempts to erase stored documentation require reconciliation.
- `/api/v1/admin/competitors/refresh/packages`: up to ten package names, queued through the same exclusion policy; use for bounded verification without discovery searches.
- `/api/v1/admin/competitors/processing`: administrative counts for policy states, processing states, and job outcomes.

The existing five-field review-import contract remains unchanged. For checkpointed bulk reconciliation, `/api/v1/admin/competitors/review/import/batch` accepts 1–10 `reviews` using that same five-field shape and returns a result for each package. Reconcile evidence first, then import only decisions supporting the exact returned evidence hash and product commit. Unknown, stale, conflicting, and unbound decisions stay local drafts. Evidence synchronization alone does not approve a review. Public package details add processing status and policy state without removing existing fields.

Keep frozen snapshots, local review ledgers, reconciliation checkpoints, metrics, usage records, and reports outside both repositories. On quota exhaustion stop the current collection phase and resume from its checkpoint after reset; do not repeat the failing operation for every package. Back up D1 externally before applying migrations, verify the backup, then deploy the tested commit. Validate with a bounded representative refresh, not another full search audit. Immutable exports remain unchanged by evidence sync and review imports.

## Cloudflare-owned competitor review

The `/api/v1/admin/competitors/review-operations` protected API owns review membership,
questions, leases, resources, decisions, counters, and Markdown/JSON/CSV artifacts.
Migration `0009` is additive. Existing search report exports are never overwritten.
The versioned skill lives in `skills/review-deeplinkx-competitors`; install/update it
by copying that directory to `~/.codex/skills/review-deeplinkx-competitors`.
See its `references/cloudflare-workflow.md` for executable client and payload examples.

Start is idempotent, applying classifications is disabled by default, bootstrap accepts
at most ten legacy records, and claim returns at most five distinct packages under
thirty-minute leases. Existing five-field review imports retain evidence-hash and
committed-product checks. Noise is accounted for without metadata, documentation,
version, changelog, score, or review requests. Version-only changes do not reopen noise.
Known relevant updates inspect changelog additions, keeping the reviewed baseline.

Routine score work runs separately from metadata/README refresh and refreshes at most
once every thirty days. Closeout operations reuse stored observations with original
dates. Missing fields remain null; valid partial score responses are not repeatedly
fetched. Routine discovery registers only the current run, not all historical ranks.

One sequential resource dispatcher owns each phase. Captured successful bodies survive
crash/resume and durable D1 membership survives queue loss. A real Worker Request
is constructed for the pub.dev origin before counting an attempt. Redirects are
rejected without following them. Requests time out after 25 seconds. Retryable
failures have three attempts, sanitized reasons, Retry-After cooldowns and a
global twelve-hour 403 probe interval.
After seventy-two hours of persistent denial resources become explicitly unavailable.
Human review operations stop on D1 quota by default and require an explicitly authorized
`finalize` request with `{"resume":true}`; scheduled routine operations may defer until
UTC reset. There is no 20,000-row operational cap. No recurring LLM calls are made.

Completed review-operation artifacts are immutable and stored in bounded UTF-8 chunks;
normalized evidence, review provenance, and metrics remain available independently of
raw-response retention. Local snapshots and ledgers are optional offline recovery only.
Do not create a full database export or repeat snapshot import to resume a review.

A normal review start freezes unfinished Cloudflare candidates; unchanged examined gaps
and confirmed noise are omitted. Protected GET of the operation namespace lists twenty
operations using an indexed ID cursor. Legacy provenance restoration transfers only
missing reviewer/time/origin sidecars; it does not collect package details.

Review policies retain the version supported by the reviewed documentation as their
baseline, separately from a newer observed publication. Finalization reopens only
answers whose supporting evidence changed; metrics alone do not reopen them.

Protected review-operation JSON accepts gzip with the same 1 MB decompressed limit.
The helper compresses larger requests to reduce upload traffic and uses HTTP/1.1
for the maintainer connection; TLS verification and authorization remain required.

Review metric admission uses twenty-package cursor pages to bound queries per Worker
invocation. This is separate from the daily row quota and preserves resource reuse.

Operation status exposes up to five current resource blockers. Completed review
reports include per-resource unavailable reasons and missing fields without raw
response bodies, allowing gaps to remain explicit in the exported results.

Report notes can be saved incrementally using protected finalization with
`notes_only: true`. This does not dispatch work or bypass completion gates, and
completed artifacts remain immutable.

Packet claiming rechecks reviewed noise policies. A candidate excluded after
admission is materialized as a reused exclusion without an agent packet or any
package-specific upstream request.

Finalization repairs legacy membership bindings only when an already-saved
answer or answered question proves the current evidence hash. A bounded
`reconciling` response means repeat finalization with a new idempotency key;
genuinely changed supporting evidence still opens a targeted question. Reuse
repairs are counted separately and do not count as new semantic reviews.

Completed review artifacts can receive an explicit disposition-only amendment
through protected finalization with `amend_dispositions: true` and a reason.
Only already-imported, evidence-bound answers qualify; no resource fetch or
semantic review occurs. The Worker derives a new immutable revision from the
original snapshot, keeps the original export bytes, and refuses finalization
when unfinished membership labels remain. Read revisions explicitly with
`report?format=json&revision=2` or the helper's `remote report --revision 2`.
An interrupted amendment can be redispatched with the same amendment options
and `resume: true` using a new request key; stored chunks are reused.
Amendments read a bounded frozen source artifact of at most 15 MB.
