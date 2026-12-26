import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyTiboTweet,
  getTiboClassificationSafetyDecision,
  hasCurrentResetExecution,
} from "../lib/radar/classification";
import {
  applyTiboClassificationSafetyGuard,
  recoverVerifiedQuoteCompletion,
  buildGeminiPrompt,
  TIBO_GEMINI_SYSTEM_PROMPT,
  TIBO_OPENAI_COMPAT_SYSTEM_PROMPT,
  type GeminiClassificationOutput,
} from "../lib/radar/geminiClassification";
import { getLocalRadarData } from "../lib/radar";
import { toPublicRadarSnapshot } from "../lib/radar/publicDto";
import { parseTiboTemporalSemantics } from "../lib/radar/tiboTemporal";
import {
  hasFutureBankedDistributionIntent,
  isBankedDistributionNotice,
} from "../lib/radar/bankedReset";
import { TARGET_TIBO_TWEET_TEXT } from "./fixtures/tiboLongFormReset";
import { TIBO_APOLOGY_RESET_NOTICE } from "./fixtures/tiboApologyResetNotice";

const url = "https://x.com/thsottiaux/status/910000000000009999";
const compositeResetText =
  "Good Sunday. Reset has been propagated to accounts and we landed some fixes to usage for things mentioned yesterday as issues we found. You should feel a positive difference. More to come tomorrow and will keep communicating.";

test("futureSignal prompt distinguishes explicit reset notices from contextual teasers", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /official_notice[\s\S]*explicitly announced[\s\S]*reset/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /More to come tomorrow[\s\S]*not an[\s\S]*official notice/i);
  assert.match(
    TIBO_GEMINI_SYSTEM_PROMPT,
    /type="teaser" requires teaserStrength="strong" or "weak"/i,
  );
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /type="none"[\s\S]*teaserStrength=null/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /futureSignal choice is independent[\s\S]*primary signalType/i);
  assert.match(
    buildGeminiPrompt({ text: compositeResetText, tweetCreatedAt: "2026-08-24T00:07:43.201Z" }),
    /AUTHOR TEXT:/,
  );
});

function geminiResult(signalType: GeminiClassificationOutput["signalType"]): GeminiClassificationOutput {
  return {
    signalType,
    confidence: 0.9,
    temporalDirection: signalType === "reset_executed" ? "completed_now" : "future",
    evidenceQuote: "reset",
    reasonJa: "テスト判定",
    resetTypeJa: null,
    noticeToExecution: null,
    teaserStrength: signalType === "irrelevant" ? "none" : "strong",
    teaserStrengthConfidence: 0.9,
    teaserStrengthEvidenceQuote: "reset",
    teaserStrengthReasonJa: "テスト判定",
    model: "test-model",
    status: "success",
    classifiedAt: "2026-08-14T00:00:00.000Z",
  };
}

test("unrelated reset objects are excluded without requiring a cache-specific rule", () => {
  const cases = [
    "We reset the cache and the dashboard is fast again.",
    "The server reset was just a routine restart.",
    "Resetting the benchmark before the next run.",
    "I need to reset my sleep schedule.",
    "Reset the conversation and start over.",
    "The database reset completed successfully.",
  ];

  for (const text of cases) {
    assert.equal(classifyTiboTweet(text, url).signalType, "irrelevant", text);
    assert.equal(
      getTiboClassificationSafetyDecision(text, "reset_executed").signalType,
      "irrelevant",
      text,
    );
  }
});

test("usage-limit reset positive controls remain eligible", () => {
  const cases: Array<[string, "reset_executed" | "official_notice"]> = [
    ["Enjoy a usage limit reset everyone.", "reset_executed"],
    ["Codex limits are reset.", "reset_executed"],
    ["Everyone's usage should be topped up now.", "reset_executed"],
    ["Reset landing in the next hour.", "official_notice"],
    ["We just flipped the switch and reset everyone's usage limits.", "reset_executed"],
  ];

  for (const [text, expected] of cases) {
    assert.equal(getTiboClassificationSafetyDecision(text, expected).signalType, expected, text);
  }
});

test("generic account-wide completion language is not enough to assert a reset", () => {
  const text = "Confirmed landed across all accounts. How are we doing so far?";
  const decision = getTiboClassificationSafetyDecision(text, "reset_executed");
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("reset_executed"),
    confidence: 0.98,
    temporalDirection: "completed_now",
    evidenceQuote: "Confirmed landed across all accounts",
  });

  assert.equal(decision.signalType, "irrelevant");
  assert.equal(decision.reasonCode, "missing_reset_assertion");
  assert.equal(guarded.signalType, "irrelevant");
  assert.equal(guarded.teaserStrength, "none");

  for (const genericCompletion of [
    "Confirmed across all accounts.",
    "Landed across all accounts.",
    "Applied across all accounts.",
    "Restored across all accounts.",
  ]) {
    assert.equal(
      getTiboClassificationSafetyDecision(genericCompletion, "reset_executed").signalType,
      "irrelevant",
      genericCompletion,
    );
  }
});

test("explicit reset completion shorthand and usage restoration remain eligible", () => {
  const cases = [
    "Reset all propagated. Enjoy.",
    "Resets all propagated. That will be all.",
    "Usage restored for all paid users.",
    "Usage restored across all accounts.",
    "Everyone's usage limits have been restored.",
    "We are resetting usage limits for all paid users.",
  ];

  for (const text of cases) {
    assert.equal(
      getTiboClassificationSafetyDecision(text, "reset_executed").signalType,
      "reset_executed",
      text,
    );
    assert.equal(
      applyTiboClassificationSafetyGuard(text, {
        ...geminiResult("reset_executed"),
        evidenceQuote: text,
      }).signalType,
      "reset_executed",
      text,
    );
  }
});

test("current usage-limit announcements are execution signals, while future and technical resets stay distinct", () => {
  const executionCases = [
    "We are resetting usage for all paid users of Codex and ChatGPT Work.",
    "We are reseting usage for all paid users of Codex and ChatGPT Work.",
    "We're resetting usage limits for Codex users.",
    TARGET_TIBO_TWEET_TEXT,
  ];

  for (const text of executionCases) {
    assert.equal(hasCurrentResetExecution(text), true, text);
    assert.equal(classifyTiboTweet(text, url).signalType, "reset_executed", text);
  }

  for (const text of ["We are resetting the server.", "We are resetting the cache."]) {
    assert.equal(classifyTiboTweet(text, url).signalType, "irrelevant", text);
  }

  assert.equal(
    classifyTiboTweet("We will reset usage limits tonight.", url).signalType,
    "official_notice",
  );
});

test("the safety guard preserves exact AI completion classifications and cross-clause evidence", () => {
  const cases = [
    "What would you like with your side of reset? It's done.",
    "The reset is live for all paid users.",
    "All paid users have their Codex quota back.",
  ];

  for (const text of cases) {
    const guarded = applyTiboClassificationSafetyGuard(text, {
      ...geminiResult("reset_executed"),
      temporalDirection: "completed_now",
      evidenceQuote: text,
    });
    assert.equal(guarded.signalType, "reset_executed", text);
  }
});

test("a correctly classified official notice retains its explicit schedule", () => {
  const text = "Today is reset day; it lands at 18:00 UTC.";
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("official_notice"),
    temporalDirection: "future",
    temporalExpression: "18:00 UTC",
    temporalKind: "absolute",
    temporalPrecision: "exact_time",
    temporalConfidence: 0.95,
    explicitTimeParts: { hour: 18, minute: 0 },
    explicitTimezone: "UTC",
    noticeTimingStatus: "known",
    noticeToExecution: null,
    evidenceQuote: text,
  });

  assert.equal(guarded.signalType, "official_notice");
  assert.equal(guarded.temporalDirection, "future");
  assert.equal(guarded.noticeTimingStatus, "known");
  assert.deepEqual(guarded.explicitTimeParts, { hour: 18, minute: 0 });
  assert.equal(guarded.explicitTimezone, "UTC");
  assert.equal(guarded.noticeToExecution, null);

  const tomorrowText = "Reset day is tomorrow; we have not done it yet.";
  const tomorrow = applyTiboClassificationSafetyGuard(tomorrowText, {
    ...geminiResult("official_notice"),
    temporalDirection: "future",
    temporalExpression: "tomorrow",
    temporalKind: "relative_day",
    temporalPrecision: "day",
    temporalConfidence: 0.95,
    relativeDayOffset: 1,
    noticeTimingStatus: "known",
    evidenceQuote: tomorrowText,
  });
  assert.equal(tomorrow.signalType, "official_notice");
  assert.equal(tomorrow.temporalDirection, "future");
  assert.equal(tomorrow.noticeTimingStatus, "known");
  assert.equal(tomorrow.relativeDayOffset, 1);
});

test("a linked short completion reply and a completed parent with a future child stay intact", () => {
  const shortReply = applyTiboClassificationSafetyGuard("Done and dusted.", {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "Done and dusted.",
    contextualResetAssessment: "same_global_reset",
    contextualResetTweetId: "2115000000000000102",
  });
  assert.equal(shortReply.signalType, "reset_executed");

  const mixed = applyTiboClassificationSafetyGuard(
    "Reset done. More to come tomorrow.",
    {
      ...geminiResult("reset_executed"),
      temporalDirection: "completed_now",
      evidenceQuote: "Reset done",
      teaserStrength: "weak",
      teaserStrengthEvidenceQuote: "More to come tomorrow",
    },
  );
  assert.equal(mixed.signalType, "reset_executed");
  assert.equal(mixed.teaserStrength, "weak");
});

test("the real apology notice remains future/global and keeps operational recovery independent", () => {
  const source = {
    ...geminiResult("reset_executed"),
    resetTypeJa: "詫びリセット" as const,
    codexOperationalStatus: "recovered" as const,
    codexOperationalEvidenceQuote: "we’re back in action",
  };
  const guarded = applyTiboClassificationSafetyGuard(TIBO_APOLOGY_RESET_NOTICE.text, source);

  assert.equal(guarded.signalType, "official_notice");
  assert.equal(guarded.temporalDirection, "future");
  assert.equal(guarded.resetTypeJa, "詫びリセット");
  assert.equal(guarded.codexOperationalStatus, "recovered");
  assert.equal(guarded.codexOperationalEvidenceQuote, "we’re back in action");
  assert.equal(isBankedDistributionNotice(TIBO_APOLOGY_RESET_NOTICE.text), false);
});

test("BANKED distribution completion is not a generic usage-limit reset", () => {
  const bankedCompletionTexts = [
    "The banked reset has landed.",
    "The banked resets have landed.",
    "The banked reset is available.",
    "The banked reset has arrived.",
    "The reset credit has been distributed to everyone.",
    "The reset credits are now available.",
  ];

  for (const text of bankedCompletionTexts) {
    assert.equal(
      getTiboClassificationSafetyDecision(text, "reset_executed").signalType,
      "irrelevant",
      text,
    );
    assert.equal(
      getTiboClassificationSafetyDecision(text, "reset_executed").reasonCode,
      "banked_distribution_completion",
      text,
    );

    const guarded = applyTiboClassificationSafetyGuard(text, geminiResult("reset_executed"));
    assert.equal(guarded.signalType, "irrelevant", text);
    assert.equal(guarded.teaserStrength, "none", text);
  }

  const completionWithUnrelatedFuture =
    "The banked resets have landed. We will announce something else tomorrow.";
  const completionDecision = getTiboClassificationSafetyDecision(
    completionWithUnrelatedFuture,
    "reset_executed",
  );
  assert.equal(completionDecision.signalType, "irrelevant");
  assert.equal(completionDecision.reasonCode, "banked_distribution_completion");

  const mixedBankedPost =
    "The banked resets have landed. We will issue another BANKED reset tomorrow.";
  assert.equal(hasFutureBankedDistributionIntent(mixedBankedPost), true);
  const mixedDecision = getTiboClassificationSafetyDecision(mixedBankedPost, "reset_executed");
  assert.equal(mixedDecision.signalType, "official_notice");
  assert.equal(mixedDecision.reasonCode, "banked_distribution_completion");
  const mixedGuarded = applyTiboClassificationSafetyGuard(
    mixedBankedPost,
    geminiResult("reset_executed"),
  );
  assert.equal(mixedGuarded.signalType, "official_notice");

  const usageLimitReset = "The usage limits have been reset for all paid users of Codex.";
  assert.equal(
    getTiboClassificationSafetyDecision(usageLimitReset, "reset_executed").signalType,
    "reset_executed",
  );
  assert.equal(
    applyTiboClassificationSafetyGuard(usageLimitReset, geminiResult("reset_executed")).signalType,
    "reset_executed",
  );
});

test("non-reset feature activation and rollout completions are irrelevant", () => {
  const cases = [
    "GPT-X 1M context in Codex. This used to only work for API keys, but we just flipped the switch and it works through ChatGPT accounts now too.",
    "We just flipped the switch. The larger context window works for ChatGPT accounts now.",
    "The new Codex feature is now live for everyone.",
    "We just enabled Model X in Codex.",
  ];

  for (const text of cases) {
    assert.equal(
      getTiboClassificationSafetyDecision(text, "reset_executed").signalType,
      "irrelevant",
      text,
    );

    const guarded = applyTiboClassificationSafetyGuard(text, geminiResult("reset_executed"));
    assert.equal(guarded.signalType, "irrelevant", text);
    assert.equal(guarded.teaserStrength, "none", text);
  }
});

test("pure hypothetical and wish speech acts do not become teaser", () => {
  const cases = [
    "What if we reset everyone after the launch?",
    "Would be nice to reset everyone.",
    "Imagine if everyone got a reset.",
    "I wish I could reset limits.",
    "Could use a reset right now.",
  ];

  for (const text of cases) {
    assert.equal(getTiboClassificationSafetyDecision(text, "teaser").signalType, "irrelevant", text);
  }
});

test("Gemini prompt distinguishes recent reset-button acquisition from historical or UI mentions", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /recent first-person acquisition of the reset mechanism/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /past tense describes/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /receiving the button/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /years ago|UI\/product|product feature/i);
});

test("Gemini prompt treats present-progressive usage-limit announcements as current execution", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /present-progressive[\s\S]*usage-limit reset[\s\S]*current execution/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /we are resetting[\s\S]*not a future official notice/i);
});

test("Gemini weak teaser guidance is intentionally high-recall without becoming keyword-only", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /weak.*high-recall/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /indirect[\s\S]*playful[\s\S]*jok(?:e|es|ing)[\s\S]*metaphor[\s\S]*cryptic/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /does not require[\s\S]*explicit\s+future\s+tense/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /visible[\s\S]*reply context/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /keyword occurrence[\s\S]*historical memories[\s\S]*UI\/product[\s\S]*unrelated technical resets/i);
});

test("Gemini prompt requires semantic domain and temporal reasoning", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /first identify the domain[\s\S]*then identify the time meaning/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /historical language is not an automatic veto/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /same reset mechanism/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /generic words such as[\s\S]*not evidence by themselves/i);
});

test("Gemini prompt handles day-count reset headlines without inventing history or a schedule", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /day-count headings?[\s\S]*not historical by default/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /Day N[\s\S]*not a date or elapsed-time\s+claim/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /Do not turn the day number into a clock time, schedule, or event timestamp/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /no reliable\s+time or tense cue[\s\S]*temporalDirection="unclear"/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /retrospective[\s\S]*cancels or conditions[\s\S]*unrelated product\/technical reset/i);
});

test("Gemini prompt separates completed events from postponed future events", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /moved|postponed|delayed|rescheduled/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /completed event[\s\S]*future event/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /cancel(?:led|ed)[\s\S]*active future/i);
});

test("Gemini teaser strength is independent from signal type and covers ambiguous reset replies", () => {
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /teaserStrength MUST be judged independently from signalType/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /irrelevant[\s\S]*does NOT imply[\s\S]*teaserStrength["'=]*none/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /signalType[\s\S]*irrelevant[\s\S]*teaserStrength[\s\S]*weak/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /a short reply such as ["']Maybe["'][\s\S]*reset-related parent context[\s\S]*weak/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /reply status alone[\s\S]*not enough/i);
  assert.match(TIBO_GEMINI_SYSTEM_PROMPT, /signalType = ["']teaser["'][\s\S]*teaserStrength = ["']strong["']/i);
});

test("recent reset-button acquisition keeps a strong teaser result", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "I was gifted a very fancy new reset button today",
    {
      ...geminiResult("teaser"),
      teaserStrength: "strong",
    },
  );

  assert.equal(guarded.signalType, "teaser");
  assert.equal(guarded.teaserStrength, "strong");
});

test("conditional present discretion remains distinct from pure hypothetical speech", () => {
  const cases = [
    "If we hit 20M, maybe I will reset everyone.",
    "I could reset everyone later if needed.",
    "A reset is possible if enough people need it.",
  ];

  for (const text of cases) {
    assert.equal(getTiboClassificationSafetyDecision(text, "teaser").signalType, "teaser", text);
  }
});

test("current execution takes priority over a secondary future event", () => {
  const text = "One reset now and another if needed later.";
  assert.equal(getTiboClassificationSafetyDecision(text, "official_notice").signalType, "reset_executed");
  assert.equal(classifyTiboTweet(text, url).signalType, "reset_executed");
});

test("composite reset completion keeps the completed primary signal and weak independent teaser", () => {
  const guarded = applyTiboClassificationSafetyGuard(compositeResetText, {
    ...geminiResult("reset_executed"),
    confidence: 0.98,
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    teaserStrength: "weak",
    teaserStrengthEvidenceQuote: "More to come tomorrow",
  });

  assert.equal(classifyTiboTweet(compositeResetText, url).signalType, "reset_executed");
  assert.equal(
    getTiboClassificationSafetyDecision(compositeResetText, "reset_executed").signalType,
    "reset_executed",
  );
  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.temporalDirection, "completed_now");
  assert.match(guarded.evidenceQuote ?? "", /Reset has been propagated to accounts/);
  assert.equal(guarded.teaserStrength, "weak");
});

test("completed-now evidence prevents a contradictory official notice result", () => {
  const guarded = applyTiboClassificationSafetyGuard(compositeResetText, {
    ...geminiResult("official_notice"),
    confidence: 0.98,
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    teaserStrength: "weak",
    teaserStrengthEvidenceQuote: "More to come tomorrow",
  });

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.temporalDirection, "completed_now");
  assert.equal(guarded.teaserStrength, "weak");
});

test("generic future continuation keeps Gemini's independently assessed strength", () => {
  const text = "Reset has been propagated to accounts. More to come tomorrow.";
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    teaserStrength: "strong",
    teaserStrengthEvidenceQuote: "More to come tomorrow",
  });

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.teaserStrength, "strong");
});

test("secondary future teaser may use a context-only quote without reset keywords", () => {
  const text = "Reset has been propagated to accounts. More to come tomorrow.";
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    futureSignal: {
      signalType: "teaser",
      teaserStrength: "weak",
      confidence: 0.9,
      evidenceQuote: "More to come tomorrow",
      reasonJa: "完了後の追加予告ですが、次回resetの具体性は弱いです。",
      temporalDirection: "future",
    },
  });

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.futureSignal?.signalType, "teaser");
  assert.equal(guarded.futureSignal?.teaserStrength, "weak");
  assert.equal(guarded.teaserStrength, "weak");
  assert.equal(guarded.futureSignal?.evidenceQuote, "More to come tomorrow");
});

test("secondary official notice requires explicit reset or clear reset coreference", () => {
  const text = "Reset is done. We will reset everyone again tomorrow.";
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "Reset is done",
    futureSignal: {
      signalType: "official_notice",
      teaserStrength: null,
      confidence: 0.99,
      evidenceQuote: "We will reset everyone again tomorrow",
      reasonJa: "次回のresetを明示的に予告しています。",
      temporalDirection: "future",
    },
  });

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.futureSignal?.signalType, "official_notice");
  assert.equal(guarded.teaserStrength, "none");
});

test("secondary teaser requires Gemini to choose strong or weak", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "Reset is done. More to come tomorrow.",
    {
      ...geminiResult("reset_executed"),
      temporalDirection: "completed_now",
      evidenceQuote: "Reset is done",
      futureSignal: {
        signalType: "teaser",
        teaserStrength: null,
        confidence: 0.9,
        evidenceQuote: "More to come tomorrow",
        reasonJa: "次回を示唆しています。",
        temporalDirection: "future",
      },
    },
  );

  assert.equal(guarded.futureSignal, null);
  assert.equal(guarded.teaserStrength, "none");
});

test("generic future work is none and invalid generic official notice is not converted", () => {
  const text = "Reset is done. More updates tomorrow.";
  const none = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "Reset is done",
    futureSignal: {
      signalType: "none",
      teaserStrength: null,
      confidence: 0.95,
      evidenceQuote: "More updates tomorrow",
      reasonJa: "更新の予定であり、次回resetとの関係は不明です。",
      temporalDirection: "future",
    },
  });
  assert.equal(none.futureSignal?.signalType, "none");
  assert.equal(none.teaserStrength, "none");

  const invalidOfficial = applyTiboClassificationSafetyGuard(
    "Reset is done. More to come tomorrow.",
    {
      ...geminiResult("reset_executed"),
      temporalDirection: "completed_now",
      evidenceQuote: "Reset is done",
      futureSignal: {
        signalType: "official_notice",
        teaserStrength: null,
        confidence: 0.9,
        evidenceQuote: "More to come tomorrow",
        reasonJa: "翌日にさらなる展開があることを予告しています。",
        temporalDirection: "future",
      },
      teaserStrength: "strong",
      teaserStrengthConfidence: 0.9,
      teaserStrengthEvidenceQuote: "More to come tomorrow",
      teaserStrengthReasonJa: "翌日の展開を強く示唆しています。",
    },
  );
  assert.equal(invalidOfficial.futureSignal, null);
  assert.equal(invalidOfficial.teaserStrength, "none");
});

test("secondary evidence must be the exact source substring", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "Reset is done. More to come tomorrow.",
    {
      ...geminiResult("reset_executed"),
      temporalDirection: "completed_now",
      evidenceQuote: "Reset is done",
      futureSignal: {
        signalType: "teaser",
        teaserStrength: "weak",
        confidence: 0.9,
        evidenceQuote: "more to come tomorrow",
        reasonJa: "次回を弱く示唆しています。",
        temporalDirection: "future",
      },
    },
  );

  assert.equal(guarded.futureSignal, null);
  assert.equal(guarded.teaserStrength, "none");
});

test("mixed-timeline normalization rescues the real postponed celebration from a historical-only Gemini result", () => {
  const text = "This celebration is moved to tomorrow as the button was already pressed today.";
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("irrelevant"),
    confidence: 0.97,
    temporalDirection: "historical",
    evidenceQuote: "the button was already pressed today",
    reasonJa: "過去のbutton操作を示しています。",
    teaserStrength: "none",
    teaserStrengthConfidence: 0.97,
    teaserStrengthEvidenceQuote: "the button was already pressed today",
    teaserStrengthReasonJa: "過去の操作です。",
    futureSignal: null,
  });

  assert.equal(guarded.signalType, "teaser");
  assert.equal(guarded.temporalDirection, "future");
  assert.equal(guarded.teaserStrength, "strong");
  assert.equal(guarded.evidenceQuote, "This celebration is moved to tomorrow");
  assert.equal(guarded.futureSignal?.signalType, "teaser");
  assert.equal(guarded.futureSignal?.teaserStrength, "strong");
  assert.equal(guarded.futureSignal?.evidenceQuote, "This celebration is moved to tomorrow");
  assert.equal(guarded.futureSignal?.temporalDirection, "future");
  assert.equal(guarded.temporalKind, "relative_day");
  assert.equal(guarded.relativeDayOffset, 1);
});

test("mixed-timeline contrast cases keep completion, postponement, cancellation, history, and negation separate", () => {
  const completedOnly = applyTiboClassificationSafetyGuard(
    "The reset was already done today. Documentation update tomorrow.",
    {
      ...geminiResult("irrelevant"),
      temporalDirection: "historical",
      evidenceQuote: "The reset was already done today",
      futureSignal: null,
    },
  );
  assert.equal(completedOnly.signalType, "reset_executed");
  assert.equal(completedOnly.futureSignal, null);

  const completedWithFuture = applyTiboClassificationSafetyGuard(
    "We already reset everyone today, but another one may come tomorrow.",
    {
      ...geminiResult("reset_executed"),
      temporalDirection: "completed_now",
      evidenceQuote: "We already reset everyone today",
      futureSignal: {
        signalType: "teaser",
        teaserStrength: "weak",
        confidence: 0.9,
        evidenceQuote: "another one may come tomorrow",
        reasonJa: "別の将来resetを弱く示唆しています。",
        temporalDirection: "future",
      },
    },
  );
  assert.equal(completedWithFuture.signalType, "reset_executed");
  assert.equal(completedWithFuture.futureSignal?.signalType, "teaser");

  const postponed = "The reset planned for today is postponed until tomorrow.";
  assert.notEqual(getTiboClassificationSafetyDecision(postponed, "reset_executed").signalType, "reset_executed");
  assert.equal(parseTiboTemporalSemantics(null, postponed)?.relativeDayOffset, 1);
  const guardedPostponed = applyTiboClassificationSafetyGuard(postponed, {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "The reset planned for today is postponed until tomorrow",
    futureSignal: null,
  });
  assert.equal(guardedPostponed.signalType, "official_notice");
  assert.equal(guardedPostponed.temporalDirection, "future");
  assert.equal(guardedPostponed.relativeDayOffset, 1);

  const unrelatedPostponement = applyTiboClassificationSafetyGuard(
    "The reset was already done today, and documentation is postponed until tomorrow.",
    {
      ...geminiResult("irrelevant"),
      temporalDirection: "historical",
      evidenceQuote: "The reset was already done today",
      futureSignal: null,
    },
  );
  assert.equal(unrelatedPostponement.signalType, "reset_executed");
  assert.equal(unrelatedPostponement.futureSignal, null);

  const unrelatedButtonPostponement = applyTiboClassificationSafetyGuard(
    "The button was already pressed today, and the interface update is postponed until tomorrow.",
    {
      ...geminiResult("irrelevant"),
      temporalDirection: "historical",
      evidenceQuote: "The button was already pressed today",
      futureSignal: null,
    },
  );
  assert.equal(unrelatedButtonPostponement.signalType, "irrelevant");
  assert.equal(unrelatedButtonPostponement.futureSignal, null);

  const cancelledReschedule = applyTiboClassificationSafetyGuard(
    "The button was already pressed today, but the celebration was cancelled and moved to tomorrow.",
    {
      ...geminiResult("irrelevant"),
      temporalDirection: "historical",
      evidenceQuote: "The button was already pressed today",
      futureSignal: null,
    },
  );
  assert.equal(cancelledReschedule.signalType, "irrelevant");
  assert.equal(cancelledReschedule.futureSignal, null);

  assert.equal(
    getTiboClassificationSafetyDecision(
      "We were going to reset tomorrow, but that's cancelled.",
      "official_notice",
    ).signalType,
    "irrelevant",
  );
  assert.equal(
    getTiboClassificationSafetyDecision("I pressed the reset button yesterday.", "reset_executed").signalType,
    "irrelevant",
  );
  assert.equal(
    getTiboClassificationSafetyDecision(
      "The button was already pressed today, so no celebration tomorrow.",
      "teaser",
    ).signalType,
    "irrelevant",
  );
});

test("explicit future reset language can retain strong independent teaser strength", () => {
  const text = "Reset has been propagated to accounts. More resets tomorrow.";
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    teaserStrength: "strong",
    teaserStrengthEvidenceQuote: "More resets tomorrow",
  });

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.teaserStrength, "strong");
});

test("unrelated tomorrow work does not become a completed-reset teaser", () => {
  const text = "Reset has been propagated to accounts. More work on reliability tomorrow.";
  const guarded = applyTiboClassificationSafetyGuard(text, {
    ...geminiResult("reset_executed"),
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    teaserStrength: "strong",
    teaserStrengthEvidenceQuote: "More work on reliability tomorrow",
  });

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.teaserStrength, "none");
});

test("explicit negation stays irrelevant while a reconsidered positive execution remains executable", () => {
  assert.equal(
    getTiboClassificationSafetyDecision("Changed my mind. I will not reset anyone.", "reset_executed").signalType,
    "irrelevant",
  );
  assert.equal(
    getTiboClassificationSafetyDecision("I said no reset earlier, but changed my mind. Enjoy.", "irrelevant").signalType,
    "reset_executed",
  );
  assert.equal(
    getTiboClassificationSafetyDecision("It will not happen for at least two hours.", "official_notice").signalType,
    "irrelevant",
  );
});

test("historical reset with an actionable future event stays an official notice", () => {
  const text = "We reset yesterday; another one is coming tonight.";
  assert.equal(getTiboClassificationSafetyDecision(text, "reset_executed").signalType, "official_notice");
});

test("historical-only reset is not a current execution", () => {
  const text = "We reset everyone yesterday.";
  assert.equal(getTiboClassificationSafetyDecision(text, "reset_executed").signalType, "irrelevant");
  assert.equal(classifyTiboTweet(text, url).signalType, "irrelevant");
});

test("Gemini safety guard normalizes signal and teaser strength together", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "We reset the cache and the dashboard is fast again.",
    geminiResult("reset_executed"),
  );

  assert.equal(guarded.signalType, "irrelevant");
  assert.equal(guarded.teaserStrength, "none");
  assert.match(guarded.reasonJa ?? "", /別の対象/);
});

test("Gemini safety guard applies current-event precedence", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "One reset now and another if needed later.",
    geminiResult("official_notice"),
  );

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.teaserStrength, "none");
});

test("broad BANKED account loading is an official distribution notice, never a global reset execution", () => {
  const announcement = "GPT-6 Sol and Luna are out. We are loading a banked reset into all accounts of our Plus, Pro and Business users. Let's go!";
  const completion = "Banked resets have now been loaded into all accounts.";

  const rule = classifyTiboTweet(announcement, url);
  assert.equal(rule.signalType, "official_notice");
  assert.equal(rule.confidence, 0.96);

  const geminiExecutionDecision = getTiboClassificationSafetyDecision(announcement, "reset_executed");
  assert.equal(geminiExecutionDecision.signalType, "official_notice");

  const completedBankedDecision = getTiboClassificationSafetyDecision(completion, "reset_executed");
  assert.equal(completedBankedDecision.signalType, "irrelevant");
  assert.equal(completedBankedDecision.reasonCode, "banked_distribution_completion");
});

test("40M milestone BANKED distribution is an official notice even when Gemini calls it completed", () => {
  const text = [
    "Day 3/",
    "",
    "The big one is GPT-6 in Chat, but today is also a little celebration day with a new high of 40M active users across Codex and ChatGPT Work.",
    "",
    "Loading a banked reset in everyone's paid accounts. See you again tomorrow!",
  ].join("\n");

  assert.equal(classifyTiboTweet(text, url).signalType, "official_notice");
  assert.equal(getTiboClassificationSafetyDecision(text, "reset_executed").signalType, "official_notice");
});

test("completed reset never retains teaser strength even when Gemini picked reset_executed", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "One reset now and another if needed later.",
    geminiResult("reset_executed"),
  );

  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.teaserStrength, "none");
  assert.equal(guarded.teaserStrengthConfidence, null);
  assert.equal(guarded.teaserStrengthEvidenceQuote, null);
  assert.equal(guarded.teaserStrengthReasonJa, null);
});

function projectGuardedSignal(text: string, result: GeminiClassificationOutput) {
  const guarded = applyTiboClassificationSafetyGuard(text, result);
  const signalType = guarded.signalType ?? "irrelevant";
  const createdAt = "2026-08-14T00:00:00.000Z";
  const signal = {
    tweet_id: `safety-${text.length}`,
    signal_type: signalType,
    text,
    tweet_url: url,
    tweet_created_at: createdAt,
    detected_at: createdAt,
    expires_at: "2026-08-15T00:00:00.000Z",
    verification_status: "auto_unverified" as const,
    confidence: guarded.confidence ?? 0,
    teaser_strength: guarded.teaserStrength,
    ai_temporal_expression: guarded.temporalExpression ?? null,
    ai_temporal_kind: guarded.temporalKind ?? null,
    ai_temporal_precision: guarded.temporalPrecision ?? null,
    ai_temporal_timezone: guarded.explicitTimezone ?? null,
    ai_temporal_confidence: guarded.temporalConfidence ?? null,
    expected_start_at: null,
    expected_end_at: null,
    temporal_resolution_status: null,
    temporal_resolution_version: null,
    is_reply: false,
  };
  const now = new Date("2026-08-14T01:00:00.000Z");
  const data = getLocalRadarData({
    calculationNow: now,
    activeTiboSignals: signalType === "irrelevant" ? [] : [signal],
    recentTiboSignals: [signal],
  });
  const publicSnapshot = toPublicRadarSnapshot(data, "ja", {
    calculationNow: now,
    limitHistory: false,
  });

  return { guarded, signal, publicSnapshot };
}

test("safety downgrades stay out of active notice, teaser, and history state", () => {
  const cases = [
    "We reset the cache and the dashboard is fast again.",
    "What if we reset everyone after the launch?",
    "No reset tonight.",
    "We reset everyone yesterday.",
  ];

  for (const text of cases) {
    const projected = projectGuardedSignal(text, geminiResult("official_notice"));
    assert.equal(projected.guarded.signalType, "irrelevant", text);
    assert.equal(projected.guarded.teaserStrength, "none", text);
    assert.equal(projected.publicSnapshot.resetTeaserStatus, "none", text);
    assert.equal(projected.publicSnapshot.viewModel.activeWindow.active, false, text);
    assert.equal(projected.publicSnapshot.latestTiboActivity?.classification, "irrelevant", text);
  }
});

test("current execution keeps future audit metadata but cannot create an active notice", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "One reset now and another if needed later.",
    {
      ...geminiResult("official_notice"),
      temporalDirection: "future",
      temporalExpression: "later",
    },
  );
  assert.equal(guarded.signalType, "reset_executed");
  assert.equal(guarded.temporalDirection, "future");
  assert.equal(guarded.temporalExpression, "later");
  assert.equal(guarded.teaserStrength, "none");

  const projected = projectGuardedSignal(
    "One reset now and another if needed later.",
    {
      ...geminiResult("official_notice"),
      temporalDirection: "future",
      temporalExpression: "later",
    },
  );
  assert.equal(projected.publicSnapshot.viewModel.activeWindow.active, false);
  assert.equal(projected.publicSnapshot.resetTeaserStatus, "none");
});

test("historical reset followed by a future notice keeps only the future primary signal", () => {
  const guarded = applyTiboClassificationSafetyGuard(
    "We reset yesterday; another one is coming tonight.",
    { ...geminiResult("reset_executed"), temporalDirection: "future" },
  );

  assert.equal(guarded.signalType, "official_notice");
  assert.equal(guarded.temporalDirection, "future");
});

test("a contextual completion self-quote keeps a separate explicit second-reset notice", () => {
  const text = "Mostly propagated. Second reset landing tomorrow by 4pm PST. Enjoy the holidays.";
  const result = {...geminiResult("reset_executed"), confidence: 0.98, temporalDirection: "completed_now" as const, evidenceQuote: "Mostly propagated", contextualResetAssessment: "same_global_reset" as const, contextualResetTweetId: "2136547424890200433"};
  const supplied = {signalType: "official_notice" as const, teaserStrength: null, confidence: 0.97, evidenceQuote: "Second reset landing tomorrow by 4pm PST", reasonJa: "Next reset", temporalDirection: "future" as const};
  for (const futureSignal of [supplied, undefined]) {
    const guarded = applyTiboClassificationSafetyGuard(text, {...result, futureSignal}, {isQuote: true, futureSignalProvided: !!futureSignal});
    assert.equal(guarded.signalType, "reset_executed");
    assert.equal(guarded.futureSignal?.signalType, "official_notice");
    assert.equal(guarded.futureSignal?.evidenceQuote, supplied.evidenceQuote);
  }
  const rejected = applyTiboClassificationSafetyGuard(text, {...result, contextualResetAssessment: "same_personal_reset", futureSignal: supplied}, {isQuote: true});
  assert.equal(rejected.futureSignal, null);
});

test("a future-primary misclassification is split only with a validated own quote and actual quota recovery", async () => {
  const {buildTiboEvidenceContext} = await import("../lib/radar/tiboEvidenceContext");
  const tweetId = "2136595292728484104", quoteId = "2136547424890200433";
  const text = "Mostly propagated. Second reset landing tomorrow by 4pm PST. Enjoy the holidays.";
  const source = "Reset lands before 1pm PST today. Hope you have a fabulous day.";
  const ctx = await buildTiboEvidenceContext({tweetId,tweetUrl:`https://x.com/thsottiaux/status/${tweetId}`,text,createdAt:"2026-12-25T22:49:48.464Z",verificationStatus:"auto_unverified",isQuote:true,isReply:false,quoteTweetUrl:`https://x.com/thsottiaux/status/${quoteId}`,quoteAuthorHandle:"@thsottiaux",quoteContextText:source}, async()=>[]);
  const ai = {...geminiResult("official_notice"), confidence:0.94, temporalDirection:"future" as const, noticeTimingStatus:"known" as const, evidenceQuote:"Second reset landing tomorrow by 4pm PST", contextualResetAssessment:"same_global_reset" as const, contextualResetTweetId:quoteId};
  assert.equal(recoverVerifiedQuoteCompletion(text,ai,ctx,false).signalType,"official_notice");
  const recovered = recoverVerifiedQuoteCompletion(text,ai,ctx,true);
  assert.equal(recovered.signalType,"reset_executed");
  assert.equal(recovered.evidenceQuote,"Mostly propagated");
  assert.equal(recovered.futureSignal?.signalType,"official_notice");
  assert.equal(recovered.futureSignal?.evidenceQuote,ai.evidenceQuote);
  assert.equal(recovered.rawAudit?.signalType,"official_notice");
  assert.equal(recoverVerifiedQuoteCompletion(text,ai,{...ctx,status:"partial"},true).signalType,"official_notice");
  assert.equal(recoverVerifiedQuoteCompletion(text,{...ai,contextualResetAssessment:"same_personal_reset"},ctx,true).signalType,"official_notice");
});
test("both model prompts define intentional reset allusion independently of literal intent and topic", () => {
  for (const prompt of [TIBO_GEMINI_SYSTEM_PROMPT, TIBO_OPENAI_COMPAT_SYSTEM_PROMPT]) {
    assert.match(prompt, /deliberately evokes a possible usage-limit reset/i);
    assert.match(prompt, /primary topic (?:may be|can be) unrelated/i);
    assert.match(prompt, /no explicit intention, promise, date, or schedule is required/i);
    assert.match(prompt, /generating one for my reset button right now/i);
    assert.match(prompt, /ordinary feature news alone/i);
    assert.match(prompt, /teaserStrength="strong"/i);
    assert.match(prompt, /teaserStrength="weak"/i);
  }
});
