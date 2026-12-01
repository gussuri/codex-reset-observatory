import assert from "node:assert/strict";
import test from "node:test";

import { classifyTiboTweet } from "../lib/radar/classification";
import {
  selectTiboClassification,
  type TiboClassificationMode,
} from "../lib/radar/tiboClassificationMode";
import type { GeminiClassificationOutput } from "../lib/radar/geminiClassification";

const futureResetText = "We plan to reset all paid users' usage limits at 10:00 UTC on Thursday, October 22.";
const ruleResult = classifyTiboTweet(futureResetText);

function failedGeminiResult(status: "timeout" | "api_error"): GeminiClassificationOutput {
  return {
    signalType: null,
    confidence: null,
    temporalDirection: null,
    evidenceQuote: null,
    reasonJa: null,
    resetTypeJa: null,
    noticeToExecution: null,
    model: null,
    status,
    classifiedAt: null,
  };
}

test("primary and hybrid classification failures select the future notice rule result", () => {
  for (const mode of ["primary", "hybrid"] as const satisfies ReadonlyArray<TiboClassificationMode>) {
    for (const status of ["timeout", "api_error"] as const) {
      const selected = selectTiboClassification(mode, ruleResult, failedGeminiResult(status));

      assert.equal(selected.signalType, "official_notice", `${mode}/${status}`);
      assert.equal(selected.classificationSource, "rule_fallback", `${mode}/${status}`);
    }
  }
});

test("classification off uses the future notice rule without marking it as a fallback", () => {
  const selected = selectTiboClassification("off", ruleResult, null);

  assert.equal(selected.signalType, "official_notice");
  assert.equal(selected.classificationSource, "rule");
});

const globalNoticeRule = classifyTiboTweet("Global reset tomorrow around 4pm PST. We're so back");
const irrelevantRule = classifyTiboTweet("Just chatting about coffee today.");

function officialNoticeGeminiResult(
  overrides: Partial<GeminiClassificationOutput> = {},
): GeminiClassificationOutput {
  return {
    signalType: "official_notice",
    confidence: 0.94,
    temporalDirection: "future",
    noticeTimingStatus: "known",
    evidenceQuote: "Global reset tomorrow around 4pm PST",
    reasonJa: "明日の午後4時（PST）に全ユーザー向けのリセットが予定されている公式告知です。",
    resetTypeJa: null,
    noticeToExecution: "tomorrow around 4pm PST",
    model: "openai/gpt-oss-120b",
    status: "success",
    classifiedAt: "2026-12-01T06:22:17.431Z",
    ...overrides,
  };
}

test("lifts borderline AI official_notice confidence when deterministic rule (>= 0.95) and future AI official_notice (>= 0.90) agree", () => {
  assert.equal(globalNoticeRule.signalType, "official_notice");
  assert.ok(globalNoticeRule.confidence >= 0.95);

  for (const mode of ["primary", "hybrid"] as const satisfies ReadonlyArray<TiboClassificationMode>) {
    const selected = selectTiboClassification(
      mode,
      globalNoticeRule,
      officialNoticeGeminiResult({ confidence: 0.94 }),
    );

    assert.equal(selected.signalType, "official_notice", mode);
    assert.equal(selected.classificationSource, "gemini", mode);
    assert.ok(selected.confidence >= 0.95, mode);
    assert.equal(selected.confidence, Math.max(0.94, globalNoticeRule.confidence), mode);
  }
});

test("does not lift official_notice confidence when AI confidence is below 0.90, non-future, or rule disagrees", () => {
  const lowConfidence = selectTiboClassification(
    "primary",
    globalNoticeRule,
    officialNoticeGeminiResult({ confidence: 0.85 }),
  );
  assert.equal(lowConfidence.confidence, 0.85);

  const nonFuture = selectTiboClassification(
    "primary",
    globalNoticeRule,
    officialNoticeGeminiResult({
      confidence: 0.94,
      temporalDirection: "unclear",
      noticeTimingStatus: "unknown",
    }),
  );
  assert.equal(nonFuture.confidence, 0.94);

  const ruleDisagrees = selectTiboClassification(
    "primary",
    irrelevantRule,
    officialNoticeGeminiResult({ confidence: 0.94 }),
  );
  assert.equal(ruleDisagrees.confidence, 0.94);
});
