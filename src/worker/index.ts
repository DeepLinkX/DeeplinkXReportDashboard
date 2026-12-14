import { processReviewResource, processReviewDispatch, materializeReviewReport } from "./review-operations.js";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { AuditQueueMessage } from "../shared/types.js";
import { handlePublicApi, handleUncachedApi } from "./api.js";
import {
  MUTABLE_CACHE_TAG,
  HISTORY_TAG, COMPETITORS_TAG, DIRECTORY_TAG, markCompetitorsDirty, consumeCompetitorPurge,
  canonicalPublicRequest,
  purgePublicCacheTags,
  runCacheTag,
} from "./cache.js";
import { executeStartup, failStartup, startupMessage } from "./startup.js";
import { finalizeRun, finishIntelligencePhase } from "./reports.js";
import { recordDiagnostic, pruneRetention, recordFullGrowth } from "./retention.js";
import { markDeadLetter } from "./run-service.js";
import { RetryableScanError, recordRetry, scanQuery, retryDelay } from "./scanner.js";
import { startIntelligence, processIntelligenceJob, failIntelligenceJob } from "./intelligence.js";
import { PubdevDeferredError } from "./pubdev.js";
import { isD1DailyQuotaError, quotaResetDelay } from "./quota.js";
import {
  PermanentCompetitorError,
  RetryableCompetitorError,
  completeCompetitorEnrichment,
  enrichCompetitor,
  markCompetitorFailed,
  recordCompetitorRetry,
  dispatchCompetitorClassifications,
} from "./competitors.js";

export class PublicAPI extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    return handlePublicApi(request, this.env);
  }

  async purge(tags: string[]): Promise<CachePurgeResult> {
    if (!this.ctx.cache) {
      return { success: false, errors: [{ code: 0, message: "Workers Cache is unavailable for PublicAPI." }] };
    }
    return this.ctx.cache.purge({ tags });
  }
}

async function invalidatePublicCache(
  context: ExecutionContext,
  env: Env,
  tags: string[],
  runId?: string,
): Promise<void> {
  if (tags.includes(COMPETITORS_TAG) || tags.includes(DIRECTORY_TAG)) {
    try {
      await env.DB.prepare("INSERT OR REPLACE INTO system_state(key,value_json,updated_at) VALUES('directory-revision',?,?)")
        .bind(JSON.stringify(crypto.randomUUID()),new Date().toISOString()).run();
    } catch { console.warn("directory-revision-unavailable"); }
  }
  const outcome = await purgePublicCacheTags(context.exports.PublicAPI, tags);
  if (outcome.success) return;
  const detail = `Public API cache purge failed for ${tags.join(", ")}: ${outcome.detail ?? "unknown failure"}`;
  try {
    await recordDiagnostic(env, {
      runId,
      severity: "warning",
      code: "cache-purge-failed",
      detail,
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: "cache-purge-diagnostic-failed",
      run_id: runId ?? null,
      detail,
      diagnostic_error: error instanceof Error ? error.message : String(error),
    }));
  }
}

// Cache maintenance is best-effort. Never replay a completed upstream job if
// the separate delayed invalidation could not be scheduled.
async function scheduleCompetitorPurge(env: Env) {
  try { await markCompetitorsDirty(env); }
  catch { console.warn(JSON.stringify({event:"competitor-purge-scheduling-failed"})); }
}

async function handleQueueMessage(
  message: Message<AuditQueueMessage>,
  env: Env,
  context: ExecutionContext,
): Promise<void> {
  if (message.body.kind === "prune-retention") {
    if (await pruneRetention(env,message.body.cutoff)) await invalidatePublicCache(context,env,[MUTABLE_CACHE_TAG]);
    message.ack();
    return;
  }
  if (message.body.kind === "flush-competitors") {
    if (await consumeCompetitorPurge(env,message.body.token)) {
      await invalidatePublicCache(context,env,[COMPETITORS_TAG]);
      await env.DB.prepare("DELETE FROM system_state WHERE key='competitor-purge' AND value_json=?")
        .bind(JSON.stringify(message.body.token)).run();
    }
    message.ack();
    return;
  }
  if(message.body.kind === "review-resource" || message.body.kind === "review-finalize" || message.body.kind === "review-dispatch") {
    if(message.body.kind === "review-dispatch") {
      try {if(await processReviewDispatch(env,message.body.operationId)) await scheduleCompetitorPurge(env);}
      catch(error){if(isD1DailyQuotaError(error))throw error;if(await deferPubdev(message,env,error))return;throw error;}
    } else if(message.body.kind === "review-resource") {
      try { if(await processReviewResource(env,message.body.operationId,message.body.packageName,message.body.resourceKind,message.body.version)) await scheduleCompetitorPurge(env); }
      catch(error) { if(isD1DailyQuotaError(error))throw error; if(await deferPubdev(message,env,error))return; throw error; }
    } else await materializeReviewReport(env,message.body.operationId,message.body.revision);
    message.ack();return;
  }
  if (message.body.kind === "start-operation") {
    try {
      await executeStartup(env,message.body);
      await invalidatePublicCache(context,env,message.body.request.type === "run" ? [MUTABLE_CACHE_TAG,HISTORY_TAG] : [COMPETITORS_TAG]);
      message.ack();
    } catch (error) {
      if (isD1DailyQuotaError(error)) throw error;
      if (await deferPubdev(message,env,error)) return;
      if (error instanceof PermanentCompetitorError) { await failStartup(env,message.body,error); message.ack(); }
      else message.retry({delaySeconds:error instanceof RetryableScanError ? error.delaySeconds : retryDelay(null,message.attempts)});
    }
    return;
  }
  if (message.body.kind === "intelligence") {
    try {
      if (await processIntelligenceJob(env, message.body.jobId, message.attempts)) await scheduleCompetitorPurge(env);
      message.ack();
    } catch (error) {
      if (isD1DailyQuotaError(error)) throw error;
      if (await deferPubdev(message,env,error)) return;
      const permanent = error instanceof PermanentCompetitorError;
      await failIntelligenceJob(env, message.body.jobId, error, permanent);
      if (permanent) message.ack();
      else message.retry({ delaySeconds: error instanceof RetryableCompetitorError ? error.delaySeconds : retryDelay(null, message.attempts) });
    }
    return;
  }
  if (message.body.kind === "classify-competitors") {
    await dispatchCompetitorClassifications(env, message.body.runId);
    message.ack();
    return;
  }
  if (message.body.kind === "finalize-run") {
    try {
      const result = await finalizeRun(env, message.body.runId, message.attempts);
      if (result.followup === "intelligence") {
        const run = await env.DB.prepare("SELECT profile FROM runs WHERE id=?").bind(message.body.runId).first<{profile:string}>();
        if (run?.profile === "full") await recordFullGrowth(env,message.body.runId);
        await startIntelligence(env, `run:${message.body.runId}`, message.body.runId, run?.profile === "full");
        await finishIntelligencePhase(env,message.body.runId);
      }
      if (result.pending) await env.SCAN_QUEUE.send(message.body);
      if (result.published) await invalidatePublicCache(context,env,[MUTABLE_CACHE_TAG,HISTORY_TAG,COMPETITORS_TAG,runCacheTag(message.body.runId)],message.body.runId);
      message.ack();
    } catch (error) {
      if (isD1DailyQuotaError(error)) throw error;
      await recordDiagnostic(env, {
        runId: message.body.runId,
        severity: "warning",
        code: "finalizer-retry",
        detail: error instanceof Error ? error.message : String(error),
      });
      message.retry({ delaySeconds: Math.min(3_600, 10 * 2 ** Math.min(message.attempts, 9)) });
    }
    return;
  }
  if (message.body.kind === "enrich-competitor") {
    try {
      await enrichCompetitor(env, message.body.runId, message.body.packageName, message.attempts);
      const completion = await completeCompetitorEnrichment(env, message.body.runId);
      if (completion.ready && completion.materialized) {
        await invalidatePublicCache(
          context,
          env,
          [COMPETITORS_TAG, runCacheTag(message.body.runId)],
          message.body.runId,
        );
      }
      message.ack();
    } catch (error) {
      if (isD1DailyQuotaError(error)) throw error;
      if (await deferPubdev(message,env,error)) return;
      if (error instanceof PermanentCompetitorError) {
        await markCompetitorFailed(env, message.body.runId, message.body.packageName, error);
        const completion = await completeCompetitorEnrichment(env, message.body.runId);
        if (completion.ready && completion.materialized) {
          await invalidatePublicCache(
            context,
            env,
            [COMPETITORS_TAG, runCacheTag(message.body.runId)],
            message.body.runId,
          );
        }
        message.ack();
        return;
      }
      const retryable = error instanceof RetryableCompetitorError
        ? error
        : new RetryableCompetitorError(
          error instanceof Error ? error.message : String(error),
          Math.min(3_600, 10 * 2 ** Math.min(message.attempts, 9)),
          "competitor-enrichment-error",
        );
      await recordCompetitorRetry(env, message.body.runId, message.body.packageName, retryable);
      message.retry({ delaySeconds: retryable.delaySeconds });
    }
    return;
  }
  try {
    await scanQuery(env, message.body.runId, message.body.queryId, message.attempts);
    message.ack();
  } catch (error) {
    if (isD1DailyQuotaError(error)) throw error;
    if (await deferPubdev(message,env,error)) return;
    const retryable = error instanceof RetryableScanError
      ? error
      : new RetryableScanError(
        error instanceof Error ? error.message : String(error),
        Math.min(3_600, 10 * 2 ** Math.min(message.attempts, 9)),
        "scan-error",
      );
    await recordRetry(env, message.body.runId, message.body.queryId, retryable);
    message.retry({ delaySeconds: retryable.delaySeconds });
  }
}

async function deferPubdev(message: Message<AuditQueueMessage>, env: Env, error: unknown): Promise<boolean> {
  if (!(error instanceof PubdevDeferredError)) return false;
  // A shared cooldown is scheduling, not a failed attempt for every queued query.
  // Re-send before acknowledging so a failed Queue write cannot lose the job.
  await env.SCAN_QUEUE.send(message.body,{delaySeconds:error.delaySeconds});
  message.ack();
  return true;
}

export default {
  async fetch(request, env, context): Promise<Response> {
    const url = new URL(request.url);
    const recoveryAdminPosts = new Set([
      "/api/v1/admin/competitors/policy/preview",
      "/api/v1/admin/competitors/evidence/sync",
      "/api/v1/admin/competitors/review/import",
      "/api/v1/admin/competitors/review/import/batch",
    ]);
    const isRecoveryAdminPost = request.method === "POST" && recoveryAdminPosts.has(url.pathname);
    if (String(env.D1_WRITES_PAUSED) === "true" && !["GET", "HEAD", "OPTIONS"].includes(request.method) && !isRecoveryAdminPost) {
      return new Response(JSON.stringify({
        error: "database_read_only",
        message: "Writes are temporarily paused during database recovery. Only authenticated review reconciliation is enabled.",
      }), {
        status: 503,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "retry-after": "43200",
        },
      });
    }
    if (url.pathname.startsWith("/api/")) {
      const publicRequest = canonicalPublicRequest(request);
      if (publicRequest) return context.exports.PublicAPI.fetch(publicRequest);
      return handleUncachedApi(
        request,
        env,
        (tags, runId) => invalidatePublicCache(context, env, tags, runId),
      );
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, context): Promise<void> {
    const profile = event.cron === "0 0 1 * *" ? "full" : "pulse";
    const date = new Date(event.scheduledTime);
    await env.SCAN_QUEUE.send(await startupMessage({type:"run",profile,triggerSource:"cron"},`cron:${profile}:${date.toISOString().slice(0,10)}`,date));
  },

  async queue(batch, env, context): Promise<void> {
    if (String(env.D1_WRITES_PAUSED) === "true") {
      for (const message of batch.messages) {
        // Reschedule before acknowledging so paused work survives without touching D1.
        await env.SCAN_QUEUE.send(message.body, { delaySeconds: 43_140 });
        message.ack();
      }
      console.warn(JSON.stringify({ code: "d1-writes-paused", messages: batch.messages.length }));
      return;
    }
    for (const message of batch.messages) {
      try {
        if (batch.queue === "deeplinkx-visibility-dlq") {
          try {
            if (message.body.kind === "prune-retention" || message.body.kind === "flush-competitors") {
              await recordDiagnostic(env,{severity:"warning",code:"maintenance-dead-letter",detail:message.body.kind});
              message.ack();
              continue;
            }
            const detail = `Exhausted Queue retries after ${message.attempts} attempts.`;
            if (message.body.kind === "review-resource" || message.body.kind === "review-finalize" || message.body.kind === "review-dispatch") {
              // D1 remains the durable source; a later operation resume can redispatch.
              await env.DB.prepare("UPDATE review_operations SET status='blocked' WHERE id=?").bind(message.body.operationId).run();
              message.ack();continue;
            }
            if (message.body.kind === "start-operation") {
              await failStartup(env,message.body,new Error(detail));
              message.ack();
              continue;
            }
            if (message.body.kind === "intelligence") {
              await failIntelligenceJob(env, message.body.jobId, detail, true);
              await invalidatePublicCache(context, env, [COMPETITORS_TAG]);
              message.ack();
              continue;
            }
            if (message.body.kind === "classify-competitors") {
              await recordDiagnostic(env, {runId:message.body.runId,severity:"error",code:"classification-dispatch-failed",detail});
              message.ack();
              continue;
            }
            if (message.body.kind === "enrich-competitor") {
              await markCompetitorFailed(env, message.body.runId, message.body.packageName, {
                code: "competitor-dead-letter",
                message: detail,
              });
              await completeCompetitorEnrichment(env, message.body.runId);
            } else {
              await markDeadLetter(env, message.body, detail);
            }
            await invalidatePublicCache(
              context,
              env,
              [MUTABLE_CACHE_TAG, HISTORY_TAG, COMPETITORS_TAG, runCacheTag(message.body.runId)],
              message.body.runId,
            );
            message.ack();
          } catch (error) {
            if (isD1DailyQuotaError(error)) throw error;
            await recordDiagnostic(env, {
              severity: "error",
              code: "dead-letter-handler-failed",
              detail: error instanceof Error ? error.message : String(error),
            });
            message.retry({ delaySeconds: 300 });
          }
          continue;
        }
        await handleQueueMessage(message, env, context);
      } catch (error) {
        if (!isD1DailyQuotaError(error)) throw error;
        if((message.body.kind === "review-dispatch" || message.body.kind === "review-finalize") && message.body.stopOnQuota) {
          // Human-requested closeouts stop here; D1 membership survives for explicit resume.
          console.warn(JSON.stringify({code:"review-d1-quota-manual-stop",operation_id:message.body.operationId}));
          message.ack();return;
        }
        const delaySeconds = quotaResetDelay();
        // D1 cannot even store diagnostics at its daily limit. Preserve the
        // original job in Queue without consuming retries or fabricating dates.
        await env.SCAN_QUEUE.send(message.body,{delaySeconds});
        console.warn(JSON.stringify({code:"d1-daily-quota-deferred",delay_seconds:delaySeconds,kind:message.body.kind}));
        message.ack();
      }
    }
  },
} satisfies ExportedHandler<Env, AuditQueueMessage>;
