import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { getLocalRadarData } from "../lib/radar";
import {
  getActiveOfficialNotice,
  getLocalProbabilityCalculation,
  getLocalResetProbability,
} from "../lib/radar/probability";
import { toPublicRadarSnapshot } from "../lib/radar/publicDto";
import { getLastForcedRecoveryResetAt } from "../lib/radar/recoveryBoundary";
import { buildResetExecutionEstimate } from "../lib/radar/resetExecution";
import {
  expandTiboSignalVariants,
  setTiboSecondaryManualOverride,
} from "../lib/radar/tiboSecondarySignal";
import type { ActiveTiboSignal } from "../lib/radar/types";
import {
  collectOfficialTiboNoticeSignals,
  findRelatedTiboNoticeCluster,
  type FormalTiboResetSignal,
} from "../lib/radar/tiboHistory";
import { monitorRecoveryObservationsFor } from "./fixtures/monitorRecovery";

const NOW = new Date("2026-08-24T09:10:00.000Z");

type SecondarySignal = NonNullable<ActiveTiboSignal["secondary_signal"]>;

function completedPost(
  id: string,
  text: string,
  secondarySignal: SecondarySignal | null,
  createdAt = "2026-08-24T09:00:00.000Z",
): ActiveTiboSignal {
  return {
    tweet_id: id,
    text,
    tweet_url: `https://x.com/thsottiaux/status/${id}`,
    tweet_created_at: createdAt,
    signal_type: "reset_executed",
    confidence: 0.98,
    verification_status: "auto_unverified",
    classification_source: "gemini",
    expires_at: "2026-08-25T09:00:00.000Z",
    secondary_signal: secondarySignal,
  };
}

function futureSignal(
  signalType: "official_notice" | "teaser" | "none",
  options: Partial<SecondarySignal> = {},
): SecondarySignal {
  return {
    signalType,
    teaserStrength: signalType === "teaser" ? "strong" : null,
    confidence: 0.96,
    evidenceQuote: "tomorrow",
    reasonJa: "次のリセットに関する将来シグナルです。",
    ...options,
  };
}

test("projects a secondary signal with a stable virtual id without deduping the primary", () => {
  const parent = completedPost(
    "composite-parent",
    "Reset is done. Might press the reset button again tomorrow.",
    futureSignal("teaser", {
      teaserStrength: "strong",
      evidenceQuote: "Might press the reset button again tomorrow",
    }),
  );

  const projected = expandTiboSignalVariants([parent]);
  assert.deepEqual(projected.map((signal) => signal.tweet_id), [
    "composite-parent",
    "composite-parent#secondary",
  ]);
  assert.equal(projected[0].signal_type, "reset_executed");
  assert.equal(projected[1].signal_type, "teaser");
  assert.equal(projected[1].parent_tweet_id, "composite-parent");
  assert.equal(projected[1].is_secondary_future_signal, true);
});

test("completed reset plus a secondary official notice remains active at the same timestamp", () => {
  const parent = completedPost(
    "composite-official",
    "Reset is done. We will reset everyone again tomorrow.",
    futureSignal("official_notice", {
      teaserStrength: null,
      confidence: 0.99,
      evidenceQuote: "We will reset everyone again tomorrow",
    }),
  );
  const data = getLocalRadarData({
    calculationNow: NOW,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
    formalTiboResets: [parent as unknown as FormalTiboResetSignal],
    codexRecoveryObservations: monitorRecoveryObservationsFor([parent]),
  });

  const notice = getActiveOfficialNotice(data, null, NOW);
  assert.equal(notice?.id, "composite-official#secondary");
  assert.equal(getLocalResetProbability(data, "24h", undefined, notice, NOW), 0.9);
  assert.equal(getLocalResetProbability(data, "48h", undefined, notice, NOW), 0.96);

  const activity = toPublicRadarSnapshot(data, "en", { calculationNow: NOW }).latestTiboActivity;
  assert.equal(activity?.classification, "official_notice");
  assert.equal(activity?.text, parent.text);
  assert.equal(activity?.createdAt, parent.tweet_created_at);
  assert.equal(activity?.sourceUrl, parent.tweet_url);
  assert.equal("tweet_id" in (activity ?? {}), false);
  assert.doesNotMatch(JSON.stringify(activity), /#secondary/);
});

test("completed reset plus a secondary strong teaser remains in the next cycle", () => {
  const parent = completedPost(
    "composite-strong",
    "Reset is done. Might press the reset button again tomorrow.",
    futureSignal("teaser", {
      teaserStrength: "strong",
      evidenceQuote: "Might press the reset button again tomorrow",
    }),
  );
  const data = getLocalRadarData({
    calculationNow: NOW,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
  });

  const snapshot = toPublicRadarSnapshot(data, "ja", { calculationNow: NOW });
  assert.equal(snapshot.resetTeaserStatus, "strong");
  assert.deepEqual(snapshot.latestTiboActivity, {
    classification: "teaser",
    teaserStrength: "strong",
    text: parent.text,
    createdAt: parent.tweet_created_at,
    sourceUrl: parent.tweet_url,
    isReply: false,
    replyContextText: null,
    replyToHandles: [],
  });
  assert.doesNotMatch(JSON.stringify(snapshot.latestTiboActivity), /#secondary|tweet_id/);
});

test("completed reset plus a secondary weak teaser is independently aggregated", () => {
  const parent = completedPost(
    "composite-weak",
    "Reset is done. Maybe another surprise tomorrow.",
    futureSignal("teaser", {
      teaserStrength: "weak",
      evidenceQuote: "Maybe another surprise tomorrow",
    }),
  );
  const data = getLocalRadarData({
    calculationNow: NOW,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
  });

  const snapshot = toPublicRadarSnapshot(data, "ja", { calculationNow: NOW });
  assert.equal(snapshot.resetTeaserStatus, "weak");
  assert.deepEqual(snapshot.latestTiboActivity, {
    classification: "teaser",
    teaserStrength: "weak",
    text: parent.text,
    createdAt: parent.tweet_created_at,
    sourceUrl: parent.tweet_url,
    isReply: false,
    replyContextText: null,
    replyToHandles: [],
  });
  assert.doesNotMatch(JSON.stringify(snapshot.latestTiboActivity), /#secondary|tweet_id/);
});

test("a newer unrelated post does not displace a related secondary teaser", () => {
  const parent = completedPost(
    "composite-with-newer-unrelated",
    "Reset is done. Maybe another surprise tomorrow.",
    futureSignal("teaser", {
      teaserStrength: "weak",
      evidenceQuote: "Maybe another surprise tomorrow",
    }),
    "2026-08-24T09:00:00.000Z",
  );
  const newerUnrelated: ActiveTiboSignal = {
    tweet_id: "newer-unrelated",
    text: "A newer post unrelated to resets.",
    tweet_url: "https://x.com/thsottiaux/status/newer-unrelated",
    tweet_created_at: "2026-08-24T09:05:00.000Z",
    signal_type: "irrelevant",
    confidence: 0.99,
    verification_status: "auto_unverified",
    classification_source: "gemini",
    expires_at: "2026-08-25T09:05:00.000Z",
  };
  const data = getLocalRadarData({
    calculationNow: NOW,
    activeTiboSignals: [parent, newerUnrelated],
    recentTiboSignals: [parent, newerUnrelated],
  });

  const activity = toPublicRadarSnapshot(data, "ja", { calculationNow: NOW }).latestTiboActivity;
  assert.equal(activity?.classification, "teaser");
  assert.equal(activity?.teaserStrength, "weak");
  assert.equal(activity?.text, parent.text);
  assert.equal(activity?.sourceUrl, parent.tweet_url);
});

test("an unrelated future continuation on the real composite post has no reset secondary signal", () => {
  const text = "Good Sunday. Reset has been propagated to accounts and we landed some fixes to usage for things mentioned yesterday as issues we found. You should feel a positive difference. More to come tomorrow and will keep communicating.";
  const parent = completedPost(
    "2091688655828246890",
    text,
    futureSignal("none", {
      teaserStrength: null,
      confidence: 0.91,
      evidenceQuote: "More to come tomorrow",
      reasonJa: "追加内容を示すだけで、次回リセットの予告とは断定できません。",
    }),
  );
  const data = getLocalRadarData({
    calculationNow: NOW,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
  });

  assert.equal(getActiveOfficialNotice(data, null, NOW), null);
  assert.equal(toPublicRadarSnapshot(data, "ja", { calculationNow: NOW }).resetTeaserStatus, "none");
});

test("the real composite post can use a manual weak secondary override without an official notice", () => {
  const text = "Good Sunday. Reset has been propagated to accounts and we landed some fixes to usage for things mentioned yesterday as issues we found. You should feel a positive difference. More to come tomorrow and will keep communicating.";
  const aiSecondary = futureSignal("none", {
    confidence: 1,
    evidenceQuote: null,
    reasonJa: "翌日の追加更新であり、次回リセットの予告ではありません。",
  });
  const parent = completedPost(
    "2091688655828246890",
    text,
    setTiboSecondaryManualOverride(aiSecondary, {
      signalType: "teaser",
      teaserStrength: "weak",
      reasonJa: "手動確認: 完了済みreset後の次回resetを弱く示唆するsecondary teaserとして補正。",
      reviewedAt: "2026-08-24T10:00:00.000Z",
    }),
  );
  const data = getLocalRadarData({
    calculationNow: NOW,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
  });

  const snapshot = toPublicRadarSnapshot(data, "ja", { calculationNow: NOW });
  const calculation = getLocalProbabilityCalculation(data, { now: NOW });

  assert.equal(snapshot.resetTeaserStatus, "weak");
  assert.equal(getActiveOfficialNotice(data, null, NOW), null);
  assert.equal(calculation.inputSnapshot.activeTeaserCount, 1);
  assert.ok(calculation.breakdown.contributions.teaserOrEvent.probability24h > 0);
  assert.ok(calculation.breakdown.contributions.teaserOrEvent.probability48h > 0);
  assert.equal(parent.secondary_signal?.signalType, "none");
  assert.equal(parent.secondary_signal?.teaserStrength, null);
  assert.equal(parent.secondary_signal?.manualOverride?.teaserStrength, "weak");
});

test("a secondary signal at the same time as a Tibo-only reset is not consumed by timestamp alone", () => {
  const parent = completedPost(
    "legacy-composite",
    "Reset is done. Might press the reset button again tomorrow.",
    futureSignal("teaser", {
      teaserStrength: "strong",
      evidenceQuote: "Might press the reset button again tomorrow",
    }),
  );
  const data = getLocalRadarData({
    calculationNow: NOW,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
    formalTiboResets: [parent as unknown as FormalTiboResetSignal],
    codexRecoveryObservations: monitorRecoveryObservationsFor([parent]),
  });

  const snapshot = toPublicRadarSnapshot(data, "ja", { calculationNow: NOW });
  assert.equal(snapshot.lastRandomResetAt, "2026-08-24T09:00:00.000Z");
  assert.equal(snapshot.resetTeaserStatus, "strong");
});

test("completed reset plus a secondary EOD official notice stays active when monitor recovery arrives minutes later", () => {
  const tweetCreatedAt = "2026-12-02T04:44:12.000Z";
  const evalNow = new Date("2026-12-02T10:00:00.000Z");
  const parent = completedPost(
    "2127987172976529572",
    "Took a while longer to propagate, but all done. Tomorrow, we reset again. Will just say that it will by by EOD and not a specific time to give a little more flexibility.",
    futureSignal("official_notice", {
      teaserStrength: "none",
      confidence: 0.96,
      evidenceQuote: "Tomorrow, we reset again. Will just say that it will by by EOD",
      reasonJa: "完了報告とあわせて翌日の終業時（EOD）までの再リセットを公式に予告しています。",
      expiresAt: "2026-12-03T15:59:59.000Z",
      temporal: {
        status: "resolved",
        version: "tibo-temporal-v10",
        temporalExpression: "tomorrow by EOD",
        temporalKind: "relative_day",
        temporalPrecision: "range",
        timezone: "PST",
        confidence: 0.95,
        expectedStartAt: "2026-12-02T08:00:00.000Z",
        expectedEndAt: "2026-12-03T07:59:59.000Z",
        resolutionSource: "deterministic",
      },
    }),
    tweetCreatedAt,
  );
  parent.expires_at = "2026-12-03T15:59:59.000Z";

  const recovery = monitorRecoveryObservationsFor([
    { tweet_id: "2127647342405054646", tweet_created_at: tweetCreatedAt },
  ]).map((observation) => ({
    ...observation,
    previousObservedAt: "2026-12-02T04:45:33.752Z",
    observedAt: "2026-12-02T04:47:33.613Z",
  }));
  const todayEstimate = buildResetExecutionEstimate({
    resetEventKey: "tibo-reset-2127647342405054646",
    officialNoticeTweetId: "2127647342405054646",
    officialNoticeAt: "2026-12-01T15:10:00.000Z",
    tiboSourceTweetIds: ["2127647342405054646", "2127987172976529572"],
    usageObservation: recovery[0],
  });

  const data = getLocalRadarData({
    calculationNow: evalNow,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
    codexRecoveryObservations: recovery,
    resetExecutionEstimates: todayEstimate ? [todayEstimate] : [],
  });

  assert.equal(getLastForcedRecoveryResetAt(data, evalNow), "2026-12-02T04:47:33.613Z");
  const notice = getActiveOfficialNotice(data, null, evalNow);
  assert.equal(notice?.id, "2127987172976529572#secondary");
  assert.equal(notice?.expectedAt, "2026-12-02T08:00:00.000Z");
  assert.equal(notice?.expectedEndAt, "2026-12-03T07:59:59.000Z");
  assert.equal(getLocalResetProbability(data, "24h", undefined, notice, evalNow), 0.9);
  assert.equal(getLocalResetProbability(data, "48h", undefined, notice, evalNow), 0.96);

  const snapshot = toPublicRadarSnapshot(data, "ja", { calculationNow: evalNow });
  assert.equal(snapshot.viewModel.activeWindow.active, true);
  assert.equal(snapshot.viewModel.activeWindow.kind, "official");
  assert.equal(snapshot.latestTiboActivity?.classification, "official_notice");
  assert.equal(snapshot.latestTiboActivity?.expectedStartAt, "2026-12-02T08:00:00.000Z");
  assert.equal(snapshot.latestTiboActivity?.expectedEndAt, "2026-12-03T07:59:59.000Z");

  // A subsequent recovery inside the tomorrow target window cleanly consumes the secondary notice.
  const nextDayNow = new Date("2026-12-03T02:05:00.000Z");
  const tomorrowRecovery = monitorRecoveryObservationsFor([
    { tweet_id: "2127987172976529572", tweet_created_at: "2026-12-03T02:00:00.000Z" },
  ]).map((observation) => ({
    ...observation,
    id: "test-monitor-tomorrow",
    matchedTiboTweetId: null,
    previousObservedAt: "2026-12-03T01:58:00.000Z",
    observedAt: "2026-12-03T02:00:00.000Z",
  }));
  const tomorrowEstimate = buildResetExecutionEstimate({
    resetEventKey: "usage-reset-test-monitor-tomorrow",
    usageObservation: tomorrowRecovery[0],
    isMonitorObserved: true,
  });
  const nextDayData = getLocalRadarData({
    calculationNow: nextDayNow,
    activeTiboSignals: [parent],
    recentTiboSignals: [parent],
    codexRecoveryObservations: [...recovery, ...tomorrowRecovery],
    resetExecutionEstimates: [todayEstimate, tomorrowEstimate].filter(
      (estimate): estimate is NonNullable<typeof estimate> => Boolean(estimate),
    ),
  });

  assert.equal(getLastForcedRecoveryResetAt(nextDayData, nextDayNow), "2026-12-03T02:00:00.000Z");
  assert.equal(getActiveOfficialNotice(nextDayData, null, nextDayNow), null);
});

test("findRelatedTiboNoticeCluster retains a secondary official notice across the primary reset boundary", () => {
  const tweetCreatedAt = "2026-12-02T04:44:12.000Z";
  const parent = completedPost(
    "2127987172976529572",
    "Took a while longer to propagate, but all done. Tomorrow, we reset again. Will just say that it will by by EOD and not a specific time to give a little more flexibility.",
    futureSignal("official_notice", {
      teaserStrength: "none",
      confidence: 0.96,
      evidenceQuote: "Tomorrow, we reset again. Will just say that it will by by EOD",
      reasonJa: "完了報告とあわせて翌日の終業時（EOD）までの再リセットを公式に予告しています。",
      expiresAt: "2026-12-03T15:59:59.000Z",
      temporal: {
        status: "resolved",
        version: "tibo-temporal-v10",
        temporalExpression: "tomorrow by EOD",
        temporalKind: "relative_day",
        temporalPrecision: "range",
        timezone: "PST",
        confidence: 0.95,
        expectedStartAt: "2026-12-02T08:00:00.000Z",
        expectedEndAt: "2026-12-03T07:59:59.000Z",
        resolutionSource: "deterministic",
      },
    }),
    tweetCreatedAt,
  );
  parent.expires_at = "2026-12-03T15:59:59.000Z";

  const notices = collectOfficialTiboNoticeSignals([parent], [parent]);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.tweet_id, "2127987172976529572#secondary");
  assert.equal(notices[0]?.is_secondary_future_signal, true);
  assert.equal(notices[0]?.primary_event_at, tweetCreatedAt);

  const cluster = findRelatedTiboNoticeCluster(
    notices,
    "2127987172976529572#secondary",
    "2026-12-03T07:39:38.765Z",
    {
      previousResetAt: "2026-12-02T04:47:33.613Z",
      previousResetWindow: {
        executionWindowStartAt: "2026-12-02T04:45:33.752Z",
        executionWindowEndAt: "2026-12-02T04:47:33.613Z",
      },
    },
  );
  assert.deepEqual(cluster.map((n) => n.tweet_id), ["2127987172976529572#secondary"]);
});

test("secondary-notice-backed estimate links history without leaking #secondary or altering prior reset", () => {
  const tweetCreatedAt = "2026-12-02T04:44:12.000Z";
  const evalNow = new Date("2026-12-03T07:45:00.000Z");
  const priorNotice: ActiveTiboSignal = {
    tweet_id: "2127647342405054646",
    text: "Global reset tomorrow around 4pm PST. We're so back",
    tweet_url: "https://x.com/thsottiaux/status/2127647342405054646",
    tweet_created_at: "2026-12-01T06:13:50.000Z",
    signal_type: "official_notice",
    confidence: 0.99,
    verification_status: "auto_unverified",
    classification_source: "gemini",
    expires_at: "2026-12-02T08:00:00.000Z",
  };
  const parent = completedPost(
    "2127987172976529572",
    "Took a while longer to propagate, but all done. Tomorrow, we reset again. Will just say that it will by by EOD and not a specific time to give a little more flexibility.",
    futureSignal("official_notice", {
      teaserStrength: "none",
      confidence: 0.96,
      evidenceQuote: "Tomorrow, we reset again. Will just say that it will by by EOD",
      reasonJa: "完了報告とあわせて翌日の終業時（EOD）までの再リセットを公式に予告しています。",
      expiresAt: "2026-12-03T15:59:59.000Z",
      temporal: {
        status: "resolved",
        version: "tibo-temporal-v10",
        temporalExpression: "tomorrow by EOD",
        temporalKind: "relative_day",
        temporalPrecision: "range",
        timezone: "PST",
        confidence: 0.95,
        expectedStartAt: "2026-12-02T08:00:00.000Z",
        expectedEndAt: "2026-12-03T07:59:59.000Z",
        resolutionSource: "deterministic",
      },
    }),
    tweetCreatedAt,
  );
  parent.expires_at = "2026-12-03T15:59:59.000Z";

  const recoveryDay1 = monitorRecoveryObservationsFor([
    { tweet_id: "2127647342405054646", tweet_created_at: tweetCreatedAt },
  ]).map((observation) => ({
    ...observation,
    id: "rec-day1",
    previousObservedAt: "2026-12-02T04:45:33.752Z",
    observedAt: "2026-12-02T04:47:33.613Z",
  }));
  const estimateDay1 = buildResetExecutionEstimate({
    resetEventKey: "tibo-reset-2127647342405054646",
    tiboAnnouncedAt: priorNotice.tweet_created_at,
    tiboPrimaryTweetId: priorNotice.tweet_id,
    officialNoticeTweetId: priorNotice.tweet_id,
    officialNoticeAt: priorNotice.tweet_created_at,
    tiboSourceTweetIds: [priorNotice.tweet_id],
    usageObservation: recoveryDay1[0],
  });

  const recoveryDay2 = monitorRecoveryObservationsFor([
    { tweet_id: "2127987172976529572", tweet_created_at: "2026-12-03T07:39:38.765Z" },
  ]).map((observation) => ({
    ...observation,
    id: "8cada320-8a4d-4205-aa92-23b41ebffa31",
    matchedTiboTweetId: null,
    previousObservedAt: "2026-12-03T07:31:39.393Z",
    observedAt: "2026-12-03T07:39:38.765Z",
  }));
  const estimateDay2 = buildResetExecutionEstimate({
    resetEventKey: "usage-reset-8cada320-8a4d-4205-aa92-23b41ebffa31",
    tiboAnnouncedAt: tweetCreatedAt,
    tiboPrimaryTweetId: "2127987172976529572#secondary",
    tiboSourceTweetIds: ["2127987172976529572#secondary"],
    officialNoticeTweetId: "2127987172976529572#secondary",
    officialNoticeAt: tweetCreatedAt,
    usageObservation: recoveryDay2[0],
  });

  const data = getLocalRadarData({
    calculationNow: evalNow,
    activeTiboSignals: [priorNotice, parent],
    recentTiboSignals: [priorNotice, parent],
    codexRecoveryObservations: [recoveryDay1[0], recoveryDay2[0]],
    resetExecutionEstimates: [estimateDay1, estimateDay2].filter(
      (estimate): estimate is NonNullable<typeof estimate> => Boolean(estimate),
    ),
  });

  const snapshot = toPublicRadarSnapshot(data, "ja", { calculationNow: evalNow });
  assert.doesNotMatch(JSON.stringify(snapshot), /#secondary/);
  assert.equal(snapshot.viewModel.activeWindow.active, false);

  const day2Item = snapshot.viewModel.recentHistory.find(
    (item) => item.key === "usage-reset-8cada320-8a4d-4205-aa92-23b41ebffa31",
  );
  assert.ok(day2Item);
  assert.equal(day2Item.signalAt, tweetCreatedAt);
  assert.equal(day2Item.source, parent.tweet_url);
  assert.equal(day2Item.details?.noticeType, "告知あり");

  const day1Item = snapshot.viewModel.recentHistory.find(
    (item) => item.key === "tibo-reset-2127647342405054646",
  );
  assert.ok(day1Item);
  assert.equal(day1Item.resetAt, "2026-12-02T04:47:33.613Z");

  const routeSource = fs.readFileSync(
    path.join(process.cwd(), "app/api/webhook/codex-usage/route.ts"),
    "utf8",
  );
  assert.match(routeSource, /NOTICE_COLUMNS\s*=[\s\S]*secondary_signal/);
});

test("a verified self-quote completion retains its independently stated second reset deadline", () => {
  const now = new Date("2026-12-25T23:06:00.000Z");
  const at = "2026-12-25T22:49:48.464Z";
  const parent: ActiveTiboSignal = {
    ...completedPost("2136595292728484104", "Mostly propagated. Second reset landing tomorrow by 4pm PST. Enjoy the holidays.", futureSignal("official_notice", {
      teaserStrength: "none", confidence: 0.99, evidenceQuote: "Second reset landing tomorrow by 4pm PST.",
      expiresAt: "2026-12-27T08:00:00.000Z",
      temporal: {status: "resolved", version: "tibo-temporal-v10", timezone: "PST", confidence: 0.95, temporalKind: "relative_day", temporalPrecision: "range", temporalExpression: "tomorrow by 4pm PST", expectedStartAt: "2026-12-26T08:00:00.000Z", expectedEndAt: "2026-12-27T00:00:00.000Z", resolutionSource: "merged"},
    }), at),
    is_quote: true, quote_author_handle: "@thsottiaux", quote_context_text: "Reset lands before 1pm PST today. Hope you have a fabulous day.",
    verification_status: "confirmed", classification_source: "manual", expires_at: "2026-12-27T08:00:00.000Z",
  };
  const data = getLocalRadarData({calculationNow: now, activeTiboSignals: [parent], recentTiboSignals: [parent], formalTiboResets: [parent as unknown as FormalTiboResetSignal], codexRecoveryObservations: monitorRecoveryObservationsFor([parent])});
  assert.equal(getActiveOfficialNotice(data, null, now)?.id, "2136595292728484104#secondary");
  assert.equal(toPublicRadarSnapshot(data, "en", {calculationNow: now}).latestTiboActivity?.classification, "official_notice");
  const foreign = {...parent, quote_author_handle: "@someone_else"};
  const foreignData = getLocalRadarData({calculationNow: now, activeTiboSignals: [foreign], recentTiboSignals: [foreign]});
  assert.equal(getActiveOfficialNotice(foreignData, null, now), null);
});

test("delayed Plus completion with an anaphoric next reset preserves the official next-day window", () => {
  const text = "Plus reset got a bit stuck, but done now. Tomorrow there is another one to celebrate the holidays. Lands by 4pm PST.";
  const post = completedPost("2136995950824673692", text, futureSignal("official_notice", {
    confidence: 0.98,
    evidenceQuote: "Tomorrow there is another one to celebrate the holidays. Lands by 4pm PST.",
    expiresAt: "2026-12-28T08:00:00.000Z",
    temporal: {
      status: "resolved", version: "tibo-temporal-v10", temporalExpression: "Tomorrow ... by 4pm PST",
      temporalKind: "relative_day", temporalPrecision: "range", timezone: "PST", confidence: 0.95,
      expectedStartAt: "2026-12-27T08:00:00.000Z", expectedEndAt: "2026-12-28T00:00:00.000Z", resolutionSource: "deterministic",
    },
  }), "2026-12-27T01:21:52.798Z");
  Object.assign(post, { is_quote: true, is_reply: false, quote_author_handle: "@thsottiaux", quote_tweet_url: "https://x.com/thsottiaux/status/2136950463580999714", quote_context_text: "It is time", classification_source: "manual", verification_status: "confirmed", expires_at: "2026-12-28T08:00:00.000Z" });
  const now = new Date("2026-12-27T02:04:00.000Z");
  const data = getLocalRadarData({ calculationNow: now, activeTiboSignals: [post], recentTiboSignals: [post], formalTiboResets: [post as unknown as FormalTiboResetSignal], codexRecoveryObservations: monitorRecoveryObservationsFor([post]).map(r => ({ ...r, observedAt: "2026-12-27T01:22:27.429Z" })) });
  assert.equal(getActiveOfficialNotice(data, null, now)?.id, "2136995950824673692#secondary");
});

test("one history entry per monitored reset when completion also cites its follow-up notice", () => {
  const first = completedPost("2136595292728484104", "Mostly propagated. Second reset landing tomorrow by 4pm PST. Enjoy the holidays.", futureSignal("official_notice", {
    confidence: 0.98, evidenceQuote: "Second reset landing tomorrow by 4pm PST", expiresAt: "2026-12-27T08:00:00.000Z",
    temporal: { status: "resolved", version: "tibo-temporal-v10", temporalExpression: "tomorrow by 4pm PST", temporalKind: "relative_day", temporalPrecision: "range", timezone: "PST", confidence: 0.95, expectedStartAt: "2026-12-26T08:00:00.000Z", expectedEndAt: "2026-12-27T00:00:00.000Z", resolutionSource: "deterministic" },
  }), "2026-12-25T22:49:48.464Z");
  const second = completedPost("2136995950824673692", "Plus reset got a bit stuck, but done now. Tomorrow there is another one to celebrate the holidays. Lands by 4pm PST.", null, "2026-12-27T01:21:52.798Z");
  Object.assign(first,{ is_quote: true, is_reply: false, quote_author_handle: "@thsottiaux", quote_tweet_url:"https://x.com/thsottiaux/status/2136547424890200433", quote_context_text:"Reset lands before 1pm PST today. Hope you have a fabulous day.", classification_source: "manual", verification_status: "confirmed" });
  Object.assign(second,{ is_quote: true, is_reply: false, quote_author_handle: "@thsottiaux", quote_tweet_url:"https://x.com/thsottiaux/status/2136950463580999714", quote_context_text:"It is time", classification_source:"manual", verification_status:"confirmed" });
  const prior: ActiveTiboSignal={tweet_id:"2136547424890200433",tweet_created_at:"2026-12-25T19:39:35.882Z",text:"Reset lands before 1pm PST today. Hope you have a fabulous day.",tweet_url:"https://x.com/thsottiaux/status/2136547424890200433",signal_type:"official_notice",confidence:0.99,verification_status:"confirmed",classification_source:"manual"};
  const follow: ActiveTiboSignal={tweet_id:"2136950577896870018",tweet_created_at:"2026-12-26T22:21:35.049Z",text:"Give it 15 mins, should be all set",tweet_url:"https://x.com/thsottiaux/status/2136950577896870018",signal_type:"official_notice",confidence:0.99,verification_status:"confirmed",classification_source:"manual"};
  const recs=monitorRecoveryObservationsFor([first,second]).map((r,i)=>({...r,status:"confirmed" as const, observedAt:i===0?"2026-12-25T22:50:21.551Z":"2026-12-27T01:22:27.429Z",previousObservedAt:i===0?"2026-12-25T22:40:21.575Z":"2026-12-27T01:16:27.358Z"}));
  const estimates=[
    buildResetExecutionEstimate({resetEventKey:"usage-reset-"+recs[0].id,tiboAnnouncedAt:prior.tweet_created_at,tiboPrimaryTweetId:first.tweet_id,officialNoticeTweetId:prior.tweet_id,officialNoticeAt:prior.tweet_created_at,tiboSourceTweetIds:[prior.tweet_id,first.tweet_id],usageObservation:recs[0]}),
    buildResetExecutionEstimate({resetEventKey:"usage-reset-"+recs[1].id,tiboAnnouncedAt:first.tweet_created_at,tiboPrimaryTweetId:second.tweet_id,officialNoticeTweetId:first.tweet_id+"#secondary",officialNoticeAt:first.tweet_created_at,tiboSourceTweetIds:[first.tweet_id+"#secondary",follow.tweet_id,second.tweet_id],usageObservation:recs[1]}),
  ].filter((r): r is NonNullable<typeof r>=>Boolean(r));
  const now=new Date("2026-12-27T02:04:00.000Z");
  const data=getLocalRadarData({calculationNow:now,activeTiboSignals:[prior,first,follow,second],recentTiboSignals:[prior,first,follow,second],formalTiboResets:[first,second] as unknown as FormalTiboResetSignal[],codexRecoveryObservations:recs,resetExecutionEstimates:estimates});
  const history=toPublicRadarSnapshot(data,"ja",{calculationNow:now}).viewModel.recentHistory;
  const current=history.filter(h=>h.resetAt==="2026-12-27T01:22:27.429Z");
  assert.equal(current.length,1);
  assert.equal(current[0]?.key,"usage-reset-"+recs[1].id);
});
