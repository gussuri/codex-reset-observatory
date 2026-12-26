import type { ClassificationResult } from "./classification";
import type {
  GeminiClassificationOutput,
  GeminiClassificationStatus,
} from "./geminiClassification";
import type { TeaserStrength } from "./teaserStrength";

export type TiboClassificationMode = "off" | "shadow" | "primary" | "hybrid";

export type TiboClassificationSource = "rule" | "shadow" | "gemini" | "rule_fallback";

export type SelectedTiboClassification = {
  signalType: ClassificationResult["signalType"];
  confidence: number;
  reason: string;
  classificationSource: TiboClassificationSource;
};

export type TiboClassificationResponse = {
  signalType: ClassificationResult["signalType"];
  confidence: number;
  classificationSource: TiboClassificationSource;
  aiStatus: GeminiClassificationStatus;
  ruleSignalType: ClassificationResult["signalType"];
  aiSignalType: GeminiClassificationOutput["signalType"];
  teaserStrength: TeaserStrength | null;
};

export function normalizeTiboClassificationMode(value?: string): TiboClassificationMode {
  switch (value?.toLowerCase()) {
    case "shadow":
      return "shadow";
    case "primary":
      return "primary";
    case "hybrid":
      return "hybrid";
    case "off":
    case undefined:
    case "":
      return "off";
    default:
      return "off";
  }
}

export function shouldRunGeminiClassification(value?: string) {
  return normalizeTiboClassificationMode(value) !== "off";
}

const RETRYABLE_GEMINI_FAILURES = new Set<GeminiClassificationStatus>([
  "timeout",
  "rate_limited",
  "api_error",
]);

/** Retry one transient classifier failure once; validation failures remain terminal. */
export async function classifyTiboWithSingleTransientRetry(
  classify: () => Promise<GeminiClassificationOutput>,
): Promise<GeminiClassificationOutput> {
  const first = await classify();
  if (!RETRYABLE_GEMINI_FAILURES.has(first.status)) return first;
  const retry = await classify();
  const failureDiagnostics = [
    ...(first.failureDiagnostics ?? []),
    ...(retry.failureDiagnostics ?? []),
  ].slice(0, 2);
  return failureDiagnostics.length
    ? { ...retry, failureDiagnostics }
    : retry;
}

function isValidGeminiClassification(
  result: GeminiClassificationOutput | null | undefined,
): result is GeminiClassificationOutput & {
  signalType: NonNullable<GeminiClassificationOutput["signalType"]>;
  confidence: number;
  reasonJa: string;
  status: "success";
} {
  return Boolean(
    result &&
      result.status === "success" &&
      result.signalType &&
      typeof result.confidence === "number" &&
      Number.isFinite(result.confidence) &&
      result.confidence >= 0 &&
      result.confidence <= 1 &&
      typeof result.reasonJa === "string" &&
      result.reasonJa.trim().length > 0,
  );
}

function hasContradictoryCompletedReset(
  ruleResult: ClassificationResult,
  aiResult: GeminiClassificationOutput,
) {
  const rawAudit = aiResult.rawAudit;
  const aiSignalType = rawAudit ? rawAudit.signalType : aiResult.signalType;
  const aiTemporalDirection = rawAudit ? rawAudit.temporalDirection : aiResult.temporalDirection;

  return ruleResult.signalType === "reset_executed" &&
    aiTemporalDirection === "completed_now" &&
    (aiSignalType === "irrelevant" || aiSignalType === "official_notice");
}

function resolveConsensusConfidence(
  ruleResult: ClassificationResult,
  aiResult: GeminiClassificationOutput & {
    signalType: NonNullable<GeminiClassificationOutput["signalType"]>;
    confidence: number;
  },
) {
  if (
    ruleResult.signalType === "official_notice" &&
    ruleResult.confidence >= 0.95 &&
    aiResult.signalType === "official_notice" &&
    aiResult.temporalDirection === "future" &&
    aiResult.confidence >= 0.9
  ) {
    return Math.max(aiResult.confidence, ruleResult.confidence);
  }

  return aiResult.confidence;
}

export function selectTiboClassification(
  modeValue: string | undefined,
  ruleResult: ClassificationResult,
  aiResult: GeminiClassificationOutput | null | undefined,
): SelectedTiboClassification {
  const mode = normalizeTiboClassificationMode(modeValue);

  if (mode === "primary" || mode === "hybrid") {
    if (isValidGeminiClassification(aiResult)) {
      // Rescue only direct announcements and strong rule evidence. Retain
      // the AI audit and never turn a hint into a scheduled notice.
      const directNotice = ruleResult.signalType === "official_notice" && ruleResult.directNoticeEvidence;
      const directHint = ruleResult.signalType === "teaser" && ruleResult.teaserStrength === "strong" &&
        (!aiResult.teaserStrength || aiResult.teaserStrength === "none");
      if ((directNotice || directHint) &&
        !ruleResult.isReply && !ruleResult.isQuote &&
        aiResult.signalType === "irrelevant" &&
        (!aiResult.rawAudit || aiResult.rawAudit.signalType === "irrelevant") &&
        aiResult.temporalDirection !== "historical" && aiResult.temporalDirection !== "completed_now" &&
        aiResult.contextualResetAssessment !== "negated" &&
        aiResult.contextualResetAssessment !== "same_personal_reset" &&
        aiResult.resetMeaning?.method !== "personal" &&
        aiResult.resetMeaning?.method !== "regular_scheduled" &&
        aiResult.resetMeaning?.scope !== "single_account") {
        return {
          signalType: ruleResult.signalType,
          confidence: ruleResult.confidence,
          reason: ruleResult.reason,
          classificationSource: "rule",
        };
      }
      // A weak-only pragmatic rule rescues an AI miss without rewriting the
      // raw AI audit, elevating a cue to strong, or accepting a quote's words.
      // It uses separately checked author-text evidence and can apply to an
      // author's own aside in a quote or reply.
      if (ruleResult.signalType === "teaser" && ruleResult.teaserStrength === "weak" &&
          ruleResult.pragmaticTeaserEvidence &&
          aiResult.signalType === "irrelevant" &&
          (!aiResult.rawAudit || aiResult.rawAudit.signalType === "irrelevant") &&
          (!aiResult.teaserStrength || aiResult.teaserStrength === "none") &&
          aiResult.temporalDirection !== "historical" && aiResult.temporalDirection !== "completed_now" &&
          aiResult.contextualResetAssessment !== "negated" &&
          aiResult.contextualResetAssessment !== "same_personal_reset" &&
          aiResult.contextualResetAssessment !== "same_banked_distribution" &&
          aiResult.resetMeaning?.method !== "personal" &&
          aiResult.resetMeaning?.method !== "regular_scheduled" &&
          aiResult.resetMeaning?.method !== "banked_distribution" &&
          aiResult.resetMeaning?.scope !== "single_account") {
        return {
          signalType: "teaser",
          confidence: ruleResult.confidence,
          reason: ruleResult.reason,
          classificationSource: "rule",
        };
      }

      if (aiResult.signalType === "official_notice" &&
        aiResult.temporalDirection === "unclear" &&
        aiResult.noticeTimingStatus !== "unknown") {
        return {
          signalType: ruleResult.signalType,
          confidence: ruleResult.confidence,
          reason: ruleResult.reason,
          classificationSource: "rule_fallback",
        };
      }

      if (hasContradictoryCompletedReset(ruleResult, aiResult)) {
        return {
          signalType: ruleResult.signalType,
          confidence: ruleResult.confidence,
          reason: ruleResult.reason,
          classificationSource: "rule_fallback",
        };
      }

      return {
        signalType: aiResult.signalType,
        confidence: resolveConsensusConfidence(ruleResult, aiResult),
        reason: aiResult.reasonJa.trim(),
        classificationSource: "gemini",
      };
    }

    return {
      signalType: ruleResult.signalType,
      confidence: ruleResult.confidence,
      reason: ruleResult.reason,
      classificationSource: "rule_fallback",
    };
  }

  return {
    signalType: ruleResult.signalType,
    confidence: ruleResult.confidence,
    reason: ruleResult.reason,
    classificationSource: mode === "shadow" ? "shadow" : "rule",
  };
}

export function buildTiboClassificationResponse(
  modeValue: string | undefined,
  ruleResult: ClassificationResult,
  aiResult: GeminiClassificationOutput | null | undefined,
): TiboClassificationResponse {
  const selected = selectTiboClassification(modeValue, ruleResult, aiResult);
  const aiSignalType = aiResult?.rawAudit
    ? aiResult.rawAudit.signalType
    : aiResult?.signalType ?? null;

  return {
    signalType: selected.signalType,
    confidence: selected.confidence,
    classificationSource: selected.classificationSource,
    aiStatus: aiResult?.status ?? "skipped",
    ruleSignalType: ruleResult.signalType,
    aiSignalType,
    teaserStrength: selected.signalType === "teaser" && selected.classificationSource !== "gemini"
      ? ruleResult.teaserStrength ?? null
      : aiResult?.teaserStrength ?? null,
  };
}
