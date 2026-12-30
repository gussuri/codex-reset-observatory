import { AsyncLocalStorage } from "node:async_hooks";
import { unstable_cache } from "next/cache";
import { createClient } from "@supabase/supabase-js";
import { fetchOpenAIStatusSignals } from "@/lib/openaiStatus";
import { createRadarCalculationContext, getLocalRadarData, getRandomResetHeatmapEventTimes } from "@/lib/radar";
import {
  combineDataSourceHealth,
  createRadarDataHealth,
  getDatabaseReadHealth,
  getRequiredConfigurationHealth,
} from "@/lib/radar/dataHealth";
import type {
  ActiveTiboSignal,
  DataFetchResult,
  DataSourceHealth,
  Locale,
  PublicRadarSnapshot,
  RadarData,
} from "@/lib/radar/types";
import { toPublicRadarSnapshot } from "@/lib/radar/publicDto";
import {
  fetchResetDisplayNamesResult,
  type ResetDisplayNameReadMode,
} from "@/lib/radar/resetDisplayNameStore";
import {
  getPublicRecoveryObservation,
  type CodexRecoveryObservation,
} from "@/lib/codexUsageRecovery";
import {
  readCodexRecoveryObservations,
  readResetExecutionEstimates,
} from "@/lib/codexUsageRecoveryStore";
import {
  isExcludedRecoveryObservationId,
  isExcludedResetEventKey,
} from "@/data/resetHistory";
import {
  readTiboFormalAdoptions,
  type TiboFormalAdoptionRecord,
} from "@/lib/radar/tiboFormalAdoptionStore";
import {
  findRelatedTiboNotices,
  getNoticeBackedRecoveryObservationIds,
  isFormalTiboResetSignal,
  selectRepresentativeTiboNotice,
  type FormalTiboResetSignal,
  type RejectedTiboResetSignal,
  type TiboNoticeSignal,
} from "@/lib/radar/tiboHistory";
import { getEffectiveTeaserStrength } from "@/lib/radar/teaserStrength";
import { expandTiboSignalVariants } from "@/lib/radar/tiboSecondarySignal";
import type { RegularResetEventRow } from "@/lib/radar/regularResetSchedule";
import {
  attachNextGenerationBPublicTrainingState,
  getAttachedNextGenerationBPublicTrainingState,
} from "@/lib/radar/publishedProbability";
import {
  getNextGenerationRandomTargetEvents,
  getLoggedHourQueryStart,
  loadNextGenerationBTrainingState,
  loadNextGenerationTrainingState,
  parseNextGenerationTrainingProjectionRows,
  NEXT_GENERATION_B_TRAINING_SELECT_FIELDS,
  NEXT_GENERATION_TRAINING_SELECT_FIELDS,
  PREDICTION_HISTORY_TRAINING_PROJECTIONS_TABLE,
  type NextGenerationTrainingProjectionRow,
  type NextGenerationTrainingState,
} from "@/lib/radar/nextGenerationTraining";
import { TIBO_EDIT_IDENTITY_COLUMNS } from "@/lib/radar/tiboEditIdentity";
import { attachTiboFormalReplyAdmissionProof } from "@/lib/radar/tiboFormalReplyAdmission";
import { isMissingTiboOptionalColumnError } from "@/lib/radar/tiboSchemaCompatibility";
import {
  RADAR_CACHE_TAGS,
  RADAR_CORE_DEPENDENCY_TAGS,
  getRadarCacheKeyParts,
} from "@/lib/radar/cacheGeneration";
import {
  hasFutureBankedDistributionIntent,
  isBankedDistributionNotice,
  isRecurringConditionalBankedDistributionNotice,
} from "@/lib/radar/bankedReset";
import { isExecutionBearingResetDisplayNameNotice, type ResetDisplayNameCandidateActivation } from "@/lib/radar/resetDisplayNameCandidateTypes";
import type { ResetDisplayNameCandidateNotice } from "@/lib/radar/resetDisplayNameReconciliation";
import { TIBO_NOTICE_GRACE_MS } from "@/lib/radar/tiboTemporal";
import { isVerifiedTiboFutureReplyNotice } from "@/lib/radar/tiboFutureReplyNotice";

export const API_CACHE_CONTROL =
  "public, max-age=60, s-maxage=600, stale-while-revalidate=300";
export const RADAR_CORE_CACHE_TTL_SECONDS = 60 * 60;
export const TIBO_HISTORY_CACHE_TTL_SECONDS = 6 * 60 * 60;
export const RESET_DISPLAY_NAME_CACHE_TTL_SECONDS = 6 * 60 * 60;
export const PREDICTION_HISTORY_CACHE_TTL_SECONDS = 6 * 60 * 60;
export const PUBLIC_RADAR_SNAPSHOT_BUCKET_SECONDS = 10 * 60;
export const PUBLIC_RADAR_SNAPSHOT_CACHE_RETENTION_SECONDS = 60 * 60;
export const RADAR_PAGE_CACHE_TTL_SECONDS = 60 * 60;
const PUBLIC_RADAR_SNAPSHOT_BUCKET_MS = PUBLIC_RADAR_SNAPSHOT_BUCKET_SECONDS * 1000;
const RADAR_PAGE_CACHE_BUCKET_MS = RADAR_PAGE_CACHE_TTL_SECONDS * 1000;

export const ACTIVE_TIBO_SIGNAL_TYPES: ActiveTiboSignal["signal_type"][] = [
  "official_notice",
  "reset_executed",
  "teaser",
];
const TIBO_CACHE_BUCKET_MS = 60 * 1000;

// Keep the active query explicit. It includes the bounded source-context
// audit needed to validate future reply notices on the read side.
export const ACTIVE_TIBO_SIGNAL_SELECT_FIELDS = [
  "tweet_id",
  "signal_type",
  "text",
  "tweet_url",
  "tweet_created_at",
  "detected_at",
  "expires_at",
  "verification_status",
  "confidence",
  "ai_confidence",
  "classification_reason",
  "classification_source",
  "is_reply",
  "is_quote",
  "rule_signal_type",
  "ai_signal_type",
  "ai_temporal_direction",
  "ai_notice_timing_status",
  "ai_contextual_reset_assessment",
  "ai_contextual_reset_tweet_id",
  "ai_evidence_quote",
  "ai_reason_ja",
  "ai_reset_type_ja",
  "ai_notice_to_execution",
  "ai_classification_status",
  "classification_source",
  "reply_to_handles",
  "reply_context_text",
  "source_timeline",
  "translated_text_ja",
  "translated_text_zh",
  "ai_teaser_strength",
  "ai_teaser_strength_confidence",
  "ai_teaser_strength_evidence_quote",
  "ai_teaser_strength_reason_ja",
  "ai_temporal_expression",
  "ai_temporal_kind",
  "ai_temporal_precision",
  "ai_temporal_timezone",
  "ai_temporal_confidence",
  "expected_start_at",
  "expected_end_at",
  "temporal_resolution_status",
  "temporal_resolution_version",
  "source_context_snapshot",
  "source_context_revision_hashes",
  "source_context_classified_revision_hashes",
  "source_context_generation",
  "quote_context_text",
  "quote_tweet_url",
  "quote_author_handle",
  "teaser_strength",
  "temporal_expression",
  "temporal_kind",
  "temporal_precision",
  "temporal_timezone",
  "temporal_confidence",
  "temporal_resolution_source",
  "secondary_signal",
  "codex_operational_status",
  "codex_operational_confidence",
  "codex_operational_evidence_quote",
  "codex_operational_reason_ja",
  "codex_operational_expires_at",
  ...TIBO_EDIT_IDENTITY_COLUMNS.split(","),
].join(",");

const ACTIVE_TIBO_SIGNAL_FALLBACK_SELECT_FIELDS = [
  "tweet_id",
  "signal_type",
  "text",
  "tweet_url",
  "tweet_created_at",
  "detected_at",
  "expires_at",
  "verification_status",
  "confidence",
  "classification_reason",
  "classification_source",
  "is_reply",
  "is_quote",
].join(",");

// History consumers need the semantic, temporal, and edit-identity columns
// below. UI-only translations and reply context are fetched separately for a
// small recent window so old canonical rows do not carry those large fields.
export const TIBO_HISTORY_SELECT_FIELDS = [
  "tweet_id",
  "text",
  "tweet_url",
  "tweet_created_at",
  "detected_at",
  "expires_at",
  "signal_type",
  "confidence",
  "classification_reason",
  "classification_source",
  "rule_signal_type",
  "ai_signal_type",
  "ai_confidence",
  "ai_classification_status",
  "ai_temporal_direction",
  "ai_notice_timing_status",
  "ai_evidence_quote",
  "teaser_strength",
  "secondary_signal",
  "ai_teaser_strength",
  "ai_temporal_expression",
  "ai_temporal_kind",
  "ai_temporal_precision",
  "ai_temporal_timezone",
  "ai_temporal_confidence",
  "temporal_expression",
  "temporal_kind",
  "temporal_precision",
  "temporal_timezone",
  "temporal_confidence",
  "expected_start_at",
  "expected_end_at",
  "temporal_resolution_status",
  "is_reply",
  "verification_status",
  "source_context_revision_hashes",
  "source_context_classified_revision_hashes",
  "source_context_generation",
  "formal_reply_admission_proof",
  ...TIBO_EDIT_IDENTITY_COLUMNS.split(","),
].join(",");

const TIBO_HISTORY_FALLBACK_SELECT_FIELDS = [
  "tweet_id",
  "text",
  "tweet_url",
  "tweet_created_at",
  "detected_at",
  "expires_at",
  "signal_type",
  "confidence",
  "verification_status",
  "classification_source",
  "ai_classification_status",
  "ai_reset_type_ja",
  "ai_notice_to_execution",
  "is_reply",
].join(",");

// This is a page size, not a total history cap. Canonical history is fetched
// across every page using a stable keyset cursor.
export const TIBO_HISTORY_PAGE_SIZE = 1000;
export const TIBO_RECENT_MAX_ROWS = 20;
export const TIBO_RECENT_SELECT_FIELDS = [
  ...ACTIVE_TIBO_SIGNAL_SELECT_FIELDS.split(","),
  "formal_reply_admission_proof",
].join(",");
export const TIMED_TIBO_SIGNAL_MAX_ROWS = 40;
export const TIMED_TIBO_SIGNAL_SELECT_FIELDS = [
  "tweet_id",
  "signal_type",
  "text",
  "tweet_url",
  "tweet_created_at",
  "detected_at",
  "expires_at",
  "verification_status",
  "confidence",
  "classification_reason",
  "classification_source",
  "is_reply",
  "is_quote",
  "reply_to_handles",
  "reply_context_text",
  "quote_context_text",
  "quote_tweet_url",
  "quote_author_handle",
  "teaser_strength",
  "secondary_signal",
  "ai_teaser_strength",
  "ai_teaser_strength_confidence",
  "ai_teaser_strength_evidence_quote",
  "ai_teaser_strength_reason_ja",
  "ai_temporal_expression",
  "ai_temporal_kind",
  "ai_temporal_direction",
  "ai_temporal_precision",
  "ai_temporal_timezone",
  "ai_temporal_confidence",
  "expected_start_at",
  "expected_end_at",
  "temporal_resolution_status",
  "temporal_resolution_version",
  "temporal_expression",
  "temporal_kind",
  "temporal_precision",
  "temporal_timezone",
  "temporal_confidence",
  "temporal_resolution_source",
  "rule_signal_type",
  "ai_signal_type",
  ...TIBO_EDIT_IDENTITY_COLUMNS.split(","),
].join(",");
const TIMED_TIBO_SIGNAL_FALLBACK_SELECT_FIELDS = [
  "tweet_id",
  "signal_type",
  "text",
  "tweet_url",
  "tweet_created_at",
  "verification_status",
  "confidence",
  "classification_source",
  "is_reply",
  "is_quote",
  "teaser_strength",
  "expected_start_at",
  "expected_end_at",
  "temporal_resolution_status",
  "temporal_precision",
  "temporal_confidence",
  ...TIBO_EDIT_IDENTITY_COLUMNS.split(","),
].join(",");

type TiboHistoryQueryResult = {
  data: Array<FormalTiboResetSignal> | null;
  error: unknown | null;
};

export type TiboHistoryCursor = {
  tweetCreatedAt: string;
  tweetId: string;
};

type TiboHistoryQueryRunner = (
  fields: string,
  includeReplies: boolean,
  limit?: number,
  cursor?: TiboHistoryCursor,
  includeFormalReplyProofs?: boolean,
) => Promise<TiboHistoryQueryResult>;

type TiboHistoryQueryBuilder = {
  or(filters: string): TiboHistoryQueryBuilder;
  order(column: string, options: { ascending: boolean }): TiboHistoryQueryBuilder;
  limit(count: number): Promise<TiboHistoryQueryResult>;
};

export type TiboHistoryReadResult = {
  withReplies: DataFetchResult<Array<FormalTiboResetSignal>>;
  withoutReplies: DataFetchResult<Array<FormalTiboResetSignal>>;
  recent?: DataFetchResult<Array<FormalTiboResetSignal>>;
  canonicalTiboPageCount: number;
  canonicalTiboPaginationUsed: boolean;
};

type ActiveTiboQueryBuilder = {
  not(column: string, operator: string, value: null): ActiveTiboQueryBuilder;
  gt(column: string, value: string): ActiveTiboQueryBuilder;
  or(filters: string): ActiveTiboQueryBuilder;
  in(column: string, values: string[]): ActiveTiboQueryBuilder;
  order(column: string, options: { ascending: boolean }): ActiveTiboQueryBuilder;
  limit(count: number): Promise<{ data: unknown[] | null; error: unknown | null }>;
};

type TimedTiboQueryBuilder = {
  in(column: string, values: string[]): TimedTiboQueryBuilder;
  eq(column: string, value: string): TimedTiboQueryBuilder;
  gt(column: string, value: string): TimedTiboQueryBuilder;
  lte(column: string, value: string): TimedTiboQueryBuilder;
  or(filters: string): TimedTiboQueryBuilder;
  order(column: string, options: { ascending: boolean }): TimedTiboQueryBuilder;
  limit(count: number): Promise<{ data: unknown[] | null; error: unknown | null }>;
};

export function applyTimedTiboQueryFilters(
  query: TimedTiboQueryBuilder,
  nowIso: string,
) {
  return query
    .in("signal_type", ["teaser", "official_notice"])
    .eq("temporal_resolution_status", "resolved")
    .gt("expected_end_at", nowIso)
    .lte("tweet_created_at", nowIso)
    .or("verification_status.is.null,verification_status.neq.rejected")
    .order("tweet_created_at", { ascending: false });
}

export function getTimedTiboLimitTelemetry(rowCount: number) {
  return {
    timedTiboRowCount: rowCount,
    timedTiboLimitReached: rowCount >= TIMED_TIBO_SIGNAL_MAX_ROWS,
  };
}

export function applyActiveTiboQueryFilters(
  query: ActiveTiboQueryBuilder,
  expiryBoundaryIso: string,
) {
  return query
    .not("expires_at", "is", null)
    .gt("expires_at", expiryBoundaryIso)
    .or("verification_status.is.null,verification_status.neq.rejected")
    .or("is_reply.is.null,is_reply.eq.false")
    .in("signal_type", [...ACTIVE_TIBO_SIGNAL_TYPES]);
}

function getTiboCacheBoundary(now: Date) {
  const time = now.getTime();
  if (!Number.isFinite(time)) return new Date(0).toISOString();
  return new Date(Math.floor(time / TIBO_CACHE_BUCKET_MS) * TIBO_CACHE_BUCKET_MS).toISOString();
}

// 1. Raw Supabase fetch function. The boundary is both a safe query cutoff and
// an unstable_cache argument, so active expiry filters are not frozen forever
// under a constant cache key while avoiding a per-second cache key explosion.
async function fetchRawTiboSignals(expiryBoundaryIso: string): Promise<DataFetchResult<ActiveTiboSignal[]>> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuration = getRequiredConfigurationHealth([
    supabaseUrl,
    supabaseServiceRoleKey,
  ]);

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { data: [], health: configuration };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });

    const queryTiboSignals = (fields: string) => applyActiveTiboQueryFilters(
      supabase.from("tibo_signals").select(fields) as unknown as ActiveTiboQueryBuilder,
      expiryBoundaryIso,
    )
      .order("tweet_created_at", { ascending: false })
      .limit(20);
    let result = await queryTiboSignals(ACTIVE_TIBO_SIGNAL_SELECT_FIELDS);
    if (result.error && isMissingTiboOptionalColumnError(result.error)) {
      result = await queryTiboSignals(ACTIVE_TIBO_SIGNAL_FALLBACK_SELECT_FIELDS);
    }
    const { data, error } = result;

    const health = getDatabaseReadHealth(configuration, {
      hasData: data !== null,
      hasError: Boolean(error),
    });
    if (error) {
      console.error("Active Tibo signals query failed", error);
    }
    const activeSignals = data
      ? (data as Array<ActiveTiboSignal>).map((signal) => ({
          ...signal,
          teaser_strength: getEffectiveTeaserStrength(signal),
        }))
      : [];
    return { data: activeSignals, health };
  } catch (error) {
    console.error("Failed to load active Tibo signals", error);
    return { data: [], health: { state: "degraded", detail: "request_failed" } };
  }
}

// 2. Module-scoped unstable_cache wrapper (1h fallback TTL, tag-invalidated on writes)
const getCachedTiboSignals = unstable_cache(
  fetchRawTiboSignals,
  getRadarCacheKeyParts("tibo-signals-cache-v2"),
  {
    revalidate: 60 * 60,
    tags: [RADAR_CACHE_TAGS.tiboActive],
  }
);

async function fetchRawTimedTiboSignals(
  expectedEndAfterIso: string,
): Promise<DataFetchResult<ActiveTiboSignal[]>> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuration = getRequiredConfigurationHealth([
    supabaseUrl,
    supabaseServiceRoleKey,
  ]);

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { data: [], health: configuration };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const query = (fields: string) => supabase
      .from("tibo_signals")
      .select(fields) as unknown as TimedTiboQueryBuilder;

    let result = await applyTimedTiboQueryFilters(query(TIMED_TIBO_SIGNAL_SELECT_FIELDS), expectedEndAfterIso)
      .limit(TIMED_TIBO_SIGNAL_MAX_ROWS);
    if (result.error && isMissingTiboOptionalColumnError(result.error)) {
      result = await applyTimedTiboQueryFilters(query(TIMED_TIBO_SIGNAL_FALLBACK_SELECT_FIELDS), expectedEndAfterIso)
        .limit(TIMED_TIBO_SIGNAL_MAX_ROWS);
    }

    const health = getDatabaseReadHealth(configuration, {
      hasData: result.data !== null,
      hasError: Boolean(result.error),
    });
    if (result.error) {
      console.error("Timed Tibo signals query failed", result.error);
    }
    const signals = result.data
      ? (result.data as Array<ActiveTiboSignal>).map((signal) => ({
          ...signal,
          teaser_strength: getEffectiveTeaserStrength(signal),
        }))
      : [];
    const timedTelemetry = getTimedTiboLimitTelemetry(signals.length);
    console.info(JSON.stringify({
      event: "tibo_timed_signal_fetch",
      ...timedTelemetry,
      dataHealth: health.state,
    }));
    return { data: signals, health };
  } catch (error) {
    console.error("Failed to load timed Tibo signals", error);
    return { data: [], health: { state: "degraded", detail: "request_failed" } };
  }
}

const getCachedTimedTiboSignals = unstable_cache(
  fetchRawTimedTiboSignals,
  getRadarCacheKeyParts("tibo-timed-signals-cache-v1"),
  {
    revalidate: 60 * 60,
    tags: [RADAR_CACHE_TAGS.tiboTimed],
  },
);

export function splitTiboHistorySignals(
  signals: readonly FormalTiboResetSignal[],
) {
  return {
    // Keep the database ordering for canonical history consumers. The wider
    // recent/UI projection is fetched separately and is not derived here.
    withReplies: signals,
    // Verified completion replies join canonical history only through the
    // same proof gate used by every formal-history consumer.
    withoutReplies: signals.filter((signal) =>
      signal.is_reply !== true || isFormalTiboResetSignal(signal),
    ),
  };
}

function toTiboHistoryFetchResult(
  configuration: DataSourceHealth,
  result: TiboHistoryQueryResult,
): DataFetchResult<Array<FormalTiboResetSignal>> {
  const health = getDatabaseReadHealth(configuration, {
    hasData: result.data !== null,
    hasError: Boolean(result.error),
  });
  return {
    data: result.data ?? [],
    health,
  };
}

async function executeTiboHistoryQuery(
  queryTiboHistory: TiboHistoryQueryRunner,
  fields: string,
  includeReplies: boolean,
  limit = TIBO_HISTORY_PAGE_SIZE,
  fallbackFields = TIBO_HISTORY_FALLBACK_SELECT_FIELDS,
  cursor?: TiboHistoryCursor,
): Promise<TiboHistoryQueryResult> {
  let result = await queryTiboHistory(fields, includeReplies, limit, cursor, true);
  if (result.error && isMissingTiboOptionalColumnError(result.error)) {
    result = await queryTiboHistory(fields, includeReplies, limit, cursor, false);
  }
  if (result.error && isMissingTiboOptionalColumnError(result.error)) {
    result = await queryTiboHistory(fallbackFields, includeReplies, limit, cursor, false);
  }
  return {
    ...result,
    data: result.data?.map((row) => attachTiboFormalReplyAdmissionProof(
      row as FormalTiboResetSignal & Record<string, unknown>,
    ) as FormalTiboResetSignal) ?? null,
  };
}

function getTiboHistoryCursor(row: FormalTiboResetSignal | undefined): TiboHistoryCursor | null {
  if (
    !row ||
    typeof row.tweet_created_at !== "string" ||
    !row.tweet_created_at ||
    typeof row.tweet_id !== "string" ||
    !row.tweet_id
  ) {
    return null;
  }
  return {
    tweetCreatedAt: row.tweet_created_at,
    tweetId: row.tweet_id,
  };
}

function getTiboHistoryCursorKey(cursor: TiboHistoryCursor) {
  return cursor.tweetCreatedAt + "\u0000" + cursor.tweetId;
}

export const CANONICAL_TIBO_HISTORY_SIGNAL_FILTER = [
  "signal_type.in.(official_notice,reset_executed,teaser)",
  "and(signal_type.eq.irrelevant,text.ilike.*banked*)",
  // Retain pause-only posts for the forecast overlay, not as reset events.
  "and(signal_type.eq.irrelevant,text.ilike.*no more resets for*)",
  "and(signal_type.eq.irrelevant,text.ilike.*no resets for*)",
  "and(signal_type.eq.irrelevant,text.ilike.* reset for*)",
  "and(signal_type.eq.irrelevant,text.ilike.*reset again for*)",
  "and(signal_type.eq.irrelevant,verification_status.eq.rejected)",
].join(",");

export function buildCanonicalTiboHistoryFilter(
  cursor?: TiboHistoryCursor,
  includeFormalReplyProofs = false,
) {
  const formalReplyClause = includeFormalReplyProofs
    ? ",and(is_reply.eq.true,formal_reply_admission_proof->>version.eq.tibo-formal-reply-admission-v3)"
    : "";
  if (!cursor) return `is_reply.is.null,is_reply.eq.false${formalReplyClause}`;

  const olderThan = "tweet_created_at.lt." + cursor.tweetCreatedAt;
  const sameTimestampBefore = "tweet_created_at.eq." + cursor.tweetCreatedAt +
    ",tweet_id.lt." + cursor.tweetId;
  const filters = [
    "and(is_reply.is.null," + olderThan + ")",
    "and(is_reply.eq.false," + olderThan + ")",
    "and(is_reply.is.null," + sameTimestampBefore + ")",
    "and(is_reply.eq.false," + sameTimestampBefore + ")",
  ];
  if (includeFormalReplyProofs) {
    filters.push(
      "and(is_reply.eq.true,formal_reply_admission_proof->>version.eq.tibo-formal-reply-admission-v3," + olderThan + ")",
      "and(is_reply.eq.true,formal_reply_admission_proof->>version.eq.tibo-formal-reply-admission-v3," + sameTimestampBefore + ")",
    );
  }
  return filters.join(",");
}

export async function readTiboHistorySignals(
  queryTiboHistory: TiboHistoryQueryRunner,
  configuration: DataSourceHealth,
): Promise<TiboHistoryReadResult> {
  const canonicalRows: Array<FormalTiboResetSignal> = [];
  const seenTweetIds = new Set<string>();
  let cursor: TiboHistoryCursor | undefined;
  let previousCursorKey: string | null = null;
  let pageCount = 0;
  let paginationUsed = false;
  let paginationError: unknown | null = null;

  while (true) {
    pageCount += 1;
    let pageResult: TiboHistoryQueryResult;
    try {
      pageResult = await executeTiboHistoryQuery(
        queryTiboHistory,
        TIBO_HISTORY_SELECT_FIELDS,
        false,
        TIBO_HISTORY_PAGE_SIZE,
        TIBO_HISTORY_FALLBACK_SELECT_FIELDS,
        cursor,
      );
    } catch (error) {
      pageResult = { data: null, error };
    }

    if (pageResult.error || pageResult.data === null) {
      paginationError = pageResult.error ?? new Error("canonical_history_invalid_page");
      console.error("Tibo canonical history page failed", paginationError);
      break;
    }

    for (const row of pageResult.data) {
      if (!seenTweetIds.has(row.tweet_id)) {
        seenTweetIds.add(row.tweet_id);
        canonicalRows.push(row);
      }
    }

    if (pageResult.data.length < TIBO_HISTORY_PAGE_SIZE) break;

    paginationUsed = true;
    const nextCursor = getTiboHistoryCursor(pageResult.data.at(-1));
    if (!nextCursor) {
      paginationError = new Error("canonical_history_missing_cursor");
      console.error("Tibo canonical history page had no stable cursor");
      break;
    }

    const nextCursorKey = getTiboHistoryCursorKey(nextCursor);
    if (nextCursorKey === previousCursorKey) {
      paginationError = new Error("canonical_history_cursor_stalled");
      console.error("Tibo canonical history pagination cursor stalled");
      break;
    }
    previousCursorKey = nextCursorKey;
    cursor = nextCursor;
  }

  const canonicalResult = toTiboHistoryFetchResult(configuration, {
    data: canonicalRows,
    error: paginationError,
  });

  return {
    // This compatibility slot now contains the complete canonical projection,
    // not a reply-inclusive first page. Recent reply/UI data remains separate.
    withReplies: canonicalResult,
    withoutReplies: canonicalResult,
    canonicalTiboPageCount: pageCount,
    canonicalTiboPaginationUsed: paginationUsed,
  };
}

async function fetchRawTiboHistorySignals(): Promise<TiboHistoryReadResult> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuration = getRequiredConfigurationHealth([
    supabaseUrl,
    supabaseServiceRoleKey,
  ]);

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return {
      withReplies: { data: [], health: configuration },
      withoutReplies: { data: [], health: configuration },
      recent: { data: [], health: configuration },
      canonicalTiboPageCount: 0,
      canonicalTiboPaginationUsed: false,
    };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const queryTiboHistory: TiboHistoryQueryRunner = async (
      fields,
      includeReplies,
      limit = TIBO_HISTORY_PAGE_SIZE,
      cursor,
      includeFormalReplyProofs = true,
    ) => {
      const query = supabase
        .from("tibo_signals")
        .select(fields) as unknown as TiboHistoryQueryBuilder;
      const filteredQuery = includeReplies
        ? query
        : query
            .or(buildCanonicalTiboHistoryFilter(cursor, includeFormalReplyProofs))
            .or(CANONICAL_TIBO_HISTORY_SIGNAL_FILTER);
      return await filteredQuery
        .order("tweet_created_at", { ascending: false })
        .order("tweet_id", { ascending: false })
        .limit(limit);
    };
    const history = await readTiboHistorySignals(queryTiboHistory, configuration);
    console.info(JSON.stringify({
      event: "tibo_canonical_history_fetch",
      canonicalTiboRowCount: history.withoutReplies.data.length,
      canonicalTiboPageCount: history.canonicalTiboPageCount,
      canonicalTiboPaginationUsed: history.canonicalTiboPaginationUsed,
      dataHealth: history.withoutReplies.health.state,
    }));
    const recentResult = await executeTiboHistoryQuery(
      queryTiboHistory,
      TIBO_RECENT_SELECT_FIELDS,
      true,
      TIBO_RECENT_MAX_ROWS,
      ACTIVE_TIBO_SIGNAL_FALLBACK_SELECT_FIELDS,
    );
    if (recentResult.error) {
      console.error("Recent Tibo signal query failed", recentResult.error);
    }
    return {
      ...history,
      recent: toTiboHistoryFetchResult(configuration, recentResult),
    };
  } catch (error) {
    console.error("Failed to load Tibo reset history", error);
    const health = { state: "degraded", detail: "request_failed" } as const;
    return {
      withReplies: { data: [], health },
      withoutReplies: { data: [], health },
      recent: { data: [], health },
      canonicalTiboPageCount: 0,
      canonicalTiboPaginationUsed: false,
    };
  }
}

type CandidateNoticeRow = {
  tweet_id?: unknown;
  text?: unknown;
  tweet_url?: unknown;
  tweet_created_at?: unknown;
  detected_at?: unknown;
  signal_type?: unknown;
  verification_status?: unknown;
  is_reply?: unknown;
  logical_post_id?: unknown;
  edit_history_tweet_ids?: unknown;
  edit_metadata_source?: unknown;
  ai_temporal_kind?: unknown;
  ai_temporal_precision?: unknown;
  temporal_kind?: unknown;
  temporal_precision?: unknown;
  expected_start_at?: unknown;
  expected_end_at?: unknown;
  ai_reset_type_ja?: unknown;
  scope?: unknown;
};

type CandidateNoticeQueryResult = {
  data: unknown[] | null;
  error: unknown | null;
};

function candidateNoticeRow(value: unknown): ResetDisplayNameCandidateNotice | null {
  if (!value || typeof value !== "object") return null;
  const row = value as CandidateNoticeRow;
  if (
    typeof row.tweet_id !== "string" ||
    typeof row.text !== "string" ||
    typeof row.tweet_created_at !== "string" ||
    row.signal_type !== "official_notice"
  ) {
    return null;
  }

  const trusted = row.edit_metadata_source === "x_api" &&
    typeof row.logical_post_id === "string" &&
    row.logical_post_id.trim().length > 0 &&
    Array.isArray(row.edit_history_tweet_ids) &&
    row.edit_history_tweet_ids.every((id) => typeof id === "string" && id.length > 0);
  const noticeTweetIds = trusted
    ? Array.from(new Set([row.tweet_id, ...(row.edit_history_tweet_ids as string[])]))
    : [row.tweet_id];
  const isHistoricalOnly = row.temporal_kind === "historical" || row.ai_temporal_kind === "historical";
  const isPresentationOnlyOngoingBanked = isRecurringConditionalBankedDistributionNotice(row.text);
  const isFutureBankedDistribution = hasFutureBankedDistributionIntent(row.text);
  const isBankedDistribution = isBankedDistributionNotice(row.text);

  return {
    candidateEventKind: isBankedDistribution ? "banked_distribution" : "reset_execution",
    officialNoticeTweetId: row.tweet_id,
    logicalPostId: trusted ? (row.logical_post_id as string) : null,
    noticeTweetIds,
    sourceTweetIds: [...noticeTweetIds],
    tweetCreatedAt: row.tweet_created_at,
    noticeObservedAt: typeof row.detected_at === "string" ? row.detected_at : row.tweet_created_at,
    expectedStartAt: typeof row.expected_start_at === "string" ? row.expected_start_at : null,
    expectedEndAt: typeof row.expected_end_at === "string" ? row.expected_end_at : null,
    temporalPrecision: typeof row.temporal_precision === "string"
      ? row.temporal_precision
      : typeof row.ai_temporal_precision === "string" ? row.ai_temporal_precision : null,
    scope: typeof row.scope === "string" ? row.scope : null,
    noticeType: typeof row.ai_reset_type_ja === "string" ? row.ai_reset_type_ja : null,
    sourceUrl: typeof row.tweet_url === "string" ? row.tweet_url : null,
    sourceContext: row.text,
    isExecutionBearing: isExecutionBearingResetDisplayNameNotice({
      signalType: "official_notice",
      verificationStatus: typeof row.verification_status === "string" ? row.verification_status : null,
      isReply: row.is_reply === true,
      isHistoricalOnly,
      isPresentationOnlyOngoingBanked,
      hasFutureBankedDistributionIntent: isFutureBankedDistribution,
    }),
  };
}

/**
 * Internal candidate input only. It deliberately has no RadarData/public DTO
 * path and is bypassed entirely when candidate activation is off.
 */
export async function fetchResetDisplayNameCandidateNoticeSignals(
  activation: ResetDisplayNameCandidateActivation,
): Promise<ResetDisplayNameCandidateNotice[]> {
  if (activation.mode === "off" || !activation.adoptionAt) return [];

  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!supabaseUrl || !serviceRoleKey) return [];

  try {
    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });
    const fields = [
      "tweet_id",
      "text",
      "tweet_url",
      "tweet_created_at",
      "detected_at",
      "signal_type",
      "verification_status",
      "is_reply",
      "logical_post_id",
      "edit_history_tweet_ids",
      "edit_metadata_source",
      "ai_temporal_kind",
      "ai_temporal_precision",
      "temporal_kind",
      "temporal_precision",
      "expected_start_at",
      "expected_end_at",
      "ai_reset_type_ja",
    ].join(",");
    let result = (await supabase
      .from("tibo_signals")
      .select(fields)
      .eq("signal_type", "official_notice")
      .or("verification_status.is.null,verification_status.neq.rejected")
      .or("is_reply.is.null,is_reply.eq.false")
      .gte("tweet_created_at", activation.adoptionAt)
      .order("tweet_created_at", { ascending: true })
      .limit(1000)) as CandidateNoticeQueryResult;

    if (result.error && isMissingTiboOptionalColumnError(result.error)) {
      result = (await supabase
        .from("tibo_signals")
        .select("tweet_id,text,tweet_url,tweet_created_at,detected_at,signal_type,verification_status,is_reply")
        .eq("signal_type", "official_notice")
        .or("verification_status.is.null,verification_status.neq.rejected")
        .or("is_reply.is.null,is_reply.eq.false")
        .gte("tweet_created_at", activation.adoptionAt)
        .order("tweet_created_at", { ascending: true })
        .limit(1000)) as CandidateNoticeQueryResult;
    }
    if (result.error || !Array.isArray(result.data)) return [];
    return result.data
      .map(candidateNoticeRow)
      .filter((notice): notice is ResetDisplayNameCandidateNotice => Boolean(notice));
  } catch {
    return [];
  }
}

const getCachedTiboHistorySignals = unstable_cache(
  () => fetchRawTiboHistorySignals(),
  getRadarCacheKeyParts("tibo-history-signals-cache-v4"),
  {
    revalidate: TIBO_HISTORY_CACHE_TTL_SECONDS,
    tags: [RADAR_CACHE_TAGS.tiboHistory],
  },
);

function isRegularResetEventRow(value: unknown): value is RegularResetEventRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<RegularResetEventRow>;
  return (
    typeof row.schedule_key === "string" &&
    typeof row.window_start_at === "string" &&
    typeof row.window_end_at === "string" &&
    typeof row.representative_at === "string" &&
    typeof row.scheduled_at === "string" &&
    typeof row.completed_at === "string" &&
    row.cycle_type === "定期リセット" &&
    typeof row.reset_method === "string" &&
    typeof row.scope === "string" &&
    row.record_kind === "regular_completed" &&
    (row.status === "completed" || row.status === "corrected" || row.status === "voided")
  );
}

async function fetchRawRegularResetEvents(): Promise<
  DataFetchResult<RegularResetEventRow[]>
> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuration = getRequiredConfigurationHealth([
    supabaseUrl,
    supabaseServiceRoleKey,
  ]);

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { data: [], health: configuration };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase
      .from("regular_reset_events")
      .select(
        "schedule_key,window_start_at,window_end_at,representative_at,scheduled_at,completed_at,cycle_type,reset_method,scope,record_kind,status,correction_reason,corrected_at",
      )
      .order("completed_at", { ascending: false })
      .limit(1000);

    const health = getDatabaseReadHealth(configuration, {
      hasData: data !== null,
      hasError: Boolean(error),
    });
    if (error) {
      console.error("Regular reset events query failed", { detail: "database_error" });
      return { data: [], health };
    }

    const rows = (data ?? []).filter(isRegularResetEventRow);
    return { data: rows, health };
  } catch {
    console.error("Failed to load regular reset events", { detail: "request_failed" });
    return { data: [], health: { state: "degraded", detail: "request_failed" } };
  }
}

const getCachedRegularResetEvents = unstable_cache(
  () => fetchRawRegularResetEvents(),
  getRadarCacheKeyParts("regular-reset-events-cache-v1"),
  {
    revalidate: 60 * 60,
    tags: [RADAR_CACHE_TAGS.regularResetEvents],
  },
);

async function fetchRawCodexRecoveryObservations(): Promise<
  DataFetchResult<CodexRecoveryObservation[]>
> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuration = getRequiredConfigurationHealth([
    supabaseUrl,
    supabaseServiceRoleKey,
  ]);

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { data: [], health: configuration };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const result = await readCodexRecoveryObservations(supabase);
    const rows = result.rows.filter(
      (row) => !isExcludedRecoveryObservationId(row.id),
    );
    const health = getDatabaseReadHealth(configuration, {
      hasData: rows.length > 0 || result.error === null,
      hasError: Boolean(result.error),
    });
    if (result.error) {
      console.error("Codex recovery observations query failed", { detail: "database_error" });
    }
    return { data: rows, health };
  } catch {
    console.error("Failed to load codex recovery observations", { detail: "request_failed" });
    return { data: [], health: { state: "degraded", detail: "request_failed" } };
  }
}

const getCachedCodexRecoveryObservations = unstable_cache(
  () => fetchRawCodexRecoveryObservations(),
  getRadarCacheKeyParts("codex-recovery-observations-cache-v2"),
  {
    revalidate: 60 * 60,
    tags: [RADAR_CACHE_TAGS.recoveryObservations],
  },
);

async function fetchRawResetExecutionEstimates() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuration = getRequiredConfigurationHealth([
    supabaseUrl,
    supabaseServiceRoleKey,
  ]);

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { data: [], health: configuration };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const result = await readResetExecutionEstimates(supabase);
    const rows = result.rows.filter(
      (row) =>
        !isExcludedResetEventKey(row.resetEventKey) &&
        !isExcludedRecoveryObservationId(row.recoveryObservationId),
    );
    const health = getDatabaseReadHealth(configuration, {
      hasData: rows.length > 0 || result.error === null,
      hasError: Boolean(result.error),
    });
    if (result.error) {
      console.error("Reset execution estimates query failed", { detail: "database_error" });
    }
    return { data: rows, health };
  } catch {
    console.error("Failed to load reset execution estimates", { detail: "request_failed" });
    return { data: [], health: { state: "degraded" as const, detail: "request_failed" as const } };
  }
}

const getCachedResetExecutionEstimates = unstable_cache(
  () => fetchRawResetExecutionEstimates(),
  getRadarCacheKeyParts("reset-execution-estimates-cache-v2"),
  {
    revalidate: 60 * 60,
    tags: [RADAR_CACHE_TAGS.resetExecutionEstimates],
  },
);

async function fetchRawTiboFormalAdoptions(): Promise<
  DataFetchResult<TiboFormalAdoptionRecord[]>
> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuration = getRequiredConfigurationHealth([
    supabaseUrl,
    supabaseServiceRoleKey,
  ]);

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { data: [], health: configuration };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const result = await readTiboFormalAdoptions(supabase);
    const health = getDatabaseReadHealth(configuration, {
      hasData: result.ledgers.length > 0 || result.error === null,
      hasError: Boolean(result.error),
    });
    if (result.error) {
      console.error("Tibo formal adoption ledger query failed", { detail: "database_error" });
    }
    return { data: result.ledgers, health };
  } catch {
    console.error("Failed to load Tibo formal adoption ledger", { detail: "request_failed" });
    return { data: [], health: { state: "degraded", detail: "request_failed" } };
  }
}

const getCachedTiboFormalAdoptions = unstable_cache(
  () => fetchRawTiboFormalAdoptions(),
  getRadarCacheKeyParts("tibo-formal-adoptions-cache-v1"),
  {
    revalidate: 60 * 60,
    tags: [RADAR_CACHE_TAGS.formalAdoptions],
  },
);

const getCachedResetDisplayNames = unstable_cache(
  () => fetchResetDisplayNamesResult("public"),
  getRadarCacheKeyParts("reset-display-names-cache-v2"),
  {
    revalidate: RESET_DISPLAY_NAME_CACHE_TTL_SECONDS,
    tags: [RADAR_CACHE_TAGS.displayNames],
  },
);

function toNoticeSignal(signal: FormalTiboResetSignal | ActiveTiboSignal): TiboNoticeSignal | null {
  if (signal.is_reply === true && !isVerifiedTiboFutureReplyNotice(signal)) return null;
  if (signal.signal_type !== "official_notice" && signal.signal_type !== "teaser") {
    return null;
  }

  return {
    tweet_id: signal.tweet_id,
    text: signal.text ?? "",
    tweet_url: signal.tweet_url ?? "",
    tweet_created_at: signal.tweet_created_at,
    signal_type: signal.signal_type,
    confidence: signal.confidence ?? null,
    verification_status: signal.verification_status ?? "auto_unverified",
    classification_source: signal.classification_source ?? null,
    ai_signal_type: signal.ai_signal_type ?? null,
    ai_confidence: signal.ai_confidence ?? null,
    ai_classification_status: signal.ai_classification_status ?? null,
    ai_temporal_direction: signal.ai_temporal_direction ?? null,
    ai_notice_timing_status: signal.ai_notice_timing_status ?? null,
    ai_contextual_reset_assessment: signal.ai_contextual_reset_assessment ?? null,
    ai_contextual_reset_tweet_id: signal.ai_contextual_reset_tweet_id ?? null,
    ai_evidence_quote: signal.ai_evidence_quote ?? null,
    ai_temporal_expression: signal.ai_temporal_expression ?? null,
    ai_temporal_kind: signal.ai_temporal_kind ?? null,
    ai_temporal_precision: signal.ai_temporal_precision ?? null,
    ai_temporal_timezone: signal.ai_temporal_timezone ?? null,
    temporal_expression: signal.temporal_expression ?? null,
    temporal_kind: signal.temporal_kind ?? null,
    temporal_precision: signal.temporal_precision ?? null,
    temporal_timezone: signal.temporal_timezone ?? null,
    temporal_confidence: signal.temporal_confidence ?? null,
    temporal_resolution_source: signal.temporal_resolution_source ?? null,
    expected_start_at: signal.expected_start_at ?? null,
    expected_end_at: signal.expected_end_at ?? null,
    temporal_resolution_status: signal.temporal_resolution_status ?? null,
    temporal_resolution_version: signal.temporal_resolution_version ?? null,
    is_reply: signal.is_reply ?? null,
    is_quote: signal.is_quote ?? null,
    quote_context_text: signal.quote_context_text ?? null,
    quote_tweet_url: signal.quote_tweet_url ?? null,
    quote_author_handle: signal.quote_author_handle ?? null,
    reply_to_handles: signal.reply_to_handles ?? null,
    reply_context_text: signal.reply_context_text ?? null,
    source_context_snapshot: signal.source_context_snapshot ?? null,
    source_context_revision_hashes: signal.source_context_revision_hashes ?? null,
    source_context_classified_revision_hashes: signal.source_context_classified_revision_hashes ?? null,
    source_context_generation: signal.source_context_generation ?? null,
    logical_post_id: signal.logical_post_id ?? null,
    edit_history_tweet_ids: signal.edit_history_tweet_ids ?? null,
    edit_version: signal.edit_version ?? null,
    edit_metadata_source: signal.edit_metadata_source ?? null,
  };
}

type TiboSignalBundle = {
  activeSignals: Array<ActiveTiboSignal>;
  recentSignals: Array<ActiveTiboSignal>;
  timedSignals: Array<ActiveTiboSignal>;
  canonicalSignals: Array<FormalTiboResetSignal>;
  formalResets: Array<FormalTiboResetSignal>;
  rejectedResets: Array<RejectedTiboResetSignal>;
  health: DataSourceHealth;
};

export function associateTiboNotices(
  acceptedResets: Array<FormalTiboResetSignal>,
  notices: Array<TiboNoticeSignal>,
) {
  const sortedResets = acceptedResets
    .slice()
    .sort(
      (left, right) =>
        new Date(left.tweet_created_at).getTime() - new Date(right.tweet_created_at).getTime(),
    );
  const associated: Array<FormalTiboResetSignal> = [];
  let previousResetAt: string | null = null;
  let index = 0;

  while (index < sortedResets.length) {
    const groupTime = new Date(sortedResets[index].tweet_created_at).getTime();
    const groupPreviousResetAt = previousResetAt;
    while (
      index < sortedResets.length &&
      new Date(sortedResets[index].tweet_created_at).getTime() === groupTime
    ) {
      const signal = sortedResets[index];
      const relatedNotices = findRelatedTiboNotices(signal, notices, groupPreviousResetAt);
      associated.push({
        ...signal,
        related_notice: selectRepresentativeTiboNotice(relatedNotices),
        related_notices: relatedNotices,
      });
      index += 1;
    }
    previousResetAt = sortedResets[index - 1].tweet_created_at;
  }

  return associated.reverse();
}

async function getTiboSignalBundle(
  now: Date = new Date(),
  bypassCache = false,
): Promise<TiboSignalBundle> {
  const tiboCacheBoundary = getTiboCacheBoundary(now);
  const [activeResult, historyResult, timedResult] = await Promise.all([
    bypassCache
      ? fetchRawTiboSignals(tiboCacheBoundary)
      : getCachedTiboSignals(tiboCacheBoundary),
    bypassCache
      ? fetchRawTiboHistorySignals()
      : getCachedTiboHistorySignals(),
    bypassCache
      ? fetchRawTimedTiboSignals(tiboCacheBoundary)
      : getCachedTimedTiboSignals(tiboCacheBoundary),
  ]);
  const getEffectiveSignalExpiryMs = (signal: {
    expires_at?: string | null;
    expected_end_at?: string | null;
    expected_start_at?: string | null;
    temporal_resolution_status?: string | null;
  }) => {
    const rawExpiresTime = signal.expires_at ? new Date(signal.expires_at).getTime() : Number.NaN;
    if (signal.temporal_resolution_status === "resolved") {
      const end = signal.expected_end_at
        ? Date.parse(signal.expected_end_at)
        : signal.expected_start_at
          ? Date.parse(signal.expected_start_at)
          : Number.NaN;
      if (Number.isFinite(end)) {
        return Math.max(
          Number.isFinite(rawExpiresTime) ? rawExpiresTime : Number.NEGATIVE_INFINITY,
          end + TIBO_NOTICE_GRACE_MS,
        );
      }
    }
    return rawExpiresTime;
  };

  const formatAsActiveSignal = (
    signal: FormalTiboResetSignal | ActiveTiboSignal,
    effectiveExpiresMs: number,
  ): ActiveTiboSignal => ({
    tweet_id: signal.tweet_id,
    signal_type: signal.signal_type,
    text: signal.text,
    tweet_url: signal.tweet_url,
    tweet_created_at: signal.tweet_created_at,
    detected_at: signal.detected_at ?? undefined,
    expires_at: Number.isFinite(effectiveExpiresMs)
      ? new Date(effectiveExpiresMs).toISOString()
      : signal.expires_at ?? undefined,
    confidence: signal.confidence ?? undefined,
    // Keep the raw evidence used by the strict, read-side future-reply validator.
    ai_confidence: signal.ai_confidence ?? null,
    ai_signal_type: signal.ai_signal_type ?? null,
    ai_classification_status: signal.ai_classification_status ?? null,
    ai_temporal_direction: signal.ai_temporal_direction ?? null,
    ai_notice_timing_status: signal.ai_notice_timing_status ?? null,
    ai_contextual_reset_assessment: signal.ai_contextual_reset_assessment ?? null,
    ai_contextual_reset_tweet_id: signal.ai_contextual_reset_tweet_id ?? null,
    ai_evidence_quote: signal.ai_evidence_quote ?? null,
    classification_source: signal.classification_source ?? undefined,
    verification_status: signal.verification_status,
    is_quote: signal.is_quote ?? undefined,
    quote_context_text: signal.quote_context_text ?? null,
    quote_tweet_url: signal.quote_tweet_url ?? null,
    quote_author_handle: signal.quote_author_handle ?? null,
    translated_text_ja: signal.translated_text_ja ?? null,
    translated_text_zh: signal.translated_text_zh ?? null,
    teaser_strength: getEffectiveTeaserStrength(signal),
    secondary_signal: signal.secondary_signal ?? null,
    ai_temporal_expression: signal.ai_temporal_expression ?? null,
    ai_temporal_kind: signal.ai_temporal_kind ?? null,
    ai_temporal_precision: signal.ai_temporal_precision ?? null,
    ai_temporal_timezone: signal.ai_temporal_timezone ?? null,
    ai_temporal_confidence: signal.ai_temporal_confidence ?? null,
    temporal_expression: signal.temporal_expression ?? null,
    temporal_kind: signal.temporal_kind ?? null,
    temporal_precision: signal.temporal_precision ?? null,
    temporal_timezone: signal.temporal_timezone ?? null,
    temporal_confidence: signal.temporal_confidence ?? null,
    temporal_resolution_source: signal.temporal_resolution_source ?? null,
    expected_start_at: signal.expected_start_at ?? null,
    expected_end_at: signal.expected_end_at ?? null,
    temporal_resolution_status: signal.temporal_resolution_status ?? null,
    temporal_resolution_version: signal.temporal_resolution_version ?? null,
    codex_operational_status: signal.codex_operational_status ?? null,
    codex_operational_confidence: signal.codex_operational_confidence ?? null,
    codex_operational_evidence_quote: signal.codex_operational_evidence_quote ?? null,
    codex_operational_reason_ja: signal.codex_operational_reason_ja ?? null,
    codex_operational_expires_at: signal.codex_operational_expires_at ?? null,
    is_reply: signal.is_reply ?? undefined,
    reply_to_handles: signal.reply_to_handles ?? null,
    reply_context_text: signal.reply_context_text ?? null,
    source_context_snapshot: signal.source_context_snapshot ?? null,
    source_context_revision_hashes: signal.source_context_revision_hashes ?? null,
    source_context_classified_revision_hashes: signal.source_context_classified_revision_hashes ?? null,
    source_context_generation: signal.source_context_generation ?? null,
    logical_post_id: signal.logical_post_id ?? null,
    edit_history_tweet_ids: signal.edit_history_tweet_ids ?? null,
    edit_version: signal.edit_version ?? null,
    edit_metadata_source: signal.edit_metadata_source ?? null,
  });

  const signals = historyResult.withoutReplies.data;
  const activeSignals = activeResult.data.flatMap((signal): ActiveTiboSignal[] => {
    if (signal.verification_status === "rejected") return [];
    const expiresTime = getEffectiveSignalExpiryMs(signal);
    if (!Number.isFinite(expiresTime) || expiresTime <= now.getTime()) return [];

    // Keep the active and recent copies byte-identical for shared read-side
    // projection comparisons, including DB offsets and resolved notice grace.
    return [{ ...signal, expires_at: new Date(expiresTime).toISOString() }];
  });
  const activeIds = new Set(activeSignals.map((s) => s.tweet_id));
  for (const candidate of signals) {
    if (activeIds.has(candidate.tweet_id)) continue;
    if (candidate.verification_status === "rejected") continue;
    if (candidate.signal_type !== "official_notice" && candidate.signal_type !== "teaser") continue;
    const expiresTime = getEffectiveSignalExpiryMs(candidate);
    if (!isNaN(expiresTime) && expiresTime > now.getTime()) {
      activeSignals.push(formatAsActiveSignal(candidate, expiresTime));
      activeIds.add(candidate.tweet_id);
    }
  }

  const recentSignalsSource = historyResult.recent && historyResult.recent.health.state !== "degraded"
    ? historyResult.recent.data
    : historyResult.withReplies.data;
  const recentSignals = recentSignalsSource.map((signal) =>
    formatAsActiveSignal(signal, getEffectiveSignalExpiryMs(signal))
  );
  const acceptedResets = signals
    .filter(isFormalTiboResetSignal)
    .map((signal) => {
      const effectiveExpiresMs = getEffectiveSignalExpiryMs(signal);
      return Number.isFinite(effectiveExpiresMs)
        ? { ...signal, expires_at: new Date(effectiveExpiresMs).toISOString() }
        : signal;
    });
  const notices = [
    ...expandTiboSignalVariants(signals)
      .map(toNoticeSignal)
      .filter((signal): signal is TiboNoticeSignal => Boolean(signal)),
    ...recentSignals
      .filter((signal) => signal.is_reply === true && isVerifiedTiboFutureReplyNotice(signal))
      .map(toNoticeSignal)
      .filter((signal): signal is TiboNoticeSignal => Boolean(signal)),
  ];

  const formalResets = associateTiboNotices(acceptedResets, notices);
  const rejectedResets = signals
    .filter(
      (signal) =>
        signal.signal_type === "reset_executed" &&
        signal.is_reply !== true &&
        (signal.confidence ?? 0) >= 0.95 &&
        signal.verification_status === "rejected",
    )
    .map(({ tweet_id, tweet_url, tweet_created_at }) => ({
      tweet_id,
      tweet_url,
      tweet_created_at,
    }));

  return {
    activeSignals,
    recentSignals,
    timedSignals: timedResult.data,
    canonicalSignals: signals,
    formalResets,
    rejectedResets,
    health: combineDataSourceHealth(
      activeResult.health,
      historyResult.recent?.health ?? historyResult.withReplies.health,
      historyResult.withoutReplies.health,
      timedResult.health,
    ),
  };
}

export async function fetchFormalTiboResetSignals(): Promise<Array<FormalTiboResetSignal>> {
  return (await getTiboSignalBundle()).formalResets;
}

export async function fetchRejectedTiboResetSignals(): Promise<Array<RejectedTiboResetSignal>> {
  return (await getTiboSignalBundle()).rejectedResets;
}

/**
 * Fetches recent active Tibo signals with dynamic time-filtering performed OUTSIDE the cache.
 */
export async function getActiveTiboSignals(): Promise<ActiveTiboSignal[]> {
  return (await getTiboSignalBundle()).activeSignals;
}

type FetchCurrentRadarDataOptions = {
  cache?: RequestCache;
  revalidate?: number;
  calculationNow?: Date;
  /** Bypass Next's Data Cache while preserving the Production normalizer. */
  bypassCache?: boolean;
  /** Selects the reset-name row projection for this internal read. */
  resetDisplayNameReadMode?: ResetDisplayNameReadMode;
  /** Skip reading prediction_history_training_projections when callers do not need probability training state. */
  includeTrainingState?: boolean;
};

function createEmptyNextGenerationTrainingState(
  status: "ok" | "error",
  reason: string | null,
): NextGenerationTrainingState {
  return {
    status,
    reason,
    bRows: [],
    aRows: [],
    cRows: [],
    cV2Rows: [],
    contextAwareRows: [],
    totalRows: 0,
    skipReasons: {
      pre_freeze: 0,
      missing_b_forecast: 0,
      invalid_b_forecast: 0,
      incomplete_a_components: 0,
      invalid_generated_at: 0,
    },
    backfill: false,
  };
}

type PredictionHistoryProjectionMode = "public" | "full";

type PredictionHistoryProjectionRead = {
  rows: Array<NextGenerationTrainingProjectionRow>;
  status: "ok" | "error";
  reason: string | null;
};

async function fetchRawPredictionHistoryProjection(
  mode: PredictionHistoryProjectionMode,
): Promise<PredictionHistoryProjectionRead> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return { rows: [], status: "error", reason: "credentials unavailable" };
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const selectFields = mode === "public"
      ? NEXT_GENERATION_B_TRAINING_SELECT_FIELDS
      : NEXT_GENERATION_TRAINING_SELECT_FIELDS;
    const result = await supabase
      .from(PREDICTION_HISTORY_TRAINING_PROJECTIONS_TABLE)
      .select(selectFields)
      .gte("logged_hour", getLoggedHourQueryStart())
      .lt("logged_hour", new Date().toISOString())
      .order("logged_hour", { ascending: true })
      .limit(10_000);
    if (result?.error) {
      return { rows: [], status: "error", reason: "prediction_history query failed" };
    }
    return {
      rows: (result?.data ?? []) as unknown as Array<NextGenerationTrainingProjectionRow>,
      status: "ok",
      reason: null,
    };
  } catch {
    return { rows: [], status: "error", reason: "prediction_history query failed" };
  }
}

const getCachedPredictionHistoryProjection = unstable_cache(
  async (mode: PredictionHistoryProjectionMode): Promise<PredictionHistoryProjectionRead> => {
    const startedAt = performance.now();
    const result = await fetchRawPredictionHistoryProjection(mode);
    console.info(JSON.stringify({
      event: "prediction_history_projection_fetch",
      cachePath: "prediction-history",
      mode,
      rowCount: result.rows.length,
      durationMs: performance.now() - startedAt,
      dataHealth: result.status,
    }));
    return result;
  },
  getRadarCacheKeyParts("prediction-history-projection-cache-v2"),
  {
    revalidate: PREDICTION_HISTORY_CACHE_TTL_SECONDS,
    tags: [RADAR_CACHE_TAGS.predictionHistory],
  },
);

function filterPredictionHistoryRowsBefore(
  rows: Array<NextGenerationTrainingProjectionRow>,
  calculationNow: Date,
) {
  const asOfTime = calculationNow.getTime();
  return rows.filter((row) => {
    const loggedHour = typeof row.logged_hour === "string"
      ? Date.parse(row.logged_hour)
      : Number.NaN;
    return Number.isFinite(asOfTime) && Number.isFinite(loggedHour) && loggedHour < asOfTime;
  });
}

async function readNextGenerationTrainingState(
  data: RadarData,
  calculationNow: Date,
  mode: PredictionHistoryProjectionMode = "full",
  bypassCache = false,
): Promise<NextGenerationTrainingState> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return createEmptyNextGenerationTrainingState("error", "credentials unavailable");
  }

  try {
    const randomEvents = getNextGenerationRandomTargetEvents(data, calculationNow);
    if (!bypassCache) {
      const projection = await getCachedPredictionHistoryProjection(mode);
      if (projection.status === "error") {
        return createEmptyNextGenerationTrainingState("error", projection.reason);
      }
      const parsed = parseNextGenerationTrainingProjectionRows(
        filterPredictionHistoryRowsBefore(projection.rows, calculationNow),
        {
          asOf: calculationNow,
          randomEvents,
        },
      );
      return { ...parsed, status: "ok", reason: null };
    }

    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });
    const loadTrainingState = mode === "public"
      ? loadNextGenerationBTrainingState
      : loadNextGenerationTrainingState;
    const trainingState = await loadTrainingState(supabase, {
      asOf: calculationNow,
      randomEvents,
    });
    return trainingState;
  } catch {
    return createEmptyNextGenerationTrainingState(
      "error",
      "prediction_history query failed",
    );
  }
}

function attachPublicBTrainingState(
  data: RadarData,
  trainingState: NextGenerationTrainingState,
): RadarData {
  return attachNextGenerationBPublicTrainingState(data, {
    trainingRows: trainingState.bRows,
    trainingReadStatus: trainingState.status,
    trainingRowCount: trainingState.totalRows,
  });
}

async function fetchCurrentRadarDataBase(
  options: FetchCurrentRadarDataOptions,
  calculationNow: Date,
): Promise<RadarData> {
  const checkedAt = calculationNow.toISOString();
  const resetDisplayNameReadMode = options.resetDisplayNameReadMode ?? "public";
  const resetDisplayNamesPromise = options.bypassCache
    ? fetchResetDisplayNamesResult(resetDisplayNameReadMode)
    : resetDisplayNameReadMode === "full"
      ? fetchResetDisplayNamesResult("full")
      : getCachedResetDisplayNames();
  const [openAIStatus, tiboSignals, regularResetEvents, resetDisplayNames, codexRecovery, resetExecutionEstimates, tiboFormalAdoptions] = await Promise.all([
    fetchOpenAIStatusSignals(options),
    getTiboSignalBundle(calculationNow, options.bypassCache === true),
    options.bypassCache ? fetchRawRegularResetEvents() : getCachedRegularResetEvents(),
    resetDisplayNamesPromise,
    options.bypassCache ? fetchRawCodexRecoveryObservations() : getCachedCodexRecoveryObservations(),
    options.bypassCache ? fetchRawResetExecutionEstimates() : getCachedResetExecutionEstimates(),
    options.bypassCache ? fetchRawTiboFormalAdoptions() : getCachedTiboFormalAdoptions(),
  ]);

  const codexRecoveryObservation = codexRecovery.data.find((observation) =>
    getPublicRecoveryObservation(
      observation,
      calculationNow,
      getNoticeBackedRecoveryObservationIds(
        resetExecutionEstimates.data,
        codexRecovery.data,
      ),
    ),
  ) ?? null;

  const radarData = getLocalRadarData({
    checkedAt,
    calculationNow,
    dataHealth: createRadarDataHealth(
      checkedAt,
      combineDataSourceHealth(
        tiboSignals.health,
        regularResetEvents.health,
        codexRecovery.health,
        resetExecutionEstimates.health,
        tiboFormalAdoptions.health,
        resetDisplayNames.health,
      ),
      openAIStatus.health,
    ),
    openAIStatus: openAIStatus.data,
    activeTiboSignals: tiboSignals.activeSignals,
    recentTiboSignals: tiboSignals.recentSignals,
    timedTiboSignals: tiboSignals.timedSignals,
    canonicalTiboSignals: tiboSignals.canonicalSignals,
    formalTiboResets: tiboSignals.formalResets,
    rejectedTiboResets: tiboSignals.rejectedResets,
    regularResetEvents: regularResetEvents.data,
    resetDisplayNames: resetDisplayNames.data,
    resetDisplayNamesHealth: resetDisplayNames.health,
    resetExecutionEstimates: resetExecutionEstimates.data,
    tiboFormalAdoptions: tiboFormalAdoptions.data,
    tiboFormalAdoptionsHealth: tiboFormalAdoptions.health,
    codexRecoveryObservation,
    codexRecoveryObservations: codexRecovery.data,
  });

  return radarData;
}

export async function fetchCurrentRadarData(
  options: FetchCurrentRadarDataOptions = {},
): Promise<RadarData> {
  const calculationNow = options.calculationNow ?? new Date();
  const data = await fetchCurrentRadarDataBase(options, calculationNow);
  if (options.includeTrainingState === false) {
    return data;
  }
  const trainingState = await readNextGenerationTrainingState(
    data,
    calculationNow,
    "public",
    options.bypassCache === true,
  );
  return attachPublicBTrainingState(data, trainingState);
}

/**
 * Loads the base Radar data and its next-generation training state together so
 * request-level callers can reuse one training read for every calculation.
 */
export async function fetchCurrentRadarDataWithTrainingState(
  options: FetchCurrentRadarDataOptions = {},
): Promise<{ data: RadarData; trainingState: NextGenerationTrainingState }> {
  const calculationNow = options.calculationNow ?? new Date();
  const data = await fetchCurrentRadarDataBase(options, calculationNow);
  const trainingState = await readNextGenerationTrainingState(
    data,
    calculationNow,
    "full",
    options.bypassCache === true,
  );
  return {
    data: attachPublicBTrainingState(data, trainingState),
    trainingState,
  };
}

type SharedRadarCore = {
  data: RadarData;
  generatedAt: string;
};

type SharedRadarCoreLoad = {
  core: SharedRadarCore;
  fallback: boolean;
};

// The API snapshot, page, and heatmap caches all share this core. A local
// single-flight prevents concurrent misses on one server instance from
// rebuilding the same Supabase-backed core more than once.
let radarCoreInFlight: Promise<SharedRadarCoreLoad> | null = null;
const preloadedRadarCoreStorage = new AsyncLocalStorage<SharedRadarSnapshotInput>();

export function getPublicRadarSnapshotCalculationBucket(
  calculationNow: Date | number = Date.now(),
) {
  const timestamp = typeof calculationNow === "number"
    ? calculationNow
    : calculationNow.getTime();
  return Number.isFinite(timestamp)
    ? Math.floor(timestamp / PUBLIC_RADAR_SNAPSHOT_BUCKET_MS)
    : 0;
}

export function getPublicRadarSnapshotCacheDimensions(
  calculationNow: Date | number,
  limitHistory = true,
) {
  return {
    calculationBucket: getPublicRadarSnapshotCalculationBucket(calculationNow),
    limitHistory,
  };
}

export function getRandomResetHeatmapCacheDimensions(
  calculationNow: Date | number,
) {
  return {
    calculationBucket: getPublicRadarSnapshotCalculationBucket(calculationNow),
  };
}

export function getRadarPageCacheDimensions(
  locale: Locale,
  calculationNow: Date | number,
  limitHistory = true,
  includeHeatmap = true,
) {
  const timestamp = typeof calculationNow === "number"
    ? calculationNow
    : calculationNow.getTime();
  return {
    locale,
    calculationBucket: Number.isFinite(timestamp)
      ? Math.floor(timestamp / RADAR_PAGE_CACHE_BUCKET_MS)
      : 0,
    limitHistory,
    includeHeatmap,
  };
}

function getEffectiveRadarCalculationNowForBucket(
  calculationBucket: number,
  coreGeneratedAt: string,
  bucketMs: number,
) {
  const bucketStart = calculationBucket * bucketMs;
  const generatedAt = Date.parse(coreGeneratedAt);
  const effectiveTime = Number.isFinite(generatedAt)
    ? Math.max(bucketStart, generatedAt)
    : bucketStart;
  return new Date(effectiveTime);
}

export function getEffectiveRadarCalculationNow(
  calculationBucket: number,
  coreGeneratedAt: string,
) {
  return getEffectiveRadarCalculationNowForBucket(
    calculationBucket,
    coreGeneratedAt,
    PUBLIC_RADAR_SNAPSHOT_BUCKET_MS,
  );
}

export type PublicRadarSnapshotBundle = Record<Locale, PublicRadarSnapshot>;

type SharedRadarSnapshotInput = SharedRadarCore & {
  stale: boolean;
};

// Keep failed cold loads bounded even when each fallback has a fresh timestamp.
export function getRadarProjectionGeneration(core: Pick<SharedRadarSnapshotInput, "generatedAt" | "stale">) {
  return core.stale ? "stale:" + getPublicRadarSnapshotCalculationBucket(Date.parse(core.generatedAt))
    : core.generatedAt;
}

export function buildPublicRadarSnapshotBundle(
  core: SharedRadarSnapshotInput,
  calculationBucket: number,
  limitHistory: boolean,
): PublicRadarSnapshotBundle {
  const calculationNow = getEffectiveRadarCalculationNow(calculationBucket, core.generatedAt);
  const calculationContext = createRadarCalculationContext(core.data, calculationNow);

  const heatmapTimesMs = getRandomResetHeatmapEventTimes(
    core.data, calculationNow, calculationContext.canonicalHistoryContext,
  ).map(Date.parse);

  const bundle = {
    ja: toPublicRadarSnapshot(core.data, "ja", {
      stale: core.stale,
      generatedAt: core.generatedAt,
      limitHistory,
      calculationNow,
      calculationContext,
    }),
    en: toPublicRadarSnapshot(core.data, "en", {
      stale: core.stale,
      generatedAt: core.generatedAt,
      limitHistory,
      calculationNow,
      calculationContext,
    }),
    zh: toPublicRadarSnapshot(core.data, "zh", {
      stale: core.stale,
      generatedAt: core.generatedAt,
      limitHistory,
      calculationNow,
      calculationContext,
    }),
  };
  for (const snapshot of Object.values(bundle)) snapshot.heatmapTimesMs = heatmapTimesMs;
  return bundle;
}

/**
 * One locale-independent Data Cache entry feeds the pages and the API. Next's
 * persistent Data Cache keeps the last successful value available during a
 * stale-while-revalidate cycle and across normal cold starts.
 */
const getCachedRadarCore = unstable_cache(
  async (): Promise<SharedRadarCore> => {
    const computeStartedAt = performance.now();
    let dataHealth: "ok" | "degraded" | null = null;
    let computedData: RadarData | null = null;
    try {
      const data = await fetchCurrentRadarData({ cache: "no-store" });
      computedData = data;
      dataHealth = data.data_health?.overall ?? null;
      if (dataHealth === "degraded") {
        // Do not replace a healthy Data Cache entry with a partial live result.
        // Next can continue serving the previous value while this revalidates.
        throw new Error("required_source_degraded");
      }
      return {
        data,
        generatedAt: data.checked_at ?? new Date().toISOString(),
      };
    } finally {
      console.info(JSON.stringify({
        event: "radar_core_compute",
        cachePath: "shared-core",
        calculationBucket: computedData
          ? getPublicRadarSnapshotCalculationBucket(new Date(computedData.checked_at ?? ""))
          : null,
        durationMs: performance.now() - computeStartedAt,
        dataHealth,
        tiboHistoryRowCount: computedData?.formal_tibo_resets?.length ?? 0,
        tiboRecentRowCount: computedData?.recent_tibo_signals?.length ?? 0,
        predictionHistoryRowCount: getAttachedNextGenerationBPublicTrainingState(computedData)
          ?.trainingRowCount ?? 0,
        resetDisplayNameRowCount: computedData?.reset_display_names?.length ?? 0,
      }));
    }
  },
  getRadarCacheKeyParts("radar-core-cache-v6"),
  {
    revalidate: RADAR_CORE_CACHE_TTL_SECONDS,
    tags: [RADAR_CACHE_TAGS.core, ...RADAR_CORE_DEPENDENCY_TAGS],
  },
);

/**
 * The arguments to unstable_cache are part of Next's generated cache key.
 * Include the preloaded core generation so a refresh within a bucket is visible.
 */
const getCachedPublicRadarSnapshotBundle = unstable_cache(
  async (
    calculationBucket: number,
    limitHistory: boolean,
    _generation: string,
  ): Promise<PublicRadarSnapshotBundle> => {
    const computeStartedAt = performance.now();
    try {
      const core = await fetchSharedRadarCore();
      return buildPublicRadarSnapshotBundle(core, calculationBucket, limitHistory);
    } finally {
      console.info(JSON.stringify({
        event: "public_snapshot_bundle_compute",
        calculationBucket,
        limitHistory,
        durationMs: performance.now() - computeStartedAt,
      }));
    }
  },
  getRadarCacheKeyParts("radar-public-snapshot-bundle-cache-v5"),
  {
    revalidate: PUBLIC_RADAR_SNAPSHOT_CACHE_RETENTION_SECONDS,
    tags: [RADAR_CACHE_TAGS.core],
  },
);

const getCachedRandomResetHeatmapEventTimes = unstable_cache(
  async (calculationBucket: number, _generation: string): Promise<string[]> => {
    const core = await fetchSharedRadarCore();
    const calculationNow = getEffectiveRadarCalculationNow(calculationBucket, core.generatedAt);
    const calculationContext = createRadarCalculationContext(core.data, calculationNow);
    return getRandomResetHeatmapEventTimes(
      core.data,
      calculationNow,
      calculationContext.canonicalHistoryContext,
    );
  },
  getRadarCacheKeyParts("radar-random-reset-heatmap-cache-v1"),
  {
    revalidate: PUBLIC_RADAR_SNAPSHOT_BUCKET_SECONDS,
    tags: [RADAR_CACHE_TAGS.core],
  },
);

const getCachedRadarPageData = unstable_cache(
  async (
    locale: Locale,
    calculationBucket: number,
    limitHistory: boolean,
    includeHeatmap: boolean,
    _generation: string,
  ) => {
    const totalStartedAt = performance.now();
    let fetchSharedRadarCoreMs: number | null = null;
    let createRadarCalculationContextMs: number | null = null;
    let toPublicRadarSnapshotMs: number | null = null;
    let heatmapMs: number | null = null;

    try {
      const coreStartedAt = performance.now();
      const core = await fetchSharedRadarCore();
      fetchSharedRadarCoreMs = performance.now() - coreStartedAt;
      const calculationNow = getEffectiveRadarCalculationNowForBucket(
        calculationBucket,
        core.generatedAt,
        RADAR_PAGE_CACHE_BUCKET_MS,
      );

      const contextStartedAt = performance.now();
      const calculationContext = createRadarCalculationContext(core.data, calculationNow);
      createRadarCalculationContextMs = performance.now() - contextStartedAt;

      const snapshotStartedAt = performance.now();
      const initialData = toPublicRadarSnapshot(core.data, locale, {
        stale: core.stale,
        generatedAt: core.generatedAt,
        limitHistory,
        calculationNow,
        calculationContext,
      });
      toPublicRadarSnapshotMs = performance.now() - snapshotStartedAt;

      const heatmapStartedAt = performance.now();
      const randomResetHeatmapEventTimes = includeHeatmap
        ? getRandomResetHeatmapEventTimes(
            core.data,
            calculationNow,
            calculationContext.canonicalHistoryContext,
          )
        : [];
      heatmapMs = performance.now() - heatmapStartedAt;

      return { initialData, randomResetHeatmapEventTimes };
    } finally {
      console.info(JSON.stringify({
        event: "radar_page_compute",
        locale,
        calculationBucket,
        limitHistory,
        includeHeatmap,
        fetchSharedRadarCoreMs,
        createRadarCalculationContextMs,
        toPublicRadarSnapshotMs,
        heatmapMs,
        totalMs: performance.now() - totalStartedAt,
      }));
    }
  },
  getRadarCacheKeyParts("radar-page-cache-v1"),
  {
    revalidate: RADAR_PAGE_CACHE_TTL_SECONDS,
    tags: [RADAR_CACHE_TAGS.core],
  },
);

function isOlderThanCacheTtl(generatedAt: string) {
  const generatedTime = new Date(generatedAt).getTime();
  return (
    !Number.isNaN(generatedTime) &&
    Date.now() - generatedTime > RADAR_CORE_CACHE_TTL_SECONDS * 1000
  );
}

async function getSafeRadarFallback(): Promise<SharedRadarCore> {
  const data = await fetchCurrentRadarData({ cache: "no-store" });
  return {
    data,
    generatedAt: data.checked_at ?? new Date().toISOString(),
  };
}

async function loadSharedRadarCore(): Promise<SharedRadarCoreLoad> {
  try {
    return { core: await getCachedRadarCore(), fallback: false };
  } catch {
    // A first-request failure has no Data Cache value to serve. The existing
    // local/static fallback remains renderable and is marked degraded/stale.
    console.warn("[Radar stale fallback] live radar data was unavailable", {
      reason: "live_data_unavailable",
    });
    try {
      return { core: await getSafeRadarFallback(), fallback: true };
    } catch {
      const checkedAt = new Date().toISOString();
      const fallback = getLocalRadarData({
        checkedAt,
        dataHealth: {
          overall: "degraded",
          checkedAt,
          sources: {
            supabaseSignals: { state: "degraded", detail: "request_failed" },
            openAIStatus: { state: "degraded", detail: "request_failed" },
          },
        },
      });
      return {
        core: { data: fallback, generatedAt: checkedAt },
        fallback: true,
      };
    }
  }
}

export async function fetchSharedRadarCore() {
  const preloaded = preloadedRadarCoreStorage.getStore();
  if (preloaded) return preloaded;
  if (!radarCoreInFlight) radarCoreInFlight = loadSharedRadarCore();
  const inFlight = radarCoreInFlight;
  try {
    const loaded = await inFlight;
    const stale = loaded.fallback || isOlderThanCacheTtl(loaded.core.generatedAt);
    if (stale && !loaded.fallback) {
      console.warn("[Radar stale fallback] serving an older cached snapshot", {
        reason: "cached_data_stale",
      });
    }
    return {
      ...loaded.core,
      stale,
    };
  } finally {
    if (radarCoreInFlight === inFlight) radarCoreInFlight = null;
  }
}

export async function fetchPublicRadarSnapshot(
  locale: Locale,
  options: { limitHistory?: boolean; calculationNow?: Date | number } = {},
): Promise<PublicRadarSnapshot> {
  const dimensions = getPublicRadarSnapshotCacheDimensions(
    options.calculationNow ?? new Date(),
    options.limitHistory ?? true,
  );
  const core = await fetchSharedRadarCore();
  const bundle = await preloadedRadarCoreStorage.run(core, () =>
    getCachedPublicRadarSnapshotBundle(
      dimensions.calculationBucket,
      dimensions.limitHistory,
      getRadarProjectionGeneration(core),
    ),
  );
  return bundle[locale];
}

export async function fetchRandomResetHeatmapEventTimes(
  calculationNow: Date | number = new Date(),
) {
  const { calculationBucket } = getRandomResetHeatmapCacheDimensions(calculationNow);
  const core = await fetchSharedRadarCore();
  return preloadedRadarCoreStorage.run(core, () =>
    getCachedRandomResetHeatmapEventTimes(calculationBucket, getRadarProjectionGeneration(core)),
  );
}

export async function fetchRadarPageData(
  locale: Locale,
  options: { limitHistory?: boolean; includeHeatmap?: boolean } = {},
) {
  const calculationNow = new Date();
  const dimensions = getRadarPageCacheDimensions(
    locale,
    calculationNow,
    options.limitHistory ?? true,
    options.includeHeatmap ?? true,
  );
  const core = await fetchSharedRadarCore();
  return preloadedRadarCoreStorage.run(core, () =>
    getCachedRadarPageData(
      dimensions.locale,
      dimensions.calculationBucket,
      dimensions.limitHistory,
      dimensions.includeHeatmap,
      getRadarProjectionGeneration(core),
    ),
  );
}
