import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { invalidateRadarCache } from "@/lib/radar/cacheInvalidation";

import {
  CODEX_USAGE_SOURCE_KEY,
  USAGE_TIBO_MATCH_WINDOW_MS,
  canCorroborateTiboReset,
  evaluateCodexUsageRecovery,
  isCodexUsageAuthorizationValid,
  parseCodexUsageWebhookPayload,
  shouldCreateNoticeBackedEstimate,
  type CodexUsageSnapshot,
} from "@/lib/codexUsageRecovery";
import {
  type BankedDistributionEstimateInput,
  findFormalTiboResetCluster,
  findBankedEstimateByExactObservation,
  findLatestBankedGrant,
  findRecentFormalTiboReset,
  readCodexRecoveryObservationsByIds,
  readCodexUsageMonitorState,
  readRecoveryResetExecutionEstimates,
} from "@/lib/codexUsageRecoveryStore";
import {
  applyCodexUsageAtomicWrite,
  applyCodexUsageBankedAssociation,
  applyCodexUsageFutureReplyAtomicWrite,
  buildCodexUsageAtomicWritePlan,
  buildResetExecutionEstimateWrite,
} from "@/lib/codexUsageAtomic";
import {
  getActiveOfficialNotice,
  type ActiveOfficialNotice,
} from "@/lib/radar/probability";
import {
  getTemporalExecutionWindowRelation,
  TIBO_NOTICE_EARLY_CONSUMPTION_GRACE_MS,
  TIBO_NOTICE_GRACE_MS,
  type ResetExecutionWindow,
} from "@/lib/radar/tiboTemporal";
import { buildResetExecutionEstimate } from "@/lib/radar/resetExecution";
import { getLastForcedRecoveryResetWindow } from "@/lib/radar/recoveryBoundary";
import {
  collectOfficialTiboNoticeSignals,
  findRelatedTiboNoticeCluster,
  findNoticeBackedRecoveryEvents,
  selectRepresentativeTiboNotice,
  NOTICE_LOOKBACK_MS,
  type TiboNoticeSignal,
} from "@/lib/radar/tiboHistory";
import { generateMonitorResetCopyFromPersistedEvent } from "@/lib/radar/monitorResetCopyGeneration";
import { claimTiboFormalAdoption } from "@/lib/radar/tiboFormalAdoptionStore";
import {
  getOfficialNoticeConsumption,
  PERSISTENT_OFFICIAL_NOTICE_IDS,
} from "@/lib/radar/officialNoticePolicy";
import type { ActiveTiboSignal, RadarData } from "@/lib/radar/types";
import { buildBankedGrantObservationWrite } from "@/lib/codexUsageBankedGrant";
import { resolveBankedAssociation as resolveSharedBankedAssociation } from "@/lib/codexUsageBankedAssociation";
import type { BankedPostAssociationDecision } from "@/lib/radar/resetPostAssociation";
import { getTrustedTiboEditIdentity, type TiboEditIdentityUpdate } from "@/lib/radar/tiboEditIdentity";
import { getEffectiveTiboSecondarySignal } from "@/lib/radar/tiboSecondarySignal";
import { isVerifiedTiboFutureReplyNoticeInExecutionWindow } from "@/lib/radar/tiboFutureReplyNotice";
import {
  notifyPendingForcedResetAssociation,
  runForcedResetSecondOpinionReview,
} from "@/lib/radar/bankedSecondOpinion";

const NOTICE_COLUMNS = "tweet_id,text,tweet_url,tweet_created_at,expires_at,signal_type,confidence,verification_status,classification_source,secondary_signal,is_reply,is_quote,quote_context_text,quote_tweet_url,quote_author_handle,reply_to_handles,reply_context_text,source_context_snapshot,source_context_revision_hashes,source_context_classified_revision_hashes,source_context_generation,ai_confidence,ai_signal_type,ai_classification_status,ai_temporal_expression,ai_temporal_kind,ai_temporal_direction,ai_notice_timing_status,ai_evidence_quote,ai_contextual_reset_assessment,ai_contextual_reset_tweet_id,ai_temporal_precision,ai_temporal_timezone,ai_temporal_confidence,temporal_expression,temporal_kind,temporal_precision,temporal_timezone,temporal_confidence,temporal_resolution_source,temporal_resolution_version,expected_start_at,expected_end_at,temporal_resolution_status,logical_post_id,edit_history_tweet_ids,edit_version,edit_metadata_source";
const REGULAR_COLUMNS = "schedule_key,window_start_at,window_end_at,representative_at,scheduled_at,completed_at,cycle_type,reset_method,scope,record_kind,status,correction_reason,corrected_at";
const TIBO_EDIT_CHAIN_PAGE_SIZE = 500;
const MAX_TIBO_EDIT_CHAIN_ROWS = 5000;

function getSupabaseServiceClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function toTiboNoticeSignal(notice: ActiveOfficialNotice): TiboNoticeSignal {
  return {
    tweet_id: notice.id,
    text: notice.text ?? notice.title ?? "",
    tweet_url: notice.source ?? "",
    tweet_created_at: notice.observedAt,
    signal_type: "official_notice",
    confidence: 1,
    verification_status: "auto_unverified",
    expected_start_at: notice.expectedAt,
    expected_end_at: notice.expectedEndAt,
    ai_temporal_precision: notice.temporalPrecision ?? null,
    ai_temporal_timezone: notice.temporalTimezone ?? null,
    temporal_precision: notice.temporalPrecision ?? null,
    temporal_timezone: notice.temporalTimezone ?? null,
    temporal_resolution_status: notice.temporalResolutionStatus ?? null,
  };
}

function toTiboSignal(signal: ActiveTiboSignal): TiboNoticeSignal {
  return {
    tweet_id: signal.tweet_id,
    text: signal.text ?? "",
    tweet_url: signal.tweet_url ?? "",
    tweet_created_at: signal.tweet_created_at,
    signal_type: signal.signal_type === "teaser" ? "teaser" : "official_notice",
    confidence: signal.confidence ?? null,
    verification_status: signal.verification_status ?? "auto_unverified",
    expires_at: signal.expires_at ?? null,
    is_reply: signal.is_reply ?? null,
    is_quote: signal.is_quote ?? null,
    logical_post_id: signal.logical_post_id ?? null,
    edit_history_tweet_ids: signal.edit_history_tweet_ids ?? null,
    edit_version: signal.edit_version ?? null,
    edit_metadata_source: signal.edit_metadata_source ?? null,
  };
}

function findRecentTiboTeaser(
  signals: ActiveTiboSignal[],
  observedAt: Date,
  executionWindow: ResetExecutionWindow | null = null,
) {
  const observedTime = observedAt.getTime();
  return signals
    .filter((signal) => {
      if (signal.signal_type !== "teaser" || signal.is_reply === true || signal.verification_status === "rejected") {
        return false;
      }
      if ((signal.confidence ?? 0) < 0.8) return false;
      const createdTime = Date.parse(signal.tweet_created_at);
      if (!Number.isFinite(createdTime) || observedTime < createdTime) {
        return false;
      }
      const temporalRelation = getTemporalExecutionWindowRelation(
        signal.temporal_resolution_status === "resolved"
          ? {
              status: signal.temporal_resolution_status,
              expectedStartAt: signal.expected_start_at ?? null,
              expectedEndAt: signal.expected_end_at ?? null,
            }
          : null,
        executionWindow,
        {
          graceMs: TIBO_NOTICE_GRACE_MS,
          earlyGraceMs: TIBO_NOTICE_EARLY_CONSUMPTION_GRACE_MS,
        },
      );
      if (temporalRelation === "before" || temporalRelation === "after") return false;
      if (temporalRelation === "unknown" && observedTime - createdTime > USAGE_TIBO_MATCH_WINDOW_MS) {
        return false;
      }
      return !signal.expires_at || Date.parse(signal.expires_at) > observedTime;
    })
    .sort((left, right) => {
      const leftDistance = Math.abs(observedTime - Date.parse(left.tweet_created_at));
      const rightDistance = Math.abs(observedTime - Date.parse(right.tweet_created_at));
      return leftDistance - rightDistance;
    })[0] ?? null;
}

type OfficialNoticeLookup = {
  active: boolean;
  noticeSignal: ActiveOfficialNotice | null;
  noticeSignals: TiboNoticeSignal[];
  teaserSignal: ActiveTiboSignal | null;
  allSignals: ActiveTiboSignal[];
  regularEvents?: RadarData["regular_reset_events"];
  futureReplyClaim: { eventKey: string; replyTweetId: string; replyProof: Record<string, unknown> } | null;
  priorForcedResetAt?: string | null;
  priorForcedResetWindow?: ResetExecutionWindow | null;
  consumedOneShotTweetIds?: ReadonlySet<string>;
  error: unknown;
};

async function loadTrustedEditChainVersions(
  client: SupabaseClient<any>,
  seeds: ActiveTiboSignal[],
): Promise<{ signals: ActiveTiboSignal[]; error: unknown }> {
  const logicalPostIds = new Set<string>();
  for (const signal of seeds) {
    const identity = getTrustedTiboEditIdentity(signal, signal.tweet_id);
    if (identity) logicalPostIds.add(identity.logical_post_id);
  }
  const ids = Array.from(logicalPostIds);
  if (ids.length === 0) return { signals: seeds, error: null };
  if (ids.length > MAX_TIBO_EDIT_CHAIN_ROWS) {
    return { signals: [], error: new Error("Tibo edit-chain candidate read is incomplete") };
  }

  const rows: ActiveTiboSignal[] = [...seeds];
  let readCount = 0;
  for (let batchOffset = 0; batchOffset < ids.length; batchOffset += 100) {
    const batch = ids.slice(batchOffset, batchOffset + 100);
    for (let offset = 0; offset <= MAX_TIBO_EDIT_CHAIN_ROWS; offset += TIBO_EDIT_CHAIN_PAGE_SIZE) {
      const response = await client
        .from("tibo_signals")
        .select(NOTICE_COLUMNS)
        .in("logical_post_id", batch)
        .order("tweet_id", { ascending: true })
        .range(offset, offset + TIBO_EDIT_CHAIN_PAGE_SIZE - 1);
      if (response.error) return { signals: [], error: response.error };
      const pageRows: unknown[] = Array.isArray(response.data) ? response.data : [];
      if (pageRows.length > 0 && offset >= MAX_TIBO_EDIT_CHAIN_ROWS) {
        return { signals: [], error: new Error("Tibo edit-chain candidate read is incomplete") };
      }
      readCount += pageRows.length;
      if (readCount > MAX_TIBO_EDIT_CHAIN_ROWS) {
        return { signals: [], error: new Error("Tibo edit-chain candidate read is incomplete") };
      }
      for (const value of pageRows) {
        if (!value || typeof value !== "object" || typeof (value as Record<string, unknown>).tweet_id !== "string") {
          return { signals: [], error: new Error("Malformed Tibo edit-chain row") };
        }
        rows.push(value as ActiveTiboSignal);
      }
      if (pageRows.length < TIBO_EDIT_CHAIN_PAGE_SIZE) break;
    }
  }

  return {
    signals: Array.from(new Map(rows.map((signal) => [signal.tweet_id, signal] as const)).values()),
    error: null,
  };
}

function evaluateNoticeSignalsForRecovery(
  recoverySignals: ActiveTiboSignal[],
  regularEvents: RadarData["regular_reset_events"],
  priorForcedResetAt: string | null | undefined,
  observedAt: Date,
  executionWindow: ResetExecutionWindow | null,
) {
  const data: RadarData = {
    active_tibo_signals: recoverySignals,
    formal_tibo_resets: recoverySignals
      .filter((signal) => signal.signal_type === "reset_executed")
      .map((signal) => ({
        ...signal,
        text: signal.text ?? "",
        tweet_url: signal.tweet_url ?? "",
        confidence: signal.confidence ?? null,
        verification_status: signal.verification_status ?? "auto_unverified",
      })),
    regular_reset_events: regularEvents,
  };
  // A BANKED distribution is an individual grant, not evidence that global
  // quota was reset. Keep that notice out of the forced-recovery context.
  const activeNotice = getActiveOfficialNotice(
    data,
    priorForcedResetAt ? new Date(priorForcedResetAt) : null,
    observedAt,
    undefined,
    executionWindow,
    true,
    false,
    undefined,
    true,
  );
  const noticeSignals = collectOfficialTiboNoticeSignals(recoverySignals, []);
  const teaserSignal = findRecentTiboTeaser(recoverySignals, observedAt, executionWindow);
  return {
    active: Boolean(activeNotice),
    noticeSignal: activeNotice ?? null,
    noticeSignals,
    teaserSignal,
  };
}

async function hasActiveOfficialNotice(
  client: SupabaseClient<any>,
  observedAt: Date,
  executionWindow: ResetExecutionWindow | null = null,
  includeTerminatedExecutionEvidence = false,
  includeTrustedEditChainVersions = false,
  includeVerifiedFutureReplies = false,
): Promise<OfficialNoticeLookup> {
  const observedAtIso = observedAt.toISOString();
  const noticeLookbackStartIso = new Date(
    observedAt.getTime() - NOTICE_LOOKBACK_MS,
  ).toISOString();
  const persistentTiboResultPromise = PERSISTENT_OFFICIAL_NOTICE_IDS.length > 0
    ? client
      .from("tibo_signals")
      .select(NOTICE_COLUMNS)
      .in("tweet_id", [...PERSISTENT_OFFICIAL_NOTICE_IDS])
      .in("signal_type", ["official_notice", "reset_executed", "teaser", "irrelevant"])
      .or("is_reply.is.null,is_reply.eq.false")
      .neq("verification_status", "rejected")
      .lte("tweet_created_at", observedAtIso)
      .order("tweet_created_at", { ascending: false })
      .order("tweet_id", { ascending: false })
      .limit(1000)
    : Promise.resolve({ data: [], error: null });
  const boundedTiboQuery = client
    .from("tibo_signals")
    .select(NOTICE_COLUMNS)
    .in("signal_type", ["official_notice", "reset_executed", "teaser", "irrelevant"]);
  const boundedTiboResultPromise = (includeVerifiedFutureReplies
    ? boundedTiboQuery
    : boundedTiboQuery.or("is_reply.is.null,is_reply.eq.false"))
      .neq("verification_status", "rejected")
      .lte("tweet_created_at", observedAtIso)
      .or(`tweet_created_at.gte.${noticeLookbackStartIso},expires_at.gt.${observedAtIso}`)
      .order("tweet_created_at", { ascending: false })
      .order("tweet_id", { ascending: false })
      .limit(1000);
  const [tiboResult, persistentTiboResult, regularResult] = await Promise.all([
    boundedTiboResultPromise,
    persistentTiboResultPromise,
    client
      .from("regular_reset_events")
      .select(REGULAR_COLUMNS)
      .eq("cycle_type", "定期リセット")
      .eq("record_kind", "regular_completed")
      .in("status", ["completed", "corrected"])
      .lte("completed_at", observedAtIso)
      .order("completed_at", { ascending: false })
      .limit(1),
  ]);

  if (tiboResult.error || persistentTiboResult.error || regularResult.error) {
    return {
      active: false,
      noticeSignal: null,
      noticeSignals: [],
      teaserSignal: null,
      allSignals: [],
      regularEvents: [] as RadarData["regular_reset_events"],
      futureReplyClaim: null,
      error: tiboResult.error ?? persistentTiboResult.error ?? regularResult.error,
    };
  }

  const candidateSignals = [
    ...((tiboResult.data ?? []) as unknown as ActiveTiboSignal[]),
    ...((persistentTiboResult.data ?? []) as unknown as ActiveTiboSignal[]),
  ];
  const executionWindowStartTime = executionWindow
    ? Date.parse(executionWindow.executionWindowStartAt ?? "")
    : null;
  const hasOlderOneShotOfficialNotice = candidateSignals.some((signal) => {
    const signalTime = Date.parse(signal.tweet_created_at ?? "");
    const hasSecondaryNotice =
      signal.signal_type === "reset_executed" &&
      getEffectiveTiboSecondarySignal(signal.secondary_signal)?.signalType === "official_notice";
    return (signal.signal_type === "official_notice" || hasSecondaryNotice) &&
      getOfficialNoticeConsumption(signal.tweet_id) === "one_shot" &&
      Number.isFinite(signalTime) &&
      executionWindowStartTime !== null &&
      Number.isFinite(executionWindowStartTime) &&
      signalTime <= executionWindowStartTime;
  });
  const recoveryHistoryStartAt = new Date(
    Math.max(0, observedAt.getTime() - NOTICE_LOOKBACK_MS),
  ).toISOString();
  const priorEstimatesResult = hasOlderOneShotOfficialNotice
    ? await readRecoveryResetExecutionEstimates(client, recoveryHistoryStartAt, observedAtIso)
    : { rows: [], error: null };
  const priorObservationsResult = hasOlderOneShotOfficialNotice && !priorEstimatesResult.error
    ? await readCodexRecoveryObservationsByIds(
        client,
        priorEstimatesResult.rows.flatMap((estimate) =>
          estimate.recoveryObservationId ? [estimate.recoveryObservationId] : [],
        ),
      )
    : { rows: [], error: null };
  if (priorEstimatesResult.error || priorObservationsResult.error) {
    return {
      active: false,
      noticeSignal: null,
      noticeSignals: [],
      teaserSignal: null,
      allSignals: [],
      regularEvents: [] as RadarData["regular_reset_events"],
      futureReplyClaim: null,
      error: priorEstimatesResult.error ?? priorObservationsResult.error,
    };
  }

  const signals = Array.from(new Map(
    [
      ...((tiboResult.data ?? []) as unknown as ActiveTiboSignal[]),
      ...((persistentTiboResult.data ?? []) as unknown as ActiveTiboSignal[]),
    ].map((signal) => [signal.tweet_id, signal] as const),
  ).values());
  const overlappingFutureReplies = includeVerifiedFutureReplies
    ? signals.filter((signal) => signal.is_reply === true &&
      isVerifiedTiboFutureReplyNoticeInExecutionWindow(signal, executionWindow))
    : [];
  const futureReplyEvents = new Set(
    overlappingFutureReplies
      .map((signal) => signal.ai_contextual_reset_tweet_id)
      .filter((tweetId): tweetId is string => typeof tweetId === "string"),
  );
  const ambiguousFutureReplyEvents = futureReplyEvents.size > 1;
  const eligibleFutureReplyIds = new Set(
    ambiguousFutureReplyEvents ? [] : overlappingFutureReplies.map((signal) => signal.tweet_id),
  );
  const recoverySignals = signals.filter((signal) =>
    signal.is_reply !== true || eligibleFutureReplyIds.has(signal.tweet_id),
  );
  const bankedAssociationSignals = includeTrustedEditChainVersions
    ? await loadTrustedEditChainVersions(client, signals)
    : { signals, error: null };
  if (bankedAssociationSignals.error) {
    return {
      active: false,
      noticeSignal: null,
      noticeSignals: [],
      teaserSignal: null,
      allSignals: [],
      regularEvents: [] as RadarData["regular_reset_events"],
      futureReplyClaim: null,
      error: bankedAssociationSignals.error,
    };
  }
  const regularEvents = regularResult.data as RadarData["regular_reset_events"];
  const priorForcedResetWindow = executionWindow
    ? getLastForcedRecoveryResetWindow({
        reset_execution_estimates: priorEstimatesResult.rows,
        codex_recovery_observations: priorObservationsResult.rows,
      }, observedAt)
    : null;
  const priorForcedResetAt = priorForcedResetWindow?.executionWindowEndAt ?? null;
  const consumedOneShotTweetIds = new Set(
    findNoticeBackedRecoveryEvents(
      [],
      priorObservationsResult.rows,
      priorEstimatesResult.rows,
    ).flatMap((event) => {
      const officialNoticeTweetId = event.officialNoticeTweetId?.trim();
      if (
        !officialNoticeTweetId ||
        getOfficialNoticeConsumption(officialNoticeTweetId) !== "one_shot"
      ) return [];
      return [officialNoticeTweetId, ...(event.sourceTweetIds ?? [])];
    }),
  );
  const noticeEvaluation = evaluateNoticeSignalsForRecovery(
    recoverySignals,
    regularEvents,
    priorForcedResetAt,
    observedAt,
    executionWindow,
  );
  const { activeNotice, noticeSignal, noticeSignals, teaserSignal } = {
    activeNotice: noticeEvaluation.noticeSignal,
    ...noticeEvaluation,
  };
  const selectedFutureReply = activeNotice
    ? recoverySignals.find((signal) => signal.tweet_id === activeNotice.id && signal.is_reply === true)
    : undefined;
  const futureReplyProof = selectedFutureReply
    ? Object.fromEntries(
        NOTICE_COLUMNS.split(",")
          .filter((column) => column !== "secondary_signal")
          .map((column) => [
            column,
            (selectedFutureReply as unknown as Record<string, unknown>)[column] ?? null,
          ]),
      )
    : null;
  return {
    active: Boolean(activeNotice),
    noticeSignal: activeNotice ?? null,
    noticeSignals,
    teaserSignal,
    allSignals: bankedAssociationSignals.signals,
    regularEvents,
    futureReplyClaim: selectedFutureReply?.ai_contextual_reset_tweet_id
      ? {
          eventKey: selectedFutureReply.ai_contextual_reset_tweet_id,
          replyTweetId: selectedFutureReply.tweet_id,
          replyProof: futureReplyProof!,
        }
      : null,
    priorForcedResetAt,
    priorForcedResetWindow,
    consumedOneShotTweetIds,
    error: null,
  };
}

function recoveryResponse(status: string) {
  return NextResponse.json({ accepted: true, recovery: status });
}

type MatchingTiboResult = {
  tweetId: string | null;
  tweetCreatedAt: string | null;
  tweetUrl: string | null;
  text: string | null;
  needsPromotion: boolean;
  confidence: number | null;
  trustedEditIdentity?: TiboEditIdentityUpdate | null;
  error: unknown;
};

function createRecoveryObservation(
  decision: Extract<ReturnType<typeof evaluateCodexUsageRecovery>, { kind: "recovery" }>,
  matchingTibo: MatchingTiboResult,
  now: Date,
) {
  const confirmedAt = !decision.isPersonalReset && matchingTibo.tweetId ? now.toISOString() : null;
  return {
    sourceKey: CODEX_USAGE_SOURCE_KEY,
    observedAt: decision.current.observedAt,
    previousObservedAt: decision.previous.observedAt,
    previousUsedPercent: decision.previous.usedPercent,
    currentUsedPercent: decision.current.usedPercent,
    previousResetsAt: decision.previous.resetsAt,
    currentResetsAt: decision.current.resetsAt,
    cycleHint: decision.cycleHint,
    confidence: decision.confidence,
    // A personal BANKED consumption remains an audit observation, but it is
    // explicitly rejected as a public/global recovery candidate.
    status: decision.isPersonalReset
      ? "rejected" as const
      : matchingTibo.tweetId
        ? "confirmed" as const
        : "observed" as const,
    matchedTiboTweetId: decision.isPersonalReset ? null : matchingTibo.tweetId,
    confirmedAt,
  };
}

async function applyAtomicPlanOrRetry(
  client: SupabaseClient<any>,
  plan: ReturnType<typeof buildCodexUsageAtomicWritePlan>,
  snapshot: CodexUsageSnapshot,
  now: Date,
  retryCount: number,
  onBankedAssociation?: (status: "accepted" | "pending" | "conflict" | "stale" | "failed") => void,
  onPersistedObservationId?: (observationId: string) => void,
): Promise<NextResponse | null> {
  const result = plan.future_reply_claim
    ? await applyCodexUsageFutureReplyAtomicWrite(client, plan)
    : await applyCodexUsageAtomicWrite(client, plan);
  if (result.error) {
    console.warn("[Codex usage] atomic write failed", { reason: "database_error" });
    return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
  }
  if (result.result?.status === "stale") {
    if (result.result.retryRequired && retryCount === 0) {
      return processCodexUsageSnapshot(client, snapshot, now, retryCount + 1);
    }
    return recoveryResponse("ignored_stale");
  }
  if (plan.banked_grant_observation && plan.banked_post_association_decision) {
    const association = await applyCodexUsageBankedAssociation(
      client,
      plan.banked_post_association_decision,
      plan.banked_distribution_estimate ?? null,
    );
    if (association.error || association.status === null) {
      console.warn("[Codex usage] BANKED association deferred", { reason: "association_write_failed" });
      onBankedAssociation?.("failed");
    } else {
      onBankedAssociation?.(association.status);
    }
  }
  if (result.result?.observationId) onPersistedObservationId?.(result.result.observationId);
  return null;
}

async function processCodexUsageSnapshot(
  client: SupabaseClient<any>,
  snapshot: CodexUsageSnapshot,
  now: Date,
  retryCount = 0,
): Promise<NextResponse> {
  const previousResult = await readCodexUsageMonitorState(client);
  if (previousResult.error) {
    console.warn("[Codex usage] state lookup failed", { reason: "database_error" });
    return NextResponse.json({ error: "Usage monitor state unavailable" }, { status: 503 });
  }

  const receivedAt = now.toISOString();
  let bankedGrantObservationWrite = buildBankedGrantObservationWrite({
    previousState: previousResult.state,
    snapshot,
    receivedAt,
  });
  let bankedAssociation: { decision: BankedPostAssociationDecision; estimate: BankedDistributionEstimateInput | null } | null = null;
  let bankedLookupFailureReason: string | null = null;

  if (bankedGrantObservationWrite) {
    const initialObservation = bankedGrantObservationWrite;
    const exactEstimate = await findBankedEstimateByExactObservation(client, initialObservation.observed_at);
    if (exactEstimate.error) {
      bankedLookupFailureReason = "exact_legacy_estimate_lookup_failed";
      bankedGrantObservationWrite = {
        ...initialObservation,
        legacy_identity_status: "unresolved",
      };
    } else if (exactEstimate.estimate?.resetEventKey) {
      const compatibleObservation = buildBankedGrantObservationWrite({
        previousState: previousResult.state,
        snapshot,
        receivedAt,
        compatibleResetEventKey: exactEstimate.estimate.resetEventKey,
      });
      if (compatibleObservation) bankedGrantObservationWrite = compatibleObservation;
    }
    const observationForAssociation = bankedGrantObservationWrite ?? initialObservation;

    if (bankedLookupFailureReason) {
      bankedAssociation = resolveSharedBankedAssociation(observationForAssociation, [], {
        observedAt: observationForAssociation.observed_at,
        lookupFailed: true,
        lookupFailureReason: bankedLookupFailureReason,
      });
    } else {
      const bankedNoticeLookup = await hasActiveOfficialNotice(
        client,
        new Date(snapshot.observedAt),
        null,
        true,
        true,
      );
      bankedAssociation = resolveSharedBankedAssociation(
        observationForAssociation,
        bankedNoticeLookup.allSignals,
        {
          observedAt: observationForAssociation.observed_at,
          lookupFailed: Boolean(bankedNoticeLookup.error),
        },
      );
      if (bankedNoticeLookup.error) {
        bankedLookupFailureReason = "candidate_lookup_failed";
        console.warn("[Codex usage] BANKED notice lookup deferred", { reason: "database_error" });
      }
    }
  }

  const previousBankedResetAvailableCount = previousResult.state?.bankedResetAvailableCount;
  const latestBankedGrant = typeof previousBankedResetAvailableCount === "number"
    ? await findLatestBankedGrant(client, snapshot.observedAt)
    : null;
  const lastBankedGrantAt = bankedGrantObservationWrite?.observed_at ??
    previousResult.state?.lastBankedGrantAt ??
    latestBankedGrant?.observedAt ??
    null;
  const bankedPlanFields = bankedGrantObservationWrite && bankedAssociation
    ? {
        bankedGrantObservationWrite,
        bankedPostAssociation: {
          decision: {
            ...bankedAssociation.decision,
            legacy_identity_status: bankedGrantObservationWrite.legacy_identity_status ?? "resolved",
            legacy_reset_event_key: bankedGrantObservationWrite.legacy_reset_event_key ?? null,
          },
          decidedAt: receivedAt,
          expectedRevision: 0,
        },
        bankedDistribution: bankedAssociation.estimate,
      }
    : {};
  let bankedAssociationStatus: "none" | "accepted" | "pending" | "conflict" | "stale" | "failed" = "none";
  const applyPlan = (
    plan: ReturnType<typeof buildCodexUsageAtomicWritePlan>,
    onPersistedObservationId?: (observationId: string) => void,
  ) => applyAtomicPlanOrRetry(
    client,
    plan,
    snapshot,
    now,
    retryCount,
    (status) => { bankedAssociationStatus = status; },
    onPersistedObservationId,
  );
  const hasBankedObservation = Boolean(bankedGrantObservationWrite);
  const invalidateBankedProjection = async () => {
    if (bankedAssociationStatus !== "accepted") return;
    try {
      await invalidateRadarCache("tibo-event");
    } catch {
      console.warn("[Codex usage] cache revalidation skipped", { reason: "runtime_context" });
    }
  };
  const bankedResponseStatus = () => bankedAssociationStatus === "accepted"
    ? "banked_distribution_observed"
    : "banked_grant_observed_pending_association";

  const initialDecision = evaluateCodexUsageRecovery(previousResult.row, snapshot, {
    lastBankedGrantAt,
  });
  if (initialDecision.kind === "stale") return recoveryResponse("ignored_stale");

  const isAuthorizedRecovery =
    snapshot.monitorProtocolVersion === 2
      ? snapshot.postReason === "recovery_candidate"
      : true;

  if (
    !isAuthorizedRecovery ||
    initialDecision.kind === "baseline" ||
    initialDecision.kind === "rebase" ||
    initialDecision.kind === "invalid" ||
    initialDecision.kind === "no_recovery"
  ) {
    const plan = buildCodexUsageAtomicWritePlan({
      expectedPreviousObservedAt: previousResult.state?.observedAt ?? null,
      snapshot,
      receivedAt: now.toISOString(),
      previousState: previousResult.state,
      ...bankedPlanFields,
    });
    const atomicResponse = await applyPlan(plan);
    if (atomicResponse) return atomicResponse;
    console.info("[Codex usage] snapshot accepted", {
      source: CODEX_USAGE_SOURCE_KEY,
      recovery: isAuthorizedRecovery ? initialDecision.kind : `unauthorized_${snapshot.postReason}`,
      bankedGrantObservationPersisted: hasBankedObservation,
      bankedAssociation: bankedAssociationStatus,
    });
    await invalidateBankedProjection();
    const nonRecoveryStatus = hasBankedObservation
      ? bankedResponseStatus()
      : initialDecision.kind === "recovery"
        ? (snapshot.postReason ?? "no_recovery")
        : (snapshot.postReason === "structure_change" ? "structure_change" : initialDecision.kind);
    return recoveryResponse(nonRecoveryStatus);
  }

  const recoveryExecutionWindow: ResetExecutionWindow = {
    executionWindowStartAt: initialDecision.previous.observedAt,
    executionWindowEndAt: snapshot.observedAt,
  };
  const recoveryNotice = await hasActiveOfficialNotice(
    client,
    new Date(snapshot.observedAt),
    recoveryExecutionWindow,
    true,
    false,
    true,
  );
  if (recoveryNotice.error) {
    console.warn("[Codex usage] official notice lookup deferred", { reason: "database_error" });
    const uncorroborated = evaluateCodexUsageRecovery(previousResult.row, snapshot, {
      activeOfficialNotice: false,
      activeResetEvidence: false,
      lastBankedGrantAt,
    });
    const fallbackObservation = uncorroborated.kind === "recovery"
      ? createRecoveryObservation(
          uncorroborated,
          { tweetId: null, tweetCreatedAt: null, tweetUrl: null, text: null, needsPromotion: false, confidence: null, error: null },
          now,
        )
      : undefined;
    const regularReset = uncorroborated.kind === "recovery" && !uncorroborated.isPersonalReset && uncorroborated.nearRegularSchedule
      ? {
          scheduledAt: new Date(uncorroborated.previous.resetsAt * 1000).toISOString(),
          completedAt: snapshot.observedAt,
        }
      : undefined;
    const plan = buildCodexUsageAtomicWritePlan({
      expectedPreviousObservedAt: previousResult.state?.observedAt ?? null,
      snapshot,
      receivedAt,
      previousState: previousResult.state,
      observation: fallbackObservation,
      regularReset,
      ...bankedPlanFields,
    });
    const atomicResponse = await applyPlan(plan);
    if (atomicResponse) return atomicResponse;
    if (fallbackObservation || regularReset) {
      try {
        await invalidateRadarCache("codex-usage");
      } catch {
        console.warn("[Codex usage] cache revalidation skipped", { reason: "runtime_context" });
      }
    }
    await invalidateBankedProjection();
    return recoveryResponse(hasBankedObservation
      ? bankedResponseStatus()
      : fallbackObservation?.status === "rejected" ? "personal_reset"
        : fallbackObservation ? "recovery_observed_unconfirmed" : "notice_lookup_deferred");
  }

  let decision = evaluateCodexUsageRecovery(previousResult.row, snapshot, {
    activeOfficialNotice: recoveryNotice.active,
    activeResetEvidence: recoveryNotice.active || Boolean(recoveryNotice.teaserSignal),
    lastBankedGrantAt,
  });
  if (decision.kind !== "recovery") {
    const plan = buildCodexUsageAtomicWritePlan({
      expectedPreviousObservedAt: previousResult.state?.observedAt ?? null,
      snapshot,
      receivedAt,
      previousState: previousResult.state,
      ...bankedPlanFields,
    });
    const atomicResponse = await applyPlan(plan);
    if (atomicResponse) return atomicResponse;
    await invalidateBankedProjection();
    return recoveryResponse(hasBankedObservation ? bankedResponseStatus() : decision.kind);
  }

  // A recovery near the regular schedule is not Tibo evidence. This also
  // covers the `unknown` near-regular case where an official notice exists:
  // a notice must not turn a regular quota recovery into a Tibo confirmation.
  let matchingTibo: MatchingTiboResult = !canCorroborateTiboReset(decision)
    ? { tweetId: null, tweetCreatedAt: null, tweetUrl: null, text: null, needsPromotion: false, confidence: null, error: null }
    : await findRecentFormalTiboReset(
        client,
        snapshot.observedAt,
        USAGE_TIBO_MATCH_WINDOW_MS,
      );
  // An already formal execution report is independent evidence for ambiguous
  // late credit loss. Do not use a promotion candidate: it would rely on the
  // same ambiguous account recovery to prove a global reset.
  if(decision.isPersonalReset && matchingTibo.tweetId && !matchingTibo.needsPromotion && !matchingTibo.error){
    const corroborated=evaluateCodexUsageRecovery(previousResult.row,snapshot,{
      activeOfficialNotice:true,activeResetEvidence:true,lastBankedGrantAt,
    });
    if(corroborated.kind==="recovery")decision=corroborated;
  }
  if(matchingTibo.error && decision.isPersonalReset){
    matchingTibo={tweetId:null,tweetCreatedAt:null,tweetUrl:null,text:null,needsPromotion:false,confidence:null,error:null};
  }
  if (matchingTibo.error) {
    console.warn("[Codex usage] Tibo match lookup failed", { reason: "database_error" });
    if (!hasBankedObservation) {
      return NextResponse.json({ error: "Usage monitor corroboration unavailable" }, { status: 503 });
    }
    const unconfirmedObservation = createRecoveryObservation(
      decision,
      { tweetId: null, tweetCreatedAt: null, tweetUrl: null, text: null, needsPromotion: false, confidence: null, error: null },
      now,
    );
    const regularReset = decision.nearRegularSchedule
      ? {
          scheduledAt: new Date(decision.previous.resetsAt * 1000).toISOString(),
          completedAt: snapshot.observedAt,
        }
      : undefined;
    const plan = buildCodexUsageAtomicWritePlan({
      expectedPreviousObservedAt: previousResult.state?.observedAt ?? null,
      snapshot,
      receivedAt,
      previousState: previousResult.state,
      observation: unconfirmedObservation,
      regularReset,
      ...bankedPlanFields,
    });
    const atomicResponse = await applyPlan(plan);
    if (atomicResponse) return atomicResponse;
    if (unconfirmedObservation || regularReset) {
      try {
        await invalidateRadarCache("codex-usage");
      } catch {
        console.warn("[Codex usage] cache revalidation skipped", { reason: "runtime_context" });
      }
    }
    await invalidateBankedProjection();
    return recoveryResponse(bankedResponseStatus());
  }

  let observation = createRecoveryObservation(decision, matchingTibo, now);
  if (decision.isPersonalReset === true) {
    const plan = buildCodexUsageAtomicWritePlan({
      expectedPreviousObservedAt: previousResult.state?.observedAt ?? null,
      snapshot,
      receivedAt,
      previousState: previousResult.state,
      observation,
      ...bankedPlanFields,
    });
    const atomicResponse = await applyPlan(plan);
    if (atomicResponse) return atomicResponse;
    console.info("[Codex usage] personal reset observed and suppressed from public history", {
      source: CODEX_USAGE_SOURCE_KEY,
    });
    await invalidateBankedProjection();
    return recoveryResponse(hasBankedObservation ? bankedResponseStatus() : "personal_reset");
  }

  let noticeSignal = recoveryNotice.noticeSignal;
  let noticeSignalsList = recoveryNotice.noticeSignals;
  let teaserSignal = recoveryNotice.teaserSignal;
  let secondOpinionCandidateSignals = recoveryNotice.allSignals;
  let secondOpinionPromotedResetTweetId: string | null = null;

  if (
    canCorroborateTiboReset(decision) &&
    decision.confidence === "strong" &&
    !matchingTibo.tweetId &&
    !shouldCreateNoticeBackedEstimate(noticeSignal, decision, observation)
  ) {
    const secondOpinion = await runForcedResetSecondOpinionReview({
      observation: {
        observedAt: snapshot.observedAt,
        previousUsedPercent: decision.previous.usedPercent,
        currentUsedPercent: decision.current.usedPercent,
        cycleHint: decision.cycleHint,
        confidence: decision.confidence,
      },
      signals: secondOpinionCandidateSignals,
      supabase: client,
    });
    secondOpinionCandidateSignals = secondOpinion.signals;

    const observedMs = Date.parse(snapshot.observedAt);
    const matchedPromotedReset = secondOpinion.promotedResetSignals
      .filter((signal) => {
        const tweetTime = Date.parse(signal.tweet_created_at);
        return Number.isFinite(tweetTime) &&
          Number.isFinite(observedMs) &&
          Math.abs(tweetTime - observedMs) <= USAGE_TIBO_MATCH_WINDOW_MS;
      })
      .sort((left, right) =>
        Math.abs(Date.parse(left.tweet_created_at) - observedMs) -
        Math.abs(Date.parse(right.tweet_created_at) - observedMs),
      )[0];

    if (matchedPromotedReset) {
      secondOpinionPromotedResetTweetId = matchedPromotedReset.tweet_id;
      matchingTibo = {
        tweetId: matchedPromotedReset.tweet_id,
        tweetCreatedAt: matchedPromotedReset.tweet_created_at,
        tweetUrl: matchedPromotedReset.tweet_url ?? null,
        text: matchedPromotedReset.text ?? null,
        needsPromotion: false,
        confidence: matchedPromotedReset.confidence ?? 0.95,
        trustedEditIdentity: null,
        error: null,
      };
      observation = createRecoveryObservation(decision, matchingTibo, now);
    } else if (secondOpinion.promotedNoticeSignals.length > 0) {
      const updatedRecoverySignals = secondOpinion.signals.filter((signal) => signal.is_reply !== true);
      const refreshed = evaluateNoticeSignalsForRecovery(
        updatedRecoverySignals,
        recoveryNotice.regularEvents,
        recoveryNotice.priorForcedResetAt,
        new Date(snapshot.observedAt),
        recoveryExecutionWindow,
      );
      noticeSignal = refreshed.noticeSignal;
      noticeSignalsList = refreshed.noticeSignals;
      teaserSignal = refreshed.teaserSignal;
    }
  }

  let teaserEstimateObserved = false;
  let estimateObserved = false;
  let executionEstimate = null;

  if (matchingTibo.tweetId && matchingTibo.tweetCreatedAt) {
    try {
      const cluster = await findFormalTiboResetCluster(
        client,
        matchingTibo.tweetId,
        matchingTibo.tweetCreatedAt,
        undefined,
        matchingTibo.needsPromotion
          ? {
              tweet_id: matchingTibo.tweetId,
              tweet_created_at: matchingTibo.tweetCreatedAt,
              confidence: matchingTibo.confidence ?? 0.95,
            }
          : undefined,
        matchingTibo.trustedEditIdentity,
      );
      if (cluster.error) {
        console.warn("[Codex usage] reset execution estimate lookup failed", { reason: "database_error" });
        return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
      }
      const estimate = buildResetExecutionEstimate({
        resetEventKey: `tibo-reset-${cluster.primaryTweetId}`,
        tiboAnnouncedAt: cluster.announcedAt,
        tiboPrimaryTweetId: cluster.representativeTweetId,
        tiboSourceTweetIds: cluster.sourceTweetIds,
        usageObservation: observation,
        officialNoticeTweetId: cluster.representativeNoticeId,
        officialNoticeAt: cluster.representativeNoticeAt,
      });
      if (!estimate) return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
      executionEstimate = buildResetExecutionEstimateWrite(estimate);
      estimateObserved = true;
    } catch {
      console.warn("[Codex usage] reset execution estimate failed", { reason: "request_failed" });
      return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
    }
  } else if (shouldCreateNoticeBackedEstimate(noticeSignal, decision, observation)) {
    try {
      const noticeSignals = noticeSignalsList.length > 0
        ? noticeSignalsList
        : [toTiboNoticeSignal(noticeSignal)];
      const relatedNoticeSignals = findRelatedTiboNoticeCluster(
        noticeSignals,
        noticeSignal.id,
        snapshot.observedAt,
        {
          previousResetAt: recoveryNotice.priorForcedResetAt,
          previousResetWindow: recoveryNotice.priorForcedResetWindow,
          consumedOneShotTweetIds: recoveryNotice.consumedOneShotTweetIds,
        },
      );
      const representativeNotice = selectRepresentativeTiboNotice(relatedNoticeSignals);
      const isSecondaryNotice = Boolean(
        representativeNotice &&
          !recoveryNotice.futureReplyClaim?.eventKey &&
          relatedNoticeSignals[0]?.tweet_id.endsWith("#secondary"),
      );
      const estimate = representativeNotice
        ? buildResetExecutionEstimate({
            resetEventKey: isSecondaryNotice
              ? "usage-reset-pending"
              : `tibo-reset-${recoveryNotice.futureReplyClaim?.eventKey || relatedNoticeSignals[0]!.tweet_id}`,
            tiboAnnouncedAt: relatedNoticeSignals[0]!.tweet_created_at,
            tiboPrimaryTweetId: representativeNotice.tweet_id,
            tiboSourceTweetIds: relatedNoticeSignals.map((relatedNotice) => relatedNotice.tweet_id),
            usageObservation: observation,
            officialNoticeTweetId: representativeNotice.tweet_id,
            officialNoticeAt: representativeNotice.tweet_created_at,
          })
        : buildResetExecutionEstimate({
            resetEventKey: "usage-reset-pending",
            usageObservation: observation,
            isMonitorObserved: true,
          });
      if (!estimate) return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
      executionEstimate = buildResetExecutionEstimateWrite(
        estimate,
        isSecondaryNotice || !representativeNotice ? { monitorObserved: true } : undefined,
      );
      estimateObserved = true;
    } catch {
      console.warn("[Codex usage] notice-backed reset execution estimate failed", { reason: "request_failed" });
      return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
    }
  } else if (
    teaserSignal &&
    decision.confidence === "strong" &&
    decision.cycleHint === "unexpected"
  ) {
    try {
      const teaser = toTiboSignal(teaserSignal);
      const estimate = buildResetExecutionEstimate({
        resetEventKey: `tibo-reset-${teaser.tweet_id}`,
        tiboAnnouncedAt: teaser.tweet_created_at,
        tiboPrimaryTweetId: teaser.tweet_id,
        tiboSourceTweetIds: [teaser.tweet_id],
        usageObservation: observation,
        corroboratingTiboTweetId: teaser.tweet_id,
      });
      if (!estimate) return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
      executionEstimate = buildResetExecutionEstimateWrite(estimate);
      teaserEstimateObserved = true;
      estimateObserved = true;
    } catch {
      console.warn("[Codex usage] teaser-backed reset execution estimate failed", { reason: "request_failed" });
      return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
    }
  } else if (
    decision.confidence === "strong" &&
    decision.cycleHint === "unexpected"
  ) {
    try {
      const estimate = buildResetExecutionEstimate({
        resetEventKey: "usage-reset-pending",
        usageObservation: observation,
        isMonitorObserved: true,
        tiboAnnouncedAt: null,
        tiboPrimaryTweetId: null,
        tiboSourceTweetIds: [],
      });
      if (!estimate) return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
      executionEstimate = buildResetExecutionEstimateWrite(estimate, { monitorObserved: true });
      estimateObserved = true;
    } catch {
      console.warn("[Codex usage] monitor standalone reset execution estimate failed", { reason: "request_failed" });
      return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
    }
  }

  const plan = buildCodexUsageAtomicWritePlan({
    expectedPreviousObservedAt: previousResult.state?.observedAt ?? null,
    snapshot,
    receivedAt,
    previousState: previousResult.state,
    observation,
    regularReset: decision.nearRegularSchedule
      ? {
          scheduledAt: new Date(decision.previous.resetsAt * 1000).toISOString(),
          completedAt: snapshot.observedAt,
        }
      : undefined,
    executionEstimate,
    ...bankedPlanFields,
    promotion: matchingTibo.tweetId && matchingTibo.needsPromotion
      ? {
          tweetId: matchingTibo.tweetId,
          confidence: matchingTibo.confidence ?? 0.95,
        }
      : undefined,
  });
  if (
    executionEstimate && noticeSignal &&
    executionEstimate.official_notice_tweet_id &&
    recoveryNotice.futureReplyClaim?.replyTweetId === noticeSignal.id
  ) {
    const fallbackEstimate = buildResetExecutionEstimate({
      resetEventKey: "usage-reset-pending",
      usageObservation: observation,
      isMonitorObserved: true,
      tiboAnnouncedAt: null,
      tiboPrimaryTweetId: null,
      tiboSourceTweetIds: [],
    });
    if (!fallbackEstimate) return NextResponse.json({ error: "Usage monitor storage unavailable" }, { status: 503 });
    plan.future_reply_claim = {
      event_key: recoveryNotice.futureReplyClaim.eventKey,
      reply_tweet_id: recoveryNotice.futureReplyClaim.replyTweetId,
      recovery_observed_at: snapshot.observedAt,
      reset_event_key: executionEstimate.reset_event_key,
      reply_proof: recoveryNotice.futureReplyClaim.replyProof,
    };
    plan.future_reply_fallback_execution_estimate = buildResetExecutionEstimateWrite(
      fallbackEstimate,
      { monitorObserved: true },
    );
  }
  let persistedObservationId: string | null = null;
  const atomicResponse = await applyPlan(plan, (observationId) => {
    persistedObservationId = observationId;
  });
  if (atomicResponse) return atomicResponse;

  if (
    executionEstimate?.reset_event_key === "usage-reset-pending" &&
    !executionEstimate.official_notice_tweet_id
  ) {
    await notifyPendingForcedResetAssociation({
      observation: {
        observedAt: snapshot.observedAt,
        previousUsedPercent: decision.previous.usedPercent,
        currentUsedPercent: decision.current.usedPercent,
        cycleHint: decision.cycleHint,
        confidence: decision.confidence,
      },
      candidateSignals: secondOpinionCandidateSignals,
    });
  }

  if (executionEstimate && persistedObservationId) {
    try {
      if (matchingTibo.tweetId && (matchingTibo.needsPromotion || secondOpinionPromotedResetTweetId === matchingTibo.tweetId)) {
        const resetEventKey = executionEstimate.reset_event_key;
        const sourceTweetIds = executionEstimate.tibo_source_tweet_ids ?? [matchingTibo.tweetId];
        const primaryTweetId = executionEstimate.tibo_primary_tweet_id ?? matchingTibo.tweetId;
        const adoption = await claimTiboFormalAdoption(client, {
          logicalPostId: primaryTweetId,
          logicalPostTweetIds: [primaryTweetId],
          resetEventKey,
          representativeTweetId: primaryTweetId,
          sourceTweetIds,
          claimSource: "new_adoption",
          identitySource: "none",
          adoptedAt: receivedAt,
          claimedAt: receivedAt,
        });
        if (
          adoption.status === "error" ||
          adoption.status === "conflict" ||
          adoption.record?.resetEventKey !== resetEventKey
        ) {
          throw new Error("Formal adoption identity was not confirmed");
        }
      }

      const generation = await generateMonitorResetCopyFromPersistedEvent(client, {
        recoveryObservationId: persistedObservationId,
      });
      if (generation.status === "deferred") {
        console.info("[Codex usage] Monitor-backed reset copy generation deferred", {
          reason: generation.reason,
        });
      }
    } catch (generationError) {
      console.warn("[Codex usage] Monitor-backed reset copy generation deferred", {
        reason: "best_effort_failed",
        error: generationError instanceof Error ? generationError.message : String(generationError),
      });
    }
  }

  console.info("[Codex usage] recovery observation accepted", {
    cycleHint: decision.cycleHint,
    confidence: decision.confidence,
    matchedTibo: Boolean(matchingTibo.tweetId),
    bankedGrantObservationPersisted: hasBankedObservation,
    bankedAssociation: bankedAssociationStatus,
    estimateObserved,
  });
  try {
    await invalidateRadarCache("codex-usage");
  } catch {
    console.warn("[Codex usage] cache revalidation skipped", { reason: "runtime_context" });
  }
  await invalidateBankedProjection();
  return recoveryResponse(
    hasBankedObservation
      ? bankedResponseStatus()
    : matchingTibo.tweetId
      ? "confirmed"
      : teaserEstimateObserved
        ? "teaser_corroborated"
        : "observed_unconfirmed",
  );
}

export async function POST(request: Request) {
  const expectedSecret = process.env.CODEX_USAGE_MONITOR_SECRET;
  if (!expectedSecret) {
    return NextResponse.json({ error: "Usage monitor is not configured" }, { status: 503 });
  }

  if (!isCodexUsageAuthorizationValid(request.headers.get("authorization"), expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const now = new Date();
  const snapshot = parseCodexUsageWebhookPayload(body, now);
  if (!snapshot) {
    return NextResponse.json({ error: "Invalid usage snapshot" }, { status: 400 });
  }

  const client = getSupabaseServiceClient();
  if (!client) {
    return NextResponse.json({ error: "Usage monitor storage is not configured" }, { status: 503 });
  }

  try {
    return await processCodexUsageSnapshot(client, snapshot, now);
  } catch {
    console.warn("[Codex usage] request failed", { reason: "request_failed" });
    return NextResponse.json({ error: "Usage monitor unavailable" }, { status: 503 });
  }
}
