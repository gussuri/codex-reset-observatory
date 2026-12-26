import assert from "node:assert/strict";
import test from "node:test";

import { classifyTiboTweet } from "../lib/radar/classification";
import {
  selectTiboClassification,
  buildTiboClassificationResponse,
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

const birthday = "Fun fact, 3X usage for GPT-6.3 Astra means that the resets hit 3X harder. Two reasons to celebrate. Reset lands by 8pm PST. Enjoy.";
const banked = "We shipped some good updates to dots today and the banked reset has been activated and should land in everyones accounts sometime soon!";
const missed = officialNoticeGeminiResult({
  signalType: "irrelevant", temporalDirection: "unclear", evidenceQuote: null, confidence: 0.95,
});

test("clear direct notices survive missing AI, borderline agreement and irrelevant AI", () => {
  for (const text of [birthday, "Reset by 8pm PST.", "Reset lands at 8pm PST.",
    "Reset coming soon.", "Tomorrow, we reset again.", "Global reset tomorrow around 4pm PST.", banked]) {
    const rule = classifyTiboTweet(text);
    assert.equal(rule.signalType, "official_notice", text);
    for (const mode of ["primary", "hybrid"]) {
      const agreed = selectTiboClassification(mode, rule, officialNoticeGeminiResult({ confidence: 0.93 }));
      assert.equal(agreed.confidence, 0.96, text);
      const rescued = selectTiboClassification(mode, rule, missed);
      assert.equal(rescued.signalType, "official_notice", text);
      assert.equal(rescued.classificationSource, "rule", text);
    }
  }
});

test("do not rescue speculative, personal, technical or contextual posts", () => {
  for (const text of ["My reset lands by 8pm PST.", "Server reset by 8pm PST.",
    "Reset lands by 8pm PST?", "Reset lands by 8pm PST if we finish.",
    "My reset at 8pm PST.", "Reset lands by 8pm PST. Actually no.",
    "No reset by 8pm PST.", "Yesterday the reset landed by 8pm PST.",
    "Reset lands by 8pm PST. Just kidding.", "Tomorrow, we reset again?"]) {
    assert.equal(classifyTiboTweet(text).signalType, "irrelevant", text);
  }
  for (const metadata of [{ isReply: true }, { isQuote: true }]) {
    assert.equal(selectTiboClassification("primary", classifyTiboTweet(birthday, "", metadata), missed).signalType, "irrelevant");
  }
  for (const overrides of [
    { temporalDirection: "historical" }, { contextualResetAssessment: "negated" },
    { resetMeaning: { method: "personal", scope: "single_account", methodEvidence: null, scopeEvidence: null } },
  ] satisfies Partial<GeminiClassificationOutput>[]) {
    assert.equal(selectTiboClassification("primary", classifyTiboTweet(birthday), { ...missed, ...overrides }).signalType, "irrelevant");
  }
});


test("a playful author-owned reset hint survives an AI miss as weak without rewriting AI audit", () => {
  const missing = officialNoticeGeminiResult({signalType:"irrelevant", confidence:0.97, temporalDirection:"unclear", evidenceQuote:null, teaserStrength:"none", reasonJa:"Unrelated joke", contextualResetAssessment:"not_applicable"});
  for (const text of [
    "Sound on! Making some audio for my reset button right now.",
    "My reset button is looking at me funny today.",
    "Reset 👀",
    "Reset vibes, for no particular reason.",
  ]) {
    const rule = classifyTiboTweet(text, "", {isQuote:true,isReply:false});
    const result = buildTiboClassificationResponse("primary", rule, missing);
    assert.equal(result.signalType,"teaser",text);
    assert.equal(result.teaserStrength,"weak",text);
    assert.equal(result.classificationSource,"rule",text);
    assert.equal(result.aiSignalType,"irrelevant",text);
    const positive = buildTiboClassificationResponse("primary", rule, {...missing,signalType:"teaser",teaserStrength:"strong"});
    assert.equal(positive.teaserStrength,"strong",text);
    assert.equal(positive.classificationSource,"gemini",text);
  }
});

test("weak playful reset fallback excludes literal buttons, historical or negated references and borrowed words", () => {
  const missing = officialNoticeGeminiResult({signalType:"irrelevant", confidence:0.97, temporalDirection:"unclear", evidenceQuote:null, teaserStrength:"none", reasonJa:"Unrelated", contextualResetAssessment:"not_applicable"});
  for (const text of [
    "Sound on! New audio for games and animations.",
    "My reset button on the phone makes a funny sound.",
    "I added a sound to the factory reset button of my phone lol.",
    "Remember when I made my reset button years ago?",
    "My reset button is staying untouched today. No reset coming.",
    "My reset button has been put away forever.",
    "Someone said \"my reset button is glowing\". Interesting.",
    "How do I reset my personal account?",
  ]) {
    const result = buildTiboClassificationResponse("primary", classifyTiboTweet(text, "", {isQuote:true}), missing);
    assert.equal(result.signalType,"irrelevant",text);
    assert.equal(result.teaserStrength,"none",text);
  }
});
