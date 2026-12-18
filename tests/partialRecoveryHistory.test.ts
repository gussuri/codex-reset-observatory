import assert from "node:assert/strict";
import test from "node:test";
import { getHistoryDateTimeProps } from "../components/LocalizedHistoryEvents";
import { formatDateTimeInZone } from "../components/LocalizedDateTime";
import { getLatestRegularScheduleAnchorAt, getLocalRadarData, getRadarViewModel, getRandomResetHeatmapEventTimes } from "../lib/radar";
import { toPublicRadarSnapshot } from "../lib/radar/publicDto";
import { getLastRandomRecoveryResetAt } from "../lib/radar/recoveryBoundary";

test("shared usage recovery counts once as a random reset while preserving its observed scope", () => {
  const observed = new Date("2026-12-17T22:17:14.257Z");
  const before = new Date(observed.getTime() - 1);
  const id = "49f7b6a3-d91d-4cf7-9138-f0c77fd74f02";
  const key = `usage-reset-${id}`;
  const at = observed.toISOString();
  const start = "2026-12-17T22:13:14.241Z";
  const data = getLocalRadarData({
    calculationNow: observed,
    codexRecoveryObservations: [{
      id, sourceKey: "local-codex-app-server", observedAt: at, previousObservedAt: start,
      previousUsedPercent: 94, currentUsedPercent: 0,
      previousResetsAt: 1797652850, currentResetsAt: 1798150634,
      cycleHint: "unexpected", confidence: "strong", status: "observed",
    }],
    resetExecutionEstimates: [{
      resetEventKey: key, displayExecutionAt: at, recoveryObservationId: id,
      executionTimeSource: "usage_observation", executionTimeConfidence: "high",
      executionTimePrecision: "approximate", executionWindowStartAt: start,
      executionWindowEndAt: at, recoveryPreviousObservedAt: start, recoveryObservedAt: at,
      tiboSourceTweetIds: [], estimatorVersion: "usage-execution-monitor-v1",
    }],
  });
  assert.equal(getRadarViewModel(data, "ja", false, undefined, before)
    .recentHistory.some(item => item.key === key), false);
  assert.equal(getRadarViewModel(null, "ja", false, undefined, observed)
    .recentHistory.some(item => item.key === key), false);
  for (const locale of ["ja", "en", "zh"] as const) {
    const snapshot = toPublicRadarSnapshot(data, locale, { calculationNow: observed });
    assert.equal(snapshot.lastRandomResetAt, at);
    const rows = snapshot.viewModel.recentHistory.filter(item => item.key === key);
    assert.equal(rows.length, 1);
    const item = rows[0];
    assert.equal(item.recordKind, "confirmed_global");
    assert.equal(item.details?.reasonType, "");
    assert.deepEqual(item.resetTypes, []);
    assert.equal(item.signalAt, null);
    assert.equal(item.resetAt, observed.toISOString());
    if (locale === "ja") {
      assert.equal(item.scope, "一部ユーザー");
      assert.match(item.summary ?? "", /当サイトでの観測時刻/);
      const props = getHistoryDateTimeProps(item);
      assert.equal(formatDateTimeInZone(new Date(props.value!), "Asia/Tokyo", "ja-JP", props),
        "2026年12月18日 07:17 JST");
    }
  }
  assert.equal(getLatestRegularScheduleAnchorAt(data, observed), at);
  assert.equal(getLastRandomRecoveryResetAt(data, observed), at);
  assert.equal(getRandomResetHeatmapEventTimes(data, observed).filter(time => time === at).length, 1);
});
