import assert from "node:assert/strict";
import test from "node:test";

import { getLocalRadarData, getRadarViewModel } from "../lib/radar";
import { getActiveOfficialNotice } from "../lib/radar/probability";
import { toPublicRadarSnapshot } from "../lib/radar/publicDto";
import type { ActiveTiboSignal } from "../lib/radar/types";

const now = new Date("2026-08-24T09:10:00.000Z");
const postedAt = "2026-08-24T09:00:00.000Z";
const expiresAt = "2026-08-25T09:00:00.000Z";

function notice(overrides: Partial<ActiveTiboSignal> = {}): ActiveTiboSignal {
  return {
    tweet_id: "display-confidence-notice",
    tweet_created_at: postedAt,
    tweet_url: "https://x.com/thsottiaux/status/100001",
    text: "Global reset by 8pm PST.",
    signal_type: "official_notice",
    confidence: 0.93,
    verification_status: "auto_unverified",
    classification_source: "gemini",
    expires_at: expiresAt,
    ...overrides,
  };
}

function radar(signal?: ActiveTiboSignal) {
  const signals = signal ? [signal] : [];
  return getLocalRadarData({
    calculationNow: now,
    activeTiboSignals: signals,
    recentTiboSignals: signals,
    formalTiboResets: [],
    codexRecoveryObservations: [],
  });
}

test("public notice displays a 93% primary official notice without a probability or history promotion", () => {
  const row = notice();
  const data = radar(row);
  assert.equal(getActiveOfficialNotice(data, null, now), null);
  const baseline = getRadarViewModel(radar(), "en", true, undefined, now);
  const view = getRadarViewModel(data, "en", true, undefined, now);
  const snapshot = toPublicRadarSnapshot(data, "en", { calculationNow: now });
  assert.equal(snapshot.viewModel.activeWindow.kind, "official");
  assert.equal(snapshot.viewModel.activeWindow.source, row.tweet_url);
  assert.deepEqual([view.probability12h, view.probability24h, view.probability48h, view.probability72h], [baseline.probability12h, baseline.probability24h, baseline.probability48h, baseline.probability72h]);
  assert.deepEqual(view.recentHistory, baseline.recentHistory);
  assert.equal(row.confidence, 0.93);
});

test("public notice displays a low-confidence secondary official notice instead of promoting its completion", () => {
  const row = notice({
    signal_type: "reset_executed",
    text: "Reset is done. We will reset everyone again tomorrow.",
    confidence: 0.93,
    secondary_signal: {
      signalType: "official_notice",
      teaserStrength: null,
      confidence: 0.91,
      evidenceQuote: "We will reset everyone again tomorrow.",
      reasonJa: null,
      expiresAt,
    },
  });
  const data = radar(row);
  assert.equal(getActiveOfficialNotice(data, null, now), null);
  const view = getRadarViewModel(data, "en", true, undefined, now);
  const baseline = getRadarViewModel(radar(), "en", true, undefined, now);
  assert.equal(view.activeWindow.kind, "official");
  assert.equal(view.activeWindow.source, row.tweet_url);
  assert.deepEqual(view.recentHistory, baseline.recentHistory);
});

test("public notice preserves rejection, expiry, unrelated, quote, and reply exclusions", () => {
  for (const overrides of [
    { verification_status: "rejected" },
    { expires_at: "2026-08-24T09:05:00.000Z" },
    { signal_type: "irrelevant" },
    { is_quote: true },
    { is_reply: true, text: "Maybe. Nice." },
  ] satisfies Array<Partial<ActiveTiboSignal>>) {
    const snapshot = toPublicRadarSnapshot(radar(notice(overrides)), "en", { calculationNow: now });
    assert.equal(snapshot.viewModel.activeWindow.kind, "none", JSON.stringify(overrides));
  }
});
