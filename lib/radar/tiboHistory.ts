import type { ActiveTiboSignal, RadarData, WindowEventLike } from "./types";
import type { TeaserStrength } from "./teaserStrength";
import type { TiboSecondarySignal } from "./tiboSecondarySignal";
import {
  doesSecondaryFutureSignalFollowBoundary,
  expandTiboSignalVariants,
} from "./tiboSecondarySignal";
import type {
  TemporalKind,
  TemporalPrecision,
  TemporalResolutionSource,
  TemporalResolutionStatus,
} from "./tiboTemporal";
import {
  MAX_USAGE_COMPARISON_GAP_MS,
  RESET_AT_MEANINGFUL_FORWARD_SEC,
} from "../codexUsageRecoveryConstants";
import type { CodexRecoveryObservation } from "../codexUsageRecovery";
import {
  MONITOR_OBSERVED_RESET_EXECUTION_ESTIMATOR_VERSION,
  TEASER_CORROBORATED_RESET_EXECUTION_ESTIMATOR_VERSION,
  isPublicRandomResetExecutionEstimate,
  type ResetExecutionEstimate,
} from "./resetExecution";
import type { RegularResetEventRow } from "./regularResetSchedule";
import { isBroadResetScope } from "./resetEligibility";
import {
  isExcludedResetEventKey,
  isExcludedRecoveryObservationId,
} from "@/data/resetHistory";
import {
  getEffectiveTemporalPrecision,
  hasDeadlineSemantics,
  isTemporalNoticeConsumedAtReset,
  getTemporalExecutionWindowRelation,
  TIBO_NOTICE_EARLY_CONSUMPTION_GRACE_MS,
  TIBO_NOTICE_GRACE_MS,
  type ResetExecutionWindow,
} from "./tiboTemporal";
import {
  inferResetCycleType,
  hasExplicitResetReasonEvidence,
  normalizeResetReasonType,
} from "./resetReason";
import { normalizeResetScope } from "./resetScope";
import { isTiboHandle } from "./tiboHandle";
import { isTiboUnscheduledOfficialNoticeEligible } from "./tiboNoticeEligibility";
import { isVerifiedTiboFutureReplyNotice } from "./tiboFutureReplyNotice";
import {
  getTiboClassificationSafetyDecision,
  isCurrentUsageResetAnnouncement,
} from "./classification";
import type { ResetReasonType } from "./types";
import {
  getTrustedTiboEditIdentity,
  type TiboEditIdentityFields,
} from "./tiboEditIdentity";
import {
  buildTiboReadSideProjection,
  type TiboReadSideProjection,
  type TiboReadSideSignal,
} from "./tiboLogicalProjection";
import {
  resolveTiboResetEventIdentity,
  type TiboFormalAdoptionLedgerLike,
} from "./tiboResetEventIdentity";
import {
  toEffectiveTiboLogicalPostRow,
  type TiboLogicalPost,
  type TiboLogicalPostRow,
} from "./tiboLogicalPost";
import {
  isBankedDistributionCompletionSignal,
  isBankedDistributionNotice,
  isBankedDistributionEstimatorVersion,
  isConditionalBankedDistributionNotice,
  isApiOrManualClassified,
  isBroadBankedDistributionNotice,
  isManualBroadBankedScopeCorrection,
} from "./bankedReset";
import { resolveUniqueBankedTeaserLinks } from "./bankedTeaserLink";
import {
  getOfficialNoticeConsumption,
  isTiboForecastSignalTerminatedAt,
} from "./officialNoticePolicy";
import {
  TIBO_FORMAL_REPLY_ADMISSION_PROOF,
  getCurrentTiboFormalReplyAdmissionProof,
  isTiboFormalReplyAdmissionProofCurrent,
  type TiboFormalReplyAdmissionProof,
} from "./tiboFormalReplyAdmission";

export type TiboSignalType =
  | "official_notice"
  | "reset_executed"
  | "teaser"
  | "irrelevant";

export type TiboVerificationStatus = "auto_unverified" | "confirmed" | "rejected";

export type TiboClassificationSource =
  | "rule"
  | "shadow"
  | "gemini"
  | "rule_fallback"
  | "manual"
  | string;

export type TiboNoticeSignal = TiboEditIdentityFields & {
  tweet_id: string;
  text: string;
  tweet_url: string;
  tweet_created_at: string;
  signal_type: "official_notice" | "teaser";
  confidence: number | null;
  verification_status: TiboVerificationStatus;
  classification_source?: TiboClassificationSource | null;
  ai_signal_type?: string | null;
  ai_confidence?: number | null;
  ai_classification_status?: string | null;
  ai_temporal_direction?: string | null;
  ai_notice_timing_status?: string | null;
  ai_contextual_reset_assessment?: string | null;
  ai_contextual_reset_tweet_id?: string | null;
  ai_evidence_quote?: string | null;
  ai_notice_to_execution?: string | null;
  ai_temporal_confidence?: number | null;
  ai_temporal_expression?: string | null;
  ai_temporal_kind?: TemporalKind | null;
  ai_temporal_precision?: TemporalPrecision | null;
  ai_temporal_timezone?: string | null;
  temporal_expression?: string | null;
  teaser_strength?: TeaserStrength | null;
  expires_at?: string | null;
  expected_start_at?: string | null;
  expected_end_at?: string | null;
  temporal_resolution_status?: TemporalResolutionStatus | null;
  temporal_resolution_version?: string | null;
  temporal_kind?: TemporalKind | null;
  temporal_precision?: TemporalPrecision | null;
  temporal_timezone?: string | null;
  temporal_confidence?: number | null;
  temporal_resolution_source?: TemporalResolutionSource | null;
  is_reply?: boolean | null;
  is_quote?: boolean | null;
  quote_context_text?: string | null;
  quote_tweet_url?: string | null;
  quote_author_handle?: string | null;
  reply_to_handles?: string[] | null;
  reply_context_text?: string | null;
  source_context_snapshot?: unknown;
  source_context_revision_hashes?: string[] | null;
  source_context_classified_revision_hashes?: string[] | null;
  source_context_generation?: number | null;
  is_secondary_future_signal?: boolean | null;
  primary_event_at?: string | null;
};

export type BankedDistributionCompletionSignal = TiboEditIdentityFields & {
  tweet_id: string;
  text: string;
  tweet_url: string;
  tweet_created_at: string;
  signal_type: "irrelevant";
  confidence: number | null;
  verification_status: TiboVerificationStatus;
  is_reply?: boolean | null;
};

export type BankedDistributionSignal =
  | TiboNoticeSignal
  | BankedDistributionCompletionSignal;

export const NOTICE_BACKED_RECOVERY_PRESENTATION = "notice_backed_recovery" as const;
export const NOTICE_BACKED_RECOVERY_TITLE_KEY = "noticeBackedRecoveryTitle";
export const NOTICE_BACKED_RECOVERY_BODY_KEY = "noticeBackedRecoveryBody";

export const NOTICE_BACKED_RECOVERY_FALLBACK_SUMMARY = "Codexの週間利用枠がリセットされたことを確認しました。";
export const NOTICE_BACKED_RECOVERY_SUMMARIES: Readonly<Record<string, string>> = {
  "tibo-reset-2087706104814023111":
    "Codexのアクティブユーザー数1500万人突破を記念し、ChatGPT WorkとCodex全体の利用上限が強制リセットされました。",
  "tibo-reset-2091412393368945027":
    "週末の過剰消費トラブルに伴い、Codex全体の利用枠がお詫びとしてリセットされました。",
  "tibo-reset-2092058556707344708":
    "Plusプランにおける5時間ごとの利用制限復活に伴い、Codex全体の利用枠がお詫びとしてリセットされました。",
};
export const NOTICE_BACKED_RECOVERY_TITLES: Readonly<Record<string, string>> = {
  "tibo-reset-2091412393368945027": "過剰消費のお詫びリセット",
  "tibo-reset-2092058556707344708": "5時間制限復活に伴うリセット",
  "tibo-reset-2103637477760311522": "Tibo氏による詫びリセット",
};
export const NOTICE_BACKED_RECOVERY_REASON_TYPES: Readonly<Record<string, ResetReasonType>> = {
  "tibo-reset-2087706104814023111": "ご祝儀リセット",
  "tibo-reset-2091412393368945027": "詫びリセット",
  "tibo-reset-2092058556707344708": "詫びリセット",
  "tibo-reset-2103637477760311522": "詫びリセット",
};

export function getNoticeBackedRecoveryHistorySummary(resetEventKey: string) {
  return NOTICE_BACKED_RECOVERY_SUMMARIES[resetEventKey] ?? NOTICE_BACKED_RECOVERY_FALLBACK_SUMMARY;
}

function getNoticeBackedRecoveryReasonType(resetEventKey: string): ResetReasonType | undefined {
  return NOTICE_BACKED_RECOVERY_REASON_TYPES[resetEventKey];
}

function getNoticeBackedRecoveryTitle(resetEventKey: string) {
  return NOTICE_BACKED_RECOVERY_TITLES[resetEventKey] ?? "ランダムリセット";
}

export type FormalTiboResetSignal = TiboEditIdentityFields & {
  tweet_id: string;
  text: string;
  tweet_url: string;
  tweet_created_at: string;
  detected_at?: string | null;
  signal_type: TiboSignalType;
  confidence: number | null;
  verification_status: TiboVerificationStatus;
  classification_reason?: string | null;
  classification_source?: TiboClassificationSource | null;
  rule_signal_type?: TiboSignalType | null;
  ai_signal_type?: string | null;
  ai_confidence?: number | null;
  ai_classification_status?: string | null;
  ai_temporal_direction?: string | null;
  ai_notice_timing_status?: string | null;
  ai_evidence_quote?: string | null;
  ai_reset_type_ja?: string | null;
  ai_notice_to_execution?: string | null;
  ai_teaser_strength?: TeaserStrength | null;
  secondary_signal?: TiboSecondarySignal | null;
  teaser_strength?: TeaserStrength | null;
  ai_teaser_strength_confidence?: number | null;
  ai_teaser_strength_evidence_quote?: string | null;
  ai_teaser_strength_reason_ja?: string | null;
  ai_temporal_expression?: string | null;
  ai_temporal_kind?: TemporalKind | null;
  ai_temporal_precision?: TemporalPrecision | null;
  ai_temporal_timezone?: string | null;
  ai_temporal_confidence?: number | null;
  temporal_expression?: string | null;
  temporal_kind?: TemporalKind | null;
  temporal_precision?: TemporalPrecision | null;
  temporal_timezone?: string | null;
  temporal_confidence?: number | null;
  temporal_resolution_source?: TemporalResolutionSource | null;
  expected_start_at?: string | null;
  expected_end_at?: string | null;
  temporal_resolution_status?: TemporalResolutionStatus | null;
  temporal_resolution_version?: string | null;
  translated_text_ja?: string | null;
  translated_text_zh?: string | null;
  expires_at?: string | null;
  is_reply?: boolean | null;
  is_quote?: boolean | null;
  quote_context_text?: string | null;
  quote_tweet_url?: string | null;
  quote_author_handle?: string | null;
  reply_to_handles?: string[] | null;
  reply_context_text?: string | null;
  source_context_revision_hashes?: string[] | null;
  source_context_classified_revision_hashes?: string[] | null;
  source_context_generation?: number | null;
  source_context_snapshot?: unknown;
  ai_contextual_reset_assessment?: string | null;
  ai_contextual_reset_tweet_id?: string | null;
  [TIBO_FORMAL_REPLY_ADMISSION_PROOF]?: TiboFormalReplyAdmissionProof | null;
  source_timeline?: "profile" | "with_replies" | null;
  codex_operational_status?: "none" | "investigating" | "active" | "recovered" | null;
  codex_operational_confidence?: number | null;
  codex_operational_evidence_quote?: string | null;
  codex_operational_reason_ja?: string | null;
  codex_operational_expires_at?: string | null;
  related_notice?: TiboNoticeSignal | null;
  related_notices?: TiboNoticeSignal[];
};

export type RejectedTiboResetSignal = Pick<
  FormalTiboResetSignal,
  "tweet_id" | "tweet_url" | "tweet_created_at"
>;

export type TiboHistoryIdentityContext = {
  rawTiboSignals?: ReadonlyArray<TiboReadSideSignal>;
  activeTiboSignals?: ReadonlyArray<ActiveTiboSignal>;
  recentTiboSignals?: ReadonlyArray<ActiveTiboSignal>;
  formalTiboResets?: ReadonlyArray<FormalTiboResetSignal>;
  recoveryObservations?: ReadonlyArray<CodexRecoveryObservationInput>;
  adoptionLedgers?: ReadonlyArray<TiboFormalAdoptionLedgerLike>;
  adoptionLedgerReadError?: boolean;
  dynamicEvents?: ReadonlyArray<WindowEventLike>;
};

/** Per-request diagnostics used by focused performance tests and benchmarks. */
export type CanonicalHistoryBuildMetrics = {
  canonicalHistoryBuilds: number;
  identityProjectionBuilds: number;
  noticeBackedHistoryInputBuilds: number;
};

export type CanonicalResetHistoryContext = Readonly<{
  defaultStaticHistory: ReadonlyArray<WindowEventLike>;
  displayStaticHistory: ReadonlyArray<WindowEventLike>;
  dynamicStaticHistory: ReadonlyArray<WindowEventLike>;
  defaultHistory: ReadonlyArray<WindowEventLike>;
  displayHistory: ReadonlyArray<WindowEventLike>;
  dynamicHistory: ReadonlyArray<WindowEventLike>;
  canonicalParts: Readonly<{
    defaultParts: CanonicalResetHistoryParts;
    displayParts: CanonicalResetHistoryParts;
    dynamicParts: CanonicalResetHistoryParts;
  }>;
  rejectedTiboResets: ReadonlyArray<RejectedTiboResetSignal>;
  regularResetRows: ReadonlyArray<RegularResetEventRow>;
  readSideProjection: TiboReadSideProjection;
}>;

export type CanonicalResetHistoryContextOptions = {
  defaultStaticHistory: ReadonlyArray<WindowEventLike>;
  displayStaticHistory?: ReadonlyArray<WindowEventLike>;
  dynamicStaticHistory?: ReadonlyArray<WindowEventLike>;
  metrics?: CanonicalHistoryBuildMetrics;
};

export function getCanonicalResetHistoryForStaticHistory(
  context: CanonicalResetHistoryContext,
  staticHistory: ReadonlyArray<WindowEventLike>,
): ReadonlyArray<WindowEventLike> | undefined {
  if (staticHistory.length === 0) return context.dynamicHistory;
  if (staticHistory === context.displayStaticHistory) return context.displayHistory;
  if (staticHistory === context.defaultStaticHistory) return context.defaultHistory;
  return undefined;
}

export function rematerializeCanonicalResetHistoryContext(
  context: CanonicalResetHistoryContext,
  regularResetRows: ReadonlyArray<RegularResetEventRow>,
): CanonicalResetHistoryContext {
  return {
    ...context,
    regularResetRows,
    defaultHistory: mergeCanonicalResetHistoryParts(
      context.canonicalParts.defaultParts,
      context.defaultStaticHistory,
      context.rejectedTiboResets,
    ),
    displayHistory: mergeCanonicalResetHistoryParts(
      context.canonicalParts.displayParts,
      context.displayStaticHistory,
      context.rejectedTiboResets,
    ),
    dynamicHistory: mergeCanonicalResetHistoryParts(
      context.canonicalParts.dynamicParts,
      context.dynamicStaticHistory,
      context.rejectedTiboResets,
    ),
  };
}

const FORMAL_RESET_CONFIDENCE = 0.95;
const OFFICIAL_NOTICE_CONFIDENCE = 0.95;
const TEASER_CONFIDENCE = 0.8;
export const NOTICE_LOOKBACK_MS = 72 * 60 * 60 * 1000;
const BANKED_DISTRIBUTION_NOTICE_LOOKBACK_MS = 48 * 60 * 60 * 1000;
const DUPLICATE_RESET_WINDOW_MS = 5 * 60 * 1000;
const RULE_BACKED_CLASSIFICATION_SOURCES = new Set<TiboClassificationSource>([
  "rule",
  "shadow",
  "rule_fallback",
]);

function getTimestamp(value: string | null | undefined) {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
}

function getCompletedAt(item: WindowEventLike) {
  return item.closed_at ?? item.completed_at ?? item.opened_at ?? item.date ?? null;
}

function getTweetId(url: string | null | undefined) {
  return url?.match(/\/status\/(\d+)/i)?.[1] ?? null;
}

const BROAD_AUDIENCE_PATTERN_SOURCE = String.raw`(?:all\s+(?:paid\s+)?(?:users|accounts|plans)|all\s+paid\s+(?:chatgpt\s+work\s+and\s+codex|codex\s+and\s+chatgpt\s+work)\s+users|all\s+chatgpt\s+work\s+and\s+codex\s+users|全有料(?:プラン|ユーザー)|全ユーザー|全プラン)`;
const BROAD_AUDIENCE_PATTERN = new RegExp(BROAD_AUDIENCE_PATTERN_SOURCE, "i");

function isAllPaidScope(text: string) {
  return BROAD_AUDIENCE_PATTERN.test(text);
}

function isExplicitNarrowScope(text: string) {
  return /\b(?:some|certain|selected|affected|limited|specific|subset|individual)\s+(?:paid\s+)?(?:users|accounts|customers|plans)\b|一部(?:の)?(?:ユーザー|アカウント)|対象ユーザー|対象アカウント/i.test(text);
}

const RESET_APPLICABILITY_PATTERN =
  /\b(?:reset|resets|resetting|credit|credits|credited|grant|granted|distribution|distribute|issued|receive|received|quota|allowance)\b|リセット|配布|付与|支給|適用|利用上限/i;

const RESET_TO_BROAD_AUDIENCE_PATTERN = new RegExp(
  `\\b(?:reset|resets|resetting)\\b[^.!?;:\\n]{0,100}\\b(?:to|for|across|among|applies\\s+to|available\\s+to)\\s+${BROAD_AUDIENCE_PATTERN_SOURCE}`,
  "i",
);
const DIRECT_BROAD_RESET_PATTERN = new RegExp(
  `\\b(?:reset|resets|resetting)\\s+(?:usage\\s+)?(?:limits?\\s+)?(?:for\\s+)?${BROAD_AUDIENCE_PATTERN_SOURCE}`,
  "i",
);
const BROAD_AUDIENCE_TO_RESET_PATTERN = new RegExp(
  `${BROAD_AUDIENCE_PATTERN_SOURCE}[^.!?;:\\n]{0,80}\\b(?:will|shall|can|should|must|have|has|had|received|receive|get|gets?)\\b[^.!?;:\\n]{0,50}\\b(?:reset|resets|resetting)\\b`,
  "i",
);

function hasExplicitBroadResetApplicability(text: string) {
  if (!isAllPaidScope(text)) return false;

  return (
    DIRECT_BROAD_RESET_PATTERN.test(text) ||
    RESET_TO_BROAD_AUDIENCE_PATTERN.test(text) ||
    BROAD_AUDIENCE_TO_RESET_PATTERN.test(text)
  );
}

function getScopeClauses(text: string) {
  return text
    .split(/[.!?;:\n]+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function getScopeEvidenceClauses(text: string) {
  const clauses = getScopeClauses(text);
  return clauses.flatMap((clause, index) => {
    const previous = clauses[index - 1];
    const next = clauses[index + 1];
    return [
      clause,
      ...(previous ? [`${previous} ${clause}`] : []),
      ...(next ? [`${clause} ${next}`] : []),
    ];
  });
}

function getApplicableScopeClauses(texts: ReadonlyArray<string>) {
  return texts
    .flatMap(getScopeEvidenceClauses)
    .filter((clause) => RESET_APPLICABILITY_PATTERN.test(clause));
}

function getScope(texts: ReadonlyArray<string>) {
  const applicableClauses = getApplicableScopeClauses(texts);
  const hasBroadApplicability = applicableClauses.some((clause) => hasExplicitBroadResetApplicability(clause));
  const hasNarrowApplicability = applicableClauses.some((clause) => isExplicitNarrowScope(clause));

  if (hasBroadApplicability && hasNarrowApplicability) return undefined;
  if (hasNarrowApplicability) return normalizeResetScope("一部ユーザー");
  if (hasBroadApplicability) return normalizeResetScope("全有料プラン");
  return undefined;
}

function getReasonType(
  signal: FormalTiboResetSignal,
  relatedNotices: ReadonlyArray<TiboNoticeSignal>,
) {
  const completionReason = hasExplicitResetReasonEvidence({ text: signal.text })
    ? normalizeResetReasonType({ text: signal.text })
    : undefined;
  if (completionReason) return completionReason;

  const relatedReasons = relatedNotices
    .filter((notice) => hasExplicitResetReasonEvidence({ text: notice.text }))
    .map((notice) => normalizeResetReasonType({ text: notice.text }))
    .filter((reason): reason is NonNullable<typeof reason> => Boolean(reason));

  return relatedReasons.find((reason) => reason === "詫びリセット") ??
    relatedReasons.find((reason) => reason === "ご祝儀リセット") ??
    undefined;
}

function formatNoticeToExecution(minutes: number) {
  if (minutes <= 0) return "0分";
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours === 0) return `${remainingMinutes}分`;
  if (remainingMinutes === 0) return `${hours}時間`;
  return `${hours}時間${remainingMinutes}分`;
}

function getNoticeScheduleWidthMs(notice: TiboNoticeSignal) {
  const start = getTimestamp(notice.expected_start_at);
  const end = getTimestamp(notice.expected_end_at);
  if (start === null || end === null || end < start) return null;
  return end - start;
}

function getNoticeSpecificityRank(notice: TiboNoticeSignal) {
  const text = notice.text ?? "";
  const clockMentions = text.match(/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|am|pm)\b/gi) ?? [];
  const hasRangeLanguage = /\b(?:between|from)\b[\s\S]{0,80}\b(?:and|to)\b/i.test(text);
  const widthMs = getNoticeScheduleWidthMs(notice);
  const widthHours = widthMs === null ? null : widthMs / (60 * 60 * 1000);
  let temporalRank = 0;

  // A narrow explicit range is more useful than a broad deadline window. The
  // text check keeps a resolver-provided "range" from hiding a concrete clock
  // expression such as "by 8pm".
  if (clockMentions.length >= 2 && hasRangeLanguage) {
    temporalRank = 480 - Math.min(widthHours ?? 24, 24);
  } else if (clockMentions.length > 0 || (notice.temporal_precision ?? notice.ai_temporal_precision) === "exact_time") {
    temporalRank = 450;
  } else if ((notice.temporal_precision ?? notice.ai_temporal_precision) === "range") {
    temporalRank = 400 - Math.min(widthHours ?? 24, 24);
  } else if ((notice.temporal_precision ?? notice.ai_temporal_precision) === "daypart") {
    temporalRank = 300;
  } else if ((notice.temporal_precision ?? notice.ai_temporal_precision) === "day") {
    temporalRank = 200;
  } else if (widthMs !== null) {
    temporalRank = 150;
  }

  return [
    notice.signal_type === "official_notice" ? 1 : 0,
    getOfficialNoticeConsumption(notice.tweet_id) === "one_shot" ? 1 : 0,
    temporalRank,
    isAllPaidScope(text) ? 1 : 0,
    getTimestamp(notice.tweet_created_at) ?? 0,
  ] as const;
}

export function compareTiboNoticeSpecificity(
  left: TiboNoticeSignal,
  right: TiboNoticeSignal,
) {
  const leftRank = getNoticeSpecificityRank(left);
  const rightRank = getNoticeSpecificityRank(right);
  for (let index = 0; index < leftRank.length; index += 1) {
    if (leftRank[index] !== rightRank[index]) {
      return rightRank[index] - leftRank[index];
    }
  }
  return right.tweet_id.localeCompare(left.tweet_id);
}

export function selectRepresentativeTiboNotice(
  notices: ReadonlyArray<TiboNoticeSignal>,
) {
  return notices
    .filter(isHistoryNoticeSignalEligible)
    .slice()
    .sort(compareTiboNoticeSpecificity)[0] ?? null;
}

function isHistoryNoticeSignalEligible(notice: TiboNoticeSignal) {
  return notice.is_reply !== true || isVerifiedTiboFutureReplyNotice(notice);
}

function sortTiboNoticesChronologically(notices: ReadonlyArray<TiboNoticeSignal>) {
  return notices
    .slice()
    .sort((left, right) => {
      const timeDifference =
        (getTimestamp(left.tweet_created_at) ?? 0) - (getTimestamp(right.tweet_created_at) ?? 0);
      return timeDifference || left.tweet_id.localeCompare(right.tweet_id);
    });
}

function sortTweetIdsChronologically(
  tweetIds: ReadonlyArray<string>,
  notices: ReadonlyArray<Pick<TiboNoticeSignal, "tweet_id" | "tweet_created_at"> | BankedDistributionCompletionSignal>,
) {
  const timestampByTweetId = new Map(
    notices.map((notice) => [notice.tweet_id, getTimestamp(notice.tweet_created_at) ?? Number.MAX_SAFE_INTEGER]),
  );
  return Array.from(new Set(tweetIds)).sort((left, right) => {
    const timeDifference =
      (timestampByTweetId.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (timestampByTweetId.get(right) ?? Number.MAX_SAFE_INTEGER);
    return timeDifference || left.localeCompare(right);
  });
}

function areTiboNoticeSchedulesCompatible(
  left: TiboNoticeSignal,
  right: TiboNoticeSignal,
) {
  if (
    left.temporal_resolution_status !== "resolved" ||
    right.temporal_resolution_status !== "resolved"
  ) {
    return false;
  }
  const leftStart = getTimestamp(left.expected_start_at);
  const leftEnd = getTimestamp(left.expected_end_at);
  const rightStart = getTimestamp(right.expected_start_at);
  const rightEnd = getTimestamp(right.expected_end_at);
  if (
    leftStart === null ||
    leftEnd === null ||
    rightStart === null ||
    rightEnd === null
  ) {
    return false;
  }

  return leftEnd >= leftStart && rightEnd >= rightStart &&
    leftStart <= rightEnd && rightStart <= leftEnd;
}

function areTiboNoticesLinkedByVerifiedFutureReply(
  left: TiboNoticeSignal,
  right: TiboNoticeSignal,
) {
  const leftParentId = isVerifiedTiboFutureReplyNotice(left)
    ? left.ai_contextual_reset_tweet_id?.trim()
    : "";
  const rightParentId = isVerifiedTiboFutureReplyNotice(right)
    ? right.ai_contextual_reset_tweet_id?.trim()
    : "";

  return Boolean(
    (leftParentId && leftParentId === right.tweet_id) ||
      (rightParentId && rightParentId === left.tweet_id) ||
      (leftParentId && leftParentId === rightParentId),
  );
}

function areTiboNoticesInSameEvent(
  left: TiboNoticeSignal,
  right: TiboNoticeSignal,
) {
  return left.tweet_id === right.tweet_id ||
    areTiboNoticesLinkedByVerifiedFutureReply(left, right) ||
    areTiboNoticeSchedulesCompatible(left, right);
}

function getNoticeCluster(
  candidates: ReadonlyArray<TiboNoticeSignal>,
  representative: TiboNoticeSignal | null,
) {
  if (!representative) return [];
  return sortTiboNoticesChronologically(
    candidates.filter((candidate) =>
      isHistoryNoticeSignalEligible(candidate) &&
      areTiboNoticesInSameEvent(candidate, representative),
    ),
  );
}

export type TiboNoticeClusterOptions = {
  previousResetAt?: string | null;
  previousResetWindow?: ResetExecutionWindow | null;
  consumedOneShotTweetIds?: ReadonlySet<string>;
};

function getTiboNoticeTemporalResolution(notice: TiboNoticeSignal) {
  if (notice.temporal_resolution_status !== "resolved") return null;
  const temporalExpression = notice.temporal_expression ?? notice.ai_temporal_expression ?? null;
  const expectedStartAt = notice.expected_start_at ?? null;
  const expectedEndAt = notice.expected_end_at ?? null;
  return {
    status: "resolved" as const,
    temporalPrecision: getEffectiveTemporalPrecision({
      status: "resolved",
      temporalPrecision: notice.temporal_precision ?? notice.ai_temporal_precision,
      expectedStartAt,
      expectedEndAt,
    }) ?? "unknown",
    expectedStartAt,
    expectedEndAt,
    temporalExpression,
    sourceStartAt: notice.tweet_created_at,
    isDeadline: hasDeadlineSemantics({ temporalExpression, expectedStartAt, expectedEndAt }, notice.text),
  };
}

function isOneShotNoticeConsumedBeforeNextRecovery(
  notice: TiboNoticeSignal,
  previousResetAt: string | null | undefined,
  previousResetWindow: ResetExecutionWindow | null | undefined,
) {
  if (!previousResetAt) return false;
  const resetTime = getTimestamp(previousResetAt);
  if (resetTime === null) return false;
  const resolution = getTiboNoticeTemporalResolution(notice);
  const executionWindow = previousResetWindow ?? {
    executionWindowStartAt: previousResetAt,
    executionWindowEndAt: previousResetAt,
  };
  const temporalRelation = getTemporalExecutionWindowRelation(resolution, executionWindow, {
    graceMs: TIBO_NOTICE_GRACE_MS,
    earlyGraceMs: TIBO_NOTICE_EARLY_CONSUMPTION_GRACE_MS,
  });
  if (temporalRelation === "before") return false;
  if (temporalRelation === "after" || temporalRelation === "unknown") return true;
  return isTemporalNoticeConsumedAtReset(resolution, previousResetAt);
}

export function findRelatedTiboNoticeCluster(
  noticeSignals: ReadonlyArray<TiboNoticeSignal>,
  representativeTweetId: string,
  completedAt: string,
  options: TiboNoticeClusterOptions = {},
) {
  const completedTime = getTimestamp(completedAt);
  const previousResetTime = getTimestamp(options.previousResetAt);
  const representative = noticeSignals.find((notice) => notice.tweet_id === representativeTweetId) ?? null;
  if (
    !representative ||
    !isHistoryNoticeSignalEligible(representative) ||
    completedTime === null ||
    isBankedDistributionNotice(representative.text)
  ) return [];

  const candidates = noticeSignals.filter((notice) => {
    const time = getTimestamp(notice.tweet_created_at);
    const isOneShot = getOfficialNoticeConsumption(notice.tweet_id) === "one_shot";
    const wasConsumedByPreviousReset = isOneShot && previousResetTime !== null &&
      time !== null && time <= previousResetTime &&
      !doesSecondaryFutureSignalFollowBoundary(notice, previousResetTime) &&
      isOneShotNoticeConsumedBeforeNextRecovery(
        notice,
        options.previousResetAt,
        options.previousResetWindow,
      );
    return Boolean(
      time !== null &&
        time < completedTime &&
        completedTime - time <= NOTICE_LOOKBACK_MS &&
        !(isOneShot && options.consumedOneShotTweetIds?.has(notice.tweet_id)) &&
        !wasConsumedByPreviousReset &&
        notice.signal_type === "official_notice" &&
        notice.verification_status !== "rejected" &&
        !isBankedDistributionNotice(notice.text) &&
        ((notice.confidence ?? 0) >= OFFICIAL_NOTICE_CONFIDENCE ||
          isTiboUnscheduledOfficialNoticeEligible(notice)),
    );
  });
  if (!candidates.some((notice) => notice.tweet_id === representative.tweet_id)) return [];
  return getNoticeCluster(candidates, representative);
}

export function findRelatedBankedDistributionNotices(
  noticeSignals: ReadonlyArray<BankedDistributionSignal>,
  representativeTweetId: string,
  observedAt: string,
) {
  const officialCandidates = noticeSignals.filter((notice): notice is TiboNoticeSignal =>
    notice.signal_type === "official_notice" &&
    isHistoryNoticeSignalEligible(notice) &&
    notice.verification_status !== "rejected" &&
    (notice.confidence ?? 0) >= OFFICIAL_NOTICE_CONFIDENCE &&
    (isApiOrManualClassified(notice.classification_source) || isBroadBankedDistributionNotice(notice.text)),
  );
  const observedTime = getTimestamp(observedAt);
  if (observedTime === null) return [];

  const representative = officialCandidates.find((notice) => notice.tweet_id === representativeTweetId) ?? null;
  const officialCluster = getNoticeCluster(
    officialCandidates.filter((notice) => {
      const time = getTimestamp(notice.tweet_created_at);
      return time !== null && observedTime !== null && time <= observedTime;
    }),
    representative,
  );
  if (officialCluster.length === 0) return [];

  const firstAnnouncementTime = getTimestamp(officialCluster[0].tweet_created_at);
  const completionSignals = noticeSignals.filter((signal): signal is BankedDistributionCompletionSignal => {
    if (
      signal.signal_type !== "irrelevant" ||
      signal.verification_status === "rejected" ||
      signal.is_reply === true ||
      !isBankedDistributionCompletionSignal(signal.text) ||
      firstAnnouncementTime === null
    ) {
      return false;
    }
    const completionTime = getTimestamp(signal.tweet_created_at);
    return completionTime !== null &&
      completionTime >= firstAnnouncementTime &&
      completionTime <= observedTime &&
      completionTime - firstAnnouncementTime <= BANKED_DISTRIBUTION_NOTICE_LOOKBACK_MS;
  });

  return [...officialCluster, ...completionSignals].sort((left, right) => {
    const timeDifference =
      (getTimestamp(left.tweet_created_at) ?? 0) - (getTimestamp(right.tweet_created_at) ?? 0);
    return timeDifference || left.tweet_id.localeCompare(right.tweet_id);
  });
}

export function isFormalTiboResetSignal(signal: FormalTiboResetSignal) {
  const hasCurrentReplyProof = signal.is_reply === true &&
    isTiboFormalReplyAdmissionProofCurrent(signal);
  if (signal.is_reply === true && !hasCurrentReplyProof) return false;
  if (signal.is_reply === true && signal.is_quote === true) return false;
  if (
    signal.is_quote === true &&
    !(isTiboHandle(signal.quote_author_handle) || isTiboHandle(signal.quote_tweet_url))
  ) {
    return false;
  }
  if (signal.signal_type !== "reset_executed") return false;
  if (!hasCurrentReplyProof &&
    getTiboClassificationSafetyDecision(signal.text, signal.signal_type).signalType !== "reset_executed") {
    return false;
  }
  if ((signal.confidence ?? 0) < FORMAL_RESET_CONFIDENCE) return false;
  if (signal.verification_status === "rejected") return false;
  if (!getTimestamp(signal.tweet_created_at)) return false;

  return (
    signal.verification_status === "confirmed" ||
    signal.classification_source === "gemini" ||
    RULE_BACKED_CLASSIFICATION_SOURCES.has(signal.classification_source ?? "")
  );
}

export function findRelatedTiboNotices(
  resetSignal: FormalTiboResetSignal,
  noticeSignals: Array<TiboNoticeSignal>,
  previousResetAt?: string | null,
) {
  const resetTime = getTimestamp(resetSignal.tweet_created_at);
  if (resetTime === null) return [];

  const previousResetTime = getTimestamp(previousResetAt);
  const candidates = noticeSignals.filter((signal) => {
    const signalTime = getTimestamp(signal.tweet_created_at);
    const noticeConsumption = getOfficialNoticeConsumption(signal.tweet_id);
    const confidenceEligible = signal.signal_type === "official_notice"
      ? (signal.confidence ?? 0) >= OFFICIAL_NOTICE_CONFIDENCE ||
        isTiboUnscheduledOfficialNoticeEligible(signal)
      : (signal.confidence ?? 0) >= TEASER_CONFIDENCE;
    const hasResolvedSchedule = signal.signal_type === "official_notice" &&
      signal.temporal_resolution_status === "resolved" &&
      getTimestamp(signal.expected_start_at) !== null;
    const matchesResolvedSchedule = hasResolvedSchedule
      ? isTemporalNoticeConsumedAtReset(
          {
            status: "resolved",
            temporalPrecision: getEffectiveTemporalPrecision({
              status: signal.temporal_resolution_status,
              temporalPrecision: signal.temporal_precision ?? signal.ai_temporal_precision,
              expectedStartAt: signal.expected_start_at,
              expectedEndAt: signal.expected_end_at,
            }) ?? "unknown",
            expectedStartAt: signal.expected_start_at ?? null,
            expectedEndAt: signal.expected_end_at ?? null,
            temporalExpression: signal.temporal_expression ?? signal.ai_temporal_expression ?? null,
            sourceStartAt: signal.tweet_created_at,
            isDeadline: hasDeadlineSemantics({
              temporalExpression: signal.temporal_expression ?? signal.ai_temporal_expression,
              expectedStartAt: signal.expected_start_at,
              expectedEndAt: signal.expected_end_at,
            }, signal.text),
          },
          resetSignal.tweet_created_at,
        )
      : false;
    const expiresAtTime = getTimestamp(signal.expires_at);
    const hasExpiry = typeof signal.expires_at === "string" && signal.expires_at.trim().length > 0;
    const expiredAtReset = noticeConsumption === "one_shot" &&
      !hasResolvedSchedule &&
      hasExpiry &&
      (expiresAtTime === null || resetTime >= expiresAtTime);
    const terminatedAtReset = isTiboForecastSignalTerminatedAt(
      signal.tweet_id,
      new Date(resetTime),
    );
    const matchesLookback = signalTime !== null &&
      signalTime >= resetTime - NOTICE_LOOKBACK_MS;

    return Boolean(
      signalTime !== null &&
        signalTime < resetTime &&
        (matchesResolvedSchedule || (!hasResolvedSchedule && matchesLookback)) &&
        !expiredAtReset &&
        !terminatedAtReset &&
        (previousResetTime === null || previousResetTime === undefined || signalTime > previousResetTime) &&
        signal.verification_status !== "rejected" &&
        isHistoryNoticeSignalEligible(signal) &&
        !isBankedDistributionNotice(signal.text) &&
        confidenceEligible,
    );
  });

  return getNoticeCluster(candidates, selectRepresentativeTiboNotice(candidates));
}

export function findRelatedTiboNotice(
  resetSignal: FormalTiboResetSignal,
  noticeSignals: Array<TiboNoticeSignal>,
  previousResetAt?: string | null,
) {
  return selectRepresentativeTiboNotice(
    findRelatedTiboNotices(resetSignal, noticeSignals, previousResetAt),
  );
}

export function convertTiboResetSignalToHistoryEvent(
  signal: FormalTiboResetSignal,
  relatedNotice: TiboNoticeSignal | null = signal.related_notice ?? null,
  completedAtOverride?: string,
  relatedNotices: ReadonlyArray<TiboNoticeSignal> = signal.related_notices ?? [],
): WindowEventLike {
  const replyAdmissionProof = getCurrentTiboFormalReplyAdmissionProof(signal);
  const completedAt = new Date(completedAtOverride ?? signal.tweet_created_at).toISOString();
  const notices = sortTiboNoticesChronologically([
    ...relatedNotices,
    ...(signal.related_notices ?? []),
    ...(relatedNotice ? [relatedNotice] : []),
  ].filter((notice, index, all) =>
    !isBankedDistributionNotice(notice.text) &&
    isHistoryNoticeSignalEligible(notice) &&
    all.findIndex((candidate) => candidate.tweet_id === notice.tweet_id) === index,
  ));
  const representative = relatedNotice &&
      isHistoryNoticeSignalEligible(relatedNotice) &&
      !isBankedDistributionNotice(relatedNotice.text)
    ? relatedNotice
    : selectRepresentativeTiboNotice(notices);
  const firstAnnouncement = notices[0] ?? null;
  const noticeAt = firstAnnouncement
    ? new Date(firstAnnouncement.tweet_created_at).toISOString()
    : completedAt;
  const noticeMinutes = firstAnnouncement
    ? Math.max(0, Math.round((getTimestamp(completedAt)! - getTimestamp(firstAnnouncement.tweet_created_at)!) / 60000))
    : 0;
  const reasonType = getReasonType(signal, notices);
  const cycleType = inferResetCycleType({ text: signal.text });
  const scope = getScope([
    signal.text,
    ...notices.map((notice) => notice.text),
  ]);
  const summary = "Tibo氏がCodexの利用上限リセット完了を発表しました。";
  const title = "ランダムリセット";

  return {
    id: `tibo-reset-${replyAdmissionProof?.contextualResetTweetId ?? signal.tweet_id}`,
    recordKind: "confirmed_global",
    title,
    kind: "reset_completed",
    status: "closed",
    opened_at: noticeAt,
    closed_at: completedAt,
    completed_at: completedAt,
    window_minutes: noticeMinutes,
    scope,
    summary,
    source_url: representative?.tweet_url ?? signal.tweet_url,
    details: {
      cycleType,
      reasonType,
      resetMethod: "強制リセット",
      scope,
      noticeToExecution: formatNoticeToExecution(noticeMinutes),
      noticeType: representative
        ? representative.signal_type === "official_notice"
          ? "公式予告あり"
          : "匂わせ投稿あり"
        : "なし",
      note: summary,
    },
    ...(representative ? { officialNoticeTweetId: representative.tweet_id } : {}),
    sourceTweetIds: sortTiboNoticesChronologically(notices)
      .map((notice) => notice.tweet_id)
      .concat(signal.tweet_id)
      .concat(replyAdmissionProof?.pathTweetIds ?? [])
      .filter((tweetId, index, all) => all.indexOf(tweetId) === index),
  };
}

function getRepresentativeRank(signal: FormalTiboResetSignal) {
  const explicitBroadScope = isAllPaidScope(signal.text) ? 1 : 0;
  const bothClassifiersAgree =
    signal.rule_signal_type === "reset_executed" &&
    signal.ai_signal_type === "reset_executed"
    ? 1
    : 0;

  return [
    signal.verification_status === "confirmed" ? 1 : 0,
    explicitBroadScope,
    signal.confidence ?? 0,
    bothClassifiersAgree,
  ];
}

function compareRepresentativeSignals(
  left: FormalTiboResetSignal,
  right: FormalTiboResetSignal,
) {
  const leftRank = getRepresentativeRank(left);
  const rightRank = getRepresentativeRank(right);
  for (let index = 0; index < leftRank.length; index += 1) {
    if (leftRank[index] !== rightRank[index]) {
      return rightRank[index] - leftRank[index];
    }
  }

  const leftTime = getTimestamp(left.tweet_created_at) ?? 0;
  const rightTime = getTimestamp(right.tweet_created_at) ?? 0;
  if (leftTime !== rightTime) return rightTime - leftTime;
  return right.tweet_id.localeCompare(left.tweet_id);
}

export function areFormalTiboResetSignalsSameCluster(
  left: FormalTiboResetSignal,
  right: FormalTiboResetSignal,
) {
  if (!isFormalTiboResetSignal(left) || !isFormalTiboResetSignal(right)) return false;
  const leftProof = getCurrentTiboFormalReplyAdmissionProof(left);
  const rightProof = getCurrentTiboFormalReplyAdmissionProof(right);
  if (leftProof && rightProof &&
    leftProof.contextualResetTweetId === rightProof.contextualResetTweetId) return true;
  if (leftProof?.contextualResetTweetId === right.tweet_id ||
    rightProof?.contextualResetTweetId === left.tweet_id) return true;
  const leftEvent = convertTiboResetSignalToHistoryEvent(left);
  const rightEvent = convertTiboResetSignalToHistoryEvent(right);
  return isBroadResetScope(leftEvent) && isBroadResetScope(rightEvent) && isSameReset(leftEvent, rightEvent);
}

function clusterFormalTiboResetSignals(signals: ReadonlyArray<FormalTiboResetSignal>) {
  const sorted = signals
    .slice()
    .sort((left, right) => {
      const timeDifference =
        (getTimestamp(left.tweet_created_at) ?? 0) - (getTimestamp(right.tweet_created_at) ?? 0);
      return timeDifference || left.tweet_id.localeCompare(right.tweet_id);
    });
  const clusters: Array<Array<FormalTiboResetSignal>> = [];

  for (const signal of sorted) {
    const current = clusters.at(-1);
    const anchor = current?.[0];
    if (anchor && areFormalTiboResetSignalsSameCluster(anchor, signal)) {
      current!.push(signal);
    } else {
      clusters.push([signal]);
    }
  }

  return clusters.map((cluster) => {
    const earliest = cluster[0];
    const representative = cluster.slice().sort(compareRepresentativeSignals)[0];
    const relatedNotices = sortTiboNoticesChronologically(
      cluster.flatMap((signal) => [
        ...(signal.related_notices ?? []),
        ...(signal.related_notice ? [signal.related_notice] : []),
      ]).filter((notice, index, all) =>
        all.findIndex((candidate) => candidate.tweet_id === notice.tweet_id) === index,
      ),
    );
    const relatedNotice = selectRepresentativeTiboNotice(relatedNotices);
    const event = convertTiboResetSignalToHistoryEvent(
      representative,
      relatedNotice,
      earliest.tweet_created_at,
      relatedNotices,
    );
    const resetIds = cluster
      .slice()
      .sort((left, right) => {
        const timeDifference =
          (getTimestamp(left.tweet_created_at) ?? 0) - (getTimestamp(right.tweet_created_at) ?? 0);
        return timeDifference || left.tweet_id.localeCompare(right.tweet_id);
      })
      .map((signal) => signal.tweet_id);

    return {
      ...event,
      sourceTweetIds: sortTiboNoticesChronologically(relatedNotices)
        .map((notice) => notice.tweet_id)
        .concat(resetIds)
        .filter((tweetId, index, all) => all.indexOf(tweetId) === index),
    };
  });
}

function uniqueTweetIds(values: readonly (string | null | undefined)[]) {
  return Array.from(new Set(values.filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  )));
}

function getHistoryEventKey(item: WindowEventLike) {
  return item.id?.trim() || item.guid?.trim() || null;
}

function getHistorySourceUrl(item: WindowEventLike) {
  return item.source_url?.trim() || item.source?.trim() || item.link?.trim() ||
    item.sources?.find((source) => source.url)?.url?.trim() || null;
}

function getHistorySourceTweetIds(item: WindowEventLike) {
  return uniqueTweetIds([
    ...(item.sourceTweetIds ?? []),
    item.officialNoticeTweetId,
    getTweetId(getHistorySourceUrl(item)),
  ]);
}

function getHistoryIdentityTweetIds(item: WindowEventLike) {
  const officialNoticeTweetId = item.officialNoticeTweetId?.trim();
  const sourceUrlTweetId = getTweetId(getHistorySourceUrl(item));
  return uniqueTweetIds([
    ...(item.sourceTweetIds ?? []).filter((tweetId) => tweetId !== officialNoticeTweetId),
    sourceUrlTweetId && sourceUrlTweetId !== officialNoticeTweetId ? sourceUrlTweetId : null,
  ]);
}

function getCanonicalHistorySourceTweetIds(
  logicalPost: TiboLogicalPost<TiboLogicalPostRow>,
  relatedNotices: ReadonlyArray<TiboNoticeSignal>,
) {
  return uniqueTweetIds([
    ...logicalPost.sourceTweetIds,
    ...relatedNotices.map((notice) => notice.tweet_id),
  ]);
}

function getFormalResetTime(
  logicalPost: TiboLogicalPost<TiboLogicalPostRow>,
  formalTweetIds: ReadonlySet<string>,
) {
  const times = logicalPost.rawVersions
    .filter((row) => formalTweetIds.has(row.tweet_id))
    .map((row) => getTimestamp(row.tweet_created_at))
    .filter((time): time is number => time !== null);
  return times.length > 0 ? Math.min(...times) : null;
}

function getPreviousFormalResetAt(
  currentPost: TiboLogicalPost<TiboLogicalPostRow>,
  authoritativePosts: ReadonlyArray<TiboLogicalPost<TiboLogicalPostRow>>,
  formalTweetIds: ReadonlySet<string>,
  persistedHistory: ReadonlyArray<WindowEventLike>,
) {
  const currentTime = getFormalResetTime(currentPost, formalTweetIds);
  if (currentTime === null) return null;

  const previousPostTimes = authoritativePosts
    .filter((post) => post.logicalPostId !== currentPost.logicalPostId)
    .map((post) => getFormalResetTime(post, formalTweetIds))
    .filter((time): time is number => time !== null && time < currentTime);
  const previousHistoryTimes = persistedHistory
    .filter((event) => event.recordKind === "confirmed_global")
    .map((event) => getTimestamp(getCompletedAt(event)))
    .filter((time): time is number => time !== null && time < currentTime);
  const previousTime = Math.max(...previousPostTimes, ...previousHistoryTimes);
  return Number.isFinite(previousTime) ? new Date(previousTime).toISOString() : null;
}

function getLogicalPostRelatedNotices(
  logicalPost: TiboLogicalPost<TiboLogicalPostRow>,
) {
  return logicalPost.rawVersions.flatMap((row) => {
    const source = row as TiboLogicalPostRow & {
      related_notice?: TiboNoticeSignal | null;
      related_notices?: TiboNoticeSignal[];
    };
    return [
      ...(source.related_notices ?? []),
      ...(source.related_notice ? [source.related_notice] : []),
    ];
  });
}

function toHistoryEventReference(item: WindowEventLike) {
  const eventKey = getHistoryEventKey(item);
  return eventKey
    ? {
        eventKey,
        sourceTweetIds: item.sourceTweetIds ?? [],
        sourceUrl: getHistorySourceUrl(item),
        eventKind: item.recordKind === "banked_distribution"
          ? "banked_distribution" as const
          : item.recordKind === "confirmed_global"
            ? "forced_reset" as const
            : "unknown" as const,
      }
    : null;
}

function toEstimateReference(estimate: ResetExecutionEstimate) {
  return {
    resetEventKey: estimate.resetEventKey,
    recoveryObservationId: estimate.recoveryObservationId ?? null,
    tiboSourceTweetIds: estimate.tiboSourceTweetIds,
    executionTimeSource: estimate.executionTimeSource,
    estimatorVersion: estimate.estimatorVersion,
  };
}

function getRecoveryObservationIdForLogicalPost(
  logicalPost: TiboLogicalPost<TiboLogicalPostRow>,
  recoveryObservations: ReadonlyArray<CodexRecoveryObservationInput>,
) {
  const aliases = new Set(logicalPost.sourceTweetIds);
  const matchingObservationIds = uniqueTweetIds(
    recoveryObservations
      .filter((observation) =>
        observation.id &&
        observation.matchedTiboTweetId &&
        aliases.has(observation.matchedTiboTweetId),
      )
      .map((observation) => observation.id),
  );
  return matchingObservationIds.length === 1 ? matchingObservationIds[0] : null;
}

function getFormalSignalIdentityAliases(signal: FormalTiboResetSignal) {
  const trustedEditIdentity = getTrustedTiboEditIdentity(signal, signal.tweet_id);
  const replyProof = getCurrentTiboFormalReplyAdmissionProof(signal);
  return new Set(uniqueTweetIds([
    signal.tweet_id,
    ...(trustedEditIdentity
      ? [trustedEditIdentity.logical_post_id, ...trustedEditIdentity.edit_history_tweet_ids]
      : []),
    ...(replyProof ? [replyProof.contextualResetTweetId, ...replyProof.pathTweetIds] : []),
  ]));
}

function isAuthoritativeMonitorRecoveryObservation(
  observation: CodexRecoveryObservationInput | undefined,
) {
  const observedAt = getTimestamp(observation?.observedAt);
  const previousObservedAt = getTimestamp(observation?.previousObservedAt);
  const previousUsedPercent = observation?.previousUsedPercent;
  const currentUsedPercent = observation?.currentUsedPercent;
  const previousResetsAt = observation?.previousResetsAt;
  const currentResetsAt = observation?.currentResetsAt;
  const id = observation?.id?.trim();
  return Boolean(
    id &&
      !isExcludedRecoveryObservationId(id) &&
      observation?.confidence === "strong" &&
      observation.cycleHint === "unexpected" &&
      (observation.status === "observed" || observation.status === "confirmed") &&
      observedAt !== null &&
      previousObservedAt !== null &&
      previousObservedAt < observedAt &&
      observedAt - previousObservedAt <= MAX_USAGE_COMPARISON_GAP_MS &&
      typeof previousUsedPercent === "number" &&
      Number.isFinite(previousUsedPercent) &&
      previousUsedPercent >= 0 &&
      previousUsedPercent <= 100 &&
      typeof currentUsedPercent === "number" &&
      Number.isFinite(currentUsedPercent) &&
      currentUsedPercent >= 0 &&
      currentUsedPercent <= 100 &&
      previousUsedPercent - currentUsedPercent >= 1 &&
      typeof previousResetsAt === "number" &&
      Number.isFinite(previousResetsAt) &&
      typeof currentResetsAt === "number" &&
      Number.isFinite(currentResetsAt) &&
      currentResetsAt - previousResetsAt >= RESET_AT_MEANINGFUL_FORWARD_SEC,
  );
}

function isEstimateBackedByMonitorObservation(
  estimate: ResetExecutionEstimate,
  observation: CodexRecoveryObservationInput | undefined,
) {
  if (
    !isPublicRandomResetExecutionEstimate(estimate) ||
    !estimate.recoveryObservationId ||
    estimate.recoveryObservationId !== observation?.id ||
    !isAuthoritativeMonitorRecoveryObservation(observation)
  ) return false;

  const displayAt = getTimestamp(estimate.displayExecutionAt);
  const windowStartAt = getTimestamp(estimate.executionWindowStartAt);
  const windowEndAt = getTimestamp(estimate.executionWindowEndAt);
  const observedAt = getTimestamp(observation.observedAt);
  const previousObservedAt = getTimestamp(observation.previousObservedAt);
  return Boolean(
    displayAt !== null &&
      windowStartAt !== null &&
      windowEndAt !== null &&
      observedAt !== null &&
      previousObservedAt !== null &&
      displayAt === observedAt &&
      windowStartAt === previousObservedAt &&
      windowEndAt === observedAt,
  );
}

function hasMonitorRecoveryEvidenceForFormalSignal(
  signal: FormalTiboResetSignal,
  recoveryObservations: ReadonlyArray<CodexRecoveryObservationInput>,
  estimates: ReadonlyArray<ResetExecutionEstimate>,
) {
  const aliases = getFormalSignalIdentityAliases(signal);
  const hasMatchedMonitorObservation = recoveryObservations.some((observation) =>
    Boolean(
      observation.matchedTiboTweetId &&
        aliases.has(observation.matchedTiboTweetId.trim()) &&
        isAuthoritativeMonitorRecoveryObservation(observation),
    ),
  );
  if (hasMatchedMonitorObservation) return true;

  return estimates.some((estimate) => {
    const observation = recoveryObservations.find((candidate) =>
      candidate.id === estimate.recoveryObservationId,
    );
    if (!isEstimateBackedByMonitorObservation(estimate, observation)) return false;

    const estimateAliases = uniqueTweetIds([
      estimate.tiboPrimaryTweetId,
      ...estimate.tiboSourceTweetIds,
      observation?.matchedTiboTweetId,
    ]);
    return estimateAliases.some((tweetId) => aliases.has(tweetId));
  });
}

function getHistoryIdentityProjectionInput(
  formalSignals: ReadonlyArray<FormalTiboResetSignal>,
  context: TiboHistoryIdentityContext,
) {
  const hasSeparatedInputs = context.activeTiboSignals !== undefined ||
    context.recentTiboSignals !== undefined ||
    context.formalTiboResets !== undefined;
  if (hasSeparatedInputs) {
    return {
      active_tibo_signals: context.activeTiboSignals ?? [],
      recent_tibo_signals: context.recentTiboSignals ?? [],
      formal_tibo_resets: [
        ...(context.formalTiboResets ?? []),
        ...formalSignals,
      ],
    };
  }

  return [
    ...(context.rawTiboSignals ?? []),
    ...formalSignals,
  ];
}

function getCanonicalHistorySourceUrl(
  eventKey: string,
  logicalPost: TiboLogicalPost<TiboLogicalPostRow>,
  staticHistory: ReadonlyArray<WindowEventLike>,
  estimates: ReadonlyArray<ResetExecutionEstimate>,
  adoptionLedgers: ReadonlyArray<TiboFormalAdoptionLedgerLike>,
  dynamicEvents: ReadonlyArray<WindowEventLike>,
) {
  const staticSource = staticHistory.find((item) => getHistoryEventKey(item) === eventKey);
  const staticUrl = staticSource ? getHistorySourceUrl(staticSource) : null;
  if (staticUrl) return staticUrl;

  const logicalPostUrl = logicalPost.effectiveContent?.tweet_url;
  if (logicalPostUrl) return logicalPostUrl;

  const estimate = estimates.find((candidate) => candidate.resetEventKey === eventKey);
  if (estimate) {
    const estimateTweetId = estimate.tiboPrimaryTweetId?.trim() ||
      estimate.tiboSourceTweetIds[0]?.trim();
    if (estimateTweetId) return `https://x.com/thsottiaux/status/${estimateTweetId}`;
  }

  const ledger = adoptionLedgers.find((candidate) => candidate.resetEventKey === eventKey);
  if (ledger?.representativeTweetId) {
    return `https://x.com/thsottiaux/status/${ledger.representativeTweetId}`;
  }

  const dynamicSource = dynamicEvents.find((item) => getHistoryEventKey(item) === eventKey);
  const dynamicUrl = dynamicSource ? getHistorySourceUrl(dynamicSource) : null;
  if (dynamicUrl) return dynamicUrl;

  return null;
}

function addCanonicalSourceIds(
  sourceIdsByEventKey: Map<string, string[]>,
  eventKey: string,
  values: readonly string[],
) {
  const existing = sourceIdsByEventKey.get(eventKey) ?? [];
  sourceIdsByEventKey.set(eventKey, uniqueTweetIds([...existing, ...values]));
}

function hasExistingHistoryEvidence(
  eventKey: string,
  staticHistory: ReadonlyArray<WindowEventLike>,
  estimates: ReadonlyArray<ResetExecutionEstimate>,
  adoptionLedgers: ReadonlyArray<TiboFormalAdoptionLedgerLike>,
  dynamicEvents: ReadonlyArray<WindowEventLike>,
) {
  return staticHistory.some((item) => getHistoryEventKey(item) === eventKey) ||
    estimates.some((estimate) => estimate.resetEventKey === eventKey) ||
    adoptionLedgers.some((ledger) => ledger.resetEventKey === eventKey) ||
    dynamicEvents.some((item) => getHistoryEventKey(item) === eventKey);
}

function getCanonicalFormalHistoryEvent(
  logicalPost: TiboLogicalPost<TiboLogicalPostRow>,
  formalRows: ReadonlyArray<FormalTiboResetSignal>,
  eventKey: string,
  sourceTweetIds: ReadonlyArray<string>,
  staticHistory: ReadonlyArray<WindowEventLike>,
  estimates: ReadonlyArray<ResetExecutionEstimate>,
  adoptionLedgers: ReadonlyArray<TiboFormalAdoptionLedgerLike>,
  dynamicEvents: ReadonlyArray<WindowEventLike>,
  relatedNotices: ReadonlyArray<TiboNoticeSignal>,
  allowEffectiveContent: boolean,
) {
  const effectiveRow = allowEffectiveContent
    ? toEffectiveTiboLogicalPostRow(logicalPost)
    : null;
  const representativeRow = effectiveRow ?? formalRows
    .slice()
    .sort(compareRepresentativeSignals)[0];
  if (!representativeRow) return null;

  const canonicalSignal = {
    ...representativeRow,
    related_notice: null,
    related_notices: [...relatedNotices],
  } as FormalTiboResetSignal;

  const earliestTweetAt = formalRows
    .map((row) => ({ row, time: getTimestamp(row.tweet_created_at) }))
    .filter((value): value is { row: FormalTiboResetSignal; time: number } => value.time !== null)
    .sort((left, right) => left.time - right.time)[0]?.row.tweet_created_at;
  const event = convertTiboResetSignalToHistoryEvent(
    canonicalSignal,
    selectRepresentativeTiboNotice(relatedNotices),
    earliestTweetAt,
    relatedNotices,
  );
  return {
    ...event,
    id: eventKey,
    tiboLogicalPostId: logicalPost.logicalPostId,
    sourceTweetIds: [...sourceTweetIds],
    source_url: getCanonicalHistorySourceUrl(
      eventKey,
      logicalPost,
      staticHistory,
      estimates,
      adoptionLedgers,
      dynamicEvents,
    ),
  } satisfies WindowEventLike;
}

type CanonicalFormalHistoryResult = {
  events: WindowEventLike[];
  sourceTweetIdsByEventKey: Map<string, string[]>;
};

function buildCanonicalFormalHistory(
  formalSignals: ReadonlyArray<FormalTiboResetSignal>,
  staticHistory: ReadonlyArray<WindowEventLike>,
  estimates: ReadonlyArray<ResetExecutionEstimate>,
  context: TiboHistoryIdentityContext,
  noticeSignals: ReadonlyArray<TiboNoticeSignal | FormalTiboResetSignal>,
  projection: TiboReadSideProjection = buildTiboReadSideProjection(
    getHistoryIdentityProjectionInput(formalSignals, context),
  ),
): CanonicalFormalHistoryResult {
  const formalTweetIds = new Set(formalSignals.map((signal) => signal.tweet_id));
  const identityConflictTweetIds = new Set(
    projection.conflicts
      .filter((conflict) =>
        conflict.reason === "conflicting_trusted_edit_chains" ||
        conflict.reason === "invalid_trusted_edit_identity",
      )
      .flatMap((conflict) => conflict.tweetIds),
  );
  const sourceTweetIdsByEventKey = new Map<string, string[]>();
  const formalPosts = projection.logicalPosts.filter((post) =>
    post.rawVersions.some((row) => formalTweetIds.has(row.tweet_id)),
  );
  const authoritativePosts = formalPosts.filter((post) => post.authoritative);
  const handledFormalTweetIds = new Set<string>();
  const legacySignals: FormalTiboResetSignal[] = [];
  const generatedEvents: WindowEventLike[] = [];
  const dynamicEvents = context.dynamicEvents ?? [];
  const persistedHistory = [...staticHistory, ...dynamicEvents];
  const recoveryObservations = context.recoveryObservations ?? [];
  const adoptionLedgers = context.adoptionLedgers ?? [];
  const staticReferences = staticHistory
    .map(toHistoryEventReference)
    .filter((reference): reference is NonNullable<typeof reference> => Boolean(reference));
  const estimateReferences = estimates.map(toEstimateReference);
  const dynamicReferences = dynamicEvents
    .map(toHistoryEventReference)
    .filter((reference): reference is NonNullable<typeof reference> => Boolean(reference));

  for (const logicalPost of formalPosts) {
    const formalRows = logicalPost.rawVersions.filter((row) => formalTweetIds.has(row.tweet_id));
    formalRows.forEach((row) => handledFormalTweetIds.add(row.tweet_id));
    if (!logicalPost.authoritative) {
      const previousResetAt = getPreviousFormalResetAt(
        logicalPost,
        formalPosts,
        formalTweetIds,
        persistedHistory,
      );
      const formalAnchor = formalRows
        .slice()
        .sort((left, right) =>
          (getTimestamp(left.tweet_created_at) ?? Number.MAX_SAFE_INTEGER) -
          (getTimestamp(right.tweet_created_at) ?? Number.MAX_SAFE_INTEGER),
        )[0] as FormalTiboResetSignal | undefined;
      const candidates = [
        ...noticeSignals.filter((signal): signal is TiboNoticeSignal =>
          signal.signal_type === "official_notice" || signal.signal_type === "teaser",
        ),
        ...getLogicalPostRelatedNotices(logicalPost),
      ].filter((notice, index, all) =>
        all.findIndex((candidate) => candidate.tweet_id === notice.tweet_id) === index,
      );
      const relatedNotices = formalAnchor
        ? findRelatedTiboNotices(formalAnchor, candidates, previousResetAt)
        : [];
      legacySignals.push(...(formalRows as FormalTiboResetSignal[]).map((row) => ({
        ...row,
        related_notice: selectRepresentativeTiboNotice(relatedNotices),
        related_notices: relatedNotices,
      })));
      continue;
    }

    const previousResetAt = getPreviousFormalResetAt(
      logicalPost,
      formalPosts,
      formalTweetIds,
      persistedHistory,
    );
    const formalAnchor = formalRows
      .slice()
      .sort((left, right) =>
        (getTimestamp(left.tweet_created_at) ?? Number.MAX_SAFE_INTEGER) -
        (getTimestamp(right.tweet_created_at) ?? Number.MAX_SAFE_INTEGER),
      )[0] as FormalTiboResetSignal | undefined;
    const persistedRelatedNotices = formalAnchor
      ? findRelatedTiboNotices(
          formalAnchor,
          noticeSignals.filter((signal): signal is TiboNoticeSignal =>
            signal.signal_type === "official_notice" || signal.signal_type === "teaser",
          ),
          previousResetAt,
        )
      : [];
    const logicalPostRelatedNotices = formalAnchor
      ? findRelatedTiboNotices(
          formalAnchor,
          getLogicalPostRelatedNotices(logicalPost),
          previousResetAt,
        )
      : [];
    const relatedNotices = [...logicalPostRelatedNotices, ...persistedRelatedNotices]
      .filter((notice, index, all) =>
        all.findIndex((candidate) => candidate.tweet_id === notice.tweet_id) === index,
      );
    const replyProofs = formalRows
      .map((row) => getCurrentTiboFormalReplyAdmissionProof(row as FormalTiboResetSignal))
      .filter((proof): proof is NonNullable<typeof proof> => proof !== null);
    const contextualResetTweetIds = uniqueTweetIds(replyProofs.map((proof) => proof.contextualResetTweetId));
    const verifiedContextResetTweetId = contextualResetTweetIds.length === 1
      ? contextualResetTweetIds[0]!
      : null;
    const verifiedContextTweetIds = verifiedContextResetTweetId
      ? uniqueTweetIds(replyProofs
          .filter((proof) => proof.contextualResetTweetId === verifiedContextResetTweetId)
          .flatMap((proof) => proof.pathTweetIds))
      : [];
    const sourceTweetIds = uniqueTweetIds([
      ...getCanonicalHistorySourceTweetIds(logicalPost, relatedNotices),
      ...verifiedContextTweetIds,
    ]);
    const resolution = resolveTiboResetEventIdentity(logicalPost, {
      recoveryObservationId: getRecoveryObservationIdForLogicalPost(
        logicalPost,
        recoveryObservations,
      ),
      adoptionLedgers,
      estimates: estimateReferences,
      staticHistory: staticReferences,
      dynamicEvents: dynamicReferences,
      sourceTweetIds,
      verifiedContextTweetIds,
      verifiedContextResetTweetId,
    });
    if (!resolution.resetEventKey) continue;

    const matchedReferencesSourceIds = uniqueTweetIds([
      ...staticReferences
        .filter((reference) => reference.eventKey === resolution.resetEventKey)
        .flatMap((reference) => reference.sourceTweetIds ?? []),
      ...estimateReferences
        .filter((reference) => reference.resetEventKey === resolution.resetEventKey)
        .flatMap((reference) => reference.tiboSourceTweetIds ?? []),
      ...estimates
        .filter((estimate) => estimate.resetEventKey === resolution.resetEventKey)
        .flatMap((estimate) => [
          estimate.tiboPrimaryTweetId,
          estimate.officialNoticeTweetId,
        ]),
      ...adoptionLedgers
        .filter((ledger) => ledger.resetEventKey === resolution.resetEventKey)
        .flatMap((ledger) => ledger.sourceTweetIds),
      ...dynamicReferences
        .filter((reference) => reference.eventKey === resolution.resetEventKey)
        .flatMap((reference) => reference.sourceTweetIds ?? []),
    ]);
    const knownNoticeTweetIds = new Set([
      ...noticeSignals
        .filter((signal): signal is TiboNoticeSignal =>
          signal.signal_type === "official_notice" || signal.signal_type === "teaser",
        )
        .map((signal) => signal.tweet_id),
      ...getLogicalPostRelatedNotices(logicalPost).map((notice) => notice.tweet_id),
    ]);
    const relatedNoticeTweetIds = new Set(relatedNotices.map((notice) => notice.tweet_id));
    const safeReferenceSourceIds = matchedReferencesSourceIds.filter((tweetId) =>
      !knownNoticeTweetIds.has(tweetId) || relatedNoticeTweetIds.has(tweetId),
    );
    addCanonicalSourceIds(
      sourceTweetIdsByEventKey,
      resolution.resetEventKey,
      [...resolution.sourceTweetIds, ...safeReferenceSourceIds],
    );

    // Existing blocked/conflicted events remain represented by their existing
    // static, estimate, or dynamic record. They must not create a new event.
    if (resolution.status === "conflict") {
      continue;
    }

    // A missing ledger due to a read error is not the same as an empty ledger.
    // Do not manufacture a new event key while canonical evidence is
    // unavailable; existing static/estimate/dynamic evidence can still be
    // rendered through the normal resolution path.
    if (resolution.status === "new" && context.adoptionLedgerReadError) {
      continue;
    }

    const canonicalEventKey = resolution.resetEventKey ??
      `tibo-reset-${logicalPost.logicalPostId}`;
    const canonicalSourceTweetIds = sourceTweetIdsByEventKey.get(canonicalEventKey) ?? sourceTweetIds;
    if (!resolution.canRunFormalEnrichments) {
      // A persisted formal reset is already historical evidence. Preserve its
      // boundary when a later edit is blocked, but let an existing event
      // record remain the source of truth when one is available.
      if (
        resolution.status === "existing" &&
        hasExistingHistoryEvidence(
          canonicalEventKey,
          staticHistory,
          estimates,
          adoptionLedgers,
          dynamicEvents,
        )
      ) {
        continue;
      }
      if (!logicalPost.latestVersionPresent) continue;
      const fallbackEvent = getCanonicalFormalHistoryEvent(
        logicalPost,
        formalRows as FormalTiboResetSignal[],
        canonicalEventKey,
        canonicalSourceTweetIds,
        staticHistory,
        estimates,
        adoptionLedgers,
        dynamicEvents,
        relatedNotices,
        false,
      );
      if (fallbackEvent) generatedEvents.push(fallbackEvent);
      continue;
    }

    const canonicalEvent = getCanonicalFormalHistoryEvent(
      logicalPost,
      formalRows as FormalTiboResetSignal[],
      canonicalEventKey,
      canonicalSourceTweetIds,
      staticHistory,
      estimates,
      adoptionLedgers,
      dynamicEvents,
      relatedNotices,
      true,
    );
    if (canonicalEvent) generatedEvents.push(canonicalEvent);
  }

  for (const signal of formalSignals) {
    if (
      handledFormalTweetIds.has(signal.tweet_id) ||
      identityConflictTweetIds.has(signal.tweet_id)
    ) continue;
    legacySignals.push(signal);
  }

  const uniqueGeneratedEvents = new Map<string, WindowEventLike>();
  for (const event of generatedEvents) {
    const eventKey = getHistoryEventKey(event);
    if (!eventKey || !uniqueGeneratedEvents.has(eventKey)) {
      if (eventKey) uniqueGeneratedEvents.set(eventKey, event);
      continue;
    }
    const previous = uniqueGeneratedEvents.get(eventKey)!;
    uniqueGeneratedEvents.set(eventKey, {
      ...mergeDuplicateHistory(previous, event),
      sourceTweetIds: uniqueTweetIds([
        ...(previous.sourceTweetIds ?? []),
        ...(event.sourceTweetIds ?? []),
      ]),
    });
  }

  return {
    events: [...Array.from(uniqueGeneratedEvents.values()), ...clusterFormalTiboResetSignals(legacySignals)],
    sourceTweetIdsByEventKey,
  };
}

function isSameReset(left: WindowEventLike, right: WindowEventLike) {
  if (left.id && right.id && left.id === right.id) return true;

  // BANKED distributions are separate grants, even when they cite the same
  // official notice as a global reset or another observation.
  if (left.recordKind === "banked_distribution" || right.recordKind === "banked_distribution") {
    return false;
  }

  if (
    left.tiboLogicalPostId &&
    right.tiboLogicalPostId &&
    left.tiboLogicalPostId !== right.tiboLogicalPostId
  ) {
    return false;
  }

  // Distinct measured recoveries cannot be merged merely because a composite
  // announcement references both.
  if (left.recoveryObservationId && right.recoveryObservationId) {
    return left.recoveryObservationId === right.recoveryObservationId;
  }

  const leftLogicalPostId = left.tiboLogicalPostId?.trim();
  const rightLogicalPostId = right.tiboLogicalPostId?.trim();
  const sharesOfficialNotice = Boolean(
    (left.officialNoticeTweetId &&
      (right.officialNoticeTweetId === left.officialNoticeTweetId ||
        right.sourceTweetIds?.includes(left.officialNoticeTweetId))) ||
    (right.officialNoticeTweetId &&
      left.sourceTweetIds?.includes(right.officialNoticeTweetId)),
  );
  if (
    (leftLogicalPostId && leftLogicalPostId === right.officialNoticeTweetId) ||
    (rightLogicalPostId && rightLogicalPostId === left.officialNoticeTweetId)
  ) {
    return true;
  }

  if (leftLogicalPostId || rightLogicalPostId) {
    if (leftLogicalPostId && rightLogicalPostId && leftLogicalPostId === rightLogicalPostId) {
      return true;
    }

    const leftSourceTweetIds = new Set(getHistoryIdentityTweetIds(left));
    const sharesExplicitSource = getHistoryIdentityTweetIds(right)
      .some((tweetId) => leftSourceTweetIds.has(tweetId));
    if (sharesExplicitSource) return true;
    if (!sharesOfficialNotice) return false;
  } else if (sharesOfficialNotice) {
    return true;
  }

  const leftTweetId = getTweetId(left.source_url);
  const rightTweetId = getTweetId(right.source_url);
  if (
    leftTweetId &&
    rightTweetId &&
    leftTweetId === rightTweetId &&
    leftTweetId !== left.officialNoticeTweetId &&
    rightTweetId !== right.officialNoticeTweetId
  ) return true;

  const leftMethod = left.details?.resetMethod;
  const rightMethod = right.details?.resetMethod;
  const leftTime = getTimestamp(getCompletedAt(left));
  const rightTime = getTimestamp(getCompletedAt(right));
  const leftCycleType = left.details?.cycleType;
  const rightCycleType = right.details?.cycleType;

  // A time-only fuzzy match must not collapse distinct regular and random
  // reset events. Explicit identities above still prove that two records are
  // the same event even when their normalized cycle types differ.
  if (leftCycleType && rightCycleType && leftCycleType !== rightCycleType) {
    return false;
  }

  return Boolean(
    leftMethod === "強制リセット" &&
      rightMethod === "強制リセット" &&
      leftTime !== null &&
      rightTime !== null &&
      Math.abs(leftTime - rightTime) <= DUPLICATE_RESET_WINDOW_MS,
  );
}

function mergeDuplicateHistory(dynamicItem: WindowEventLike, staticItem: WindowEventLike): WindowEventLike {
  const dynamicDetails = dynamicItem.details;
  const staticDetails = staticItem.details;
  const dynamicScope = dynamicItem.scope ?? dynamicItem.details?.scope;
  const staticScope = staticItem.scope ?? staticItem.details?.scope;
  const scope = staticScope ?? dynamicScope;
  const note = staticDetails && Object.prototype.hasOwnProperty.call(staticDetails, "note")
    ? staticDetails.note ?? null
    : dynamicDetails?.note ?? null;
  const sourceTweetIds = Array.from(new Set([
    ...(dynamicItem.sourceTweetIds ?? []),
    ...(staticItem.sourceTweetIds ?? []),
  ]));

  return {
    ...dynamicItem,
    ...staticItem,
    id: staticItem.id ?? dynamicItem.id,
    ...(dynamicItem.tiboLogicalPostId || staticItem.tiboLogicalPostId
      ? { tiboLogicalPostId: dynamicItem.tiboLogicalPostId ?? staticItem.tiboLogicalPostId }
      : {}),
    title: staticItem.title ?? dynamicItem.title,
    summary: staticItem.summary ?? dynamicItem.summary,
    scope,
    source_url: staticItem.source_url ?? dynamicItem.source_url,
    ...(sourceTweetIds.length > 0 ? { sourceTweetIds } : {}),
    details: {
      cycleType: staticDetails?.cycleType ?? dynamicDetails?.cycleType ?? "",
      reasonType: staticDetails?.reasonType ?? dynamicDetails?.reasonType ?? undefined,
      resetMethod: staticDetails?.resetMethod ?? dynamicDetails?.resetMethod ?? "",
      scope,
      noticeToExecution: staticDetails?.noticeToExecution ?? dynamicDetails?.noticeToExecution ?? "0分",
      noticeType: staticDetails?.noticeType ?? dynamicDetails?.noticeType,
      note,
    },
  };
}

function matchesRejected(item: WindowEventLike, rejectedSignals: ReadonlyArray<RejectedTiboResetSignal>) {
  return rejectedSignals.some((signal) => {
    const itemTweetId = getTweetId(item.source_url);
    const signalTweetId = getTweetId(signal.tweet_url);
    if (itemTweetId && signalTweetId && itemTweetId === signalTweetId) return true;
    if (item.source_url && item.source_url === signal.tweet_url) return true;

    // A rejected Tibo signal can only suppress a canonical regular row when
    // its identity explicitly matches. Time-only proximity belongs to Tibo
    // candidates and must not erase an independently observed regular reset.
    if (
      item.recordKind === "regular_completed" &&
      item.details?.cycleType === "定期リセット"
    ) {
      return false;
    }

    const itemTime = getTimestamp(getCompletedAt(item));
    const signalTime = getTimestamp(signal.tweet_created_at);
    return Boolean(
      item.details?.resetMethod === "強制リセット" &&
        itemTime !== null &&
        signalTime !== null &&
        Math.abs(itemTime - signalTime) <= DUPLICATE_RESET_WINDOW_MS,
    );
  });
}

export type CodexRecoveryObservationInput = Partial<
  Pick<
    CodexRecoveryObservation,
    | "id"
    | "observedAt"
    | "previousObservedAt"
    | "previousUsedPercent"
    | "currentUsedPercent"
    | "previousResetsAt"
    | "currentResetsAt"
    | "cycleHint"
    | "confidence"
    | "status"
    | "matchedTiboTweetId"
  >
>;

export type NoticeBackedHistoryData = Pick<
  RadarData,
  | "active_tibo_signals"
  | "recent_tibo_signals"
  | "canonical_tibo_signals"
  | "formal_tibo_resets"
  | "rejected_tibo_resets"
  | "regular_reset_events"
  | "codex_usage_recovery"
  | "codex_recovery_observations"
  | "reset_execution_estimates"
  | "tibo_formal_adoptions"
  | "tibo_formal_adoptions_health"
  | "prediction"
>;

export function collectOfficialTiboNoticeSignals(
  recentSignals: ReadonlyArray<ActiveTiboSignal | FormalTiboResetSignal> = [],
  activeSignals: ReadonlyArray<ActiveTiboSignal | FormalTiboResetSignal> = [],
): TiboNoticeSignal[] {
  const seen = new Set<string>();
  const result: TiboNoticeSignal[] = [];

  for (const signal of expandTiboSignalVariants([...recentSignals, ...activeSignals])) {
    if (
      signal.signal_type !== "official_notice" ||
      (signal.is_reply === true && !isVerifiedTiboFutureReplyNotice(signal))
    ) {
      continue;
    }

    if (seen.has(signal.tweet_id)) {
      const existingIndex = result.findIndex((candidate) => candidate.tweet_id === signal.tweet_id);
      if (existingIndex !== -1 && result[existingIndex].confidence === null && signal.confidence != null) {
        result[existingIndex] = {
          ...result[existingIndex],
          confidence: signal.confidence,
        };
      }
      continue;
    }

    seen.add(signal.tweet_id);
    result.push({
      tweet_id: signal.tweet_id,
      text: signal.text ?? "",
      tweet_url: signal.tweet_url ?? "",
      tweet_created_at: signal.tweet_created_at,
      signal_type: "official_notice",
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
      ai_notice_to_execution: signal.ai_notice_to_execution ?? null,
      ai_temporal_confidence: signal.ai_temporal_confidence ?? null,
      teaser_strength: signal.teaser_strength ?? null,
      expires_at: signal.expires_at ?? null,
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
      ...(signal.is_secondary_future_signal === true
        ? {
            is_secondary_future_signal: true,
            primary_event_at: signal.primary_event_at ?? null,
          }
        : {}),
    });
  }

  return result;
}

function collectTiboRecoveryEvidenceSignals(
  recentSignals: ReadonlyArray<ActiveTiboSignal | FormalTiboResetSignal> = [],
  activeSignals: ReadonlyArray<ActiveTiboSignal | FormalTiboResetSignal> = [],
  officialNoticeTweetIds: ReadonlySet<string> = new Set(),
): TiboNoticeSignal[] {
  const seen = new Set<string>();
  const result: TiboNoticeSignal[] = [];
  for (const signal of expandTiboSignalVariants([...recentSignals, ...activeSignals])) {
    const isLinkedExecutionAnnouncement = signal.signal_type === "reset_executed" &&
      officialNoticeTweetIds.has(signal.tweet_id) &&
      isCurrentUsageResetAnnouncement(signal.text ?? "");
    if (
      (signal.signal_type !== "official_notice" && signal.signal_type !== "teaser" && !isLinkedExecutionAnnouncement) ||
      (signal.is_reply === true && !isVerifiedTiboFutureReplyNotice(signal)) ||
      seen.has(signal.tweet_id)
    ) {
      continue;
    }
    const signalType: TiboNoticeSignal["signal_type"] = isLinkedExecutionAnnouncement
      ? "official_notice"
      : signal.signal_type === "official_notice" || signal.signal_type === "teaser"
        ? signal.signal_type
        : "official_notice";
    seen.add(signal.tweet_id);
    result.push({
      tweet_id: signal.tweet_id,
      text: signal.text ?? "",
      tweet_url: signal.tweet_url ?? "",
      tweet_created_at: signal.tweet_created_at,
      signal_type: signalType,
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
      ai_notice_to_execution: signal.ai_notice_to_execution ?? null,
      ai_temporal_confidence: signal.ai_temporal_confidence ?? null,
      expires_at: signal.expires_at ?? null,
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
      ...(signal.is_secondary_future_signal === true
        ? {
            is_secondary_future_signal: true,
            primary_event_at: signal.primary_event_at ?? null,
          }
        : {}),
    });
  }
  return result;
}

export function collectBankedDistributionSignals(
  recentSignals: ReadonlyArray<ActiveTiboSignal | FormalTiboResetSignal> = [],
  activeSignals: ReadonlyArray<ActiveTiboSignal | FormalTiboResetSignal> = [],
): BankedDistributionSignal[] {
  const officialNotices = collectOfficialTiboNoticeSignals(recentSignals, activeSignals);
  const seen = new Set(officialNotices.map((signal) => signal.tweet_id));
  const teasers: TiboNoticeSignal[] = [];
  const completions: BankedDistributionCompletionSignal[] = [];
  const expandedSignals = expandTiboSignalVariants([...recentSignals, ...activeSignals]);

  for (const signal of expandedSignals) {
    const tweetId = signal.is_secondary_future_signal && signal.parent_tweet_id
      ? signal.parent_tweet_id
      : signal.tweet_id;
    if (
      signal.signal_type !== "teaser" ||
      signal.is_reply === true ||
      signal.is_quote === true ||
      signal.verification_status === "rejected" ||
      seen.has(tweetId)
    ) {
      continue;
    }

    seen.add(tweetId);
    teasers.push({
      tweet_id: tweetId,
      text: signal.text ?? "",
      tweet_url: signal.tweet_url ?? "",
      tweet_created_at: signal.tweet_created_at,
      signal_type: "teaser",
      confidence: signal.confidence ?? null,
      verification_status: signal.verification_status ?? "auto_unverified",
      classification_source: signal.classification_source ?? null,
      teaser_strength: signal.teaser_strength ?? null,
      expires_at: signal.expires_at ?? null,
      temporal_expression: signal.temporal_expression ?? null,
      temporal_kind: signal.temporal_kind ?? null,
      temporal_precision: signal.temporal_precision ?? null,
      temporal_timezone: signal.temporal_timezone ?? null,
      temporal_confidence: signal.temporal_confidence ?? null,
      temporal_resolution_source: signal.temporal_resolution_source ?? null,
      expected_start_at: signal.expected_start_at ?? null,
      expected_end_at: signal.expected_end_at ?? null,
      temporal_resolution_status: signal.temporal_resolution_status ?? null,
      is_reply: signal.is_reply ?? null,
      is_quote: signal.is_quote ?? null,
      logical_post_id: signal.logical_post_id ?? null,
      edit_history_tweet_ids: signal.edit_history_tweet_ids ?? null,
      edit_version: signal.edit_version ?? null,
      edit_metadata_source: signal.edit_metadata_source ?? null,
      ...(signal.is_secondary_future_signal === true
        ? {
            is_secondary_future_signal: true,
            primary_event_at: signal.primary_event_at ?? null,
          }
        : {}),
    });
  }

  for (const signal of expandedSignals) {
    if (
      seen.has(signal.tweet_id) ||
      signal.is_reply === true ||
      signal.verification_status === "rejected" ||
      !isBankedDistributionCompletionSignal(signal.text)
    ) {
      continue;
    }

    seen.add(signal.tweet_id);
    completions.push({
      tweet_id: signal.tweet_id,
      text: signal.text ?? "",
      tweet_url: signal.tweet_url ?? "",
      tweet_created_at: signal.tweet_created_at,
      signal_type: "irrelevant",
      confidence: signal.confidence ?? null,
      verification_status: signal.verification_status ?? "auto_unverified",
      is_reply: signal.is_reply ?? null,
      logical_post_id: signal.logical_post_id ?? null,
      edit_history_tweet_ids: signal.edit_history_tweet_ids ?? null,
      edit_version: signal.edit_version ?? null,
      edit_metadata_source: signal.edit_metadata_source ?? null,
    });
  }

  return [...officialNotices, ...teasers, ...completions].sort((left, right) => {
    const timeDifference =
      (getTimestamp(left.tweet_created_at) ?? 0) - (getTimestamp(right.tweet_created_at) ?? 0);
    return timeDifference || left.tweet_id.localeCompare(right.tweet_id);
  });
}

export function getNoticeBackedHistoryInputs(data: NoticeBackedHistoryData | null | undefined) {
  const recoveryObservations = [
    ...(data?.codex_recovery_observations ?? []),
    ...(data?.codex_usage_recovery ? [data.codex_usage_recovery] : []),
  ].filter((observation, index, all) => {
    const key = observation.id ?? `${observation.observedAt}:${observation.currentResetsAt}`;
    return all.findIndex((candidate) =>
      (candidate.id ?? `${candidate.observedAt}:${candidate.currentResetsAt}`) === key,
    ) === index;
  });

  const estimates = data?.reset_execution_estimates ?? [];
  const officialNoticeTweetIds = new Set(
    estimates
      .map((estimate) => estimate.officialNoticeTweetId?.trim())
      .filter((tweetId): tweetId is string => Boolean(tweetId)),
  );
  const canonicalSignals = data?.canonical_tibo_signals ?? data?.recent_tibo_signals ?? [];
  const recoveryEvidenceSignals = collectTiboRecoveryEvidenceSignals(
    canonicalSignals,
    data?.active_tibo_signals ?? [],
    officialNoticeTweetIds,
  );

  return {
    noticeSignals: recoveryEvidenceSignals,
    bankedSignals: collectBankedDistributionSignals(
      canonicalSignals,
      data?.active_tibo_signals ?? [],
    ),
    recoveryObservations,
    estimates,
    identityContext: {
      activeTiboSignals: data?.active_tibo_signals ?? [],
      recentTiboSignals: data?.recent_tibo_signals ?? [],
      formalTiboResets: data?.formal_tibo_resets ?? [],
      recoveryObservations,
      adoptionLedgers: data?.tibo_formal_adoptions ?? [],
      adoptionLedgerReadError: data?.tibo_formal_adoptions_health?.state === "degraded",
      dynamicEvents: data?.prediction?.probability_history?.events ?? [],
    } satisfies TiboHistoryIdentityContext,
  };
}

function isValidNoticeBackedEstimate(estimate: ResetExecutionEstimate) {
  return isPublicRandomResetExecutionEstimate(estimate);
}

function isValidSupportingRecoveryObservation(
  observation: CodexRecoveryObservationInput | undefined,
  allowMedium = false,
) {
  if (!observation) return false;
  const observedAt = getTimestamp(observation.observedAt);
  const previousObservedAt = getTimestamp(observation.previousObservedAt);
  return Boolean(
    (observation.confidence === "strong" || (allowMedium && observation.confidence === "medium")) &&
      observation.cycleHint === "unexpected" &&
      (observation.status === "observed" || observation.status === "confirmed") &&
      observedAt !== null &&
      previousObservedAt !== null &&
      previousObservedAt < observedAt,
  );
}

function isUsablePersistedOfficialNoticeSource(
  signal: TiboNoticeSignal | FormalTiboResetSignal,
) {
  if (signal.verification_status === "rejected" || isBankedDistributionNotice(signal.text ?? "")) {
    return false;
  }
  if (signal.signal_type === "official_notice") {
    return isHistoryNoticeSignalEligible(signal as TiboNoticeSignal);
  }
  return signal.signal_type === "reset_executed" &&
    isCurrentUsageResetAnnouncement(signal.text ?? "");
}

export function getNoticeBackedRecoveryObservationIds(
  estimates: ReadonlyArray<ResetExecutionEstimate> = [],
  recoveryObservations: ReadonlyArray<CodexRecoveryObservationInput> = [],
) {
  return new Set(
    estimates
      .filter((estimate) =>
        isValidNoticeBackedEstimate(estimate) &&
        recoveryObservations.some((observation) =>
          isEstimateBackedByMonitorObservation(estimate, observation),
        ),
      )
      .map((estimate) => estimate.recoveryObservationId!)
      .filter(Boolean),
  );
}

export function isNoticeBackedRecoveryEvent(item: WindowEventLike) {
  return item.presentation === NOTICE_BACKED_RECOVERY_PRESENTATION;
}

function buildNoticeBackedRecoveryEvent(
  estimate: ResetExecutionEstimate,
  noticeSignals: ReadonlyArray<TiboNoticeSignal | FormalTiboResetSignal>,
  recoveryObservations: ReadonlyArray<CodexRecoveryObservationInput>,
): WindowEventLike | null {
  if (!isValidNoticeBackedEstimate(estimate)) return null;

  const recoveryObservationId = estimate.recoveryObservationId;
  if (!recoveryObservationId) return null;

  const recoveryObservation = recoveryObservations.find(
    (observation) => observation.id === recoveryObservationId,
  );
  if (!isEstimateBackedByMonitorObservation(estimate, recoveryObservation)) return null;
  const persistedOfficialNoticeTweetId = estimate.officialNoticeTweetId?.trim() || null;
  const persistedOfficialNoticeSource = persistedOfficialNoticeTweetId
    ? noticeSignals.find((signal) => signal.tweet_id === persistedOfficialNoticeTweetId) ?? null
    : null;
  const officialNoticeTweetId = persistedOfficialNoticeTweetId &&
      (!persistedOfficialNoticeSource || isUsablePersistedOfficialNoticeSource(persistedOfficialNoticeSource))
    ? persistedOfficialNoticeTweetId
    : null;
  const teaserTweetId = (!persistedOfficialNoticeTweetId && estimate.tiboPrimaryTweetId?.trim()) || null;
  const isTeaserCorroborated =
    !persistedOfficialNoticeTweetId &&
    estimate.estimatorVersion === TEASER_CORROBORATED_RESET_EXECUTION_ESTIMATOR_VERSION &&
    Boolean(teaserTweetId);
  const isMonitorObserved =
    !officialNoticeTweetId &&
    !isTeaserCorroborated &&
    (estimate.estimatorVersion === MONITOR_OBSERVED_RESET_EXECUTION_ESTIMATOR_VERSION ||
      (!estimate.tiboPrimaryTweetId && Boolean(recoveryObservationId)));
  if (!isValidSupportingRecoveryObservation(recoveryObservation, isTeaserCorroborated)) {
    return null;
  }

  const evidenceTweetId = officialNoticeTweetId ?? teaserTweetId ?? null;

  const rawNotice = evidenceTweetId
    ? noticeSignals.find((signal) => {
        if (signal.tweet_id !== evidenceTweetId || signal.verification_status === "rejected") return false;
        if (isBankedDistributionNotice(signal.text ?? "")) return false;
        return signal.signal_type === "teaser" ||
          signal.signal_type === "official_notice" ||
          (officialNoticeTweetId &&
            signal.signal_type === "reset_executed" &&
            isCurrentUsageResetAnnouncement(signal.text ?? ""));
      })
    : null;
  const isCurrentUsageResetAnnouncementNotice = Boolean(
    officialNoticeTweetId &&
      rawNotice &&
      isCurrentUsageResetAnnouncement(rawNotice.text ?? ""),
  );
  const notice: TiboNoticeSignal | null = rawNotice &&
      officialNoticeTweetId &&
      rawNotice.signal_type === "reset_executed"
    ? {
        ...rawNotice,
        signal_type: "official_notice",
      }
    : rawNotice?.signal_type === "official_notice" || rawNotice?.signal_type === "teaser"
      ? rawNotice as TiboNoticeSignal
      : null;

  const openedAt =
    getTimestamp(estimate.tiboAnnouncedAt) !== null
      ? new Date(estimate.tiboAnnouncedAt!).toISOString()
      : getTimestamp(estimate.officialNoticeAt) !== null
        ? new Date(estimate.officialNoticeAt!).toISOString()
        : new Date(getTimestamp(estimate.executionWindowStartAt)!).toISOString();
  const completedAt = new Date(getTimestamp(estimate.displayExecutionAt)!).toISOString();
  const openedTime = getTimestamp(openedAt);
  const completedTime = getTimestamp(completedAt);
  const officialNoticeTime =
    getTimestamp(estimate.officialNoticeAt) ?? getTimestamp(notice?.tweet_created_at);
  const hasOfficialNotice = Boolean(
    officialNoticeTweetId &&
      officialNoticeTime !== null &&
      completedTime !== null &&
      officialNoticeTime <= completedTime &&
      openedTime !== null &&
      openedTime <= completedTime,
  );
  const hasTeaserNotice = Boolean(
    !hasOfficialNotice &&
    notice?.signal_type === "teaser" &&
    openedTime !== null &&
    completedTime !== null &&
    openedTime <= completedTime,
  );
  const hasNoticeLead = hasOfficialNotice || hasTeaserNotice;
  const noticeMinutes = hasNoticeLead && openedTime !== null && completedTime !== null && completedTime >= openedTime
    ? Math.max(0, Math.round((completedTime - openedTime) / 60000))
    : 0;

  const sourceUrl = evidenceTweetId
    ? (notice?.tweet_url || `https://x.com/thsottiaux/status/${evidenceTweetId}`)
    : undefined;

  const sourceTweetIds = sortTweetIdsChronologically([
    ...estimate.tiboSourceTweetIds,
    ...(officialNoticeTweetId ? [officialNoticeTweetId] : []),
  ], noticeSignals
    .filter((signal) => estimate.tiboSourceTweetIds.includes(signal.tweet_id))
    .map((signal) => ({ tweet_id: signal.tweet_id, tweet_created_at: signal.tweet_created_at })));

  const explicitReason = getNoticeBackedRecoveryReasonType(estimate.resetEventKey);
  const inferredReason = notice?.text ? normalizeResetReasonType({ text: notice.text }) : undefined;
  const reasonType = explicitReason ?? inferredReason;

  return {
    id: estimate.resetEventKey,
    recordKind: "confirmed_global",
    presentation: NOTICE_BACKED_RECOVERY_PRESENTATION,
    title: getNoticeBackedRecoveryTitle(estimate.resetEventKey),
    kind: "reset_completed",
    status: "closed",
    opened_at: openedAt,
    closed_at: completedAt,
    completed_at: completedAt,
    window_minutes: noticeMinutes,
    scope: isMonitorObserved && !hasOfficialNotice && !hasTeaserNotice ? "" : "全有料プラン",
    summary: getNoticeBackedRecoveryHistorySummary(estimate.resetEventKey),
    source_url: sourceUrl,
    sourceKind: "direct_post",
    sourceTweetIds,
    ...(officialNoticeTweetId ? { officialNoticeTweetId } : {}),
    ...(recoveryObservationId ? { recoveryObservationId } : {}),
    details: {
      cycleType: "ランダムリセット",
      reasonType,
      resetMethod: "強制リセット",
      scope: isMonitorObserved && !hasOfficialNotice && !hasTeaserNotice ? "" : "全有料プラン",
      noticeToExecution: hasNoticeLead ? formatNoticeToExecution(noticeMinutes) : "",
      noticeType: hasOfficialNotice
        ? isCurrentUsageResetAnnouncementNotice
          ? "公式告知あり"
          : "公式予告あり"
        : hasTeaserNotice || (isTeaserCorroborated && notice?.signal_type === "teaser")
          ? "匂わせ投稿あり"
          : "なし",
      note: getNoticeBackedRecoveryHistorySummary(estimate.resetEventKey),
    },
  };
}

export function findNoticeBackedRecoveryEvents(
  noticeSignals: ReadonlyArray<TiboNoticeSignal | FormalTiboResetSignal>,
  recoveryObservations: ReadonlyArray<CodexRecoveryObservationInput>,
  estimates: ReadonlyArray<ResetExecutionEstimate> = [],
): Array<WindowEventLike> {
  const seen = new Set<string>();
  return estimates.flatMap((estimate) => {
    if (seen.has(estimate.resetEventKey)) return [];
    if (isExcludedResetEventKey(estimate.resetEventKey)) return [];
    if (isExcludedRecoveryObservationId(estimate.recoveryObservationId)) return [];
    const event = buildNoticeBackedRecoveryEvent(
      estimate,
      noticeSignals,
      recoveryObservations,
    );
    if (!event) return [];
    seen.add(estimate.resetEventKey);
    return [event];
  });
}

function buildBankedDistributionEvent(
  estimate: ResetExecutionEstimate,
  notice: TiboNoticeSignal,
  relatedNotices: ReadonlyArray<BankedDistributionSignal> = [],
): WindowEventLike | null {
  const displayTime = getTimestamp(estimate.displayExecutionAt);
  const noticeTime = getTimestamp(notice.tweet_created_at);
  const firstAnnouncementTime = getTimestamp(estimate.tiboAnnouncedAt) ?? noticeTime;
  const isUsageObservationEstimate =
    estimate.executionTimeSource === "usage_observation" &&
    estimate.executionTimePrecision === "approximate" &&
    estimate.executionTimeConfidence === "high";
  const isManualOverrideEstimate =
    estimate.executionTimeSource === "manual_override" &&
    (estimate.executionTimePrecision === "approximate" || estimate.executionTimePrecision === "exact") &&
    estimate.executionTimeConfidence === "high" &&
    estimate.manualExecutionAt &&
    getTimestamp(estimate.manualOverrideAt) !== null &&
    estimate.manualOverrideReason?.trim() &&
    estimate.manualExecutionPrecision &&
    (estimate.manualExecutionPrecision === "approximate" || estimate.manualExecutionPrecision === "exact") &&
    getTimestamp(estimate.manualExecutionAt) === displayTime;
  if (
    !isBankedDistributionEstimatorVersion(estimate.estimatorVersion) ||
    (!isUsageObservationEstimate && !isManualOverrideEstimate) ||
    estimate.recoveryObservationId ||
    !estimate.officialNoticeTweetId ||
    estimate.officialNoticeTweetId !== notice.tweet_id ||
    (getOfficialNoticeConsumption(notice.tweet_id) !== "persistent" &&
      !estimate.tiboSourceTweetIds.includes(notice.tweet_id)) ||
    notice.signal_type !== "official_notice" ||
    notice.verification_status === "rejected" ||
    (notice.confidence ?? 0) < FORMAL_RESET_CONFIDENCE ||
    (!isManualBroadBankedScopeCorrection(estimate.resetEventKey) &&
      !isApiOrManualClassified(notice.classification_source) &&
      !isBroadBankedDistributionNotice(notice.text)) ||
    displayTime === null ||
    noticeTime === null ||
    firstAnnouncementTime === null ||
    displayTime < firstAnnouncementTime
  ) {
    return null;
  }

  const openedAt = new Date(firstAnnouncementTime).toISOString();
  const completedAt = new Date(displayTime).toISOString();
  const noticeMinutes = Math.max(0, Math.round((displayTime - firstAnnouncementTime) / 60000));
  const isConditionalNotice = !isManualBroadBankedScopeCorrection(estimate.resetEventKey) &&
    isConditionalBankedDistributionNotice(notice.text);
  const isSpecificCompensation = notice.tweet_id === "2097752790177370535";
  const isConditionalScope = isSpecificCompensation || isConditionalNotice;
  const randomResetTargetScope = isConditionalScope
    ? "conditional" as const
    : undefined;
  const scope = isConditionalScope ? "一部ユーザー" : "全有料プラン";
  const inferredReasonType = hasExplicitResetReasonEvidence({ text: notice.text })
    ? normalizeResetReasonType({ text: notice.text })
    : undefined;
  const reasonType = isSpecificCompensation
    ? "詫びリセット"
    : inferredReasonType === "詫びリセット" || inferredReasonType === "ご祝儀リセット"
      ? inferredReasonType
      : "ご祝儀リセット";
  const title = isSpecificCompensation ? "任意リセット不具合補償リセット" : "ランダムリセット";
  const note = isSpecificCompensation
    ? "ChatGPT WorkおよびCodexにおいて、任意リセット権（banked reset）を使用した際に正常に適用されない問題が発生しました。影響を受けた時間帯に任意リセット権を使用したユーザーに対して、お詫びメールの送付とともに、補償として任意リセット権が1回分再配布されました。"
    : "任意リセット権の配布が確認されました。";
  const summary = note;

  return {
    id: estimate.resetEventKey,
    recordKind: "banked_distribution",
    title,
    kind: "reset_completed",
    status: "closed",
    opened_at: openedAt,
    closed_at: completedAt,
    completed_at: completedAt,
    window_minutes: noticeMinutes,
    scope,
    summary,
    source_url: notice.tweet_url,
    sourceKind: "direct_post",
    ...(randomResetTargetScope ? { randomResetTargetScope } : {}),
    sourceTweetIds: sortTweetIdsChronologically([
      ...estimate.tiboSourceTweetIds,
      notice.tweet_id,
    ], relatedNotices),
    officialNoticeTweetId: notice.tweet_id,
    details: {
      cycleType: "ランダムリセット",
      reasonType,
      resetMethod: "任意リセット権配布",
      scope,
      noticeToExecution: formatNoticeToExecution(noticeMinutes),
      noticeType: "公式予告あり",
      note,
    },
  };
}

export function findBankedDistributionEvents(
  noticeSignals: ReadonlyArray<BankedDistributionSignal>,
  estimates: ReadonlyArray<ResetExecutionEstimate> = [],
  knownHistoryEvents: ReadonlyArray<WindowEventLike> = [],
  identityContext?: TiboHistoryIdentityContext,
): Array<WindowEventLike> {
  const seen = new Set<string>();
  const rows = estimates.flatMap((estimate) => {
    if (!isBankedDistributionEstimatorVersion(estimate.estimatorVersion)) return [];
    if (seen.has(estimate.resetEventKey)) return [];
    seen.add(estimate.resetEventKey);
    const notice = noticeSignals.find((signal): signal is TiboNoticeSignal =>
      signal.signal_type === "official_notice" &&
      signal.tweet_id === estimate.officialNoticeTweetId,
    );
    const relatedNotices = noticeSignals.filter((signal) =>
      estimate.tiboSourceTweetIds.includes(signal.tweet_id) ||
      signal.tweet_id === estimate.officialNoticeTweetId,
    );
    const event = notice ? buildBankedDistributionEvent(estimate, notice, relatedNotices) : null;
    return event && notice ? [{ estimate, notice, relatedNotices, event }] : [];
  });

  const bankedEventKeys = new Set(rows.map(({ estimate }) => estimate.resetEventKey));
  const competingExecutionTimes = [
    ...estimates
      .filter((estimate) =>
        !isBankedDistributionEstimatorVersion(estimate.estimatorVersion) &&
        isPublicRandomResetExecutionEstimate(estimate),
      )
      .map((estimate) => estimate.displayExecutionAt),
    ...knownHistoryEvents
      .filter((item) => !item.id || !bankedEventKeys.has(item.id))
      .map(getCompletedAt)
      .filter((value): value is string => Boolean(value)),
  ];
  const eligibleForAutomaticLink = new Set(rows
    .filter(({ estimate, notice }) => {
      const sourceIds = estimate.tiboSourceTweetIds.map((tweetId) => tweetId.trim()).filter(Boolean);
      const hasAdditionalSource = sourceIds.some((tweetId) => tweetId !== notice.tweet_id);
      const primaryTweetId = estimate.tiboPrimaryTweetId?.trim();
      const announcedAt = getTimestamp(estimate.tiboAnnouncedAt);
      const officialAt = getTimestamp(estimate.officialNoticeAt) ?? getTimestamp(notice.tweet_created_at);
      const hasExistingLeadTime = announcedAt !== null && officialAt !== null && announcedAt !== officialAt;
      const hasAdoptionSource = identityContext?.adoptionLedgers?.some((ledger) =>
        ledger.resetEventKey === estimate.resetEventKey &&
        ledger.sourceTweetIds.some((tweetId) => tweetId.trim() !== notice.tweet_id),
      ) ?? false;
      const hasDynamicSource = identityContext?.dynamicEvents?.some((item) =>
        getHistoryEventKey(item) === estimate.resetEventKey &&
        getHistorySourceTweetIds(item).some((tweetId) => tweetId !== notice.tweet_id),
      ) ?? false;
      return !hasAdditionalSource &&
        !hasAdoptionSource &&
        !hasDynamicSource &&
        (!primaryTweetId || primaryTweetId === notice.tweet_id) &&
        !hasExistingLeadTime;
    })
    .map(({ estimate }) => estimate.resetEventKey));
  const officialLogicalPostAliases = rows.map(({ notice }) => new Set([
    notice.tweet_id,
    notice.logical_post_id?.trim(),
    ...(notice.edit_history_tweet_ids ?? []),
  ].filter((value): value is string => Boolean(value))));
  const hasExistingLogicalRelation = (candidate: TiboNoticeSignal) => {
    const aliases = new Set([
      candidate.tweet_id,
      candidate.logical_post_id?.trim(),
      ...(candidate.edit_history_tweet_ids ?? []),
    ].filter((value): value is string => Boolean(value)));
    return officialLogicalPostAliases.some((officialAliases) =>
      Array.from(aliases).some((alias) => officialAliases.has(alias)),
    );
  };
  const protectedEventKeys = new Set(rows
    .filter(({ estimate }) => !eligibleForAutomaticLink.has(estimate.resetEventKey))
    .map(({ estimate }) => estimate.resetEventKey));
  const teaserLinks = resolveUniqueBankedTeaserLinks({
    candidates: noticeSignals.filter((signal): signal is TiboNoticeSignal =>
      signal.signal_type === "teaser",
    ).filter((signal) => !hasExistingLogicalRelation(signal)),
    events: rows.map(({ estimate, notice }) => ({
      eventKey: estimate.resetEventKey,
      executionAt: estimate.displayExecutionAt,
      scopeText: notice.text,
    })),
    competingExecutionTimes,
    protectedEventKeys,
  });

  return rows.map(({ estimate, relatedNotices, event }) => {
    if (!eligibleForAutomaticLink.has(estimate.resetEventKey)) return event;
    const teaser = teaserLinks.get(estimate.resetEventKey);
    const teaserTime = teaser ? getTimestamp(teaser.tweet_created_at) : null;
    const completedTime = getTimestamp(event.completed_at ?? null);
    if (!teaser || teaserTime === null || completedTime === null || teaserTime > completedTime) return event;
    const details = event.details;
    if (!details) return event;

    const linkedNotice: TiboNoticeSignal = {
      tweet_id: teaser.tweet_id,
      text: teaser.text ?? "",
      tweet_url: teaser.tweet_url ?? "",
      tweet_created_at: teaser.tweet_created_at,
      signal_type: "teaser",
      confidence: typeof teaser.confidence === "number" ? teaser.confidence : null,
      verification_status: teaser.verification_status === "confirmed"
        ? "confirmed"
        : "auto_unverified",
      classification_source: teaser.classification_source ?? null,
      teaser_strength: teaser.teaser_strength === "strong" || teaser.teaser_strength === "weak"
        ? teaser.teaser_strength
        : null,
    };
    const noticeMinutes = Math.max(0, Math.round((completedTime - teaserTime) / 60000));
    const linkedEvent: WindowEventLike = {
      ...event,
      opened_at: new Date(teaserTime).toISOString(),
      window_minutes: noticeMinutes,
      source_url: teaser.tweet_url || event.source_url,
      sourceTweetIds: sortTweetIdsChronologically(
        [...(event.sourceTweetIds ?? []), teaser.tweet_id],
        [...relatedNotices, linkedNotice],
      ),
      details: {
        ...details,
        noticeToExecution: formatNoticeToExecution(noticeMinutes),
        noticeType: "匂わせ投稿あり",
      },
    };
    return linkedEvent;
  });
}

function enrichHistoryEventSourceIds(
  item: WindowEventLike,
  sourceTweetIdsByEventKey: ReadonlyMap<string, string[]>,
) {
  const eventKey = getHistoryEventKey(item);
  const canonicalSourceTweetIds = eventKey
    ? sourceTweetIdsByEventKey.get(eventKey)
    : undefined;
  if (!canonicalSourceTweetIds || canonicalSourceTweetIds.length === 0) return item;

  return {
    ...item,
    sourceTweetIds: uniqueTweetIds([
      ...(item.sourceTweetIds ?? []),
      ...canonicalSourceTweetIds,
    ]),
  };
}

type CanonicalResetHistoryParts = {
  dynamicItems: Array<WindowEventLike>;
  sourceTweetIdsByEventKey: Map<string, string[]>;
};

function buildCanonicalResetHistoryParts(
  formalTiboResets: ReadonlyArray<FormalTiboResetSignal>,
  noticeSignals: ReadonlyArray<TiboNoticeSignal | FormalTiboResetSignal>,
  recoveryObservations: ReadonlyArray<CodexRecoveryObservationInput>,
  estimates: ReadonlyArray<ResetExecutionEstimate>,
  bankedSignals: ReadonlyArray<BankedDistributionSignal>,
  identityContext: TiboHistoryIdentityContext | undefined,
  staticHistory: ReadonlyArray<WindowEventLike>,
  projection?: TiboReadSideProjection,
): CanonicalResetHistoryParts {
  const formalSignals = formalTiboResets
    .filter(isFormalTiboResetSignal)
    .filter((signal) => hasMonitorRecoveryEvidenceForFormalSignal(
      signal,
      recoveryObservations,
      estimates,
    ));
  const canonicalFormalHistory = identityContext
    ? buildCanonicalFormalHistory(
        formalSignals,
        staticHistory,
        estimates,
        identityContext,
        noticeSignals,
        projection,
      )
    : {
        events: clusterFormalTiboResetSignals(formalSignals),
        sourceTweetIdsByEventKey: new Map<string, string[]>(),
      };
  const tiboItems = canonicalFormalHistory.events;
  const noticeBackedEvents = findNoticeBackedRecoveryEvents(
    noticeSignals,
    recoveryObservations,
    estimates,
  ).map((event) => {
    const canonicalEvent = tiboItems.find((item) =>
      getHistoryEventKey(item) === getHistoryEventKey(event),
    );
    if (
      !canonicalEvent ||
      canonicalEvent.officialNoticeTweetId === event.officialNoticeTweetId
    ) return event;

    const staleNoticeId = event.officialNoticeTweetId;
    const fallbackDetails = {
      cycleType: "ランダムリセット",
      resetMethod: "強制リセット",
      noticeToExecution: "0分",
    };
    return {
      ...event,
      opened_at: canonicalEvent.opened_at,
      window_minutes: canonicalEvent.window_minutes,
      source_url: canonicalEvent.source_url ?? event.source_url,
      sourceTweetIds: (event.sourceTweetIds ?? []).filter((tweetId) =>
        tweetId !== staleNoticeId,
      ),
      officialNoticeTweetId: canonicalEvent.officialNoticeTweetId,
      details: {
        ...(event.details ?? fallbackDetails),
        ...(canonicalEvent.details ?? {}),
      },
    };
  });
  const fallbackBankedSignals = noticeSignals.filter(
    (signal): signal is TiboNoticeSignal => signal.signal_type === "official_notice",
  );
  const bankedDistributionEvents = findBankedDistributionEvents(
    bankedSignals.length > 0 ? bankedSignals : fallbackBankedSignals,
    estimates,
    staticHistory,
    identityContext,
  );

  const dynamicItems: Array<WindowEventLike> = [];
  for (const noticeEvent of noticeBackedEvents.map((event) =>
    enrichHistoryEventSourceIds(event, canonicalFormalHistory.sourceTweetIdsByEventKey),
  )) {
    const matchingDynamicIndex = dynamicItems.findIndex((item) => isSameReset(item, noticeEvent));
    if (matchingDynamicIndex !== -1) {
      dynamicItems[matchingDynamicIndex] = mergeDuplicateHistory(dynamicItems[matchingDynamicIndex], noticeEvent);
      continue;
    }

    const matchedCompletionTweetId = recoveryObservations.find((observation) =>
      observation.id === noticeEvent.recoveryObservationId,
    )?.matchedTiboTweetId;
    const exactTiboIndex = matchedCompletionTweetId
      ? tiboItems.findIndex((tiboEvent) => getHistoryIdentityTweetIds(tiboEvent).includes(matchedCompletionTweetId))
      : -1;
    const matchingTiboIndex = exactTiboIndex !== -1 ? exactTiboIndex
      : tiboItems.findIndex((tiboEvent) => isSameReset(noticeEvent, tiboEvent));
    if (matchingTiboIndex !== -1) {
      const merged = mergeDuplicateHistory(tiboItems[matchingTiboIndex], noticeEvent);
      // Preserve notice-backed recovery canonical execution time (observedAt) & title/summary
      dynamicItems.push({
        ...merged,
        id: noticeEvent.id ?? merged.id,
        closed_at: noticeEvent.closed_at,
        completed_at: noticeEvent.completed_at,
        title: noticeEvent.title ?? merged.title,
        summary: noticeEvent.summary ?? merged.summary,
      });
      tiboItems.splice(matchingTiboIndex, 1);
    } else {
      dynamicItems.push(noticeEvent);
    }
  }
  dynamicItems.push(...bankedDistributionEvents.map((event) =>
    enrichHistoryEventSourceIds(event, canonicalFormalHistory.sourceTweetIdsByEventKey),
  ));
  dynamicItems.push(...tiboItems);

  return {
    dynamicItems,
    sourceTweetIdsByEventKey: canonicalFormalHistory.sourceTweetIdsByEventKey,
  };
}

function mergeCanonicalResetHistoryParts(
  parts: CanonicalResetHistoryParts,
  staticHistory: ReadonlyArray<WindowEventLike>,
  rejectedTiboResets: ReadonlyArray<RejectedTiboResetSignal>,
) {
  const filteredStaticHistory = staticHistory
    .map((item) => enrichHistoryEventSourceIds(item, parts.sourceTweetIdsByEventKey))
    .filter((item) => !matchesRejected(item, rejectedTiboResets));
  const combined: Array<WindowEventLike> = [...parts.dynamicItems];
  const matchedDynamicIndexes = new Set<number>();
  const absorbedDynamicIndexes = new Set<number>();

  // Keep legacy static records intact. Only a dynamic Tibo record may merge with one static record.
  for (const item of filteredStaticHistory) {
    const matchingIndexes: number[] = [];
    for (let i = 0; i < parts.dynamicItems.length; i++) {
      if (!matchedDynamicIndexes.has(i) && isSameReset(parts.dynamicItems[i], item)) {
        matchingIndexes.push(i);
        matchedDynamicIndexes.add(i);
      }
    }

    if (matchingIndexes.length === 0) {
      combined.push(item);
    } else {
      const primaryIndex = matchingIndexes[0];
      let merged = mergeDuplicateHistory(combined[primaryIndex], item);
      for (let i = 1; i < matchingIndexes.length; i++) {
        const extraIndex = matchingIndexes[i];
        merged = mergeDuplicateHistory(merged, combined[extraIndex]);
        absorbedDynamicIndexes.add(extraIndex);
      }
      combined[primaryIndex] = merged;
    }
  }

  return absorbedDynamicIndexes.size > 0
    ? combined.filter((_, index) => !absorbedDynamicIndexes.has(index))
    : combined;
}

function buildIdentityProjection(
  formalSignals: ReadonlyArray<FormalTiboResetSignal>,
  identityContext: TiboHistoryIdentityContext,
  metrics?: CanonicalHistoryBuildMetrics,
) {
  if (metrics) metrics.identityProjectionBuilds += 1;
  return buildTiboReadSideProjection(
    getHistoryIdentityProjectionInput(formalSignals, identityContext),
  );
}

export function buildCanonicalResetHistoryContext(
  data: NoticeBackedHistoryData | null | undefined,
  options: CanonicalResetHistoryContextOptions,
): CanonicalResetHistoryContext {
  const displayStaticHistory = options.displayStaticHistory ?? options.defaultStaticHistory;
  const dynamicStaticHistory = options.dynamicStaticHistory ?? [];
  if (options.metrics) options.metrics.noticeBackedHistoryInputBuilds += 1;
  const inputs = getNoticeBackedHistoryInputs(data);
  const formalSignals = (data?.formal_tibo_resets ?? [])
    .filter(isFormalTiboResetSignal);
  const projection = buildIdentityProjection(
    formalSignals,
    inputs.identityContext,
    options.metrics,
  );
  const buildParts = (staticHistory: ReadonlyArray<WindowEventLike>) =>
    buildCanonicalResetHistoryParts(
      data?.formal_tibo_resets ?? [],
      inputs.noticeSignals,
      inputs.recoveryObservations,
      inputs.estimates,
      inputs.bankedSignals,
      inputs.identityContext,
      staticHistory,
      projection,
    );
  const defaultParts = buildParts(options.defaultStaticHistory);
  const displayParts = displayStaticHistory === options.defaultStaticHistory
    ? defaultParts
    : buildParts(displayStaticHistory);
  const dynamicParts = dynamicStaticHistory.length === 0
    ? buildParts(dynamicStaticHistory)
    : dynamicStaticHistory === options.defaultStaticHistory
      ? defaultParts
      : dynamicStaticHistory === displayStaticHistory
        ? displayParts
        : buildParts(dynamicStaticHistory);

  if (options.metrics) options.metrics.canonicalHistoryBuilds += 1;

  const rejectedTiboResets = data?.rejected_tibo_resets ?? [];
  const regularResetRows = data?.regular_reset_events ?? [];
  return {
    defaultStaticHistory: options.defaultStaticHistory,
    displayStaticHistory,
    dynamicStaticHistory,
    canonicalParts: {
      defaultParts,
      displayParts,
      dynamicParts,
    },
    rejectedTiboResets,
    regularResetRows,
    readSideProjection: projection,
    defaultHistory: mergeCanonicalResetHistoryParts(
      defaultParts,
      options.defaultStaticHistory,
      rejectedTiboResets,
    ),
    displayHistory: mergeCanonicalResetHistoryParts(
      displayParts,
      displayStaticHistory,
      rejectedTiboResets,
    ),
    dynamicHistory: mergeCanonicalResetHistoryParts(
      dynamicParts,
      dynamicStaticHistory,
      rejectedTiboResets,
    ),
  };
}

export function combineResetHistory(
  staticHistory: Array<WindowEventLike>,
  formalTiboResets: Array<FormalTiboResetSignal>,
  rejectedTiboResets: Array<RejectedTiboResetSignal> = [],
  _regularResetRows: Array<RegularResetEventRow> = [],
  noticeSignals: Array<TiboNoticeSignal | FormalTiboResetSignal> = [],
  recoveryObservations: Array<CodexRecoveryObservationInput> = [],
  estimates: Array<ResetExecutionEstimate> = [],
  bankedSignals: ReadonlyArray<BankedDistributionSignal> = [],
  identityContext?: TiboHistoryIdentityContext,
) {
  const parts = buildCanonicalResetHistoryParts(
    formalTiboResets,
    noticeSignals,
    recoveryObservations,
    estimates,
    bankedSignals,
    identityContext,
    staticHistory,
  );
  return mergeCanonicalResetHistoryParts(
    parts,
    staticHistory,
    rejectedTiboResets,
  );
}
