import assert from "node:assert/strict";
import test from "node:test";
import { getHistoryDateTimeProps } from "../components/LocalizedHistoryEvents";
import { formatDateTimeInZone } from "../components/LocalizedDateTime";
import { getLatestRegularScheduleAnchorAt, getRadarViewModel } from "../lib/radar";
import { getLastRandomRecoveryResetAt } from "../lib/radar/recoveryBoundary";

test("shared usage recovery appears once at observation time without changing either forecast", () => {
  const observed = new Date("2026-12-17T22:17:14.257Z");
  const before = new Date(observed.getTime() - 1);
  const key = "usage-reset-49f7b6a3-d91d-4cf7-9138-f0c77fd74f02";
  assert.equal(getRadarViewModel(null, "ja", false, undefined, before)
    .recentHistory.some(item => item.key === key), false);
  for (const locale of ["ja", "en", "zh"] as const) {
    const rows = getRadarViewModel(null, locale, false, undefined, observed)
      .recentHistory.filter(item => item.key === key);
    assert.equal(rows.length, 1);
    const item = rows[0];
    assert.equal(item.recordKind, "reference");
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
  assert.equal(getLatestRegularScheduleAnchorAt(null, observed), getLatestRegularScheduleAnchorAt(null, before));
  assert.equal(getLastRandomRecoveryResetAt(null, observed), getLastRandomRecoveryResetAt(null, before));
});
