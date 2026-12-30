import assert from "node:assert/strict";
import test from "node:test";
import { getLocalRadarData, getRadarViewModel } from "../lib/radar";
import { calculatePublishedProbability } from "../lib/radar/publishedProbability";
import { applyResetPauseAdjustment } from "../lib/radar/resetPauseProbability";
import { buildResetExecutionEstimate } from "../lib/radar/resetExecution";
import { monitorRecoveryObservationFor } from "./fixtures/monitorRecovery";
import type { FormalTiboResetSignal } from "../lib/radar/tiboHistory";
import type { ActiveTiboSignal } from "../lib/radar/types";

const notice: FormalTiboResetSignal = {
  tweet_id: "2138086935554113935", tweet_url: "https://x.com/thsottiaux/status/2138086935554113935",
  tweet_created_at: "2026-12-30T01:37:03.827Z", signal_type: "official_notice", confidence: .95,
  verification_status: "auto_unverified", classification_source: "gemini", is_reply: false,
  text: "OK. We're going, will be propagated by 6pm PST. Last one for a bit, make it count and happy holidays to you all.",
  expected_start_at: "2026-12-30T01:37:03.827Z", expected_end_at: "2026-12-30T02:00:00.000Z", temporal_resolution_status: "resolved",
};
const recovery = monitorRecoveryObservationFor(notice, { observedAt: "2026-12-30T01:50:42.371Z", matchedTiboTweetId: null });
const estimate = buildResetExecutionEstimate({ resetEventKey: `usage-reset-${recovery.id}`, usageObservation: recovery, tiboAnnouncedAt: notice.tweet_created_at, tiboPrimaryTweetId: notice.tweet_id, tiboSourceTweetIds: [notice.tweet_id], officialNoticeTweetId: notice.tweet_id, officialNoticeAt: notice.tweet_created_at })!;
const now = new Date("2026-12-30T03:20:00Z");
const runtime = { skipShadowAuditsWhenAdopted: true, logFallback: false };
function data(text = notice.text, extra: ActiveTiboSignal[] = []) {
  return getLocalRadarData({ calculationNow: now, canonicalTiboSignals: [{ ...notice, text }], recentTiboSignals: extra, resetExecutionEstimates: [estimate], codexRecoveryObservations: [recovery] });
}
function calc(text = notice.text, at = now, extra: ActiveTiboSignal[] = []) {
  return calculatePublishedProbability(data(text, extra), { now: at, activeOfficialNotice: null }, runtime);
}

test("confirmed finale temporarily reduces every published horizon, not the observed reset history", () => {
  const baseline = calc("OK. We're going, will be propagated by 6pm PST.");
  const reduced = calc();
  assert.ok(reduced.probability24h < baseline.probability24h * .5);
  assert.ok(reduced.probability48h < baseline.probability48h * .6);
  assert.ok(reduced.probability12h <= reduced.probability24h && reduced.probability24h <= reduced.probability48h && reduced.probability48h <= reduced.probability72h);
  assert.match(getRadarViewModel(data(), "ja", true, undefined, now).displayReasoningSummary ?? "", /しばらく/);
});

test("pause adjustment expires after one week and ignores a different non-reset phrase", () => {
  const later = new Date("2027-01-07T02:00:00Z");
  assert.equal(calc(notice.text, later).probability24h, calc("OK. We're going, will be propagated by 6pm PST.", later).probability24h);
  assert.equal(calc("OK. We're going, will be propagated by 6pm PST. Last one for today.").probability24h, calc("OK. We're going, will be propagated by 6pm PST.").probability24h);
});

test("a credible new teaser supersedes the pause", () => {
  const teaser: ActiveTiboSignal = { tweet_id: "2138110000000000000", tweet_created_at: "2026-12-30T03:00:00Z", tweet_url: "https://x.com/thsottiaux/status/2138110000000000000", text: "Time to reset again", signal_type: "teaser", teaser_strength: "strong", confidence: .95, verification_status: "confirmed" };
  assert.equal(calc(notice.text, now, [teaser]).probability24h, calc("OK. We're going, will be propagated by 6pm PST.", now, [teaser]).probability24h);
});

test("different read-side expiry projections do not hide a linked pause", () => {
  const d = data();
  d.recent_tibo_signals = [{ ...notice, expires_at: "2026-12-30T02:00:00Z" } as ActiveTiboSignal];
  d.active_tibo_signals = [{ ...notice, expires_at: "2026-12-31T01:37:03.827Z" } as ActiveTiboSignal];
  const result = calculatePublishedProbability(d, { now, activeOfficialNotice: null }, runtime);
  assert.ok(result.probability24h < calc("OK. We're going, will be propagated by 6pm PST.").probability24h * .5);
});

const base = { probability12h: .1, probability24h: .38, probability48h: .68, probability72h: .8 };

test("pause fades smoothly, returns to baseline and never suppresses a new official notice", () => {
  const d = data();
  const early = applyResetPauseAdjustment(base, d, now, false);
  const mid = applyResetPauseAdjustment(base, d, new Date("2027-01-03T02:00:00Z"), false);
  assert.ok(early.probability24h < mid.probability24h && mid.probability24h < base.probability24h);
  assert.deepEqual(applyResetPauseAdjustment(base, d, new Date("2027-01-07T02:00:00Z"), false), base);
  assert.deepEqual(applyResetPauseAdjustment(base, d, now, true), base);
});

test("unlinked finale and a subsequent observed reset do not suppress the forecast", () => {
  const d = data();
  const unlinked = { ...d, reset_execution_estimates: [] };
  assert.deepEqual(applyResetPauseAdjustment(base, unlinked, now, false), base);
  const later = monitorRecoveryObservationFor({ tweet_id: "2138120000000000000", tweet_created_at: "2026-12-30T03:10:00Z" }, { matchedTiboTweetId: null });
  const nextEstimate = buildResetExecutionEstimate({ resetEventKey: `usage-reset-${later.id}`, usageObservation: later, isMonitorObserved: true })!;
  const resetAgain = { ...d, reset_execution_estimates: [estimate, nextEstimate], codex_recovery_observations: [recovery, later] };
  assert.deepEqual(applyResetPauseAdjustment(base, resetAgain, now, false), base);
});

test("unrelated text, rejected notices and posts not yet observed do not suppress", () => {
  const d = data();
  assert.deepEqual(applyResetPauseAdjustment(base, { ...d, canonical_tibo_signals: [{ ...notice, verification_status: "rejected" }] }, now, false), base);
  assert.deepEqual(applyResetPauseAdjustment(base, { ...d, canonical_tibo_signals: [{ ...notice, detected_at: "2026-12-30T04:00:00Z" }] }, now, false), base);
});

test("standalone prospective pause is distinct from historical discussion of a dry spell", () => {
  const later = { ...notice, tweet_id: "2138110100000000000", tweet_created_at: "2026-12-30T03:00:00Z", signal_type: "irrelevant" as const, text: "There have been no resets for a while." };
  const d = data("OK. We're going, will be propagated by 6pm PST.", [later as ActiveTiboSignal]);
  assert.deepEqual(applyResetPauseAdjustment(base, d, now, false), base);
  d.recent_tibo_signals = [{ ...later, text: "No more resets for a while." } as ActiveTiboSignal];
  assert.ok(applyResetPauseAdjustment(base, d, now, false).probability24h < base.probability24h);
});

test("historical read retains explicit pause candidates even after recent posts rotate out", async () => {
  const { CANONICAL_TIBO_HISTORY_SIGNAL_FILTER } = await import("../lib/radarFetch");
  assert.match(CANONICAL_TIBO_HISTORY_SIGNAL_FILTER, /signal_type\.eq\.irrelevant,text\.ilike\.\*no more resets for\*/);
});

test("the new policy does not change forecasts made before its adoption", () => {
  assert.deepEqual(applyResetPauseAdjustment(base, data(), new Date("2026-12-30T02:30:00Z"), false), base);
});
