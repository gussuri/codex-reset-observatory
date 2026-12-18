import {
  LOCAL_OBSERVATION_SIGNALS,
  type LocalObservationSignal,
} from "@/data/observationSignals";
import { getPartialRecoveryHistoryItem } from "@/data/partialRecoveryHistory";
import {
  EXPECTATION_THRESHOLDS,
  LOCAL_PROBABILITY_WEIGHTS,
  RECOMMENDED_ACTION_THRESHOLDS,
  REFRESH_INTERVAL_MS,
} from "@/data/predictionWeights";
import {
  HISTORY_LIMIT,
  LOCAL_MODEL_UPDATED_AT,
  LOCAL_RESET_HISTORY,
  MANUAL_LAST_REGULAR_RESET_AT,
  MANUAL_NEXT_REGULAR_RESET_AT,
  MANUAL_NEXT_REGULAR_RESET_TIME_CONFIRMED,
  MANUAL_SCHEDULE_ANCHOR_AT,
} from "@/data/resetHistory";
import type {
  OpenAIStatusHistoryItem,
  OpenAIStatusSignals,
} from "@/lib/openaiStatus";

// 分割したモジュールから型やヘルパー、確率計算をインポート
import type { ActiveTiboSignal, HistoryRecordKind, HistorySourceKind, Locale, LocalizedString, ProbabilityLevel, RadarData, RadarDataHealth, WindowLike, WindowEventLike, RadarViewModel, CachedRadarData, PublicRadarSnapshot, PublicRadarViewModel, ResetDisplayNameRecord, ResetReasonType } from "./radar/types";
import {
  resolveDisplayExecutionTime,
  MONITOR_OBSERVED_RESET_EXECUTION_ESTIMATOR_VERSION,
  type ResetExecutionEstimate,
} from "./radar/resetExecution";
import {
  buildCanonicalResetHistoryContext,
  isNoticeBackedRecoveryEvent,
  type CanonicalHistoryBuildMetrics,
  type CanonicalResetHistoryContext,
} from "./radar/tiboHistory";
import {
  getLatestRegularScheduleAnchorAt as getLatestRegularScheduleAnchorFromEvents,
  getDueRegularResetReferenceEvents,
  REGULAR_RESET_COMPACT_NOTE,
  REGULAR_RESET_DETAILED_NOTE,
} from "./radar/regularResetSchedule";
import { isBroadResetScope, isEligibleRandomResetEvent } from "./radar/resetEligibility";
import {
  getResetDisplayNameEventKey,
  getManualResetDisplayName,
  isGenericResetDisplayTitle,
  isSafeStoredAiResetName,
  resolveJapaneseResetDisplayName,
  resolveResetDisplayTitle,
} from "./radar/resetDisplayNames";
import {
  translateUI,
  translateDynamic,
  translateExpectation,
  resolveLocalizedText,
} from "./radar/i18n";
import { isOverdueNoticePending } from "./radar/tiboTemporal";
import { resolveCodexOperationalStatusForDisplay } from "./radar/codexOperationalStatus";
import {
  probabilityToPercent,
  normalizeProbability,
  getExpectationLabel,
  getRefreshIntervalMs,
  getRefreshIntervalLabel,
  formatDateTime,
  formatDateTimeCompact,
  formatTime,
  translateStatus,
  translateAction,
  isSafeHttpUrl,
  formatDate,
  formatElapsedResetDuration,
  getCalendarDayDelta,
  getTimeZoneDay,
  formatWindowLength,
  getLatestIsoDate,
  getDateTime,
  isWithinHours,
  getHoursUntil,
  isUpcomingWithinHours,
  DISPLAY_TIME_ZONE,
  DAY_MS,
} from "./radar/helpers";
import {
  getActiveOfficialNotice,
  getLocalSignalEnvironment,
  getLocalSignalEvaluation,
  getSignalEnvironment,
  getLatestActiveLocalSignal,
  getEffectiveSignalStatus,
  isCurrentLocalSignal,
  getLocalHistoryPressure,
  getElapsedDayBoost,
  getDaysSinceLastGlobalReset,
  getCompletedResetTimestamp,
  getDisplayProbabilityReason,
  getLocalProbabilityReason,
  type DisplayElapsedDiagnostics,
  type LocalSignalEvaluation,
} from "./radar/probability";
import {
  getRecoveryResetEvents,
} from "./radar/recoveryBoundary";
import {
  buildRandomContinuousHazard,
  integrateRandomContinuousHazard,
} from "./radar/randomContinuousProbability";
import { getRandomElapsedBoundaries } from "./radar/randomElapsedProbability";
import {
  calculatePublishedProbability,
  type PublishedProbabilityCalculation,
  type PublishedProbabilityRuntime,
} from "./radar/publishedProbability";
import { integrateSurvivalConditionedHazard } from "./radar/survivalConditionedProbability";
import {
  formatOfficialNoticeSummary,
  hasResolvedOfficialNoticeSchedule,
} from "./radar/officialNoticePresentation";
import {
  getHistoricalResetPresentationCorrection,
} from "./radar/historicalResetCorrections";
import {
  inferResetCycleType,
  normalizeResetReasonType,
  type ResetReasonContext,
} from "./radar/resetReason";
import {
  normalizeRegularResetScope,
  normalizeResetScope,
} from "./radar/resetScope";
import type { CodexRecoveryObservation } from "./codexUsageRecovery";

// 再エクスポート（外部ファイルからのインポート互換性を維持）
export type { Locale, ProbabilityLevel, RadarData, WindowLike, WindowEventLike, RadarViewModel, CachedRadarData, PublicRadarSnapshot, PublicRadarViewModel };
export type {
  CanonicalResetHistoryDetails,
  HistoryRecordKind,
  HistorySourceKind,
  ResetCycleType,
  ResetReasonType,
} from "./radar/types";
export {
  probabilityToPercent,
  getExpectationLabel,
  getRefreshIntervalMs,
  getRefreshIntervalLabel,
  formatDateTime,
  isSafeHttpUrl,
};

export function getLocalRadarData({
  openAIStatus,
  checkedAt,
  calculationNow,
  dataHealth,
  activeTiboSignals = [],
  recentTiboSignals,
  timedTiboSignals,
  canonicalTiboSignals,
  formalTiboResets = [],
  rejectedTiboResets = [],
  regularResetEvents = [],
  resetDisplayNames = [],
  resetDisplayNamesHealth,
  resetExecutionEstimates = [],
  tiboFormalAdoptions = [],
  tiboFormalAdoptionsHealth,
  codexRecoveryObservation = null,
  codexRecoveryObservations = [],
}: {
  openAIStatus?: OpenAIStatusSignals | null;
  checkedAt?: string;
  calculationNow?: Date;
  dataHealth?: RadarDataHealth;
  activeTiboSignals?: RadarData["active_tibo_signals"];
  recentTiboSignals?: RadarData["recent_tibo_signals"];
  timedTiboSignals?: RadarData["timed_tibo_signals"];
  canonicalTiboSignals?: RadarData["canonical_tibo_signals"];
  formalTiboResets?: RadarData["formal_tibo_resets"];
  rejectedTiboResets?: RadarData["rejected_tibo_resets"];
  regularResetEvents?: RadarData["regular_reset_events"];
  resetDisplayNames?: RadarData["reset_display_names"];
  resetDisplayNamesHealth?: RadarData["reset_display_names_health"];
  resetExecutionEstimates?: RadarData["reset_execution_estimates"];
  tiboFormalAdoptions?: RadarData["tibo_formal_adoptions"];
  tiboFormalAdoptionsHealth?: RadarData["tibo_formal_adoptions_health"];
  codexRecoveryObservation?: CodexRecoveryObservation | null;
  codexRecoveryObservations?: RadarData["codex_recovery_observations"];
} = {}): RadarData {
  const now = calculationNow ?? new Date();
  const resolvedCheckedAt = checkedAt ?? now.toISOString();
  const updatedAt = getLocalModelUpdatedAt(openAIStatus, {
    formal_tibo_resets: formalTiboResets,
    rejected_tibo_resets: rejectedTiboResets,
    regular_reset_events: regularResetEvents,
  });

  return {
    schema_version: "local-v1",
    service: "codex-reset-observatory",
    purpose: "local-reset-observation",
    timezone: DISPLAY_TIME_ZONE,
    checked_at: resolvedCheckedAt,
    data_health: dataHealth,
    monitored_at: resolvedCheckedAt,
    updated_at: updatedAt,
    status: "none",
    window_open: false,
    openai_status_history: openAIStatus?.history ?? [],
    codex_environment: getLocalSignalEnvironment(openAIStatus, now),
    active_tibo_signals: activeTiboSignals,
    recent_tibo_signals: recentTiboSignals,
    timed_tibo_signals: timedTiboSignals,
    canonical_tibo_signals: canonicalTiboSignals,
    formal_tibo_resets: formalTiboResets,
    rejected_tibo_resets: rejectedTiboResets,
    regular_reset_events: regularResetEvents,
    reset_display_names: resetDisplayNames,
    reset_display_names_health: resetDisplayNamesHealth,
    reset_execution_estimates: resetExecutionEstimates,
    tibo_formal_adoptions: tiboFormalAdoptions,
    tibo_formal_adoptions_health: tiboFormalAdoptionsHealth,
    codex_usage_recovery: codexRecoveryObservation,
    codex_recovery_observations: codexRecoveryObservations,
  };
}

export type RadarCalculationContext = {
  source: RadarData | null;
  canonicalHistoryContext: CanonicalResetHistoryContext;
  cachedViewModelComputations?: {
    calculationNowTime: number;
    signalEvaluationOverride?: LocalSignalEvaluation;
    publishedAdaptiveRegimeSurvivalAdoptionAt?: string | null;
    publishedAdaptiveRegimeSurvivalReadoptionAt?: string | null;
    publishedAdaptiveRegimeSurvivalV3AdoptionAt?: string | null;
    publishedProbabilityRuntime?: PublishedProbabilityRuntime;
    signalEvaluation: LocalSignalEvaluation;
    activeOfficialNotice: ReturnType<typeof getActiveOfficialNotice>;
    displayOfficialNotice: ReturnType<typeof getActiveOfficialNotice>;
    probabilityOfficialNotice: ReturnType<typeof getActiveOfficialNotice>;
    probabilityCalculation: PublishedProbabilityCalculation;
    randomElapsedDiagnostics: DisplayElapsedDiagnostics | null;
  };
};

function getRandomElapsedDisplayDiagnostics(
  source: RadarData | null,
  calculationNow: Date,
  canonicalHistoryContext: CanonicalResetHistoryContext,
  publishedCalculation: PublishedProbabilityCalculation,
): DisplayElapsedDiagnostics | null {
  if (publishedCalculation.source === "survival-conditioned") {
    const survival = publishedCalculation.survivalConditioned;
    const hazard = survival?.hazard;
    const randomElapsedHours = survival?.survival.randomElapsedHours;
    if (
      hazard &&
      Number.isFinite(hazard.longTermHazardPerHour) &&
      hazard.longTermHazardPerHour > 0 &&
      typeof randomElapsedHours === "number" &&
      Number.isFinite(randomElapsedHours) &&
      randomElapsedHours >= 0 &&
      survival.survival.historySupportValid &&
      !survival.survival.fallbackUsed
    ) {
      return {
        bins: [],
        globalLambdaPerHour: hazard.longTermHazardPerHour,
        integrateHazard: (startHour, horizonHours) => {
          const probability = integrateSurvivalConditionedHazard(
            hazard,
            startHour,
            horizonHours,
          );
          if (!Number.isFinite(probability) || probability < 0 || probability >= 1) return null;
          return -Math.log1p(-probability);
        },
      };
    }
  }

  const boundaries = getRecoveryResetEvents(
    source,
    calculationNow,
    LOCAL_RESET_HISTORY,
    canonicalHistoryContext,
  );
  const randomBoundaries = getRandomElapsedBoundaries(boundaries);
  if (randomBoundaries.length === 0) return null;

  const hazard = buildRandomContinuousHazard(randomBoundaries, calculationNow);
  if (
    !Number.isFinite(hazard.globalLambdaPerHour) ||
    hazard.globalLambdaPerHour <= 0 ||
    !Number.isFinite(hazard.integrationStepHours) ||
    hazard.integrationStepHours <= 0
  ) {
    return null;
  }

  return {
    bins: [],
    globalLambdaPerHour: hazard.globalLambdaPerHour,
    integrateHazard: (startHour, horizonHours) => {
      const probability = integrateRandomContinuousHazard(hazard, startHour, horizonHours);
      if (!Number.isFinite(probability) || probability < 0 || probability >= 1) return null;
      return -Math.log1p(-probability);
    },
  };
}

function getAutoResolvedHistoryItems(): Array<WindowEventLike> {
  const autoResolvedSignals = LOCAL_OBSERVATION_SIGNALS.filter(
    (sig) => sig.type === "official_notice" && getEffectiveSignalStatus(sig) === "resolved" && !sig.skipAutoHistoryMerge,
  );

  return autoResolvedSignals.map((sig): WindowEventLike => {
    let title = "臨時リセット";
    if (sig.id.includes("regular") || sig.title.includes("定期") || sig.keywords?.includes("weekly") || sig.keywords?.includes("定期")) {
      title = "定期リセット";
    } else if (sig.title.includes("補償") || sig.title.includes("障害") || sig.title.includes("詫び") || sig.keywords?.includes("補償") || sig.keywords?.includes("詫び")) {
      title = "詫びリセット";
    }

    return {
      id: sig.id,
      recordKind: "confirmed_global",
      title,
      kind: "reset_completed",
      status: "closed",
      opened_at: sig.observedAt,
      closed_at: sig.expectedAt ?? sig.observedAt,
      completed_at: sig.expectedAt ?? sig.observedAt,
      window_minutes: 0,
      window_human: sig.title.includes("任意") || sig.title.includes("マニュアル") ? "任意リセット配布" : "リセット実施",
      scope: "全有料プラン",
      summary: sig.title,
      source_url: sig.source ?? null,
    };
  });
}

export function createRadarCalculationContext(
  data: RadarData | null,
  now: Date,
  metrics?: CanonicalHistoryBuildMetrics,
): RadarCalculationContext {
  const raw = unwrapRadarData(data);
  const canonicalHistoryContext = buildCanonicalResetHistoryContext(raw, {
    defaultStaticHistory: LOCAL_RESET_HISTORY,
    displayStaticHistory: [...LOCAL_RESET_HISTORY, ...getAutoResolvedHistoryItems()],
    dynamicStaticHistory: [],
    metrics,
  });

  if (!raw) return { source: raw, canonicalHistoryContext };

  const latestAnchorAt = getLatestRegularScheduleAnchorFromEvents(
    canonicalHistoryContext.displayHistory,
    now,
  );
  if (!latestAnchorAt) return { source: raw, canonicalHistoryContext };

  const projectedReferences = getDueRegularResetReferenceEvents(now, latestAnchorAt);
  if (projectedReferences.length === 0) return { source: raw, canonicalHistoryContext };

  const existingIds = new Set(canonicalHistoryContext.displayHistory.map((item) => item.id));
  return {
    source: raw,
    canonicalHistoryContext: {
      ...canonicalHistoryContext,
      displayHistory: [
        ...canonicalHistoryContext.displayHistory,
        ...projectedReferences.filter((item) => !existingIds.has(item.id)),
      ],
    },
  };
}

export function getRadarViewModel(
  data: RadarData | null,
  locale: Locale = "ja",
  limitHistory: boolean = true,
  signalEvaluationOverride?: LocalSignalEvaluation,
  calculationNow: Date = new Date(),
  calculationContext?: RadarCalculationContext,
  publishedAdaptiveRegimeSurvivalAdoptionAt?: string | null,
  publishedProbabilityRuntime?: PublishedProbabilityRuntime,
  publishedAdaptiveRegimeSurvivalReadoptionAt?: string | null,
  publishedAdaptiveRegimeSurvivalV3AdoptionAt?: string | null,
): RadarViewModel {
  const resolvedCalculationContext = calculationContext ?? createRadarCalculationContext(data, calculationNow);
  const source = resolvedCalculationContext.source;
  const canonicalHistoryContext = resolvedCalculationContext.canonicalHistoryContext;

  const cached = resolvedCalculationContext.cachedViewModelComputations;
  const isCacheHit = Boolean(
    cached &&
    cached.calculationNowTime === calculationNow.getTime() &&
    cached.signalEvaluationOverride === signalEvaluationOverride &&
    cached.publishedAdaptiveRegimeSurvivalAdoptionAt === publishedAdaptiveRegimeSurvivalAdoptionAt &&
    cached.publishedAdaptiveRegimeSurvivalReadoptionAt === publishedAdaptiveRegimeSurvivalReadoptionAt &&
    cached.publishedAdaptiveRegimeSurvivalV3AdoptionAt === publishedAdaptiveRegimeSurvivalV3AdoptionAt &&
    cached.publishedProbabilityRuntime === publishedProbabilityRuntime,
  );

  let signalEvaluation: LocalSignalEvaluation;
  let activeOfficialNotice: ReturnType<typeof getActiveOfficialNotice>;
  let displayOfficialNotice: ReturnType<typeof getActiveOfficialNotice>;
  let probabilityOfficialNotice: ReturnType<typeof getActiveOfficialNotice>;

  if (isCacheHit && cached) {
    signalEvaluation = cached.signalEvaluation;
    activeOfficialNotice = cached.activeOfficialNotice;
    displayOfficialNotice = cached.displayOfficialNotice;
    probabilityOfficialNotice = cached.probabilityOfficialNotice;
  } else {
    signalEvaluation =
      signalEvaluationOverride ?? getLocalSignalEvaluation(source, calculationNow, LOCAL_OBSERVATION_SIGNALS, canonicalHistoryContext);
    activeOfficialNotice = getActiveOfficialNotice(
      source,
      signalEvaluation.latestResetAt,
      calculationNow,
      LOCAL_OBSERVATION_SIGNALS,
      null,
      false,
      false,
      canonicalHistoryContext,
    );
    // Only the public notice panel ignores the classification score.
    displayOfficialNotice = getActiveOfficialNotice(
      source,
      signalEvaluation.latestResetAt,
      calculationNow,
      LOCAL_OBSERVATION_SIGNALS,
      null,
      false,
      false,
      canonicalHistoryContext,
      false,
      { ignoreOfficialConfidenceForDisplay: true },
    );
    probabilityOfficialNotice = getActiveOfficialNotice(
      source,
      signalEvaluation.latestResetAt,
      calculationNow,
      LOCAL_OBSERVATION_SIGNALS,
      null,
      false,
      false,
      canonicalHistoryContext,
      true,
    );
  }

  const observedLatestWindow = getLatestWindow(source);
  const observedHistory = getRecentHistory(
    source,
    locale,
    limitHistory,
    canonicalHistoryContext,
    calculationNow,
  );
  const latestCompletedLocalWindow = getLatestCompletedLocalWindow(
    source,
    canonicalHistoryContext,
    calculationNow,
  );
  const regularResetForecast = getRegularResetForecast(
    locale,
    source,
    calculationNow,
    canonicalHistoryContext,
  );

  let probabilityCalculation: PublishedProbabilityCalculation;
  let randomElapsedDiagnostics: DisplayElapsedDiagnostics | null;

  if (isCacheHit && cached) {
    probabilityCalculation = cached.probabilityCalculation;
    randomElapsedDiagnostics = cached.randomElapsedDiagnostics;
  } else {
    probabilityCalculation = calculatePublishedProbability(source, {
      now: calculationNow,
      signalEvaluation,
      activeOfficialNotice: probabilityOfficialNotice,
      regularResetExpectedAt: regularResetForecast.expectedAt,
      canonicalHistoryContext,
      publishedAdaptiveRegimeSurvivalAdoptionAt,
      publishedAdaptiveRegimeSurvivalReadoptionAt,
      publishedAdaptiveRegimeSurvivalV3AdoptionAt,
    }, { skipShadowAuditsWhenAdopted: true, ...publishedProbabilityRuntime });
    randomElapsedDiagnostics = getRandomElapsedDisplayDiagnostics(
      source,
      calculationNow,
      canonicalHistoryContext,
      probabilityCalculation,
    );

    resolvedCalculationContext.cachedViewModelComputations = {
      calculationNowTime: calculationNow.getTime(),
      signalEvaluationOverride,
      publishedAdaptiveRegimeSurvivalAdoptionAt,
      publishedAdaptiveRegimeSurvivalReadoptionAt,
      publishedAdaptiveRegimeSurvivalV3AdoptionAt,
      publishedProbabilityRuntime,
      signalEvaluation,
      activeOfficialNotice,
      displayOfficialNotice,
      probabilityOfficialNotice,
      probabilityCalculation,
      randomElapsedDiagnostics,
    };
  }

  const displayProbabilityCalculation = randomElapsedDiagnostics
    ? { ...probabilityCalculation, randomElapsedDiagnostics }
    : probabilityCalculation;
  const probability12h = probabilityCalculation.probability12h;
  const probability24h = probabilityCalculation.probability24h;
  const probability48h = probabilityCalculation.probability48h;
  const probability72h = probabilityCalculation.probability72h;
  const predictionLevel = getExpectationLabel(
    { p24h: probability24h, p48h: probability48h },
    locale,
  );
  const latestWindow =
    (observedLatestWindow && getHistoryRecordKind(observedLatestWindow) === "confirmed_global"
      ? observedLatestWindow
      : undefined) ?? latestCompletedLocalWindow;
  const activeWindow = getDisplayResetNotice(
    getActiveWindow(
      displayOfficialNotice,
      locale,
      signalEvaluation.latestResetAt,
      calculationNow,
    ),
  );
  const recentHistory = addPersonalResetEventsToHistory(
    observedHistory,
    locale,
    limitHistory
  );

  return {
    status: translateStatus(
      getString(source, ["status", "current_window.state"]),
      source?.window_open,
      locale
    ),
    expectation: predictionLevel ?? getExpectationLabel({ p24h: probability24h, p48h: probability48h }, locale),
    probability12h,
    probability24h,
    probability48h,
    probability72h,
    action: getRecommendedAction(
      activeOfficialNotice?.id === displayOfficialNotice?.id
        ? activeWindow
        : getActiveWindow(activeOfficialNotice, locale, signalEvaluation.latestResetAt, calculationNow),
      probability24h,
      locale,
    ),
    lastUpdated:
      source?.checked_at ??
      source?.monitored_at ??
      source?.updated_at ??
      source?.prediction?.updated_at ??
      null,
    regularResetForecast,
    activeWindow,
    reasoningSummary: getLocalProbabilityReason(
      source,
      probability24h,
      probability48h,
      locale,
      signalEvaluation,
      probabilityOfficialNotice,
      true,
      calculationNow,
      probability12h,
      probability72h,
      canonicalHistoryContext,
    ),
    displayReasoningSummary: getDisplayProbabilityReason(
      source,
      probability24h,
      probability48h,
      locale,
      signalEvaluation,
      activeOfficialNotice,
      calculationNow,
      displayProbabilityCalculation,
      canonicalHistoryContext,
    ),
    codexOperationalStatus: resolveCodexOperationalStatusForDisplay(
      source?.codex_environment?.codex_operational_status,
      [
        ...(source?.recent_tibo_signals ?? []),
        ...(source?.active_tibo_signals ?? []),
      ],
      calculationNow,
    ),
    latestWindow: {
      kind: isRegularResetWindow(latestWindow) ? "regular" : "observed",
      recordKind: latestWindow ? getHistoryRecordKind(latestWindow) : undefined,
      title: getHistoryDisplayTitle(source, latestWindow ?? {}, locale),
      summary: latestWindow?.summary
        ? resolveLocalizedText(latestWindow.summary, locale)
        : (locale === "en" ? "No summary is available." : locale === "zh" ? "未能获取概要。" : "概要は取得できていません。"),
      scopeLabel: latestWindow?.scopeLabel ? translateDynamic(latestWindow.scopeLabel, locale) : undefined,
      scope: translateDynamic(latestWindow?.scope, locale),
      openedAt: latestWindow?.opened_at ?? null,
      closedAt:
        latestWindow?.closed_at ??
        latestWindow?.completed_at ??
        latestWindow?.opened_at ??
        null,
      windowLabel: latestWindow?.windowLabel ? translateDynamic(latestWindow.windowLabel, locale) : undefined,
      windowLength: latestWindow?.window_human
        ? translateDynamic(latestWindow.window_human, locale)
        : formatWindowLength(latestWindow?.window_minutes, locale),
      source: getEventSource(latestWindow ?? {}),
      sourceKind: getHistorySourceKind(latestWindow ?? {}),
    },
    recentHistory,
  };
}

export function getLatestRegularScheduleAnchorAt(
  data?: RadarData | null,
  now: Date = new Date(),
  canonicalHistoryContext?: CanonicalResetHistoryContext,
): string | null {
  const source = unwrapRadarData(data ?? null);
  const resolvedContext = canonicalHistoryContext ?? createRadarCalculationContext(source, now).canonicalHistoryContext;
  return getLatestRegularScheduleAnchorFromEvents(
    resolvedContext.displayHistory,
    now,
  );
}

function getRegularResetForecast(
  locale: Locale = "ja",
  data?: RadarData | null,
  now: Date = new Date(),
  canonicalHistoryContext?: CanonicalResetHistoryContext,
) {
  // Anchor the shared schedule only to a completed canonical global forced reset.
  const autoLatestResetAt = getLatestRegularScheduleAnchorAt(data, now, canonicalHistoryContext);

  const unknownLabel = locale === "en" ? "Unknown" : locale === "zh" ? "未知" : "不明";
  const remainingUnknown = locale === "en" ? "Unknown remaining" : locale === "zh" ? "剩余时间未知" : "残り不明";

  // A weekly reference is not proof that a global or personal quota recovered.
  const lastCompletedAt = autoLatestResetAt;
  const current = now;

  const nextRegularReset = autoLatestResetAt
    ? getNextRegularResetDate(new Date(autoLatestResetAt), current)
    : null;

  if (!nextRegularReset) {
    return {
      date: unknownLabel,
      time: null,
      remaining: remainingUnknown,
      sourceResetAt: null,
      expectedAt: null,
      lastCompletedAt: null,
      remainingDays: null,
      isNoticeWindow: false,
    };
  }

  const remainingDays = getCalendarDayDelta(nextRegularReset, current);

  const remainingMs = Math.max(0, nextRegularReset.getTime() - current.getTime());
  const remainingDuration = formatElapsedResetDuration(remainingMs, locale);
  const remainingText = locale === "en"
    ? `${remainingDuration} remaining`
    : locale === "zh"
      ? `剩余${remainingDuration}`
      : `残り${remainingDuration}`;

  const bcp47 = locale === "en" ? "en-US" : locale === "zh" ? "zh-CN" : "ja-JP";
  const formattedDate = new Intl.DateTimeFormat(bcp47, {
    year: "numeric",
    month: locale === "en" ? "short" : "2-digit",
    day: locale === "en" ? "numeric" : "2-digit",
    timeZone: DISPLAY_TIME_ZONE,
  }).format(nextRegularReset);

  return {
    date: formattedDate,
    time: formatTime(nextRegularReset),
    remaining: remainingText,
    sourceResetAt: autoLatestResetAt,
    expectedAt: nextRegularReset.toISOString(),
    lastCompletedAt,
    remainingDays,
    isNoticeWindow: remainingMs <= 72 * 60 * 60 * 1000,
  };
}

function getLatestDate(...values: Array<Date | null | undefined>) {
  return values
    .filter((value): value is Date => Boolean(value))
    .sort((a, b) => b.getTime() - a.getTime())[0];
}

function rollRegularResetForward(
  manualReset: Date | null,
  current: Date,
) {
  if (!manualReset) {
    return {
      nextReset: null,
      lastCompletedAt: null,
    };
  }

  let nextReset = new Date(manualReset);
  let lastCompletedAt: Date | null = null;

  while (nextReset.getTime() <= current.getTime()) {
    lastCompletedAt = nextReset;
    nextReset = new Date(nextReset.getTime() + 7 * DAY_MS);
  }

  return {
    nextReset,
    lastCompletedAt,
  };
}

function getNextRegularResetDate(reset: Date, now: Date) {
  const elapsed = now.getTime() - reset.getTime();
  const occurrenceIndex = Math.max(1, Math.floor(elapsed / (7 * DAY_MS)) + 1);
  return new Date(reset.getTime() + occurrenceIndex * 7 * DAY_MS);
}

function getDisplayResetNotice(
  officialWindow: RadarViewModel["activeWindow"],
): RadarViewModel["activeWindow"] {
  return officialWindow;
}

function addPersonalResetEventsToHistory(
  history: RadarViewModel["recentHistory"],
  _locale: Locale = "ja",
  limit: boolean = true,
) {
  const result = [...history].sort((a, b) => getHistorySortTime(b) - getHistorySortTime(a));
  return limit ? result.slice(0, HISTORY_LIMIT) : result;
}

function getLatestCompletedLocalWindow(
  data?: RadarData | null,
  canonicalHistoryContext?: CanonicalResetHistoryContext,
  now: Date = new Date(),
): WindowLike | undefined {
  const globalHistory = canonicalHistoryContext?.displayHistory ?? getCombinedResetHistory(data);
  const nowTime = now.getTime();

  return globalHistory
    .filter((item) => {
      const completedAt = getCompletedResetAt(item);
      const completedTime = completedAt ? getDateTime(completedAt) : 0;
      return completedTime > 0 && completedTime <= nowTime &&
        (getHistoryRecordKind(item) === "confirmed_global" ||
          getHistoryRecordKind(item) === "regular_completed");
    })
    .sort((a, b) => {
      const aTime = getDateTime(getCompletedResetAt(a));
      const bTime = getDateTime(getCompletedResetAt(b));
      return bTime - aTime;
    })
    .at(0);
}

function getHistorySortTime(
  item: Pick<RadarViewModel["recentHistory"][number], "date" | "resetAt" | "signalAt">,
) {
  const value = item.resetAt ?? item.date ?? item.signalAt ?? null;

  if (!value) {
    return 0;
  }

  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function getHistoryDedupeKey(item: WindowEventLike): string | null {
  const stableId = item.id?.trim() || item.guid?.trim();
  return stableId ? `event:${stableId}` : null;
}

function getHistoryTiboTweetIds(item: WindowLike) {
  return Array.from(new Set([
    ...(item.sourceTweetIds ?? []),
    item.source_url?.match(/\/status\/(\d+)/i)?.[1] ?? null,
  ].filter((value): value is string => Boolean(value))));
}

function getResetExecutionEstimateForHistoryItem(
  data: RadarData | null,
  item: WindowLike,
): ResetExecutionEstimate | null {
  const estimates = data?.reset_execution_estimates ?? [];
  if (estimates.length === 0) return null;

  const eventKey = getResetDisplayNameEventKey(item);
  const tweetIds = new Set(getHistoryTiboTweetIds(item));
  return estimates.find((estimate) =>
    (eventKey !== null && estimate.resetEventKey === eventKey) ||
    estimate.tiboSourceTweetIds.some((tweetId) => tweetIds.has(tweetId)),
  ) ?? null;
}

function getHistoryExecutionPresentation(
  data: RadarData | null,
  item: WindowLike,
  canonicalResetAt: string | null,
) {
  if (!canonicalResetAt) {
    return { resetAt: null, executionTimePrecision: null } as const;
  }

  if (item.executionTimePrecision === "announcement_fallback") {
    return {
      resetAt: canonicalResetAt,
      executionTimePrecision: item.executionTimePrecision,
    } as const;
  }

  const estimate = getResetExecutionEstimateForHistoryItem(data, item);
  const tweetIds = getHistoryTiboTweetIds(item);
  if (!estimate && tweetIds.length === 0) {
    return { resetAt: canonicalResetAt, executionTimePrecision: null } as const;
  }

  // BANKED history already carries the observed execution time in its
  // completed/closed fields. Keep that Monitor observation visible even when
  // the persisted estimate does not have a recoverable observation window.
  if (item.recordKind === "banked_distribution" && estimate) {
    return {
      resetAt: canonicalResetAt,
      executionTimePrecision: estimate.executionTimePrecision ?? null,
    } as const;
  }

  const decision = resolveDisplayExecutionTime({
    resetEventKey: getResetDisplayNameEventKey(item) ?? item.id ?? "history-event",
    tiboAnnouncedAt: estimate?.tiboAnnouncedAt ?? canonicalResetAt,
    tiboPrimaryTweetId: estimate?.tiboPrimaryTweetId ?? tweetIds[0] ?? "",
    tiboSourceTweetIds: estimate?.tiboSourceTweetIds ?? tweetIds,
    persistedEstimate: estimate,
  });

  return {
    resetAt: decision.displayExecutionAt ?? canonicalResetAt,
    executionTimePrecision: decision.executionTimePrecision,
  } as const;
}

function toPlainText(value: LocalizedString | null | undefined): string {
  if (!value) return "";
  if (typeof value === "object") {
    return [value.ja, value.en, value.zh].filter(Boolean).join(" ");
  }
  return value;
}

function getHistoryText(item: WindowLike & { kind?: string }) {
  return `${toPlainText(item.title)} ${toPlainText(item.summary)} ${item.window_human ?? ""} ${item.scope ?? ""}`.toLowerCase();
}

function getHistoryReasonContext(item: WindowLike & { kind?: string }): ResetReasonContext {
  return {
    recordKind: item.recordKind,
    cycleType: item.details?.cycleType,
    reasonType: item.details?.reasonType,
    title: toPlainText(item.title) || null,
    summary: toPlainText(item.summary) || null,
    windowHuman: item.window_human,
    scope: item.scope ?? item.details?.scope,
    details: item.details,
  };
}

function getMonitorOnlyExecutionEstimate(
  data: RadarData | null | undefined,
  item: WindowLike,
) {
  const estimate = getResetExecutionEstimateForHistoryItem(data ?? null, item);
  if (
    !estimate ||
    estimate.estimatorVersion !== MONITOR_OBSERVED_RESET_EXECUTION_ESTIMATOR_VERSION ||
    estimate.executionTimeSource !== "usage_observation" ||
    Boolean(estimate.tiboPrimaryTweetId) ||
    Boolean(estimate.officialNoticeTweetId) ||
    estimate.tiboSourceTweetIds.length > 0
  ) {
    return null;
  }

  return estimate;
}

const CANONICAL_HISTORY_REASON_BY_EVENT_KEY: Partial<Record<string, ResetReasonType>> = {
  "usage-reset-41c8ec4e-f752-4e5b-b685-4af67a1e6925": "詫びリセット",
  "banked-reset-2097752790177370535": "詫びリセット",
  "tibo-reset-2098685367058612394": "詫びリセット",
  "local-codex-sweet-dreams-reset-2026-09-12": "詫びリセット",
};

function getCanonicalHistoryReasonType(item: WindowLike & { kind?: string }) {
  const eventKey = getResetDisplayNameEventKey(item);
  return eventKey ? CANONICAL_HISTORY_REASON_BY_EVENT_KEY[eventKey] : undefined;
}

function getHistoryReasonTypeValue(item: WindowLike & { kind?: string }) {
  const canonicalReason = getCanonicalHistoryReasonType(item);
  if (canonicalReason) return canonicalReason;

  const inferredReason = normalizeResetReasonType(getHistoryReasonContext(item));
  if (inferredReason) return inferredReason;
  return undefined;
}

const REGULAR_RESET_SCOPE = "任意リセット未使用アカウント";
const REGULAR_RESET_SUMMARY =
  "通常の1週間サイクルのタイミングで、Codexの利用上限リセットが実施されました。";
const REGULAR_RESET_NOTE =
  "前回のリセット後にCodex / Workを初めて使用した時点から、1週間後に定期リセットが行われます。任意リセットを使用した場合も、任意リセット後の初使用から1週間後となるため、この表示時刻とはずれる場合があります。";
const BANKED_RESET_METHOD = "任意リセット権配布";
function isRegularHistoryItem(item: WindowLike) {
  if (isWeeklyRegularReference(item)) return false;
  if (item.recordKind === "regular_completed") return true;
  if (item.recordKind === "reference") {
    return Boolean(
      item.details?.cycleType === "定期リセット" &&
        (item.closed_at || item.completed_at) &&
        !isPendingResetNotice(item),
    );
  }
  return item.details?.cycleType === "定期リセット";
}

function isWeeklyRegularReference(item: WindowLike) {
  return item.recordKind === "reference" &&
    item.id?.startsWith("weekly-regular-reference-") === true &&
    item.details?.cycleType === "定期リセット";
}

function getRegularResetMethod(item: WindowLike) {
  return item.details?.resetMethod || "強制リセット";
}

function getRegularResetScope(item: WindowLike, resetMethod: string) {
  const explicitScope = item.details?.scope ?? item.scope;
  if (explicitScope !== undefined) {
    return normalizeRegularResetScope(explicitScope);
  }

  return resetMethod === BANKED_RESET_METHOD ? "全有料プラン" : REGULAR_RESET_SCOPE;
}

function getRegularResetSummary(item: WindowLike, resetMethod: string) {
  if (resetMethod === BANKED_RESET_METHOD && item.details?.note) {
    return item.details.note;
  }

  return REGULAR_RESET_SUMMARY;
}

export function getHistoryRecordKind(item: WindowLike): HistoryRecordKind {
  if (
    item.recordKind === "confirmed_global" ||
    item.recordKind === "banked_distribution" ||
    item.recordKind === "reference" ||
    item.recordKind === "regular_completed"
  ) {
    return item.recordKind;
  }

  const resetMethod = item.details?.resetMethod ?? "";
  if (
    resetMethod === "任意リセット権配布" ||
    item.id?.includes("banked-reset") ||
    item.id?.includes("reset-credit") ||
    item.id?.includes("reset-button")
  ) {
    return "banked_distribution";
  }

  if (item.id?.includes("regular-reset")) {
    return "reference";
  }

  // Missing or unknown classifications must not become confirmed history.
  return "reference";
}

export function getHistorySourceKind(item: WindowLike): HistorySourceKind {
  if (item.sourceKind) {
    return item.sourceKind;
  }

  const source = getEventSource(item);
  if (!source) {
    return "none";
  }

  try {
    const url = new URL(source);
    const hostname = url.hostname.toLowerCase();
    if (hostname === "status.openai.com") {
      return "official_status";
    }
    if ((hostname === "x.com" || hostname === "twitter.com") && /\/status\/\d+/i.test(url.pathname)) {
      return "direct_post";
    }
    if (hostname === "x.com" || hostname === "twitter.com") {
      const segments = url.pathname.split("/").filter(Boolean);
      if (segments.length === 1) {
        return "profile";
      }
    }
  } catch {
    return "none";
  }

  return "none";
}

function getHistoryCycleType(item: WindowLike & { kind?: string }, locale: Locale) {
  return translateDynamic(inferResetCycleType(getHistoryReasonContext(item)), locale);
}

function getHistoryReasonType(
  item: WindowLike & { kind?: string },
  locale: Locale,
) {
  const reason = getHistoryReasonTypeValue(item);
  return reason ? translateDynamic(reason, locale) : "";
}

function getHistoryResetMethod(item: WindowLike & { kind?: string }, locale: Locale) {
  const text = getHistoryText(item);

  if (text.includes("定期") || text.includes("weekly") || text.includes("1週間サイクル")) {
    return translateDynamic("利用上限更新", locale);
  }

  if (
    text.includes("任意") ||
    text.includes("manual reset") ||
    text.includes("banked reset") ||
    text.includes("credit") ||
    text.includes("配布")
  ) {
    return translateDynamic("任意リセット権配布", locale);
  }

  if (
    item.kind === "reset_completed" ||
    item.kind === "window_closed" ||
    item.closed_at ||
    item.completed_at ||
    text.includes("強制") ||
    text.includes("forced") ||
    text.includes("hard reset") ||
    text.includes("フルリセット") ||
    text.includes("reset")
  ) {
    return translateDynamic("強制リセット", locale);
  }

  return translateDynamic("不明", locale);
}

function getHistoricalBankedHistoryCorrection(item: WindowLike) {
  return getHistoricalResetPresentationCorrection({
    recordKind: getHistoryRecordKind(item),
    eventKey: getResetDisplayNameEventKey(item),
    officialNoticeTweetId: item.officialNoticeTweetId,
    sourceTweetIds: getHistoryTiboTweetIds(item),
  });
}

export type HistoryNoticePresentation = "announcement" | "teaser" | "none";

const ANNOUNCEMENT_HISTORY_NOTICE_TYPES = new Set([
  "公式予告あり",
  "公式告知あり",
  "告知投稿あり",
  "予告あり",
]);

export function getHistoryNoticePresentation(
  noticeType: string | null | undefined,
): HistoryNoticePresentation {
  const normalizedNoticeType = noticeType?.trim();
  if (!normalizedNoticeType) return "none";
  if (ANNOUNCEMENT_HISTORY_NOTICE_TYPES.has(normalizedNoticeType)) {
    return "announcement";
  }
  if (normalizedNoticeType === "匂わせ投稿あり") {
    return "teaser";
  }
  return "none";
}

function getHistoryDetails(
  data: RadarData | null,
  item: WindowLike & { kind?: string },
  locale: Locale,
): NonNullable<RadarViewModel["recentHistory"][number]["details"]> {
  if (isRegularHistoryItem(item)) {
    const resetMethod = getRegularResetMethod(item);
    const scope = getRegularResetScope(item, resetMethod);
    const note = resetMethod === BANKED_RESET_METHOD
      ? getRegularResetSummary(item, resetMethod)
      : REGULAR_RESET_NOTE;

    return {
      cycleType: translateDynamic("定期リセット", locale),
      reasonType: translateDynamic("定期更新", locale),
      resetMethod: translateDynamic(resetMethod, locale),
      scope: scope ? translateDynamic(scope, locale) : "",
      noticeToExecution: "",
      noticeType: undefined,
      note: resolveLocalizedText(note, locale),
    };
  }

  if (item.details) {
    const historyCorrection = getHistoricalBankedHistoryCorrection(item);
    const reason = getHistoryReasonTypeValue(item);
    const eventMetadata = getSafeEventMetadataRecord(data, item);
    const metadataReason = eventMetadata?.event_reason_type === "詫びリセット" ||
      eventMetadata?.event_reason_type === "ご祝儀リセット"
      ? eventMetadata.event_reason_type
      : null;
    const scope = isWeeklyRegularReference(item)
      ? item.details.scope ?? item.scope
      : normalizeResetScope(item.details.scope ?? item.scope);
    const metadataScope = normalizeResetScope(eventMetadata?.event_scope);
    const noticeType = historyCorrection?.displayNoticeType ?? item.details.noticeType;
    const noticePresentation = historyCorrection?.hideAnnouncementTiming
      ? "none"
      : getHistoryNoticePresentation(noticeType);
    const storedNoticeToExecution = item.details.noticeToExecution?.trim();
    return {
      cycleType: translateDynamic(item.details.cycleType, locale),
      reasonType: historyCorrection
        ? translateDynamic(historyCorrection.reasonType, locale)
        : translateDynamic(metadataReason ?? reason ?? "", locale),
      resetMethod: translateDynamic(item.details.resetMethod, locale),
      scope: isWeeklyRegularReference(item)
        ? scope ? translateDynamic(scope, locale) : ""
        : historyCorrection?.displayScope
        ? translateDynamic(historyCorrection.displayScope, locale)
        : metadataScope
        ? translateDynamic(metadataScope, locale)
        : scope ? translateDynamic(scope, locale) : "",
      noticeToExecution: noticePresentation === "none" ||
        !storedNoticeToExecution ||
        isZeroNoticeToExecution(storedNoticeToExecution)
        ? ""
        : translateDynamic(storedNoticeToExecution, locale),
      noticeType: noticePresentation === "announcement"
        ? translateUI("historyNoticeAnnouncementValue", locale)
        : noticePresentation === "teaser"
          ? translateUI("historyNoticeTeaserValue", locale)
          : undefined,
      note: historyCorrection
        ? translateUI(historyCorrection.noteTranslationKey, locale)
        : getLocalizedEventMetadataText(eventMetadata, "note", locale) ??
          (item.details.note
          ? resolveLocalizedText(item.details.note, locale)
          : null),
    };
  }

  const historyCorrection = getHistoricalBankedHistoryCorrection(item);
  const eventMetadata = getSafeEventMetadataRecord(data, item);
  const normalizedScope = normalizeResetScope(item.scope);
  const metadataScope = normalizeResetScope(eventMetadata?.event_scope);
  const scope = normalizedScope ? translateDynamic(normalizedScope, locale) : "";

  return {
    cycleType: getHistoryCycleType(item, locale),
    reasonType: historyCorrection
      ? translateDynamic(historyCorrection.reasonType, locale)
      : getHistoryReasonType(item, locale),
    resetMethod: getHistoryResetMethod(item, locale),
    scope: historyCorrection?.displayScope
      ? translateDynamic(historyCorrection.displayScope, locale)
      : metadataScope ? translateDynamic(metadataScope, locale) : scope,
    noticeToExecution: "",
    noticeType: undefined,
    note: historyCorrection
      ? translateUI(historyCorrection.noteTranslationKey, locale)
      : getLocalizedEventMetadataText(eventMetadata, "note", locale) ??
        getLocalizedEventMetadataText(eventMetadata, "summary", locale) ??
        (item.summary ? resolveLocalizedText(item.summary, locale) : null),
  };
}

function getResetTypes(
  data: RadarData | null,
  item: WindowLike & { kind?: string },
  locale: Locale = "ja",
) {
  const isCompleted = Boolean(
    item.kind === "reset_completed" ||
      item.kind === "window_closed" ||
      item.closed_at ||
      item.completed_at ||
      item.recordKind === "confirmed_global" ||
      item.recordKind === "banked_distribution" ||
      item.recordKind === "regular_completed",
  );
  if (isCompleted) {
    const eventMetadata = getSafeEventMetadataRecord(data, item);
    const reason = eventMetadata?.event_reason_type === "詫びリセット" ||
      eventMetadata?.event_reason_type === "ご祝儀リセット"
      ? eventMetadata.event_reason_type
      : getHistoryReasonTypeValue(item);
    return reason ? [translateDynamic(reason, locale)] : [];
  }

  const text = `${toPlainText(item.title)} ${toPlainText(item.summary)}`.toLowerCase();

  const types: Array<string> = [];

  if (text.includes("1週間サイクル") || text.includes("定期") || text.includes("weekly")) {
    types.push(translateDynamic("定期リセット", locale));
  }

  if (
    text.includes("可靠性") ||
    text.includes("补偿") ||
    text.includes("compensation") ||
    text.includes("reliability") ||
    text.includes("incident") ||
    text.includes("障害") ||
    text.includes("補償") ||
    text.includes("rate limit") ||
    text.includes("レート制限")
  ) {
    types.push(translateDynamic("詫びリセット", locale));
  }

  if (
    text.includes("庆祝") ||
    text.includes("celebration") ||
    text.includes("5m") ||
    text.includes("500 万") ||
    text.includes("500万") ||
    text.includes("記念") ||
    text.includes("milestone")
  ) {
    types.push(translateDynamic("ご祝儀リセット", locale));
  }

  if (item.kind === "window_opened" || item.status === "open") {
    types.push(translateDynamic("予告付き臨時リセット", locale));
  }

  if (!item.closed_at && !item.completed_at && item.kind !== "reset_completed") {
    types.push(translateDynamic("コミュニティ予測", locale));
  }

  if (types.length === 0) {
    types.push(translateDynamic("その他", locale));
  }

  return Array.from(new Set(types));
}

function getEventSource(item: WindowLike) {
  if (item.source) {
    return item.source;
  }

  if (item.source_url) {
    return item.source_url;
  }

  if (item.link) {
    return item.link;
  }

  return item.sources?.find((source) => source.url)?.url ?? null;
}

function translateEventStatus(value: string | undefined, locale: Locale = "ja") {
  switch (value) {
    case "reset_completed":
      return translateDynamic("リセット実施", locale);
    case "window_opened":
      return translateDynamic("予告検知", locale);
    case "window_closed":
    case "closed":
      return translateDynamic("終了", locale);
    case "open":
      return translateDynamic("予告中", locale);
    default:
      return value ? translateDynamic(value, locale) : (locale === "en" ? "Unknown" : locale === "zh" ? "未知" : "不明");
  }
}

function isPendingResetNotice(item: WindowLike & { kind?: string }) {
  return Boolean(
    (item.kind === "window_opened" || item.status === "open") &&
      !item.closed_at &&
      !item.completed_at,
  );
}

function getLocalModelUpdatedAt(
  openAIStatus?: OpenAIStatusSignals | null,
  data?: RadarData | null,
) {
  const candidates = [
    LOCAL_MODEL_UPDATED_AT,
    openAIStatus?.updatedAt,
    ...LOCAL_OBSERVATION_SIGNALS.map((signal) => signal.observedAt),
    ...getCombinedResetHistory(data).flatMap((item) => [
      item.closed_at,
      item.completed_at,
      item.opened_at,
      item.date,
    ]),
  ];

  return getLatestIsoDate(candidates) ?? LOCAL_MODEL_UPDATED_AT;
}

function getLatestWindow(data: RadarData | null): WindowLike | undefined {
  if (!data) {
    return undefined;
  }

  const direct = [
    data.recent_windows?.[0],
    data.window,
    data.last_window,
    data.latest_reset,
    data.last_reset,
    data.latest_window,
    getObject<WindowLike>(data, ["latestReset", "lastReset", "lastWindow"]),
  ].find((item) => item?.title);

  if (direct) {
    return direct;
  }

  const events = data.prediction?.probability_history?.events;
  const latestEvent = events
    ?.filter((event) => event.title)
    .slice()
    .reverse()
    .find((event) =>
      ["reset_completed", "window_closed", "window_opened"].includes(
        event.kind ?? "",
      ),
    );

  return latestEvent;
}

function unwrapRadarData(data: RadarData | null): RadarData | null {
  if (!data) {
    return null;
  }

  return data.data ?? data.result ?? data.current ?? data;
}

function getResetDisplayNameRecord(
  data: RadarData | null | undefined,
  item: WindowEventLike | undefined,
): ResetDisplayNameRecord | null {
  if (!item) return null;
  const eventKey = getResetDisplayNameEventKey(item);
  const records = data?.reset_display_names ?? [];
  const directRecord = eventKey
    ? records.find((record) => record.event_key === eventKey)
    : undefined;
  if (directRecord) return directRecord;

  // A Monitor-backed event can be merged with a Tibo source event for public
  // history. Resolve the display metadata through that estimate so the
  // canonical Monitor event name remains visible after source enrichment.
  const estimate = getResetExecutionEstimateForHistoryItem(data ?? null, item);
  return estimate
    ? records.find((record) => record.event_key === estimate.resetEventKey) ?? null
    : null;
}

function isStaticHistoryItem(item: WindowEventLike) {
  const stableKey = item.id?.trim() || item.guid?.trim();
  return Boolean(stableKey && LOCAL_RESET_HISTORY.some((entry) => {
    const entryKey = entry.id?.trim() || entry.guid?.trim();
    return entryKey === stableKey;
  }));
}

function getSafeEventMetadataRecord(
  data: RadarData | null | undefined,
  item: WindowEventLike,
) {
  const record = getResetDisplayNameRecord(data, item);
  if (
    !record ||
    record.event_metadata_status !== "success" ||
    isStaticHistoryItem(item) ||
    isRegularHistoryItem(item) ||
    getHistoryRecordKind(item) === "reference"
  ) {
    return null;
  }
  return record;
}

function getLocalizedEventMetadataText(
  record: ResetDisplayNameRecord | null,
  field: "summary" | "note",
  locale: Locale,
) {
  if (!record) return null;
  const key = `event_${field}_${locale}` as const;
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function getHistoryDisplayTitle(
  data: RadarData | null | undefined,
  item: WindowEventLike,
  locale: Locale,
) {
  const record = getResetDisplayNameRecord(data, item);

  const localizedManualName = getManualResetDisplayName(record, locale);
  if (localizedManualName) return localizedManualName;

  // Manual names are stored in Japanese. Reuse them for other locales only
  // when the normal dynamic dictionary has a matching localized title.
  const manualName = record?.manual_name_ja?.trim();
  if (manualName) {
    const localizedManualName = translateDynamic(manualName, locale);
    if (locale === "ja" || localizedManualName !== manualName) {
      return localizedManualName;
    }
  }

  const historyCorrection = getHistoricalBankedHistoryCorrection(item);
  if (historyCorrection) {
    return translateUI(historyCorrection.titleTranslationKey, locale);
  }

  if (typeof item.title === "object" && item.title !== null) {
    const localized = item.title[locale]?.trim();
    if (localized) return localized;
    if (!isGenericResetDisplayTitle(item.title) || !isSafeStoredAiResetName(record)) {
      return resolveLocalizedText(item.title, locale) || "ランダムリセット";
    }
  }

  if (locale !== "ja" && isGenericResetDisplayTitle(item.title) && isSafeStoredAiResetName(record)) {
    const localizedName = locale === "en" ? record?.ai_name_en : record?.ai_name_zh;
    if (localizedName?.trim()) return localizedName.trim();
  }

  if (isNoticeBackedRecoveryEvent(item)) {
    const japaneseTitle = resolveJapaneseResetDisplayName(item, record);
    return japaneseTitle === "全体リセット完了"
      ? translateUI("noticeBackedRecoveryTitle", locale)
      : translateDynamic(japaneseTitle, locale);
  }

  return translateDynamic(resolveResetDisplayTitle(item, record, locale), locale);
}

function getString(
  source: Record<string, unknown> | null | undefined,
  paths: string[],
) {
  const value = getValue(source, paths);
  return typeof value === "string" ? value : undefined;
}

function getObject<T>(
  source: Record<string, unknown> | null | undefined,
  paths: string[],
) {
  const value = getValue(source, paths);
  return value && typeof value === "object" ? (value as T) : undefined;
}

function getValue(
  source: Record<string, unknown> | null | undefined,
  paths: string[],
) {
  if (!source) {
    return undefined;
  }

  for (const path of paths) {
    const value = path.split(".").reduce<unknown>((current, key) => {
      if (!current || typeof current !== "object") {
        return undefined;
      }

      return (current as Record<string, unknown>)[key];
    }, source);

    if (value !== undefined && value !== null) {
      return value;
    }
  }

  return undefined;
}

function isZeroNoticeToExecution(value: string) {
  const normalized = value.trim().toLowerCase();
  const withoutQualifier = normalized.replace(/[（(][^）)]*[）)]$/, "");
  return /^(?:0\s*(?:分|分钟|m|min(?:ute)?s?))$/.test(withoutQualifier);
}

function getRecentHistory(
  data: RadarData | null,
  locale: Locale = "ja",
  limit: boolean = true,
  canonicalHistoryContext?: CanonicalResetHistoryContext,
  now: Date = new Date(),
) {
  const seen = new Set<string>();
  const nowTime = now.getTime();
  const items = (canonicalHistoryContext?.displayHistory ?? getCombinedResetHistory(data))
    .filter((item): item is WindowEventLike => Boolean(item?.title))
    .filter((item) => {
      const completedAt = getCompletedResetAt(item);
      if (!completedAt) return true;
      const completedTime = getDateTime(completedAt);
      return completedTime === 0 || completedTime <= nowTime;
    })
    .filter((item) => {
      const dedupeKey = getHistoryDedupeKey(item);

      if (!dedupeKey) return true;
      if (seen.has(dedupeKey)) return false;

      seen.add(dedupeKey);
      return true;
    });

  const partialRecovery = getPartialRecoveryHistoryItem(locale, nowTime);
  const result: RadarViewModel["recentHistory"] = items
    .filter((item) => !partialRecovery || (item.id ?? item.guid) !== partialRecovery.key)
    .map((item, rawIndex) => {
      const isRegular = isRegularHistoryItem(item);
      const isWeeklyReference = isWeeklyRegularReference(item);
      const isPendingNotice = isPendingResetNotice(item);
      const canonicalResetAt = isPendingNotice
        ? null
        : item.closed_at ?? item.completed_at ?? item.opened_at ?? null;
      const executionPresentation = getHistoryExecutionPresentation(
        data,
        item,
        canonicalResetAt,
      );
      const resetAt = executionPresentation.resetAt;
      const stableKey = item.id?.trim() ? item.id : item.guid?.trim() ? item.guid : null;
      const key = stableKey ?? `history-fallback:${rawIndex}`;
      const historyCorrection = getHistoricalBankedHistoryCorrection(item);
      const source = historyCorrection?.hideSource
        ? null
        : historyCorrection?.sourceTweetId
          ? `https://x.com/thsottiaux/status/${historyCorrection.sourceTweetId}`
          : getEventSource(item);
      const recordKind = getHistoryRecordKind(item);
      const sourceKind = historyCorrection?.hideSource ? "none" : getHistorySourceKind(item);
      const resetMethod = isRegular ? getRegularResetMethod(item) : null;
      const regularSummary = isRegular
        ? getRegularResetSummary(item, resetMethod ?? "強制リセット")
        : null;
      const monitorOnly = getMonitorOnlyExecutionEstimate(data, item) !== null;
      const resetTypes = isRegular
        ? [translateDynamic("定期更新", locale)]
        : getResetTypes(data, item, locale);
      const details = getHistoryDetails(data, item, locale);
      const noticeType = historyCorrection?.displayNoticeType ?? item.details?.noticeType;
      const noticePresentation = historyCorrection?.hideAnnouncementTiming
        ? "none"
        : getHistoryNoticePresentation(noticeType);
      const signalTime = item.opened_at ? new Date(item.opened_at).getTime() : Number.NaN;
      const resetTime = resetAt ? new Date(resetAt).getTime() : Number.NaN;
      const hasPriorNotice = !isRegular &&
        !monitorOnly &&
        !historyCorrection?.hideAnnouncementTiming &&
        noticePresentation !== "none" &&
        Number.isFinite(signalTime) &&
        Number.isFinite(resetTime) &&
        signalTime < resetTime;

      return {
        key,
        recordKind,
        title: isRegular || isWeeklyReference
          ? translateDynamic("定期リセット", locale)
          : getHistoryDisplayTitle(data, item, locale),
        resetType: resetTypes[0],
        resetTypes,
        status: isWeeklyReference
          ? translateDynamic("参考日時", locale)
          : isRegular
          ? translateDynamic("リセット実施", locale)
          : translateEventStatus(item.kind ?? item.status, locale),
        details,
        date: item.date ?? resetAt ?? item.opened_at,
        signalAt: hasPriorNotice ? item.opened_at ?? null : null,
        resetAt,
        executionTimePrecision: isRegular ? null : executionPresentation.executionTimePrecision,
        signalLabel: hasPriorNotice ? translateUI("historyAnnouncementTime", locale) : "",
        resetLabel: isWeeklyReference
          ? translateDynamic("参考日時", locale)
          : isPendingNotice
          ? translateDynamic("実施予定", locale)
          : translateDynamic("実施", locale),
        scope: details.scope ?? "",
        windowLabel: isPendingNotice ? translateDynamic("予告内容", locale) : undefined,
        windowLength: item.window_human
          ? translateDynamic(item.window_human, locale)
          : formatWindowLength(item.window_minutes, locale),
        source: isRegular ? null : source,
        sourceKind: isRegular ? "none" : sourceKind,
        summary: isWeeklyReference
          ? resolveLocalizedText(item.summary, locale)
          : isRegular
          ? resolveLocalizedText(regularSummary ?? REGULAR_RESET_SUMMARY, locale)
          : getLocalizedEventMetadataText(
              getSafeEventMetadataRecord(data, item),
              "summary",
              locale,
            ) ?? (item.summary ? resolveLocalizedText(item.summary, locale) : null),
      };
    });
  if (partialRecovery) result.push(partialRecovery);
  result.sort((a, b) => getHistorySortTime(b) - getHistorySortTime(a));

  const regularCycleLabel = translateDynamic("定期リセット", locale);
  const bankedMethodLabel = translateDynamic("任意リセット権配布", locale);
  let assignedLatestRegularNote = false;
  const annotated = result.map((item) => {
    const isRegularScheduleItem =
      item.details?.cycleType === regularCycleLabel &&
      item.details?.resetMethod !== bankedMethodLabel;
    if (!isRegularScheduleItem) return item;

    const noteText = assignedLatestRegularNote
      ? REGULAR_RESET_COMPACT_NOTE[locale]
      : REGULAR_RESET_DETAILED_NOTE[locale];
    assignedLatestRegularNote = true;
    return {
      ...item,
      details: {
        ...item.details!,
        note: noteText,
      },
      ...(item.key.startsWith("weekly-regular-reference-")
        ? { summary: noteText }
        : {}),
    };
  });

  return limit ? annotated.slice(0, HISTORY_LIMIT) : annotated;
}

function getActiveWindow(
  officialNotice: ReturnType<typeof getActiveOfficialNotice>,
  locale: Locale = "ja",
  latestResetAt?: string | Date | null,
  now: Date = new Date(),
): RadarViewModel["activeWindow"] {
  const active = Boolean(officialNotice);
  const openedAt = officialNotice?.observedAt ?? null;
  const expectedAt = officialNotice?.expectedAt ?? null;
  const expectedEndAt = officialNotice?.expectedEndAt ?? null;
  const source = officialNotice?.source ?? null;
  const hasTrustedSchedule = officialNotice
    ? hasResolvedOfficialNoticeSchedule(officialNotice)
    : false;
  const displayExpectedAt = hasTrustedSchedule ? expectedAt : null;
  const displayExpectedEndAt = hasTrustedSchedule ? expectedEndAt : null;
  const displayExpectedPrecision = hasTrustedSchedule
    ? officialNotice?.temporalPrecision ?? null
    : null;
  const displayExpectedTimeZone = hasTrustedSchedule
    ? officialNotice?.temporalTimezone ?? null
    : null;

  const noticeResolution = officialNotice ? {
    status: officialNotice.temporalResolutionStatus ?? "unresolved",
    temporalPrecision: officialNotice.temporalPrecision ?? "unknown",
    expectedStartAt: officialNotice.expectedAt,
    expectedEndAt: officialNotice.expectedEndAt,
    isDeadline: officialNotice.isDeadline,
    temporalExpression: officialNotice.text,
    sourceStartAt: officialNotice.observedAt,
  } : null;

  const isOverduePending = isOverdueNoticePending(noticeResolution, latestResetAt, now);
  const overdueText = isOverduePending ? translateUI("overdueNoticePendingText", locale) : null;

  if (active) {
    return {
      active,
      kind: "official",
      noticeKind: officialNotice?.isBankedDistribution ? "banked" : "forced",
      label: officialNotice?.isBankedDistribution
        ? translateUI("bankedNoticeLabel", locale)
        : translateUI("activeNoticeLabel", locale),
      summary: formatOfficialNoticeSummary({
        ...(officialNotice ?? {}),
        isBankedDistribution: officialNotice?.isBankedDistribution,
      }, locale),
      openedAt,
      expectedAt: displayExpectedAt,
      expectedEndAt: displayExpectedEndAt,
      expectedPrecision: displayExpectedPrecision,
      expectedTimeZone: displayExpectedTimeZone,
      isDeadlineStartEstimated: officialNotice?.isDeadlineStartEstimated === true,
      source,
      sourceLabel: translateDynamic(officialNotice?.sourceLabel ?? "Codexに表示あり", locale),
      isOverduePending,
      overdueText,
    };
  }

  return {
    active,
    kind: "none",
    label: translateUI("noNoticeLabel", locale),
    summary: locale === "en"
      ? "At this moment, there are no official reset notices detected."
      : locale === "zh"
        ? "目前未检测到官方重置预告。"
        : "現時点で、このサイトで確認した公式リセット予告はありません。",
    openedAt,
    expectedAt,
    expectedEndAt,
    expectedPrecision: null,
    expectedTimeZone: null,
    isDeadlineStartEstimated: false,
    source,
    sourceLabel: null,
    isOverduePending: false,
    overdueText: null,
  };
}

function getRecommendedAction(
  activeWindow: RadarViewModel["activeWindow"],
  probability24h: number | undefined,
  locale: Locale = "ja",
) {
  if (activeWindow.active) {
    if (activeWindow.noticeKind === "banked") {
      return locale === "en"
        ? "A BANKED Reset can be used at any time; you do not need to use up your Codex quota."
        : locale === "zh"
          ? "BANKED 重置可在任意时间使用，无需为了重置而用完 Codex 的使用额度。"
          : "BANKEDリセットは任意のタイミングで使えるため、Codexの使用量を無理に使い切る必要はありません。";
    }
    return locale === "en"
      ? "An official reset notice is active. Prioritize using up your remaining quota or plan your work ahead."
      : locale === "zh"
        ? "官方重置预告已发布。请优先在重置前使用剩余额度，或提前调整重要工作的安排。"
        : "公式リセット予告が出ています。リセット前に残り枠を使うか、重要な作業を前倒しする判断を優先してください。";
  }

  const normalized =
    typeof probability24h === "number" ? normalizeProbability(probability24h) : 0;

  if (normalized >= RECOMMENDED_ACTION_THRESHOLDS.high) {
    return locale === "en"
      ? "High reset probability within the next 12 to 48 hours. While not an official notice yet, checking the status before heavy tasks is recommended."
      : locale === "zh"
        ? "预计未来 12 至 48 小时内有较高重置可能。虽然尚未发布官方预告，但在执行繁重任务前确认最新状况会更为稳妥。"
        : "12〜48時間以内の見込みが高い状態です。まだ公式予告ではありませんが、重い作業の前に最新状況を確認すると安心です。";
  }

  if (normalized >= RECOMMENDED_ACTION_THRESHOLDS.medium) {
    return locale === "en"
      ? "Reset probability is slightly elevated. Consider watching the status and quota while carrying out non-urgent heavy tasks."
      : locale === "zh"
        ? "重置的可能性略高。建议边观察剩余额度和最新信息，边安排非紧急的大型任务。"
        : "リセットの可能性はやや高めです。急ぎでない大きな作業は、残り枠と最新情報を見ながら進めるのがおすすめです。";
  }

  if (normalized >= RECOMMENDED_ACTION_THRESHOLDS.watch) {
    return locale === "en"
      ? "Moderate probability. No official notices; continue with your work while checking status updates every few hours."
      : locale === "zh"
        ? "中等期望度。由于没有官方预告，可在继续进行常规工作的同时，每隔几小时确认一次状态变化。"
        : "中程度の見立てです。公式予告はないため、必要な作業は進めながら、数時間おきに変化を確認してください。";
  }

  return locale === "en"
    ? "Low reset probability. You can proceed with your tasks as usual."
    : locale === "zh"
      ? "重置概率较低。您可以照常进行各项工作。"
      : "リセットの可能性は低いです。通常通り作業を進めて問題ありません。";
}

function isRegularResetWindow(value: WindowLike | undefined) {
  return Boolean(value?.id?.startsWith("regular-reset-") || toPlainText(value?.title).includes("定期"));
}

export function getCompletedResetAt(item: WindowEventLike) {
  if (isPendingResetNotice(item) || item.status === "active") {
    return null;
  }

  if (item.closed_at || item.completed_at) {
    return item.closed_at ?? item.completed_at ?? null;
  }

  return item.kind === "reset_completed" ? item.opened_at ?? item.date ?? null : null;
}

export function getRandomResetHeatmapEventTimes(
  data: RadarData | null | undefined,
  now: Date = new Date(),
  canonicalHistoryContext?: CanonicalResetHistoryContext,
) {
  const nowTime = now.getTime();
  if (!Number.isFinite(nowTime)) return [];

  return (canonicalHistoryContext?.displayHistory ?? getCombinedResetHistory(data)).flatMap((item) => {
    const completedAt = getCompletedResetAt(item);
    const completedTime = completedAt ? new Date(completedAt).getTime() : null;
    if (!isEligibleRandomResetEvent(item, completedTime, nowTime)) {
      return [];
    }

    return [new Date(completedTime!).toISOString()];
  });
}

function getCombinedResetHistory(data?: RadarData | null): Array<WindowEventLike> {
  return [...buildCanonicalResetHistoryContext(data, {
    defaultStaticHistory: LOCAL_RESET_HISTORY,
    displayStaticHistory: [...LOCAL_RESET_HISTORY, ...getAutoResolvedHistoryItems()],
    dynamicStaticHistory: [],
  }).displayHistory];
}

/** Single canonical history entry point for bounded server-side reconcilers. */
export function getCanonicalResetHistoryForDisplayNameReconciliation(
  data?: RadarData | null,
) {
  return getCombinedResetHistory(data);
}
