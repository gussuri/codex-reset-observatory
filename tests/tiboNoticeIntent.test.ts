import assert from "node:assert/strict";
import test from "node:test";
import { isBroadBankedDistributionNotice } from "../lib/radar/bankedReset";
import { classifyTiboTweet } from "../lib/radar/classification";
import { getTiboContextSafetyDecision } from "../lib/radar/tiboContextSafety";
import { buildTiboClassificationResponse, selectTiboClassification } from "../lib/radar/tiboClassificationMode";

test("uncommitted resets never become scheduled or completed resets", () => {
  for (const text of [
    "I might reset usage limits for everyone tomorrow. No promises.",
    "Maybe another global reset tomorrow. Let me cook.",
    "We are considering a reset tonight.",
  ]) {
    const rule = classifyTiboTweet(text);
    assert.equal(rule.signalType, "teaser", text);
    const guard = getTiboContextSafetyDecision({ authorText: text, selectedSignalType: "official_notice" });
    assert.equal(guard?.signalType, "teaser", text);
  }
});

test("questions, personal limits, retractions and technical resets are not notices", () => {
  for (const text of [
    "Reset at 8pm PST? Who started this rumor?", "Reset tomorrow. Scratch that.",
    "My usage limits reset at 8pm PST.", "Password reset in the desktop app is fixed.",
    "We shipped reset in settings.", "The reset button for the test database is coming soon.",
    "If this builds, reset at 8pm PST.", "People asked me to put the reset in the bag.",
    "Reset tonight. Just kidding.", "I will not press the reset button tomorrow.",
    "Did I say reset tomorrow?", "No reset at 6pm UTC.",
  ]) {
    assert.equal(classifyTiboTweet(text).signalType, "irrelevant", text);
  }
});

test("a negative or unrelated reset suppresses independent AI strength too", () => {
  for (const text of ["No reset tonight.", "I will not press the reset button tomorrow.",
    "The reset button in settings is coming soon.", "I just got a new password reset button."]) {
    const decision = getTiboContextSafetyDecision({
      authorText: text, selectedSignalType: "irrelevant", aiTeaserStrength: "weak",
    });
    assert.equal(decision?.teaserStrength, "none", text);
  }
});

test("time-bound announcements tolerate formatting and tense, not quoted examples", () => {
  for (const text of ["Day 31/ Global reset landing by 6pm PST.", "Reset will land at 3pm PT!",
    "Good news\nReset lands by 8pm PST 🎉", "Another reset in 30 minutes.", "Reset lands around 7pm PST."]) {
    const rule = classifyTiboTweet(text);
    assert.equal(selectTiboClassification("primary", rule, null).signalType, "official_notice", text);
    assert.ok(rule.directNoticeEvidence, text);
  }
  assert.equal(classifyTiboTweet('"Example.\nReset by 5pm PST."').signalType, "irrelevant");
});

test("rule-only strength needs direct evidence and is never inferred for replies or quotes", () => {
  for (const [text, expected] of [
    ["I just received a new reset button.", "strong"],
    ["Should we press the reset button tonight?", "strong"],
    ["Thinking about a reset.", "weak"],
    ["Maybe 👀", null],
    ["A new milestone tomorrow. Good news!", null],
  ] as const) {
    const rule = classifyTiboTweet(text);
    assert.equal(buildTiboClassificationResponse("primary", rule, null).teaserStrength, expected);
    for (const meta of [{ isReply: true }, { isQuote: true }]) {
      const contextual = classifyTiboTweet(text, "", meta);
      assert.equal(buildTiboClassificationResponse("primary", contextual, null).teaserStrength, null);
    }
  }
});

test("rescue strong first-person hints without overriding negative AI evidence", () => {
  const rule = classifyTiboTweet("I just got a new reset button.");
  const ai = {
    signalType: "irrelevant", temporalDirection: "unclear", confidence: 0.96,
    reasonJa: "No schedule", evidenceQuote: null, resetTypeJa: null, noticeToExecution: null,
    model: null, classifiedAt: null, status: "success", teaserStrength: "none",
  } as const;
  const rescued = buildTiboClassificationResponse("primary", rule, ai);
  assert.equal(rescued.signalType, "teaser");
  assert.equal(rescued.teaserStrength, "strong");
  assert.equal(rescued.aiSignalType, "irrelevant");
  assert.equal(selectTiboClassification("primary", rule, {
    ...ai, contextualResetAssessment: "negated",
  }).signalType, "irrelevant");
});

test("short replies need a reset-related parent, and scheduled grants retain banked scope", () => {
  const reply = { authorText: "Maybe 👀", isReply: true, selectedSignalType: "irrelevant", aiTeaserStrength: "weak" } as const;
  assert.equal(getTiboContextSafetyDecision({ ...reply, replyContextText: "Calendar plugin soon?" })?.teaserStrength, "none");
  assert.equal(getTiboContextSafetyDecision({ ...reply, replyContextText: "Will you reset Codex usage limits?" }), null);
  assert.equal(classifyTiboTweet("Everyone gets a banked reset tomorrow.").signalType, "official_notice");
  assert.equal(isBroadBankedDistributionNotice("Everyone gets a banked reset tomorrow."), true);
  assert.equal(isBroadBankedDistributionNotice("Everyone gets a banked reset tomorrow?"), false);
  assert.equal(classifyTiboTweet("If everyone gets a banked reset tomorrow, I'll be surprised.").signalType, "irrelevant");
});
