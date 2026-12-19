import assert from "node:assert/strict";
import test from "node:test";

import { getLocalRadarData } from "../lib/radar";
import { toPublicRadarSnapshot } from "../lib/radar/publicDto";
import { createObservedRegularResetEventRow } from "../lib/radar/regularResetSchedule";
import {
  aggregateResetTeaserStatus,
  getEffectiveTeaserStrength,
  getFallbackUiTeaserStrength,
  interpretTiboSignal,
  interpretTiboSignalForUi,
} from "../lib/radar/teaserStrength";
import type { ActiveTiboSignal } from "../lib/radar/types";
import { monitorRecoveryObservationsFor } from "./fixtures/monitorRecovery";

const NOW = new Date("2026-08-04T00:00:00.000Z");

type TeaserSignal = ActiveTiboSignal;

function signal(
  id: string,
  createdAt: string,
  teaserStrength: TeaserSignal["teaser_strength"] = null,
  options: Partial<TeaserSignal> = {},
): TeaserSignal {
  return {
    tweet_id: id,
    signal_type: "irrelevant",
    tweet_created_at: createdAt,
    teaser_strength: teaserStrength,
    verification_status: "auto_unverified",
    ...options,
  };
}

function formalReset(tweetCreatedAt: string) {
  return {
    tweet_id: "formal-reset",
    text: "Usage limits reset for all paid users of Codex and ChatGPT Work.",
    tweet_url: "https://x.com/thsottiaux/status/formal-reset",
    tweet_created_at: tweetCreatedAt,
    signal_type: "reset_executed" as const,
    confidence: 1,
    verification_status: "auto_unverified" as const,
    classification_source: "gemini",
  };
}

function activitySignal(
  id: string,
  createdAt: string,
  teaserStrength: TeaserSignal["teaser_strength"],
  options: Partial<TeaserSignal> = {},
) {
  return signal(id, createdAt, teaserStrength, {
    text: `${id} post text`,
    tweet_url: `https://x.com/thsottiaux/status/${id}`,
    expires_at: "2026-08-05T00:00:00.000Z",
    ...options,
  });
}

test("aggregates strong over a newer none within the 48-hour window", () => {
  assert.equal(
    aggregateResetTeaserStatus([
      signal("strong", "2026-08-03T23:00:00.000Z", "strong"),
      signal("none", "2026-08-03T23:30:00.000Z", "none"),
    ], null, NOW),
    "strong",
  );
});

test("manual final teaser strength takes precedence over the raw AI strength", () => {
  assert.equal(
    getEffectiveTeaserStrength({ teaser_strength: "weak", ai_teaser_strength: "strong" }),
    "weak",
  );
  assert.equal(
    getEffectiveTeaserStrength({ teaser_strength: null, ai_teaser_strength: "weak" }),
    "weak",
  );
  assert.equal(
    getEffectiveTeaserStrength({ teaser_strength: null, ai_teaser_strength: null }),
    null,
  );
});

test("aggregates weak over newer none and none when no stronger strength exists", () => {
  assert.equal(
    aggregateResetTeaserStatus([
      signal("weak", "2026-08-03T21:00:00.000Z", "weak"),
      signal("none", "2026-08-03T23:30:00.000Z", "none"),
    ], null, NOW),
    "weak",
  );
  assert.equal(
    aggregateResetTeaserStatus([
      signal("none-1", "2026-08-03T21:00:00.000Z", "none"),
      signal("none-2", "2026-08-03T23:30:00.000Z", "none"),
    ], null, NOW),
    "none",
  );
});

test("uses the strongest classified signal among mixed posts", () => {
  assert.equal(
    aggregateResetTeaserStatus([
      signal("none", "2026-08-03T20:00:00.000Z", "none"),
      signal("weak", "2026-08-03T21:00:00.000Z", "weak"),
      signal("strong", "2026-08-03T22:00:00.000Z", "strong"),
    ], null, NOW),
    "strong",
  );
});

test("includes the 48-hour boundary, excludes older posts, and ignores expires_at", () => {
  assert.equal(
    aggregateResetTeaserStatus([
      signal("boundary", "2026-08-02T00:00:00.000Z", "strong", {
        expires_at: "2026-08-02T01:00:00.000Z",
      }),
    ], null, NOW),
    "strong",
  );
  assert.equal(
    aggregateResetTeaserStatus([
      signal("old", "2026-08-01T23:59:59.000Z", "strong"),
    ], null, NOW),
    "none",
  );
});

test("clears pre-reset strengths and keeps post-reset strengths", () => {
  const beforeReset = getLocalRadarData({
    calculationNow: NOW,
    recentTiboSignals: [
      signal("strong-before-reset", "2026-08-03T11:00:00.000Z", "strong"),
    ],
    formalTiboResets: [formalReset("2026-08-03T12:00:00.000Z")],
    codexRecoveryObservations: monitorRecoveryObservationsFor([formalReset("2026-08-03T12:00:00.000Z")]),
  });
  const afterReset = getLocalRadarData({
    calculationNow: NOW,
    recentTiboSignals: [
      signal("strong-after-reset", "2026-08-03T13:00:00.000Z", "strong"),
    ],
    formalTiboResets: [formalReset("2026-08-03T12:00:00.000Z")],
    codexRecoveryObservations: monitorRecoveryObservationsFor([formalReset("2026-08-03T12:00:00.000Z")]),
  });

  assert.equal(toPublicRadarSnapshot(beforeReset, "ja", { calculationNow: NOW }).resetTeaserStatus, "none");
  assert.equal(toPublicRadarSnapshot(afterReset, "ja", { calculationNow: NOW }).resetTeaserStatus, "strong");
});

test("keeps a resolved future teaser when its forecast window follows the reset", () => {
  const resetAt = "2026-08-04T00:00:00.000Z";
  const futureWindow = {
    temporal_resolution_status: "resolved" as const,
    expected_start_at: "2026-08-04T12:00:00.000Z",
    expected_end_at: "2026-08-05T12:00:00.000Z",
  };

  assert.equal(
    aggregateResetTeaserStatus([
      signal("future-after-observation", "2026-08-03T23:58:00.000Z", "strong", futureWindow),
    ], resetAt, NOW),
    "strong",
  );
  assert.equal(
    aggregateResetTeaserStatus([
      signal("old-before-observation", "2026-08-03T23:54:59.000Z", "strong", futureWindow),
    ], resetAt, NOW),
    "strong",
  );
});

test("a later random reset consumes a teaser even after a regular boundary", () => {
  const regular = createObservedRegularResetEventRow(
    "2026-08-03T12:00:00.000Z",
    "2026-08-03T12:00:00.000Z",
  );
  const snapshot = toPublicRadarSnapshot(
    getLocalRadarData({
      calculationNow: NOW,
      regularResetEvents: [regular],
      formalTiboResets: [formalReset("2026-08-03T13:00:00.000Z")],
      codexRecoveryObservations: monitorRecoveryObservationsFor([formalReset("2026-08-03T13:00:00.000Z")]),
      recentTiboSignals: [
        signal("before-both-resets", "2026-08-03T11:00:00.000Z", "strong", {
          text: "A reset hint before both boundaries.",
          tweet_url: "https://x.com/thsottiaux/status/before-both-resets",
        }),
      ],
    }),
    "ja",
    { calculationNow: NOW },
  );

  assert.equal(snapshot.resetTeaserStatus, "none");
});

test("returns unknown for unclassified posts, none for no posts, and accepts replies", () => {
  assert.equal(
    aggregateResetTeaserStatus([
      signal("unclassified", "2026-08-03T23:00:00.000Z", null),
    ], null, NOW),
    "unknown",
  );
  assert.equal(aggregateResetTeaserStatus([], null, NOW), "none");
  assert.equal(
    aggregateResetTeaserStatus([
      signal("reply-strong", "2026-08-03T23:00:00.000Z", "strong", { is_reply: true }),
    ], null, NOW),
    "strong",
  );
  assert.equal(
    aggregateResetTeaserStatus([
      signal("rejected-strong", "2026-08-03T23:00:00.000Z", "strong", {
        verification_status: "rejected",
      }),
    ], null, NOW),
    "none",
  );
});

test("uses an active weak reply teaser for the related activity card", () => {
  const snapshot = toPublicRadarSnapshot(
    getLocalRadarData({
      calculationNow: NOW,
      recentTiboSignals: [
        signal("newer-irrelevant", "2026-08-03T23:30:00.000Z", "none", {
          text: "A newer unrelated post.",
          tweet_url: "https://x.com/thsottiaux/status/newer-irrelevant",
        }),
        signal("reply-weak", "2026-08-03T23:00:00.000Z", "weak", {
          is_reply: true,
          tweet_id: "reply-weak",
          signal_type: "irrelevant",
          text: "Maybe",
          tweet_url: "https://x.com/thsottiaux/status/reply-weak",
          reply_to_handles: ["@Ananth7e"],
          reply_context_text: "are we going to get a reset when codex crosses 20M users?",
        }),
      ],
    }),
    "en",
    { calculationNow: NOW },
  );

  assert.equal(snapshot.resetTeaserStatus, "weak");
  assert.equal(snapshot.latestTiboActivity?.text, "Maybe");
  assert.equal(snapshot.latestTiboActivity?.isReply, true);
  assert.equal(snapshot.latestTiboActivity?.replyContextText, "are we going to get a reset when codex crosses 20M users?");
  assert.deepEqual(snapshot.latestTiboActivity?.replyToHandles, ["@Ananth7e"]);
});

test("derives a strong UI teaser for a resolved affirmative reset-related official reply", () => {
  const ambiguousReply = signal("ambiguous-official-reply", "2026-08-03T23:00:00.000Z", null, {
    signal_type: "official_notice",
    confidence: 0.85,
    is_reply: true,
    text: "OK fine. But it's also still coming in Tuesday",
    reply_context_text: "you owe us a banked reset",
    temporal_resolution_status: "resolved",
    expected_start_at: "2026-08-05T00:00:00.000Z",
    expected_end_at: "2026-08-06T00:00:00.000Z",
  });

  assert.equal(getFallbackUiTeaserStrength(ambiguousReply, NOW), "strong");
  assert.equal(
    aggregateResetTeaserStatus([ambiguousReply], null, NOW),
    "strong",
  );
});

test("central interpretation separates source facts from presentation and eligibility", () => {
  const ambiguousReply = signal("ambiguous-interpretation", "2026-08-03T23:00:00.000Z", null, {
    signal_type: "official_notice",
    confidence: 0.85,
    is_reply: true,
    text: "OK fine. But it's also still coming in Tuesday",
    reply_context_text: "you owe us a banked reset",
    temporal_resolution_status: "resolved",
    expected_start_at: "2026-08-05T00:00:00.000Z",
    expected_end_at: "2026-08-06T00:00:00.000Z",
  });

  assert.deepEqual(interpretTiboSignal(ambiguousReply, NOW), {
    presentationDisposition: "strong_teaser",
    officialNoticeEligible: false,
    probabilityTeaserEligible: false,
    timedProbabilityEligible: true,
    historyEligible: false,
    contextDependence: "reply_context",
    reason: "strong_timed_context",
    uiTeaserFallback: true,
  });
});

test("weak contextual replies remain presentation-only and have no timed probability eligibility", () => {
  const weakReply = signal("weak-context", "2026-08-03T23:00:00.000Z", null, {
    signal_type: "official_notice",
    confidence: 0.85,
    is_reply: true,
    text: "Maybe tomorrow",
    reply_context_text: "you owe us a banked reset",
    temporal_resolution_status: "resolved",
    expected_start_at: "2026-08-05T00:00:00.000Z",
    expected_end_at: "2026-08-06T00:00:00.000Z",
  });

  assert.equal(interpretTiboSignal(weakReply, NOW).presentationDisposition, "weak_teaser");
  assert.equal(interpretTiboSignal(weakReply, NOW).timedProbabilityEligible, false);
});

test("central interpretation keeps a strict official notice from becoming a duplicate teaser", () => {
  const official = signal("strict-official", "2026-08-03T23:00:00.000Z", "weak", {
    signal_type: "official_notice",
    confidence: 0.99,
    is_reply: false,
    text: "The usage reset is scheduled for tomorrow.",
    expires_at: "2026-08-05T00:00:00.000Z",
  });

  assert.deepEqual(interpretTiboSignal(official, NOW), {
    presentationDisposition: "official",
    officialNoticeEligible: true,
    probabilityTeaserEligible: false,
    timedProbabilityEligible: false,
    historyEligible: false,
    contextDependence: "direct",
    reason: "official_source",
    uiTeaserFallback: false,
  });
});

test("verified manual replies can be official even when the author text is cryptic", () => {
  const manualReply = signal("manual-official-reply", "2026-08-03T23:00:00.000Z", null, {
    signal_type: "official_notice",
    confidence: 1,
    classification_source: "manual",
    verification_status: "confirmed",
    is_reply: true,
    is_quote: false,
    text: "3am on a Tuesday",
  });

  const interpretation = interpretTiboSignal(manualReply, NOW);
  assert.equal(interpretation.presentationDisposition, "official");
  assert.equal(interpretation.officialNoticeEligible, true);
});

test("manual confirmed strong reply teasers remain teasers with timed eligibility", () => {
  const manualReply = signal("manual-strong-reply-teaser", "2026-08-03T23:00:00.000Z", "strong", {
    signal_type: "teaser",
    confidence: 1,
    classification_source: "manual",
    verification_status: "confirmed",
    is_reply: true,
    is_quote: false,
    text: "3am on a Tuesday",
    reply_context_text: "When is the next reset?",
    temporal_resolution_status: "resolved",
    temporal_precision: "exact_time",
    expected_start_at: "2026-08-05T00:00:00.000Z",
    expected_end_at: "2026-08-05T00:00:00.000Z",
  });

  const interpretation = interpretTiboSignal(manualReply, NOW);
  assert.equal(interpretation.presentationDisposition, "strong_teaser");
  assert.equal(interpretation.officialNoticeEligible, false);
  assert.equal(interpretation.probabilityTeaserEligible, false);
  assert.equal(interpretation.timedProbabilityEligible, true);
  assert.equal(interpretation.historyEligible, false);
});

test("automatic official replies require explicit reset evidence in the author text", () => {
  const explicitReply = signal("explicit-official-reply", "2026-08-03T23:00:00.000Z", null, {
    signal_type: "official_notice",
    confidence: 0.99,
    classification_source: "gemini",
    verification_status: "auto_unverified",
    is_reply: true,
    text: "The usage reset will land Tuesday at 3am.",
    reply_context_text: "When will the reset arrive?",
  });
  const scheduledReply = signal("scheduled-official-reply", "2026-08-03T23:00:00.000Z", null, {
    ...explicitReply,
    tweet_id: "scheduled-official-reply",
    text: "The usage reset is scheduled for Tuesday at 3am.",
  });
  const crypticReply = signal("cryptic-auto-reply", "2026-08-03T23:00:00.000Z", null, {
    ...explicitReply,
    tweet_id: "cryptic-auto-reply",
    text: "3am on a Tuesday",
  });
  const quotedReply = signal("quoted-official-reply", "2026-08-03T23:00:00.000Z", null, {
    ...explicitReply,
    tweet_id: "quoted-official-reply",
    is_quote: true,
  });

  assert.equal(interpretTiboSignal(explicitReply, NOW).officialNoticeEligible, true);
  assert.equal(interpretTiboSignal(scheduledReply, NOW).officialNoticeEligible, true);
  assert.equal(interpretTiboSignal(crypticReply, NOW).officialNoticeEligible, false);
  assert.equal(interpretTiboSignal(quotedReply, NOW).officialNoticeEligible, false);
});

test("author-owned future reset replies stay strong activity teasers while the notice panel ignores confidence", () => {
  const calculationNow = new Date("2026-09-27T01:00:00.000Z");
  const target = activitySignal(
    "2103963215885701493",
    "2026-09-26T21:41:35.000Z",
    null,
    {
      signal_type: "official_notice",
      confidence: 0.9,
      classification_source: "gemini",
      verification_status: "auto_unverified",
      is_reply: true,
      is_quote: false,
      text: "Sorry Gia. More resets coming next week",
      reply_context_text: "The reset came right after my own reset, couldn’t be worse timing.",
      tweet_url: "https://x.com/thsottiaux/status/2103963215885701493",
      expires_at: "2026-09-27T23:54:06.930Z",
      temporal_resolution_status: "resolved",
      temporal_precision: "range",
      expected_start_at: "2026-09-28T07:00:00.000Z",
      expected_end_at: "2026-10-05T07:00:00.000Z",
    },
  );
  const priorCompletion = activitySignal(
    "prior-completion",
    "2026-09-26T20:00:00.000Z",
    null,
    {
      signal_type: "reset_executed",
      confidence: 0.99,
      classification_source: "gemini",
      text: "Resets all propagated. That will be all.",
    },
  );
  const interpretation = interpretTiboSignal(target, calculationNow);
  const withoutTarget = toPublicRadarSnapshot(
    getLocalRadarData({ calculationNow, recentTiboSignals: [priorCompletion] }),
    "en",
    { calculationNow },
  );
  const withTarget = toPublicRadarSnapshot(
    getLocalRadarData({ calculationNow, recentTiboSignals: [target, priorCompletion] }),
    "en",
    { calculationNow },
  );

  assert.equal(target.signal_type, "official_notice");
  assert.equal(target.confidence, 0.9);
  assert.equal(interpretation.presentationDisposition, "strong_teaser");
  assert.equal(interpretation.officialNoticeEligible, false);
  assert.equal(interpretation.uiTeaserFallback, true);
  assert.equal(interpretation.timedProbabilityEligible, false);
  assert.equal(interpretation.historyEligible, false);
  assert.equal(withTarget.resetTeaserStatus, "strong");
  assert.equal(withTarget.latestTiboActivity?.text, target.text);
  assert.equal(withTarget.latestTiboActivity?.classification, "teaser");
  assert.equal(withTarget.latestTiboActivity?.teaserStrength, "strong");
  assert.equal(withTarget.latestTiboActivity?.isReply, true);
  assert.equal(
    withTarget.latestTiboActivity?.replyContextText,
    "The reset came right after my own reset, couldn’t be worse timing.",
  );
  assert.equal(withTarget.latestTiboActivity?.temporalResolutionStatus, "resolved");
  assert.equal(withTarget.latestTiboActivity?.expectedStartAt, "2026-09-28T07:00:00.000Z");
  assert.equal(withTarget.latestTiboActivity?.expectedEndAt, "2026-10-05T07:00:00.000Z");
  assert.equal(withTarget.viewModel.activeWindow.kind, "official");
  assert.equal(withTarget.lastRandomResetAt, withoutTarget.lastRandomResetAt);
  assert.deepEqual(withTarget.viewModel.recentHistory, withoutTarget.viewModel.recentHistory);
  for (const horizon of ["12h", "24h", "48h", "72h"] as const) {
    assert.equal(
      withTarget.viewModel[`probability${horizon}`],
      withoutTarget.viewModel[`probability${horizon}`],
    );
  }
});

test("keeps a strong resolved-window activity teaser and the notice without changing forecast inputs", () => {
  const createdAt = "2026-09-26T21:41:35.000Z";
  const target = activitySignal(
    "2103963215885701493",
    createdAt,
    null,
    {
      signal_type: "official_notice",
      confidence: 0.9,
      classification_source: "gemini",
      verification_status: "auto_unverified",
      is_reply: true,
      is_quote: false,
      text: "Sorry Gia. More resets coming next week",
      reply_context_text: "The reset came right after my own reset, couldn’t be worse timing.",
      tweet_url: "https://x.com/thsottiaux/status/2103963215885701493",
      expires_at: "2026-09-27T23:54:06.930Z",
      temporal_resolution_status: "resolved",
      temporal_precision: "range",
      expected_start_at: "2026-09-28T07:00:00.000Z",
      expected_end_at: "2026-10-05T07:00:00.000Z",
    },
  );
  const priorCompletion = activitySignal(
    "prior-completion",
    "2026-09-26T20:00:00.000Z",
    null,
    {
      signal_type: "reset_executed",
      confidence: 0.99,
      classification_source: "gemini",
      text: "Resets all propagated. That will be all.",
    },
  );
  const snapshotAt = (time: string, includeTarget = true) => {
    const calculationNow = new Date(time);
    const snapshot = toPublicRadarSnapshot(
      getLocalRadarData({
        calculationNow,
        recentTiboSignals: includeTarget ? [target, priorCompletion] : [priorCompletion],
      }),
      "en",
      { calculationNow },
    );
    return snapshot;
  };

  const recent = snapshotAt("2026-09-27T01:00:00.000Z");
  const beyondLookback = snapshotAt("2026-09-29T06:00:00.000Z");
  const beforeWindowEnd = snapshotAt("2026-10-05T06:59:59.999Z");
  const atWindowEnd = snapshotAt("2026-10-05T07:00:00.000Z");
  const beyondLookbackNow = new Date("2026-09-29T06:00:00.000Z");
  const normalInterpretation = interpretTiboSignal(target, beyondLookbackNow);
  const uiInterpretation = interpretTiboSignalForUi(target, beyondLookbackNow);

  assert.equal(normalInterpretation.presentationDisposition, "none");
  assert.equal(normalInterpretation.timedProbabilityEligible, false);
  assert.equal(normalInterpretation.historyEligible, false);
  assert.equal(uiInterpretation.presentationDisposition, "strong_teaser");
  assert.equal(uiInterpretation.officialNoticeEligible, false);
  assert.equal(uiInterpretation.timedProbabilityEligible, false);
  assert.equal(uiInterpretation.historyEligible, false);
  assert.equal(recent.resetTeaserStatus, "strong");
  assert.equal(beyondLookback.resetTeaserStatus, "strong");
  assert.equal(beforeWindowEnd.resetTeaserStatus, "strong");
  // The temporary presentation-only override remains strong after this resolved window ends.
  assert.equal(atWindowEnd.resetTeaserStatus, "strong");
  assert.equal(beyondLookback.latestTiboActivity?.text, target.text);
  assert.equal(beyondLookback.latestTiboActivity?.classification, "teaser");
  assert.equal(beyondLookback.latestTiboActivity?.teaserStrength, "strong");
  assert.equal(beyondLookback.latestTiboActivity?.expectedEndAt, target.expected_end_at);
  assert.equal(beyondLookback.viewModel.activeWindow.kind, "official");

  const withoutTarget = snapshotAt("2026-09-29T06:00:00.000Z", false);
  assert.equal(beyondLookback.lastRandomResetAt, withoutTarget.lastRandomResetAt);
  assert.deepEqual(beyondLookback.viewModel.recentHistory, withoutTarget.viewModel.recentHistory);
  assert.equal(withoutTarget.viewModel.activeWindow.kind, "none");
  for (const horizon of ["12h", "24h", "48h", "72h"] as const) {
    assert.equal(
      beyondLookback.viewModel[`probability${horizon}`],
      withoutTarget.viewModel[`probability${horizon}`],
    );
  }
});

test("keeps the 48-hour cutoff for weak, unresolved, rejected, terminated, and consumed teasers", () => {
  const createdAt = "2026-09-26T21:41:35.000Z";
  const now = new Date("2026-09-29T06:00:00.000Z");
  const base = {
    signal_type: "official_notice" as const,
    confidence: 0.9,
    classification_source: "gemini",
    verification_status: "auto_unverified" as const,
    is_reply: true,
    is_quote: false,
    text: "Sorry Gia. More resets coming next week",
    reply_context_text: "The reset came right after my own reset, couldn’t be worse timing.",
    temporal_resolution_status: "resolved" as const,
    temporal_precision: "range" as const,
    expected_start_at: "2026-09-28T07:00:00.000Z",
    expected_end_at: "2026-10-05T07:00:00.000Z",
  };
  const weak = activitySignal("weak-live-window", createdAt, "weak", base);
  const unresolved = activitySignal("unresolved-live-window", createdAt, null, {
    ...base,
    temporal_resolution_status: "unresolved",
  });
  const unresolvedStrong = activitySignal("unresolved-strong-live-window", createdAt, "strong", {
    signal_type: "teaser",
    temporal_resolution_status: "unresolved",
    expected_start_at: "2026-09-28T07:00:00.000Z",
    expected_end_at: "2026-10-05T07:00:00.000Z",
  });
  const malformedStrong = activitySignal("malformed-strong-live-window", createdAt, "strong", {
    signal_type: "teaser",
    temporal_resolution_status: "resolved",
    expected_start_at: "not-a-timestamp",
    expected_end_at: "2026-10-05T07:00:00.000Z",
  });
  const rejected = activitySignal("rejected-live-window", createdAt, null, {
    ...base,
    verification_status: "rejected",
  });
  const terminated = activitySignal("2097043464538264003", createdAt, null, base);
  const noWindow = activitySignal("strong-without-window", createdAt, "strong", {
    signal_type: "teaser",
  });

  for (const candidate of [weak, unresolved, unresolvedStrong, malformedStrong, rejected, terminated, noWindow]) {
    assert.equal(aggregateResetTeaserStatus([candidate], null, now), "none", candidate.tweet_id);
  }
  assert.equal(
    aggregateResetTeaserStatus([activitySignal("consumed-live-window", createdAt, null, base)],
      "2026-09-30T12:00:00.000Z",
      new Date("2026-09-30T12:00:00.001Z")),
    "none",
  );
});

test("author-owned future reset reply fallback rejects uncertainty, negation, completion, missing author evidence, unresolved timing, and low confidence", () => {
  const calculationNow = new Date("2026-09-27T01:00:00.000Z");
  const base = {
    signal_type: "official_notice" as const,
    confidence: 0.9,
    classification_source: "gemini",
    verification_status: "auto_unverified" as const,
    is_reply: true,
    is_quote: false,
    reply_context_text: "The reset came right after my own reset, couldn’t be worse timing.",
    temporal_resolution_status: "resolved" as const,
    expected_start_at: "2026-09-28T07:00:00.000Z",
    expected_end_at: "2026-10-05T07:00:00.000Z",
  };
  const cases: Array<[string, Partial<TeaserSignal>]> = [
    ["uncertain", { text: "Maybe more resets next week" }],
    ["tentative", { text: "More resets may come next week" }],
    ["negated", { text: "No resets next week" }],
    ["completion-only", { text: "Resets all propagated" }],
    ["author-missing-reset", { text: "More coming next week", reply_context_text: "Reset please?" }],
    ["unresolved", { text: "More resets coming next week", temporal_resolution_status: "unresolved" }],
    ["low-confidence", { text: "More resets coming next week", confidence: 0.79 }],
    ["quoted", { text: "More resets coming next week", is_quote: true }],
    ["past-window", {
      text: "More resets coming next week",
      expected_start_at: "2026-09-26T07:00:00.000Z",
      expected_end_at: "2026-09-26T08:00:00.000Z",
    }],
  ];

  for (const [id, overrides] of cases) {
    const candidate = signal(id, "2026-09-26T21:41:35.000Z", null, {
      ...base,
      text: "More resets coming next week",
      ...overrides,
    });
    const interpretation = interpretTiboSignal(candidate, calculationNow);
    assert.notEqual(interpretation.presentationDisposition, "strong_teaser", id);
    assert.equal(interpretation.uiTeaserFallback, false, id);
  }
});

test("central interpretation preserves direct teaser and history eligibility as separate axes", () => {
  const directTeaser = signal("direct-teaser", "2026-08-03T23:00:00.000Z", "strong", {
    signal_type: "teaser",
    confidence: 0.9,
    is_reply: false,
    text: "Maybe I will press the reset button tomorrow.",
    temporal_resolution_status: "resolved",
    expected_start_at: "2026-08-05T00:00:00.000Z",
    expected_end_at: "2026-08-06T00:00:00.000Z",
  });
  const completed = signal("completed-reset", "2026-08-03T23:00:00.000Z", null, {
    signal_type: "reset_executed",
    confidence: 0.99,
    is_reply: false,
    text: "Usage limits have been reset for everyone.",
  });

  assert.equal(interpretTiboSignal(directTeaser, NOW).presentationDisposition, "strong_teaser");
  assert.equal(interpretTiboSignal(directTeaser, NOW).probabilityTeaserEligible, true);
  assert.equal(interpretTiboSignal(directTeaser, NOW).timedProbabilityEligible, true);
  assert.equal(interpretTiboSignal(directTeaser, NOW).historyEligible, false);
  assert.equal(interpretTiboSignal(completed, NOW).presentationDisposition, "none");
  assert.equal(interpretTiboSignal(completed, NOW).historyEligible, true);
});

test("quote reset signals are history eligible only if quoting Tibo himself", () => {
  const baseSignal = {
    tweet_id: "quote-reset-test",
    tweet_created_at: "2026-08-04T00:00:00.000Z",
    signal_type: "reset_executed" as const,
    confidence: 0.99,
    is_reply: false,
    text: "Usage limits have been reset for everyone.",
  };

  const externalQuote = {
    ...baseSignal,
    is_quote: true,
    quote_author_handle: "someone_else",
    quote_tweet_url: "https://x.com/someone_else/status/12345",
  };
  assert.equal(interpretTiboSignal(externalQuote, NOW).historyEligible, false);

  const anonymousQuote = {
    ...baseSignal,
    is_quote: true,
  };
  assert.equal(interpretTiboSignal(anonymousQuote, NOW).historyEligible, false);

  const selfQuoteHandle = {
    ...baseSignal,
    is_quote: true,
    quote_author_handle: "@thsottiaux",
  };
  assert.equal(interpretTiboSignal(selfQuoteHandle, NOW).historyEligible, true);

  const selfQuoteUrl = {
    ...baseSignal,
    is_quote: true,
    quote_tweet_url: "https://x.com/thsottiaux/status/2083395000000000000",
  };
  assert.equal(interpretTiboSignal(selfQuoteUrl, NOW).historyEligible, true);
});

test("does not derive a UI teaser from ordinary, unrelated, rejected, or context-free replies", () => {
  const base = {
    is_reply: true,
    signal_type: "official_notice" as const,
    confidence: 0.85,
    temporal_resolution_status: "resolved" as const,
    expected_start_at: "2026-08-05T00:00:00.000Z",
    expected_end_at: "2026-08-06T00:00:00.000Z",
  };
  const ordinaryReply = signal("ordinary-reply", "2026-08-03T23:00:00.000Z", null, {
    ...base,
    signal_type: "irrelevant",
    text: "Always improving",
    reply_context_text: "Thanks for the update.",
  });
  const unrelatedTuesday = signal("unrelated-tuesday", "2026-08-03T23:00:00.000Z", null, {
    ...base,
    text: "I will check Tuesday",
    reply_context_text: "See you then.",
  });
  const rejected = signal("rejected-reply", "2026-08-03T23:00:00.000Z", null, {
    ...base,
    text: "The reset is still coming Tuesday",
    reply_context_text: "you owe us a reset",
    verification_status: "rejected",
  });
  const contextFree = signal("context-free-reply", "2026-08-03T23:00:00.000Z", null, {
    ...base,
    text: "The reset is still coming Tuesday",
    reply_context_text: null,
  });
  const explicitNo = signal("explicit-no-reply", "2026-08-03T23:00:00.000Z", null, {
    ...base,
    text: "No reset tonight",
    reply_context_text: "you owe us a banked reset",
  });
  const completed = signal("completed-reply", "2026-08-03T23:00:00.000Z", null, {
    ...base,
    text: "I already pressed the reset button Tuesday",
    reply_context_text: "you owe us a banked reset",
  });
  const old = signal("old-reply", "2026-07-31T23:00:00.000Z", null, {
    ...base,
    text: "It is still coming Tuesday",
    reply_context_text: "you owe us a banked reset",
    temporal_resolution_status: "unresolved",
  });
  const highConfidenceNotice = signal("high-confidence-notice", "2026-08-03T23:00:00.000Z", null, {
    ...base,
    is_reply: false,
    confidence: 0.99,
    text: "The reset is still coming Tuesday",
    reply_context_text: "you owe us a banked reset",
  });

  for (const candidate of [ordinaryReply, unrelatedTuesday, rejected, explicitNo, completed, old, highConfidenceNotice]) {
    assert.equal(getFallbackUiTeaserStrength(candidate, NOW), null, candidate.tweet_id);
  }
  assert.equal(getFallbackUiTeaserStrength(contextFree, NOW), "strong");
  assert.equal(aggregateResetTeaserStatus([ordinaryReply], null, NOW), "unknown");
});

test("keeps the latest post projection separate from the aggregated teaser status", () => {
  const snapshot = toPublicRadarSnapshot(
    getLocalRadarData({
      calculationNow: NOW,
      recentTiboSignals: [
        signal("latest-none", "2026-08-03T23:30:00.000Z", "none", {
          tweet_id: "latest-none",
          signal_type: "irrelevant",
          text: "A newer unrelated post.",
          tweet_url: "https://x.com/thsottiaux/status/latest-none",
        }),
        signal("older-strong", "2026-08-03T23:00:00.000Z", "strong", {
          tweet_id: "older-strong",
          signal_type: "teaser",
          text: "A strong reset hint.",
          tweet_url: "https://x.com/thsottiaux/status/older-strong",
        }),
      ],
    }),
    "en",
    { calculationNow: NOW },
  );

  assert.equal(snapshot.latestTiboActivity?.teaserStrength, "strong");
  assert.equal(snapshot.latestTiboActivity?.text, "A strong reset hint.");
  assert.equal(snapshot.resetTeaserStatus, "strong");
});

test("uses the newest related post while keeping status aggregation independent", () => {
  const snapshotFor = (signals: TeaserSignal[]) =>
    toPublicRadarSnapshot(
      getLocalRadarData({ calculationNow: NOW, recentTiboSignals: signals }),
      "en",
      { calculationNow: NOW },
    );

  const olderStrongNewerNone = snapshotFor([
    activitySignal("strong", "2026-08-03T21:00:00.000Z", "strong"),
    activitySignal("none", "2026-08-03T23:00:00.000Z", "none"),
  ]);
  assert.equal(olderStrongNewerNone.latestTiboActivity?.text, "strong post text");
  assert.equal(olderStrongNewerNone.resetTeaserStatus, "strong");

  const olderWeakNewerNone = snapshotFor([
    activitySignal("weak", "2026-08-03T21:00:00.000Z", "weak"),
    activitySignal("none", "2026-08-03T23:00:00.000Z", "none"),
  ]);
  assert.equal(olderWeakNewerNone.latestTiboActivity?.text, "weak post text");
  assert.equal(olderWeakNewerNone.resetTeaserStatus, "weak");

  const olderStrongNewerWeak = snapshotFor([
    activitySignal("strong", "2026-08-03T21:00:00.000Z", "strong"),
    activitySignal("weak", "2026-08-03T23:00:00.000Z", "weak"),
  ]);
  assert.equal(olderStrongNewerWeak.latestTiboActivity?.text, "weak post text");
  assert.equal(olderStrongNewerWeak.resetTeaserStatus, "strong");

  const newerNotice = snapshotFor([
    activitySignal("weak", "2026-08-03T21:00:00.000Z", "weak"),
    activitySignal("notice", "2026-08-03T23:00:00.000Z", null, {
      signal_type: "official_notice",
      confidence: 0.99,
      expires_at: "2026-08-05T01:00:00.000Z",
    }),
  ]);
  assert.equal(newerNotice.latestTiboActivity?.text, "notice post text");
  assert.equal(newerNotice.latestTiboActivity?.classification, "official_notice");

  const specificNotice = snapshotFor([
    activitySignal("daypart-notice", "2026-08-03T21:00:00.000Z", null, {
      signal_type: "official_notice",
      confidence: 0.99,
      text: "The BANKED reset will arrive during the day.",
      ai_temporal_precision: "daypart",
      temporal_resolution_status: "resolved",
      expected_start_at: "2026-08-04T00:00:00.000Z",
      expected_end_at: "2026-08-04T12:00:00.000Z",
    }),
    activitySignal("deadline-notice", "2026-08-03T22:00:00.000Z", null, {
      signal_type: "official_notice",
      confidence: 0.99,
      text: "The BANKED reset will be there by 8pm PST.",
      ai_temporal_precision: "range",
      temporal_resolution_status: "resolved",
      expected_start_at: "2026-08-04T03:00:00.000Z",
      expected_end_at: "2026-08-04T04:00:00.000Z",
    }),
    activitySignal("low-information-notice", "2026-08-03T23:00:00.000Z", null, {
      signal_type: "official_notice",
      confidence: 0.99,
      text: "Yep, still coming!",
    }),
  ]);
  assert.equal(specificNotice.latestTiboActivity?.text, "The BANKED reset will be there by 8pm PST.");
});

test("falls back to the latest normal post when no related post is valid", () => {
  const snapshotFor = (signals: TeaserSignal[]) =>
    toPublicRadarSnapshot(
      getLocalRadarData({ calculationNow: NOW, recentTiboSignals: signals }),
      "en",
      { calculationNow: NOW },
    );

  const noRelated = snapshotFor([
    activitySignal("old-strong", "2026-08-01T23:59:59.000Z", "strong"),
    activitySignal("new-none", "2026-08-03T23:30:00.000Z", "none"),
  ]);
  assert.equal(noRelated.latestTiboActivity?.text, "new-none post text");

  const beforeReset = snapshotFor([
    activitySignal("before-reset", "2026-08-01T02:00:00.000Z", "strong"),
    activitySignal("after-reset-none", "2026-08-03T23:30:00.000Z", "none"),
  ]);
  assert.equal(beforeReset.latestTiboActivity?.text, "after-reset-none post text");

  const rejected = snapshotFor([
    activitySignal("rejected-strong", "2026-08-03T21:00:00.000Z", "strong", {
      verification_status: "rejected",
    }),
    activitySignal("accepted-none", "2026-08-03T23:30:00.000Z", "none"),
  ]);
  assert.equal(rejected.latestTiboActivity?.text, "accepted-none post text");

});

test("keeps an eligible UI teaser related after its expires_at", () => {
  const snapshot = toPublicRadarSnapshot(
    getLocalRadarData({
      calculationNow: NOW,
      recentTiboSignals: [
        activitySignal("expired-reply", "2026-08-03T23:00:00.000Z", "weak", {
          is_reply: true,
          expires_at: "2026-08-03T23:30:00.000Z",
          reply_to_handles: ["@Ananth7e"],
          reply_context_text: "An expired parent context.",
        }),
        activitySignal("newest-normal", "2026-08-03T23:30:00.000Z", "none"),
      ],
    }),
    "en",
    { calculationNow: NOW },
  );

  assert.equal(snapshot.resetTeaserStatus, "weak");
  assert.equal(snapshot.latestTiboActivity?.text, "expired-reply post text");
  assert.equal(snapshot.latestTiboActivity?.isReply, true);
  assert.equal(snapshot.latestTiboActivity?.replyContextText, "An expired parent context.");
  assert.deepEqual(snapshot.latestTiboActivity?.replyToHandles, ["@Ananth7e"]);
  assert.equal(snapshot.latestTiboActivity?.teaserStrength, "weak");
});

test("terminates the Astra rollout teaser at its explicit completion boundary without affecting unrelated teasers", () => {
  const beforeTermination = new Date("2026-09-04T22:30:28.999Z");
  const terminationAt = new Date("2026-09-04T22:30:29.000Z");
  const astraTeaser = activitySignal(
    "2095597168816226335",
    "2026-09-03T19:37:54.000Z",
    "weak",
  );
  const unrelatedTeaser = activitySignal(
    "unrelated-weak-teaser",
    "2026-09-04T21:30:00.000Z",
    "weak",
  );

  assert.equal(aggregateResetTeaserStatus([astraTeaser], null, beforeTermination), "weak");
  assert.equal(aggregateResetTeaserStatus([astraTeaser], null, terminationAt), "none");
  assert.equal(aggregateResetTeaserStatus([unrelatedTeaser], null, terminationAt), "weak");
});

test("expires the confirmed weak teaser at its own explicit expires_at boundary", () => {
  const beforeExpiry = new Date("2026-09-04T15:46:10.999Z");
  const expiry = new Date("2026-09-04T15:46:11.000Z");
  const teaser = activitySignal(
    "2095538856296898868",
    "2026-09-03T15:46:11.000Z",
    "weak",
  );

  assert.equal(aggregateResetTeaserStatus([teaser], null, beforeExpiry), "weak");
  assert.equal(aggregateResetTeaserStatus([teaser], null, expiry), "none");
  assert.equal(aggregateResetTeaserStatus([
    teaser,
    activitySignal("unrelated-after-expiry", "2026-09-04T15:00:00.000Z", "weak"),
  ], null, expiry), "weak");
});

test("teaser strength changes calibrated probabilities while preserving UI status", () => {
  const makeSnapshot = (teaserStrength: TeaserSignal["teaser_strength"]) =>
    toPublicRadarSnapshot(
      getLocalRadarData({
        calculationNow: NOW,
        activeTiboSignals: [
          {
            tweet_id: `probability-${teaserStrength ?? "unknown"}`,
            signal_type: "irrelevant",
            text: "Unrelated post",
            tweet_url: "https://x.com/thsottiaux/status/probability",
            tweet_created_at: "2026-08-03T23:00:00.000Z",
            expires_at: "2026-08-05T23:00:00.000Z",
            verification_status: "auto_unverified",
            teaser_strength: teaserStrength,
          },
        ],
      }),
      "ja",
      { calculationNow: NOW },
    );

  const none = makeSnapshot("none");
  const weak = makeSnapshot("weak");
  const strong = makeSnapshot("strong");

  assert.ok(weak.viewModel.probability24h !== undefined);
  assert.ok(weak.viewModel.probability48h !== undefined);
  assert.ok(strong.viewModel.probability24h !== undefined);
  assert.ok(strong.viewModel.probability48h !== undefined);
  assert.ok(none.viewModel.probability24h !== undefined);
  assert.ok(none.viewModel.probability48h !== undefined);
  assert.ok(weak.viewModel.probability24h > none.viewModel.probability24h);
  assert.ok(weak.viewModel.probability48h > none.viewModel.probability48h);
  assert.ok(strong.viewModel.probability24h > weak.viewModel.probability24h);
  assert.ok(strong.viewModel.probability48h > weak.viewModel.probability48h);
  assert.equal(none.resetTeaserStatus, "none");
  assert.equal(weak.resetTeaserStatus, "weak");
  assert.equal(strong.resetTeaserStatus, "strong");
});


test("a completion-only self-quote is not a hint, including alongside a real future hint", () => {
  const completion = signal("12346", "2026-08-03T23:00:00.000Z", null, {
    text: "Back to 100%. What will you do this weekend?",
    tweet_url: "https://x.com/thsottiaux/status/12346",
    is_quote: true,
    quote_tweet_url: "https://x.com/thsottiaux/status/12345",
    quote_author_handle: "@thsottiaux",
    quote_context_text: "Reset landing tomorrow by 4pm PST.",
  });
  const boundary = "2026-08-03T22:45:00.000Z";
  assert.equal(aggregateResetTeaserStatus([completion], boundary, NOW), "none");
  const publicSnapshot = toPublicRadarSnapshot(
    getLocalRadarData({ calculationNow: NOW, recentTiboSignals: [completion] }), "ja", { calculationNow: NOW },
  );
  assert.equal(publicSnapshot.resetTeaserStatus, "none");
  assert.equal(aggregateResetTeaserStatus([completion, signal("unreviewed", completion.tweet_created_at)], boundary, NOW), "unknown");
  assert.equal(aggregateResetTeaserStatus([completion, signal("future", completion.tweet_created_at, "weak")], boundary, NOW), "weak");
  assert.equal(aggregateResetTeaserStatus([
    { ...completion, text: "Back to 100%. Another reset tomorrow.", teaser_strength: "strong" },
  ], boundary, NOW), "strong");
});
