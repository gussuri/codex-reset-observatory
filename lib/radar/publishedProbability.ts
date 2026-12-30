import {
  ADAPTIVE_REGIME_SURVIVAL_MODEL_VERSION,
  ADAPTIVE_REGIME_SURVIVAL_V3_MODEL_VERSION,
  BROAD_BANKED_RANDOM_CLOCK_V2_MODEL_VERSION,
  CALIBRATED_SHADOW_MODEL_VERSION,
  NEXT_GENERATION_B_MODEL_VERSION,
  NEXT_GENERATION_B_POST_RESET_AGE_MODEL_VERSION,
  NEXT_GENERATION_SELECTIVE_CALIBRATION_MODEL_VERSION,
  PUBLISHED_PROBABILITY_B_MODEL_ADOPTION_AT,
  PUBLISHED_ELAPSED_MODEL_OPTIONS,
  PUBLISHED_PROBABILITY_ADOPTION_AT,
  PUBLISHED_PROBABILITY_HISTORICAL_V4_ADOPTION_AT,
  PUBLISHED_PROBABILITY_PREVIOUS_ADOPTION_AT,
  PUBLISHED_PROBABILITY_V4_ROLLBACK_AT,
  PUBLISHED_BROAD_BANKED_V2_ADOPTION_AT,
  PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_ADOPTION_AT,
  PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_READOPTION_AT,
  PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_V3_ADOPTION_AT,
  PUBLISHED_SURVIVAL_CONDITIONED_ADOPTION_AT,
  PUBLISHED_SURVIVAL_CONDITIONED_RESTORATION_AT,
  PUBLISHED_RAW_CONTINUOUS_18_54_ADOPTION_AT,
  RANDOM_BANDWIDTH_TRUNCATION_SHADOW_CHALLENGER_MODEL_VERSION,
  PUBLISHED_RECENCY_HALF_LIFE_DAYS,
  PUBLISHED_STABLE_FALLBACK_MODEL_VERSION,
  RECENCY_H30_PROBABILITY_MODEL_VERSION,
} from "@/data/shadowProbabilityConfig";
import {
  type MajorModelReleaseAdjustment,
} from "@/data/majorModelReleases";
import type {
  ActiveOfficialNotice,
  LocalSignalEvaluation,
  ProbabilityCalculationAudit,
} from "./probability";
import {
  getActiveOfficialNotice,
  getLocalProbabilityCalculation,
  getProbabilityEligibleOfficialNotice,
} from "./probability";
import {
  derive12hFrom24hProbability,
  derive72hFrom48hProbability,
  calculateShadowProbability,
  type ShadowProbabilityResult,
} from "./shadowProbability";
import {
  calculateCalibratedShadowProbability,
  type CalibratedShadowProbabilityResult,
} from "./calibratedShadowProbability";
import {
  calculateNextGenerationBPostResetAgeCandidate,
  calculateNextGenerationBProbability,
  calculateNextGenerationSelectiveCalibrationProbability,
  type NextGenerationBResult,
  type NextGenerationCalibrationRow,
  type NextGenerationTrainingReadStatus,
} from "./nextGenerationProbability";
import { calculateRegimeElapsedProbability } from "./regimeElapsedProbability";
import { calculateRecencyWeightedShadowProbability } from "./recencyWeightedProbability";
import {
  calculateRandomContinuousBandwidthShadowPair,
  type RandomBandwidthTruncationShadowPair,
} from "./randomContinuousBandwidthShadow";
import {
  calculateBroadBankedRandomContinuousShadow,
  type BroadBankedRandomContinuousShadowResult,
} from "./broadBankedRandomContinuousShadow";
import {
  calculateAdaptiveRegimeSurvivalProbability,
  calculateAdaptiveRegimeSurvivalV3Probability,
  isValidAdaptiveRegimeSurvivalPrediction,
  isValidAdaptiveRegimeSurvivalV3Prediction,
  type AdaptiveRegimeSurvivalProbabilityResult,
  type AdaptiveRegimeSurvivalV3ProbabilityResult,
} from "./adaptiveRegimeSurvivalProbability";
import {
  calculateSurvivalConditionedProbability,
  isValidSurvivalConditionedPrediction,
  type SurvivalConditionedProbabilityResult,
} from "./survivalConditionedProbability";
import type { RadarData, WindowEventLike } from "./types";
import type { CanonicalResetHistoryContext } from "./tiboHistory";
import { getLastRecoveryResetAt } from "./recoveryBoundary";
import { applyResetPauseAdjustment, type ResetPauseAdjustment } from "./resetPauseProbability";

export type PublishedProbabilitySource =
  | "calibrated"
  | "adaptive-regime-survival"
  | "survival-conditioned"
  | "broad-banked-raw-continuous"
  | "raw-continuous"
  | "stable-shadow-fallback"
  | "legacy-shadow-fallback"
  | "heuristic-fallback";

export type PublishedProbabilityRuntime = {
  logFallback?: boolean;
  survivalConditionedCalculator?: typeof calculateSurvivalConditionedProbability;
  adaptiveRegimeSurvivalCalculator?: typeof calculateAdaptiveRegimeSurvivalProbability;
  adaptiveRegimeSurvivalV3Calculator?: typeof calculateAdaptiveRegimeSurvivalV3Probability;
  skipShadowAuditsWhenAdopted?: boolean;
};
export type PublishedProbabilityFallbackReason =
  | "next_generation_b_exception"
  | "next_generation_b_invalid_prediction"
  | "calibrated_exception"
  | "calibrated_fallback"
  | "calibrated_invalid_prediction"
  | "stable_shadow_exception"
  | "stable_shadow_invalid_prediction"
  | "shadow_exception"
  | "shadow_invalid_prediction"
  | "broad_banked_v2_exception"
  | "broad_banked_v2_invalid_prediction"
  | "survival_conditioned_exception"
  | "survival_conditioned_invalid_prediction"
  | "adaptive_regime_survival_exception"
  | "adaptive_regime_survival_invalid_prediction"
  | "adaptive_regime_survival_v3_exception"
  | "adaptive_regime_survival_v3_invalid_prediction"
  | "raw_continuous_exception"
  | "raw_continuous_invalid_prediction";

type NextGenerationBFallbackReason = Extract<
  PublishedProbabilityFallbackReason,
  "next_generation_b_exception" | "next_generation_b_invalid_prediction"
>;

const PUBLIC_CALCULATION_INTERVAL_MS = 10 * 60 * 1000;

function parseAdoptionTime(value: string | null | undefined) {
  if (!value) return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

const PUBLISHED_PROBABILITY_PREVIOUS_ADOPTION_TIME = parseAdoptionTime(
  PUBLISHED_PROBABILITY_PREVIOUS_ADOPTION_AT,
);
const PUBLISHED_PROBABILITY_B_MODEL_ADOPTION_TIME = parseAdoptionTime(
  PUBLISHED_PROBABILITY_B_MODEL_ADOPTION_AT,
);

export type PublishedNextGenerationBModel =
  | "selective-calibration-candidate"
  | "post-reset-age-candidate"
  | "previous-b"
  | null;

export function getPublishedNextGenerationBModel(
  now: Date,
  adoptionAt: string | null | undefined = PUBLISHED_PROBABILITY_ADOPTION_AT,
): PublishedNextGenerationBModel {
  const nowTime = now.getTime();
  if (!Number.isFinite(nowTime)) return null;
  const candidateAdoptionTime = parseAdoptionTime(adoptionAt);
  if (candidateAdoptionTime !== null && nowTime >= candidateAdoptionTime) {
    return "selective-calibration-candidate";
  }
  if (
    PUBLISHED_PROBABILITY_PREVIOUS_ADOPTION_TIME !== null
    && nowTime >= PUBLISHED_PROBABILITY_PREVIOUS_ADOPTION_TIME
  ) {
    return "post-reset-age-candidate";
  }
  if (
    PUBLISHED_PROBABILITY_B_MODEL_ADOPTION_TIME !== null
    && nowTime >= PUBLISHED_PROBABILITY_B_MODEL_ADOPTION_TIME
  ) {
    return "previous-b";
  }
  return null;
}

export type PublishedProbabilityPeriod =
  | "historical-elapsed-v1"
  | "historical-v4"
  | "b-v1"
  | "b-v2"
  | "selective-v3"
  | "corrective-rollback-v4"
  | "raw-continuous-18-54"
  | "broad-banked-v2"
  | "survival-conditioned-v1"
  | "adaptive-regime-survival-v2"
  | "survival-conditioned-v1-restored"
  | "adaptive-regime-survival-v2-readopted"
  | "adaptive-regime-survival-v3";

export type PublishedProbabilityPeriodOptions = {
  historicalV4AdoptionAt?: string | null;
  bModelAdoptionAt?: string | null;
  previousModelAdoptionAt?: string | null;
  selectiveModelAdoptionAt?: string | null;
  rollbackAt?: string | null;
  rawContinuousAdoptionAt?: string | null;
  broadBankedV2AdoptionAt?: string | null;
  survivalConditionedAdoptionAt?: string | null;
  adaptiveRegimeSurvivalAdoptionAt?: string | null;
  survivalConditionedRestorationAt?: string | null;
  adaptiveRegimeSurvivalReadoptionAt?: string | null;
  adaptiveRegimeSurvivalV3AdoptionAt?: string | null;
};

function resolveBoundary<T>(value: T | undefined, fallback: T) {
  return value === undefined ? fallback : value;
}

/**
 * Classifies a saved public forecast into a boundary-defined period. The
 * period name is deliberately not derived from modelVersion alone because V4
 * is public both before B v1 and after a future corrective rollback.
 */
export function getPublishedProbabilityPeriodAt(
  value: Date | string,
  options: PublishedProbabilityPeriodOptions = {},
): PublishedProbabilityPeriod | null {
  const valueTime = typeof value === "string"
    ? parseAdoptionTime(value)
    : value.getTime();
  if (valueTime === null || !Number.isFinite(valueTime)) return null;

  const bModelAdoptionTime = parseAdoptionTime(
    resolveBoundary(options.bModelAdoptionAt, PUBLISHED_PROBABILITY_B_MODEL_ADOPTION_AT),
  );
  const historicalV4AdoptionTime = parseAdoptionTime(
    resolveBoundary(options.historicalV4AdoptionAt, PUBLISHED_PROBABILITY_HISTORICAL_V4_ADOPTION_AT),
  );
  const previousModelAdoptionTime = parseAdoptionTime(
    resolveBoundary(options.previousModelAdoptionAt, PUBLISHED_PROBABILITY_PREVIOUS_ADOPTION_AT),
  );
  const selectiveModelAdoptionTime = parseAdoptionTime(
    resolveBoundary(options.selectiveModelAdoptionAt, PUBLISHED_PROBABILITY_ADOPTION_AT),
  );
  const rollbackTime = parseAdoptionTime(
    resolveBoundary(options.rollbackAt, PUBLISHED_PROBABILITY_V4_ROLLBACK_AT),
  );
  const rawContinuousAdoptionTime = parseAdoptionTime(
    resolveBoundary(options.rawContinuousAdoptionAt, PUBLISHED_RAW_CONTINUOUS_18_54_ADOPTION_AT),
  );
  const broadBankedV2AdoptionTime = parseAdoptionTime(
    resolveBoundary(options.broadBankedV2AdoptionAt, PUBLISHED_BROAD_BANKED_V2_ADOPTION_AT),
  );
  const survivalConditionedAdoptionTime = parseAdoptionTime(
    resolveBoundary(
      options.survivalConditionedAdoptionAt,
      PUBLISHED_SURVIVAL_CONDITIONED_ADOPTION_AT,
    ),
  );
  const adaptiveRegimeSurvivalAdoptionTime = parseAdoptionTime(
    resolveBoundary(
      options.adaptiveRegimeSurvivalAdoptionAt,
      PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_ADOPTION_AT,
    ),
  );
  const survivalConditionedRestorationTime = parseAdoptionTime(
    resolveBoundary(
      options.survivalConditionedRestorationAt,
      PUBLISHED_SURVIVAL_CONDITIONED_RESTORATION_AT,
    ),
  );
  const adaptiveRegimeSurvivalReadoptionTime = parseAdoptionTime(
    options.adaptiveRegimeSurvivalReadoptionAt === undefined
      ? options.adaptiveRegimeSurvivalAdoptionAt === undefined
        ? PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_READOPTION_AT
        : null
      : options.adaptiveRegimeSurvivalReadoptionAt,
  );
  const hasOlderAdaptivePeriodOverride =
    options.adaptiveRegimeSurvivalAdoptionAt !== undefined
    || options.adaptiveRegimeSurvivalReadoptionAt !== undefined
    || options.survivalConditionedRestorationAt !== undefined
    || options.survivalConditionedAdoptionAt !== undefined;
  const adaptiveRegimeSurvivalV3AdoptionTime = parseAdoptionTime(
    options.adaptiveRegimeSurvivalV3AdoptionAt === undefined
      ? hasOlderAdaptivePeriodOverride
        ? null
        : PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_V3_ADOPTION_AT
      : options.adaptiveRegimeSurvivalV3AdoptionAt,
  );

  if (historicalV4AdoptionTime !== null && valueTime < historicalV4AdoptionTime) {
    return "historical-elapsed-v1";
  }
  if (bModelAdoptionTime !== null && valueTime < bModelAdoptionTime) {
    return "historical-v4";
  }
  if (previousModelAdoptionTime !== null && valueTime < previousModelAdoptionTime) {
    return "b-v1";
  }
  if (selectiveModelAdoptionTime === null || valueTime < selectiveModelAdoptionTime) {
    return "b-v2";
  }
  const restorationBoundaryIsValid = survivalConditionedAdoptionTime !== null
    && survivalConditionedRestorationTime !== null
    && survivalConditionedRestorationTime >= survivalConditionedAdoptionTime
    && (adaptiveRegimeSurvivalAdoptionTime === null
      || survivalConditionedRestorationTime >= adaptiveRegimeSurvivalAdoptionTime);
  const readoptionBoundaryIsValid = restorationBoundaryIsValid
    && adaptiveRegimeSurvivalReadoptionTime !== null
    && survivalConditionedRestorationTime !== null
    && adaptiveRegimeSurvivalReadoptionTime >= survivalConditionedRestorationTime;
  const v3PrecedingTime = readoptionBoundaryIsValid
    ? adaptiveRegimeSurvivalReadoptionTime
    : restorationBoundaryIsValid
      ? survivalConditionedRestorationTime
      : adaptiveRegimeSurvivalAdoptionTime ?? survivalConditionedAdoptionTime;
  const v3BoundaryIsValid = adaptiveRegimeSurvivalV3AdoptionTime !== null
    && (v3PrecedingTime === null || adaptiveRegimeSurvivalV3AdoptionTime >= v3PrecedingTime);
  if (v3BoundaryIsValid && valueTime >= adaptiveRegimeSurvivalV3AdoptionTime) {
    return "adaptive-regime-survival-v3";
  }
  if (readoptionBoundaryIsValid && valueTime >= adaptiveRegimeSurvivalReadoptionTime) {
    return "adaptive-regime-survival-v2-readopted";
  }
  if (restorationBoundaryIsValid && valueTime >= survivalConditionedRestorationTime) {
    return "survival-conditioned-v1-restored";
  }
  if (adaptiveRegimeSurvivalAdoptionTime !== null && valueTime >= adaptiveRegimeSurvivalAdoptionTime) {
    return "adaptive-regime-survival-v2";
  }
  if (survivalConditionedAdoptionTime !== null && valueTime >= survivalConditionedAdoptionTime) {
    return "survival-conditioned-v1";
  }
  if (broadBankedV2AdoptionTime !== null && valueTime >= broadBankedV2AdoptionTime) {
    return "broad-banked-v2";
  }
  if (rawContinuousAdoptionTime !== null && valueTime >= rawContinuousAdoptionTime) {
    return "raw-continuous-18-54";
  }
  if (rollbackTime !== null && valueTime >= rollbackTime) {
    return "corrective-rollback-v4";
  }
  return "selective-v3";
}

export function isPublishedV4RollbackActive(
  now: Date,
  rollbackAt: string | null | undefined = PUBLISHED_PROBABILITY_V4_ROLLBACK_AT,
  publishedModelAdoptionAt: string | null | undefined = PUBLISHED_PROBABILITY_ADOPTION_AT,
) {
  const nowTime = now.getTime();
  const rollbackTime = parseAdoptionTime(rollbackAt);
  const adoptionTime = parseAdoptionTime(publishedModelAdoptionAt);
  return Number.isFinite(nowTime)
    && rollbackTime !== null
    && adoptionTime !== null
    && rollbackTime >= adoptionTime
    && nowTime >= rollbackTime;
}

export function roundPublicProbabilityTime(now: Date) {
  const time = now.getTime();
  if (!Number.isFinite(time)) return now;
  return new Date(Math.floor(time / PUBLIC_CALCULATION_INTERVAL_MS) * PUBLIC_CALCULATION_INTERVAL_MS);
}

export type NextGenerationBPublicTrainingState = {
  trainingRows: Array<NextGenerationCalibrationRow>;
  trainingReadStatus: NextGenerationTrainingReadStatus;
  trainingRowCount?: number;
};

type RadarDataWithNextGenerationBTraining = RadarData & {
  __nextGenerationBPublicTrainingState?: NextGenerationBPublicTrainingState;
};

export function attachNextGenerationBPublicTrainingState(
  data: RadarData,
  state: NextGenerationBPublicTrainingState,
): RadarData {
  return {
    ...data,
    __nextGenerationBPublicTrainingState: state,
  } as RadarDataWithNextGenerationBTraining;
}

export function getAttachedNextGenerationBPublicTrainingState(data: RadarData | null) {
  return (data as RadarDataWithNextGenerationBTraining | null)
    ?.__nextGenerationBPublicTrainingState ?? null;
}

export type PublishedProbabilityCalculation = {
  probability12h: number;
  probability24h: number;
  probability48h: number;
  probability72h: number;
  adoptedModel: string;
  /** Internal audit selector only; public DTOs keep their existing shape. */
  publicPeriod?: PublishedProbabilityPeriod | null;
  source: PublishedProbabilitySource;
  fallbackReason: PublishedProbabilityFallbackReason | null;
  primary: ProbabilityCalculationAudit;
  nextGenerationB: NextGenerationBResult | null;
  broadBankedV2: BroadBankedRandomContinuousShadowResult | null;
  rawContinuous: RandomBandwidthTruncationShadowPair["challenger"] | null;
  calibrated: CalibratedShadowProbabilityResult | null;
  rawShadow: ShadowProbabilityResult | null;
  stableShadow: ShadowProbabilityResult | null;
  shadow: ShadowProbabilityResult | null;
  survivalConditioned?: SurvivalConditionedProbabilityResult | null;
  adaptiveRegimeSurvival?: AdaptiveRegimeSurvivalProbabilityResult | null;
  adaptiveRegimeSurvivalV3?: AdaptiveRegimeSurvivalV3ProbabilityResult | null;
  majorModelReleaseAdjustment: MajorModelReleaseAdjustment;
  resetPauseAdjustment?: ResetPauseAdjustment;
};

export function isValidNextGenerationBPrediction(
  result: Pick<NextGenerationBResult, "modelVersion" | "predictions">,
) {
  const { predictions } = result;
  return (
    (result.modelVersion === NEXT_GENERATION_B_MODEL_VERSION
      || result.modelVersion === NEXT_GENERATION_B_POST_RESET_AGE_MODEL_VERSION
      || result.modelVersion === NEXT_GENERATION_SELECTIVE_CALIBRATION_MODEL_VERSION) &&
    Number.isFinite(predictions.probability12h) &&
    Number.isFinite(predictions.probability24h) &&
    Number.isFinite(predictions.probability48h) &&
    Number.isFinite(predictions.probability72h) &&
    predictions.probability12h >= 0 &&
    predictions.probability12h <= 1 &&
    predictions.probability24h >= 0 &&
    predictions.probability24h <= 1 &&
    predictions.probability48h >= 0 &&
    predictions.probability48h <= 1 &&
    predictions.probability72h >= 0 &&
    predictions.probability72h <= 1 &&
    predictions.probability12h <= predictions.probability24h &&
    predictions.probability24h <= predictions.probability48h &&
    predictions.probability48h <= predictions.probability72h
  );
}

export function isValidRawContinuousPrediction(
  result: Pick<
    RandomBandwidthTruncationShadowPair["challenger"],
    "modelVersion" | "predictions"
  >,
) {
  return isValidModelPrediction(result, RANDOM_BANDWIDTH_TRUNCATION_SHADOW_CHALLENGER_MODEL_VERSION);
}

export function isValidBroadBankedV2Prediction(
  result: Pick<
    BroadBankedRandomContinuousShadowResult,
    "modelVersion" | "predictions"
  >,
) {
  return isValidModelPrediction(result, BROAD_BANKED_RANDOM_CLOCK_V2_MODEL_VERSION);
}

export function isValidCalibratedPrediction(
  calibrated: Pick<
    CalibratedShadowProbabilityResult,
    "modelVersion" | "probability24h" | "probability48h" | "fallbackUsed"
  >,
) {
  return (
    calibrated.modelVersion === CALIBRATED_SHADOW_MODEL_VERSION &&
    calibrated.fallbackUsed === false &&
    Number.isFinite(calibrated.probability24h) &&
    Number.isFinite(calibrated.probability48h) &&
    calibrated.probability24h >= 0 &&
    calibrated.probability24h <= 1 &&
    calibrated.probability48h >= 0 &&
    calibrated.probability48h <= 1 &&
    calibrated.probability24h <= calibrated.probability48h
  );
}

export function isValidShadowPrediction(
  shadow: Pick<ShadowProbabilityResult, "modelVersion" | "predictions">,
  modelVersion = PUBLISHED_STABLE_FALLBACK_MODEL_VERSION,
) {
  const probability12h = shadow.predictions?.probability12h;
  const probability24h = shadow.predictions?.probability24h;
  const probability48h = shadow.predictions?.probability48h;
  const probability72h = shadow.predictions?.probability72h;

  return (
    shadow.modelVersion === modelVersion &&
    Number.isFinite(probability12h) &&
    Number.isFinite(probability24h) &&
    Number.isFinite(probability48h) &&
    Number.isFinite(probability72h) &&
    probability12h >= 0 &&
    probability12h <= 1 &&
    probability24h >= 0 &&
    probability24h <= 1 &&
    probability48h >= 0 &&
    probability48h <= 1 &&
    probability72h >= 0 &&
    probability72h <= 1 &&
    probability12h <= probability24h &&
    probability24h <= probability48h &&
    probability48h <= probability72h
  );
}

function isNextGenerationBFallbackReason(
  reason: PublishedProbabilityFallbackReason | null,
): reason is NextGenerationBFallbackReason {
  return reason === "next_generation_b_exception"
    || reason === "next_generation_b_invalid_prediction";
}

function isValidModelPrediction(
  shadow: Pick<ShadowProbabilityResult, "modelVersion" | "predictions">,
  modelVersion: string,
) {
  const probability12h = shadow.predictions?.probability12h;
  const probability24h = shadow.predictions?.probability24h;
  const probability48h = shadow.predictions?.probability48h;
  const probability72h = shadow.predictions?.probability72h;

  return (
    shadow.modelVersion === modelVersion &&
    Number.isFinite(probability12h) &&
    Number.isFinite(probability24h) &&
    Number.isFinite(probability48h) &&
    Number.isFinite(probability72h) &&
    probability12h >= 0 &&
    probability12h <= 1 &&
    probability24h >= 0 &&
    probability24h <= 1 &&
    probability48h >= 0 &&
    probability48h <= 1 &&
    probability72h >= 0 &&
    probability72h <= 1 &&
    probability12h <= probability24h &&
    probability24h <= probability48h &&
    probability48h <= probability72h
  );
}

export function selectPublishedProbability(
  primary: ProbabilityCalculationAudit,
  calibrated: CalibratedShadowProbabilityResult | null,
  stableShadow: ShadowProbabilityResult | null,
  fallbackReason: PublishedProbabilityCalculation["fallbackReason"] = null,
  legacyShadow: ShadowProbabilityResult | null = null,
  rawShadow: ShadowProbabilityResult | null = null,
  nextGenerationB: NextGenerationBResult | null = null,
  selectionOptions: {
    allowNextGenerationB?: boolean;
    allowBroadBankedV2?: boolean;
    broadBankedV2?: BroadBankedRandomContinuousShadowResult | null;
    broadBankedV2FailureReason?: Extract<
      PublishedProbabilityFallbackReason,
      "broad_banked_v2_exception" | "broad_banked_v2_invalid_prediction"
    > | null;
    allowRawContinuous?: boolean;
    rawContinuous?: RandomBandwidthTruncationShadowPair["challenger"] | null;
    rawContinuousFailureReason?: Extract<
      PublishedProbabilityFallbackReason,
      "raw_continuous_exception" | "raw_continuous_invalid_prediction"
    > | null;
    allowSurvivalConditioned?: boolean;
    survivalConditioned?: SurvivalConditionedProbabilityResult | null;
    survivalConditionedFailureReason?: Extract<
      PublishedProbabilityFallbackReason,
      "survival_conditioned_exception" | "survival_conditioned_invalid_prediction"
    > | null;
    allowAdaptiveRegimeSurvival?: boolean;
    adaptiveRegimeSurvival?: AdaptiveRegimeSurvivalProbabilityResult | null;
    adaptiveRegimeSurvivalFailureReason?: Extract<
      PublishedProbabilityFallbackReason,
      "adaptive_regime_survival_exception" | "adaptive_regime_survival_invalid_prediction"
    > | null;
    allowAdaptiveRegimeSurvivalV3?: boolean;
    adaptiveRegimeSurvivalV3?: AdaptiveRegimeSurvivalV3ProbabilityResult | null;
    adaptiveRegimeSurvivalV3FailureReason?: Extract<
      PublishedProbabilityFallbackReason,
      "adaptive_regime_survival_v3_exception" | "adaptive_regime_survival_v3_invalid_prediction"
    > | null;
  } = {},
): PublishedProbabilityCalculation {
  const broadBankedV2 = selectionOptions.broadBankedV2 ?? null;
  const broadBankedV2Active = selectionOptions.allowBroadBankedV2 === true;
  const broadBankedV2FailureReason = broadBankedV2Active
    ? selectionOptions.broadBankedV2FailureReason ?? null
    : null;
  const rawContinuous = selectionOptions.rawContinuous ?? null;
  const rawContinuousActive = selectionOptions.allowRawContinuous === true;
  const rawContinuousFailureReason = rawContinuousActive
    ? selectionOptions.rawContinuousFailureReason ?? null
    : null;
  const survivalConditioned = selectionOptions.survivalConditioned ?? null;
  const survivalConditionedActive = selectionOptions.allowSurvivalConditioned === true;
  const survivalConditionedFailureReason = survivalConditionedActive
    ? selectionOptions.survivalConditionedFailureReason ?? null
    : null;
  const adaptiveRegimeSurvival = selectionOptions.adaptiveRegimeSurvival ?? null;
  const adaptiveRegimeSurvivalActive = selectionOptions.allowAdaptiveRegimeSurvival === true;
  const adaptiveRegimeSurvivalFailureReason = adaptiveRegimeSurvivalActive
    ? selectionOptions.adaptiveRegimeSurvivalFailureReason ?? null
    : null;
  const adaptiveRegimeSurvivalV3 = selectionOptions.adaptiveRegimeSurvivalV3 ?? null;
  const adaptiveRegimeSurvivalV3Active = selectionOptions.allowAdaptiveRegimeSurvivalV3 === true;
  const adaptiveRegimeSurvivalV3FailureReason = adaptiveRegimeSurvivalV3Active
    ? selectionOptions.adaptiveRegimeSurvivalV3FailureReason ?? null
    : null;
  const calibratedFallbackReason = selectionOptions.allowNextGenerationB === false
    ? calibrated && isValidCalibratedPrediction(calibrated)
      ? null
      : calibrated?.fallbackUsed
        ? "calibrated_fallback"
        : calibrated
          ? "calibrated_invalid_prediction"
          : isNextGenerationBFallbackReason(fallbackReason)
            ? "calibrated_exception"
            : fallbackReason
    : fallbackReason;
  const publicFallbackReason = adaptiveRegimeSurvivalV3Active
    ? adaptiveRegimeSurvivalV3FailureReason
      ?? adaptiveRegimeSurvivalFailureReason
      ?? survivalConditionedFailureReason
      ?? broadBankedV2FailureReason
      ?? fallbackReason
    : adaptiveRegimeSurvivalActive
    ? adaptiveRegimeSurvivalFailureReason
      ?? survivalConditionedFailureReason
      ?? broadBankedV2FailureReason
      ?? fallbackReason
    : survivalConditionedActive
    ? survivalConditionedFailureReason ?? broadBankedV2FailureReason ?? fallbackReason
    : broadBankedV2FailureReason
      ?? (rawContinuousFailureReason
      && calibrated
      && isValidCalibratedPrediction(calibrated)
      ? rawContinuousFailureReason
      : calibratedFallbackReason);

  if (
    adaptiveRegimeSurvivalV3Active
    && adaptiveRegimeSurvivalV3
    && isValidAdaptiveRegimeSurvivalV3Prediction(adaptiveRegimeSurvivalV3)
  ) {
    return {
      probability12h: adaptiveRegimeSurvivalV3.predictions.probability12h,
      probability24h: adaptiveRegimeSurvivalV3.predictions.probability24h,
      probability48h: adaptiveRegimeSurvivalV3.predictions.probability48h,
      probability72h: adaptiveRegimeSurvivalV3.predictions.probability72h,
      adoptedModel: adaptiveRegimeSurvivalV3.modelVersion,
      source: "adaptive-regime-survival",
      fallbackReason: null,
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: null,
      survivalConditioned,
      adaptiveRegimeSurvival,
      adaptiveRegimeSurvivalV3,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (
    adaptiveRegimeSurvivalActive
    && adaptiveRegimeSurvival
    && isValidAdaptiveRegimeSurvivalPrediction(adaptiveRegimeSurvival)
  ) {
    return {
      probability12h: adaptiveRegimeSurvival.predictions.probability12h,
      probability24h: adaptiveRegimeSurvival.predictions.probability24h,
      probability48h: adaptiveRegimeSurvival.predictions.probability48h,
      probability72h: adaptiveRegimeSurvival.predictions.probability72h,
      adoptedModel: adaptiveRegimeSurvival.modelVersion,
      source: "adaptive-regime-survival",
      fallbackReason: adaptiveRegimeSurvivalV3Active ? publicFallbackReason : null,
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: null,
      survivalConditioned,
      adaptiveRegimeSurvival,
      adaptiveRegimeSurvivalV3,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (
    survivalConditionedActive
    && survivalConditioned
    && isValidSurvivalConditionedPrediction(survivalConditioned)
  ) {
    return {
      probability12h: survivalConditioned.predictions.probability12h,
      probability24h: survivalConditioned.predictions.probability24h,
      probability48h: survivalConditioned.predictions.probability48h,
      probability72h: survivalConditioned.predictions.probability72h,
      adoptedModel: survivalConditioned.modelVersion,
      source: "survival-conditioned",
      fallbackReason: (adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active)
        ? publicFallbackReason
        : null,
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: null,
      survivalConditioned,
      adaptiveRegimeSurvival,
      adaptiveRegimeSurvivalV3,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (
    broadBankedV2Active
    && broadBankedV2
    && isValidBroadBankedV2Prediction(broadBankedV2)
  ) {
    return {
      probability12h: broadBankedV2.predictions.probability12h,
      probability24h: broadBankedV2.predictions.probability24h,
      probability48h: broadBankedV2.predictions.probability48h,
      probability72h: broadBankedV2.predictions.probability72h,
      adoptedModel: broadBankedV2.modelVersion,
      source: "broad-banked-raw-continuous",
      fallbackReason: (survivalConditionedActive || adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active)
        ? publicFallbackReason
        : null,
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: null,
      survivalConditioned,
      adaptiveRegimeSurvival,
      adaptiveRegimeSurvivalV3,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (
    rawContinuousActive
    && rawContinuous
    && isValidRawContinuousPrediction(rawContinuous)
  ) {
    return {
      probability12h: rawContinuous.predictions.probability12h,
      probability24h: rawContinuous.predictions.probability24h,
      probability48h: rawContinuous.predictions.probability48h,
      probability72h: rawContinuous.predictions.probability72h,
      adoptedModel: rawContinuous.modelVersion,
      source: "raw-continuous",
      fallbackReason: publicFallbackReason,
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: null,
      survivalConditioned,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (
    selectionOptions.allowNextGenerationB !== false
    && nextGenerationB
    && isValidNextGenerationBPrediction(nextGenerationB)
  ) {
    return {
      probability12h: nextGenerationB.predictions.probability12h,
      probability24h: nextGenerationB.predictions.probability24h,
      probability48h: nextGenerationB.predictions.probability48h,
      probability72h: nextGenerationB.predictions.probability72h,
      adoptedModel: nextGenerationB.modelVersion,
      source: "calibrated",
      fallbackReason: (survivalConditionedActive || adaptiveRegimeSurvivalActive || broadBankedV2Active)
        ? publicFallbackReason
        : null,
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: null,
      survivalConditioned,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (calibrated && isValidCalibratedPrediction(calibrated)) {
    return {
      probability12h: derive12hFrom24hProbability(calibrated.probability24h),
      probability24h: calibrated.probability24h,
      probability48h: calibrated.probability48h,
      probability72h: derive72hFrom48hProbability(calibrated.probability48h),
      adoptedModel: calibrated.modelVersion,
      source: "calibrated",
      fallbackReason: publicFallbackReason,
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: null,
      survivalConditioned,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (stableShadow && isValidShadowPrediction(stableShadow, PUBLISHED_STABLE_FALLBACK_MODEL_VERSION)) {
    return {
      probability12h: stableShadow.predictions.probability12h,
      probability24h: stableShadow.predictions.probability24h,
      probability48h: stableShadow.predictions.probability48h,
      probability72h: stableShadow.predictions.probability72h,
      adoptedModel: stableShadow.modelVersion,
      source: "stable-shadow-fallback",
      fallbackReason: publicFallbackReason ?? "calibrated_invalid_prediction",
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: stableShadow,
      survivalConditioned,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  if (legacyShadow && isValidModelPrediction(legacyShadow, RECENCY_H30_PROBABILITY_MODEL_VERSION)) {
    return {
      probability12h: legacyShadow.predictions.probability12h,
      probability24h: legacyShadow.predictions.probability24h,
      probability48h: legacyShadow.predictions.probability48h,
      probability72h: legacyShadow.predictions.probability72h,
      adoptedModel: legacyShadow.modelVersion,
      source: "legacy-shadow-fallback",
      fallbackReason: publicFallbackReason ?? "stable_shadow_invalid_prediction",
      primary,
      nextGenerationB,
      broadBankedV2,
      rawContinuous,
      calibrated,
      rawShadow,
      stableShadow,
      shadow: legacyShadow,
      survivalConditioned,
      majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
    };
  }

  const resolvedFallbackReason = publicFallbackReason ?? "stable_shadow_invalid_prediction";

  return {
    probability12h: derive12hFrom24hProbability(primary.probability24h),
    probability24h: primary.probability24h,
    probability48h: primary.probability48h,
    probability72h: derive72hFrom48hProbability(primary.probability48h),
    adoptedModel: primary.modelVersion,
    source: "heuristic-fallback",
    fallbackReason: resolvedFallbackReason,
    primary,
    nextGenerationB,
    broadBankedV2,
    rawContinuous,
    calibrated,
    rawShadow,
    stableShadow,
    shadow: stableShadow,
    survivalConditioned,
    majorModelReleaseAdjustment: INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT,
  };
}

const INACTIVE_MAJOR_MODEL_RELEASE_ADJUSTMENT: MajorModelReleaseAdjustment = {
  active: false,
  releaseId: null,
  displayName: null,
  releaseStartAt: null,
  phase: null,
  floor24h: null,
  floor48h: null,
  baseProbability24h: null,
  baseProbability48h: null,
  applied24h: null,
  applied48h: null,
};

function logPublishedProbabilityFallback(
  calculation: PublishedProbabilityCalculation,
) {
  if (calculation.fallbackReason === null) return;

  console.warn("[Published probability fallback]", {
    reason: calculation.fallbackReason,
    broadBankedV2ModelVersion: calculation.broadBankedV2?.modelVersion ?? null,
    broadBankedV2Policy: calculation.broadBankedV2?.randomContinuous.randomEligibilityPolicyVersion ?? null,
    survivalConditionedModelVersion: calculation.survivalConditioned?.modelVersion ?? null,
    survivalConditionedFallbackReason: calculation.survivalConditioned?.survival.fallbackReason ?? null,
    nextGenerationBModelVersion: calculation.nextGenerationB?.modelVersion ?? null,
    nextGenerationBFallbackUsed: calculation.nextGenerationB?.fallbackUsed ?? null,
    nextGenerationBFallbackReason: calculation.nextGenerationB?.fallbackReason ?? null,
    calibratedModelVersion: calculation.calibrated?.modelVersion ?? null,
    calibratedFallbackUsed: calculation.calibrated?.fallbackUsed ?? null,
    calibratedAlpha24h: calculation.calibrated?.alpha24h ?? null,
    calibratedAlpha48h: calculation.calibrated?.alpha48h ?? null,
    calibratedSampleCount24h: calculation.calibrated?.calibrationSampleCount24h ?? null,
    calibratedSampleCount48h: calculation.calibrated?.calibrationSampleCount48h ?? null,
    shadowModelVersion: calculation.shadow?.modelVersion ?? null,
    shadowConfidence: calculation.shadow?.confidence.level ?? null,
    completedIntervalCount: calculation.shadow?.confidence.completedIntervalCount ?? null,
    totalExposureDays: calculation.shadow?.confidence.totalExposureDays ?? null,
  });
}

export type PublishedProbabilityOptions = {
  now?: Date;
  signalEvaluation?: LocalSignalEvaluation;
  activeOfficialNotice?: ActiveOfficialNotice | null;
  regularResetExpectedAt?: string | null;
  staticHistory?: Array<WindowEventLike>;
  nextGenerationBTrainingRows?: Array<NextGenerationCalibrationRow>;
  nextGenerationBTrainingReadStatus?: NextGenerationTrainingReadStatus;
  /** Explicit Production switch boundary; omitted uses the committed boundary. */
  publishedModelAdoptionAt?: string | null;
  /** Future corrective rollback boundary; null keeps the current v3 selector active. */
  publishedV4RollbackAt?: string | null;
  /** Explicit future boundary for the raw 18/54 challenger adoption. */
  publishedRawContinuousAdoptionAt?: string | null;
  /** Explicit future boundary for the broad-banked v2 public adoption. */
  publishedBroadBankedV2AdoptionAt?: string | null;
  /** Explicit future boundary for the survival-conditioned public adoption. */
  publishedSurvivalConditionedAdoptionAt?: string | null;
  /** Explicit future boundary for adaptive regime survival v2 adoption. */
  publishedAdaptiveRegimeSurvivalAdoptionAt?: string | null;
  /** Explicit forward boundary restoring the frozen Survival v1 selector. */
  publishedSurvivalConditionedRestorationAt?: string | null;
  /** Explicit forward boundary re-adopting the frozen Adaptive v2 selector. */
  publishedAdaptiveRegimeSurvivalReadoptionAt?: string | null;
  /** Explicit forward boundary adopting the shrunk-tail Adaptive v3 selector. */
  publishedAdaptiveRegimeSurvivalV3AdoptionAt?: string | null;
  canonicalHistoryContext?: CanonicalResetHistoryContext;
};

export function calculatePublishedProbability(
  data: RadarData | null,
  options: PublishedProbabilityOptions = {},
  runtime: PublishedProbabilityRuntime = {},
): PublishedProbabilityCalculation {
  const attachedTraining = getAttachedNextGenerationBPublicTrainingState(data);
  const {
    nextGenerationBTrainingRows,
    nextGenerationBTrainingReadStatus,
    publishedModelAdoptionAt,
    publishedV4RollbackAt,
    publishedRawContinuousAdoptionAt,
    publishedBroadBankedV2AdoptionAt,
    publishedSurvivalConditionedAdoptionAt,
    publishedAdaptiveRegimeSurvivalAdoptionAt,
    publishedSurvivalConditionedRestorationAt,
    publishedAdaptiveRegimeSurvivalReadoptionAt,
    publishedAdaptiveRegimeSurvivalV3AdoptionAt,
    ...calculationOptions
  } = options;
  const resolvedTrainingRows = nextGenerationBTrainingRows ?? attachedTraining?.trainingRows ?? [];
  const resolvedTrainingReadStatus =
    nextGenerationBTrainingReadStatus ?? attachedTraining?.trainingReadStatus ?? "ok";
  const calculationNow = calculationOptions.now ?? new Date();
  const probabilityOfficialNotice = calculationOptions.activeOfficialNotice === undefined
    ? getActiveOfficialNotice(
        data,
        calculationOptions.signalEvaluation?.latestResetAt,
        calculationNow,
        undefined,
        null,
        false,
        false,
        calculationOptions.canonicalHistoryContext,
        true,
      )
    : getProbabilityEligibleOfficialNotice(calculationOptions.activeOfficialNotice);
  const calculationOptionsWithNow = {
    ...calculationOptions,
    now: calculationNow,
    activeOfficialNotice: probabilityOfficialNotice,
  };
  const primary = getLocalProbabilityCalculation(data, calculationOptionsWithNow);
  const roundedPublicProbabilityTime = roundPublicProbabilityTime(calculationNow);
  const calculationNowTime = calculationNow.getTime();
  const latestRecoveryBoundaryTime = Date.parse(
    getLastRecoveryResetAt(
      data,
      calculationNow,
      calculationOptions.staticHistory,
      calculationOptions.canonicalHistoryContext,
    ) ?? "",
  );
  const publicProbabilityTime = Number.isFinite(calculationNowTime) &&
      Number.isFinite(latestRecoveryBoundaryTime)
    ? new Date(Math.min(
        calculationNowTime,
        Math.max(roundedPublicProbabilityTime.getTime(), latestRecoveryBoundaryTime),
      ))
    : roundedPublicProbabilityTime;
  const publicModelOptions = {
    ...calculationOptionsWithNow,
    now: publicProbabilityTime,
  };
  const resolvedPublishedModelAdoptionAt = publishedModelAdoptionAt === undefined
    ? PUBLISHED_PROBABILITY_ADOPTION_AT
    : publishedModelAdoptionAt;
  const resolvedPublishedV4RollbackAt = publishedV4RollbackAt === undefined
    ? PUBLISHED_PROBABILITY_V4_ROLLBACK_AT
    : publishedV4RollbackAt;
  const resolvedPublishedRawContinuousAdoptionAt = publishedRawContinuousAdoptionAt === undefined
    ? PUBLISHED_RAW_CONTINUOUS_18_54_ADOPTION_AT
    : publishedRawContinuousAdoptionAt;
  const resolvedPublishedBroadBankedV2AdoptionAt = publishedBroadBankedV2AdoptionAt === undefined
    ? PUBLISHED_BROAD_BANKED_V2_ADOPTION_AT
    : publishedBroadBankedV2AdoptionAt;
  const resolvedPublishedSurvivalConditionedAdoptionAt = publishedSurvivalConditionedAdoptionAt === undefined
    ? PUBLISHED_SURVIVAL_CONDITIONED_ADOPTION_AT
    : publishedSurvivalConditionedAdoptionAt;
  const resolvedPublishedAdaptiveRegimeSurvivalAdoptionAt = publishedAdaptiveRegimeSurvivalAdoptionAt === undefined
    ? PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_ADOPTION_AT
    : publishedAdaptiveRegimeSurvivalAdoptionAt;
  const resolvedPublishedAdaptiveRegimeSurvivalReadoptionAt =
    publishedAdaptiveRegimeSurvivalReadoptionAt === undefined
      ? publishedAdaptiveRegimeSurvivalAdoptionAt === undefined
        ? PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_READOPTION_AT
        : null
      : publishedAdaptiveRegimeSurvivalReadoptionAt;
  const resolvedPublishedSurvivalConditionedRestorationAt = publishedSurvivalConditionedRestorationAt === undefined
    ? PUBLISHED_SURVIVAL_CONDITIONED_RESTORATION_AT
    : publishedSurvivalConditionedRestorationAt;
  const hasOlderAdaptiveBoundaryOverride =
    publishedAdaptiveRegimeSurvivalAdoptionAt !== undefined
    || publishedAdaptiveRegimeSurvivalReadoptionAt !== undefined
    || publishedSurvivalConditionedRestorationAt !== undefined
    || publishedSurvivalConditionedAdoptionAt !== undefined;
  const resolvedPublishedAdaptiveRegimeSurvivalV3AdoptionAt =
    publishedAdaptiveRegimeSurvivalV3AdoptionAt === undefined
      ? hasOlderAdaptiveBoundaryOverride
        ? null
        : PUBLISHED_ADAPTIVE_REGIME_SURVIVAL_V3_ADOPTION_AT
      : publishedAdaptiveRegimeSurvivalV3AdoptionAt;
  const rollbackActive = isPublishedV4RollbackActive(
    publicModelOptions.now,
    resolvedPublishedV4RollbackAt,
    resolvedPublishedModelAdoptionAt,
  );
  const nextGenerationBModel = getPublishedNextGenerationBModel(
    publicModelOptions.now,
    resolvedPublishedModelAdoptionAt,
  );

  const survivalConditionedAdoptionTime = parseAdoptionTime(
    resolvedPublishedSurvivalConditionedAdoptionAt,
  );
  const survivalConditionedActive = survivalConditionedAdoptionTime !== null
    && publicModelOptions.now.getTime() >= survivalConditionedAdoptionTime;
  const adaptiveRegimeSurvivalAdoptionTime = parseAdoptionTime(
    resolvedPublishedAdaptiveRegimeSurvivalAdoptionAt,
  );
  const survivalConditionedRestorationAdoptionTime = parseAdoptionTime(
    resolvedPublishedSurvivalConditionedRestorationAt,
  );
  const restorationBoundaryIsValid = survivalConditionedAdoptionTime !== null
    && survivalConditionedRestorationAdoptionTime !== null
    && survivalConditionedRestorationAdoptionTime >= survivalConditionedAdoptionTime
    && (adaptiveRegimeSurvivalAdoptionTime === null
      || survivalConditionedRestorationAdoptionTime >= adaptiveRegimeSurvivalAdoptionTime);
  const adaptiveRegimeSurvivalPreviouslyActive = adaptiveRegimeSurvivalAdoptionTime !== null
    && publicModelOptions.now.getTime() >= adaptiveRegimeSurvivalAdoptionTime
    && !(restorationBoundaryIsValid
      && publicModelOptions.now.getTime() >= survivalConditionedRestorationAdoptionTime);
  const adaptiveRegimeSurvivalReadoptionTime = parseAdoptionTime(
    resolvedPublishedAdaptiveRegimeSurvivalReadoptionAt,
  );
  const adaptiveRegimeSurvivalReadoptionActive = restorationBoundaryIsValid
    && adaptiveRegimeSurvivalReadoptionTime !== null
    && survivalConditionedRestorationAdoptionTime !== null
    && adaptiveRegimeSurvivalReadoptionTime >= survivalConditionedRestorationAdoptionTime
    && publicModelOptions.now.getTime() >= adaptiveRegimeSurvivalReadoptionTime;
  const adaptiveRegimeSurvivalV3AdoptionTime = parseAdoptionTime(
    resolvedPublishedAdaptiveRegimeSurvivalV3AdoptionAt,
  );
  const v3PrecedingBoundaryTime = (restorationBoundaryIsValid
    && adaptiveRegimeSurvivalReadoptionTime !== null
    && survivalConditionedRestorationAdoptionTime !== null
    && adaptiveRegimeSurvivalReadoptionTime >= survivalConditionedRestorationAdoptionTime)
    ? adaptiveRegimeSurvivalReadoptionTime
    : restorationBoundaryIsValid
      ? survivalConditionedRestorationAdoptionTime
      : adaptiveRegimeSurvivalAdoptionTime ?? survivalConditionedAdoptionTime;
  const adaptiveRegimeSurvivalV3Active = adaptiveRegimeSurvivalV3AdoptionTime !== null
    && (v3PrecedingBoundaryTime === null || adaptiveRegimeSurvivalV3AdoptionTime >= v3PrecedingBoundaryTime)
    && publicModelOptions.now.getTime() >= adaptiveRegimeSurvivalV3AdoptionTime;
  const adaptiveRegimeSurvivalActive = adaptiveRegimeSurvivalPreviouslyActive
    || adaptiveRegimeSurvivalReadoptionActive;

  let survivalConditioned: SurvivalConditionedProbabilityResult | null = null;
  let survivalConditionedFailureReason: Extract<
    PublishedProbabilityFallbackReason,
    "survival_conditioned_exception" | "survival_conditioned_invalid_prediction"
  > | null = null;
  let adaptiveRegimeSurvival: AdaptiveRegimeSurvivalProbabilityResult | null = null;
  let adaptiveRegimeSurvivalFailureReason: Extract<
    PublishedProbabilityFallbackReason,
    "adaptive_regime_survival_exception" | "adaptive_regime_survival_invalid_prediction"
  > | null = null;
  let adaptiveRegimeSurvivalV3: AdaptiveRegimeSurvivalV3ProbabilityResult | null = null;
  let adaptiveRegimeSurvivalV3FailureReason: Extract<
    PublishedProbabilityFallbackReason,
    "adaptive_regime_survival_v3_exception" | "adaptive_regime_survival_v3_invalid_prediction"
  > | null = null;

  const evaluateSurvivalConditioned = () => {
    try {
      const calculateSurvival = runtime.survivalConditionedCalculator
        ?? calculateSurvivalConditionedProbability;
      survivalConditioned = calculateSurvival(
        data,
        publicModelOptions,
      );
      if (!isValidSurvivalConditionedPrediction(survivalConditioned)) {
        survivalConditionedFailureReason = "survival_conditioned_invalid_prediction";
        survivalConditioned = {
          ...survivalConditioned,
          survival: {
            ...survivalConditioned.survival,
            fallbackUsed: true,
            fallbackReason: survivalConditionedFailureReason,
          },
        };
      }
    } catch {
      survivalConditionedFailureReason = "survival_conditioned_exception";
    }
  };

  const evaluateAdaptiveRegimeV2 = () => {
    try {
      if (!survivalConditioned) {
        adaptiveRegimeSurvivalFailureReason = "adaptive_regime_survival_invalid_prediction";
      } else {
        const calculateAdaptive = runtime.adaptiveRegimeSurvivalCalculator
          ?? calculateAdaptiveRegimeSurvivalProbability;
        adaptiveRegimeSurvival = calculateAdaptive(survivalConditioned);
        if (!isValidAdaptiveRegimeSurvivalPrediction(adaptiveRegimeSurvival)) {
          adaptiveRegimeSurvivalFailureReason = "adaptive_regime_survival_invalid_prediction";
        }
      }
    } catch {
      adaptiveRegimeSurvivalFailureReason = "adaptive_regime_survival_exception";
    }
  };

  const evaluateAdaptiveRegimeV3 = () => {
    try {
      if (!survivalConditioned) {
        adaptiveRegimeSurvivalV3FailureReason = "adaptive_regime_survival_v3_invalid_prediction";
      } else {
        const calculateAdaptiveV3 = runtime.adaptiveRegimeSurvivalV3Calculator
          ?? calculateAdaptiveRegimeSurvivalV3Probability;
        adaptiveRegimeSurvivalV3 = calculateAdaptiveV3(survivalConditioned);
        if (!isValidAdaptiveRegimeSurvivalV3Prediction(adaptiveRegimeSurvivalV3)) {
          adaptiveRegimeSurvivalV3FailureReason = "adaptive_regime_survival_v3_invalid_prediction";
        }
      }
    } catch {
      adaptiveRegimeSurvivalV3FailureReason = "adaptive_regime_survival_v3_exception";
    }
  };

  if (runtime.skipShadowAuditsWhenAdopted === true) {
    if (survivalConditionedActive || adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active) {
      evaluateSurvivalConditioned();

      if (adaptiveRegimeSurvivalV3Active) {
        evaluateAdaptiveRegimeV3();
      }
      const isAdaptiveV3Adopted = adaptiveRegimeSurvivalV3Active
        && adaptiveRegimeSurvivalV3 !== null
        && isValidAdaptiveRegimeSurvivalV3Prediction(adaptiveRegimeSurvivalV3);

      if ((adaptiveRegimeSurvivalActive && !adaptiveRegimeSurvivalV3Active)
        || (adaptiveRegimeSurvivalV3Active && !isAdaptiveV3Adopted)) {
        evaluateAdaptiveRegimeV2();
      }
      const isAdaptiveV2Adopted = (adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active)
        && adaptiveRegimeSurvival !== null
        && isValidAdaptiveRegimeSurvivalPrediction(adaptiveRegimeSurvival);
      const isSurvivalAdopted = !adaptiveRegimeSurvivalActive
        && !adaptiveRegimeSurvivalV3Active
        && survivalConditionedActive
        && survivalConditioned !== null
        && isValidSurvivalConditionedPrediction(survivalConditioned);

      if (isAdaptiveV3Adopted || isAdaptiveV2Adopted || isSurvivalAdopted) {
        const selection = selectPublishedProbability(
          primary,
          null,
          null,
          null,
          null,
          null,
          null,
          {
            allowSurvivalConditioned:
              survivalConditionedActive || adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active,
            survivalConditioned,
            survivalConditionedFailureReason,
            allowAdaptiveRegimeSurvival: adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active,
            adaptiveRegimeSurvival,
            adaptiveRegimeSurvivalFailureReason,
            allowAdaptiveRegimeSurvivalV3: adaptiveRegimeSurvivalV3Active,
            adaptiveRegimeSurvivalV3,
            adaptiveRegimeSurvivalV3FailureReason,
          },
        );
        const publicPeriod = getPublishedProbabilityPeriodAt(publicModelOptions.now, {
          survivalConditionedAdoptionAt: resolvedPublishedSurvivalConditionedAdoptionAt,
          adaptiveRegimeSurvivalAdoptionAt: resolvedPublishedAdaptiveRegimeSurvivalAdoptionAt,
          survivalConditionedRestorationAt: resolvedPublishedSurvivalConditionedRestorationAt,
          adaptiveRegimeSurvivalReadoptionAt: resolvedPublishedAdaptiveRegimeSurvivalReadoptionAt,
          adaptiveRegimeSurvivalV3AdoptionAt: resolvedPublishedAdaptiveRegimeSurvivalV3AdoptionAt,
        });
        const selected = applyResetPauseAdjustment(
          { ...selection, adaptiveRegimeSurvival, adaptiveRegimeSurvivalV3, publicPeriod },
          data, calculationNow, Boolean(probabilityOfficialNotice), calculationOptions.staticHistory, calculationOptions.canonicalHistoryContext,
        );
        if (runtime.logFallback !== false) logPublishedProbabilityFallback(selected);
        return selected;
      }
    }
  }

  let nextGenerationB: NextGenerationBResult | null = null;
  let rawShadow: ShadowProbabilityResult | null = null;
  let calibrated: CalibratedShadowProbabilityResult | null = null;
  let stableShadow: ShadowProbabilityResult | null = null;
  let rawContinuous: RandomBandwidthTruncationShadowPair["challenger"] | null = null;
  let broadBankedV2: BroadBankedRandomContinuousShadowResult | null = null;
  let broadBankedV2FailureReason: Extract<
    PublishedProbabilityFallbackReason,
    "broad_banked_v2_exception" | "broad_banked_v2_invalid_prediction"
  > | null = null;
  let nextGenerationBFallbackReason: NextGenerationBFallbackReason | null = null;
  let fallbackReason: PublishedProbabilityFallbackReason | null = null;
  let rawContinuousFailureReason: Extract<
    PublishedProbabilityFallbackReason,
    "raw_continuous_exception" | "raw_continuous_invalid_prediction"
  > | null = null;

  if (nextGenerationBModel !== null) {
    try {
      const calculateB = nextGenerationBModel === "selective-calibration-candidate"
        ? calculateNextGenerationSelectiveCalibrationProbability
        : nextGenerationBModel === "post-reset-age-candidate"
          ? calculateNextGenerationBPostResetAgeCandidate
          : calculateNextGenerationBProbability;
      nextGenerationB = calculateB(data, {
        ...publicModelOptions,
        trainingRows: resolvedTrainingRows,
        trainingReadStatus: resolvedTrainingReadStatus,
      });
      if (!isValidNextGenerationBPrediction(nextGenerationB)) {
        nextGenerationBFallbackReason = "next_generation_b_invalid_prediction";
        if (!rollbackActive) fallbackReason = nextGenerationBFallbackReason;
      }
    } catch {
      nextGenerationBFallbackReason = "next_generation_b_exception";
      if (!rollbackActive) fallbackReason = nextGenerationBFallbackReason;
    }
  }

  const rawContinuousAdoptionTime = parseAdoptionTime(resolvedPublishedRawContinuousAdoptionAt);
  const rawContinuousActive = rawContinuousAdoptionTime !== null
    && publicModelOptions.now.getTime() >= rawContinuousAdoptionTime;
  if (rawContinuousActive) {
    try {
      rawContinuous = calculateRandomContinuousBandwidthShadowPair(
        data,
        publicModelOptions,
      ).challenger;
      if (!isValidRawContinuousPrediction(rawContinuous)) {
        rawContinuousFailureReason = "raw_continuous_invalid_prediction";
      }
    } catch {
      rawContinuousFailureReason = "raw_continuous_exception";
    }
  }

  const broadBankedV2AdoptionTime = parseAdoptionTime(resolvedPublishedBroadBankedV2AdoptionAt);
  const broadBankedV2Active = broadBankedV2AdoptionTime !== null
    && publicModelOptions.now.getTime() >= broadBankedV2AdoptionTime;
  if (broadBankedV2Active) {
    try {
      broadBankedV2 = calculateBroadBankedRandomContinuousShadow(
        data,
        publicModelOptions,
      );
      if (!isValidBroadBankedV2Prediction(broadBankedV2)) {
        broadBankedV2FailureReason = "broad_banked_v2_invalid_prediction";
      }
    } catch {
      broadBankedV2FailureReason = "broad_banked_v2_exception";
    }
  }

  if (
    (survivalConditionedActive || adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active)
    && survivalConditioned === null
    && survivalConditionedFailureReason === null
  ) {
    evaluateSurvivalConditioned();
  }

  if (
    adaptiveRegimeSurvivalV3Active
    && adaptiveRegimeSurvivalV3 === null
    && adaptiveRegimeSurvivalV3FailureReason === null
  ) {
    evaluateAdaptiveRegimeV3();
  }

  if (
    (adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active)
    && adaptiveRegimeSurvival === null
    && adaptiveRegimeSurvivalFailureReason === null
  ) {
    evaluateAdaptiveRegimeV2();
  }

  try {
    rawShadow = calculateShadowProbability(data, publicModelOptions);
    calibrated = calculateCalibratedShadowProbability(data, {
      ...publicModelOptions,
      shadowProbability: rawShadow,
    });
    if (!isValidCalibratedPrediction(calibrated) && (rollbackActive || !fallbackReason)) {
      fallbackReason = calibrated.fallbackUsed
        ? "calibrated_fallback"
        : "calibrated_invalid_prediction";
    }
  } catch {
    if (rollbackActive || !fallbackReason) fallbackReason = "calibrated_exception";
  }

  try {
    stableShadow = calculateRegimeElapsedProbability(
      data,
      publicModelOptions,
      PUBLISHED_ELAPSED_MODEL_OPTIONS,
    );
    if (!isValidShadowPrediction(stableShadow, PUBLISHED_STABLE_FALLBACK_MODEL_VERSION) && !fallbackReason) {
      fallbackReason = "stable_shadow_invalid_prediction";
    }
  } catch {
    if (!fallbackReason) fallbackReason = "stable_shadow_exception";
  }

  let legacyShadow: ShadowProbabilityResult | null = null;
  if (!(nextGenerationB && isValidNextGenerationBPrediction(nextGenerationB)) ||
      !(calibrated && isValidCalibratedPrediction(calibrated)) ||
      !(stableShadow && isValidShadowPrediction(stableShadow, PUBLISHED_STABLE_FALLBACK_MODEL_VERSION))) {
    try {
      legacyShadow = calculateRecencyWeightedShadowProbability(
        data,
        PUBLISHED_RECENCY_HALF_LIFE_DAYS,
        publicModelOptions,
      );
    } catch {
      legacyShadow = null;
    }
  }

  const selection = selectPublishedProbability(
    primary,
    calibrated,
    stableShadow,
    fallbackReason,
    legacyShadow,
    rawShadow,
    nextGenerationB,
    {
      allowNextGenerationB: !rollbackActive,
      allowBroadBankedV2: broadBankedV2Active,
      broadBankedV2,
      broadBankedV2FailureReason,
      allowRawContinuous: rawContinuousActive,
      rawContinuous,
      rawContinuousFailureReason,
      allowSurvivalConditioned:
        survivalConditionedActive || adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active,
      survivalConditioned,
      survivalConditionedFailureReason,
      allowAdaptiveRegimeSurvival: adaptiveRegimeSurvivalActive || adaptiveRegimeSurvivalV3Active,
      adaptiveRegimeSurvival,
      adaptiveRegimeSurvivalFailureReason,
      allowAdaptiveRegimeSurvivalV3: adaptiveRegimeSurvivalV3Active,
      adaptiveRegimeSurvivalV3,
      adaptiveRegimeSurvivalV3FailureReason,
    },
  );
  const publicPeriod = getPublishedProbabilityPeriodAt(publicModelOptions.now, {
    survivalConditionedAdoptionAt: resolvedPublishedSurvivalConditionedAdoptionAt,
    adaptiveRegimeSurvivalAdoptionAt: resolvedPublishedAdaptiveRegimeSurvivalAdoptionAt,
    survivalConditionedRestorationAt: resolvedPublishedSurvivalConditionedRestorationAt,
    adaptiveRegimeSurvivalReadoptionAt: resolvedPublishedAdaptiveRegimeSurvivalReadoptionAt,
    adaptiveRegimeSurvivalV3AdoptionAt: resolvedPublishedAdaptiveRegimeSurvivalV3AdoptionAt,
  });
  const selected = applyResetPauseAdjustment(
    { ...selection, adaptiveRegimeSurvival, adaptiveRegimeSurvivalV3, publicPeriod },
    data, calculationNow, Boolean(probabilityOfficialNotice), calculationOptions.staticHistory, calculationOptions.canonicalHistoryContext,
  );
  if (runtime.logFallback !== false) logPublishedProbabilityFallback(selected);
  return selected;
}
