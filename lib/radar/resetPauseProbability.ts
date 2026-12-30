import type { RadarData, WindowEventLike } from "./types";
import type { CanonicalResetHistoryContext } from "./tiboHistory";
import { getLastRandomRecoveryResetAt } from "./recoveryBoundary";
import { buildTiboReadSideProjection } from "./tiboLogicalProjection";
import { isBankedDistributionNotice } from "./bankedReset";

const HOUR = 3_600_000;
const POLICY_ADOPTION_AT = Date.parse("2026-12-30T03:19:20Z");
const MAX_AGE_HOURS = 7 * 24;
const FULL_EFFECT_HOURS = 24;
const INITIAL_HAZARD_MULTIPLIER = 0.25;

export type ResetPauseAdjustment = {
  policyVersion: "explicit-reset-pause-v1";
  sourceTweetId: string;
  sourceAt: string;
  hazardMultiplier: number;
  original: { probability12h: number; probability24h: number; probability48h: number; probability72h: number };
};

type ProbabilityHorizons = ResetPauseAdjustment["original"];

// Only direct, high-confidence reset announcements with clear pause language
// qualify. A vague "last one" without an actual reset association is not enough.
const FINALE_LANGUAGE = /\blast (?:one|reset) for (?:a bit|a while|some time)\b/i;
const PAUSE_LANGUAGE = /(?:(?:^|[.!?]\s+)no (?:more )?resets?|\b(?:there will be no (?:more )?resets?|we (?:won['’]t|will not) reset(?: again)?))\s+for (?:a bit|a while|some time)\b/i;

export function applyResetPauseAdjustment<T extends ProbabilityHorizons>(
  result: T,
  data: RadarData | null,
  now: Date,
  hasActiveOfficialNotice: boolean,
  staticHistory?: WindowEventLike[],
  context?: CanonicalResetHistoryContext,
): T & { resetPauseAdjustment?: ResetPauseAdjustment } {
  if (!data || hasActiveOfficialNotice) return result;
  const time = now.getTime();
  if (!Number.isFinite(time) || time < POLICY_ADOPTION_AT) return result;
  const oldest = time - (MAX_AGE_HOURS + 24) * HOUR;
  const raw = [
    ...(data.canonical_tibo_signals ?? []), ...(data.formal_tibo_resets ?? []),
    ...(data.recent_tibo_signals ?? []), ...(data.active_tibo_signals ?? []),
  ].filter(s => Date.parse(s.tweet_created_at) >= oldest && Date.parse(s.tweet_created_at) <= time &&
    (!s.detected_at || Date.parse(s.detected_at) <= time));
  if (!raw.some(s => FINALE_LANGUAGE.test(s.text ?? "") || PAUSE_LANGUAGE.test(s.text ?? ""))) return result;
  // Active and canonical rows intentionally use different notice-expiry projections.
  // This policy has its own fade window, so ignore only that derived field.
  const signals = buildTiboReadSideProjection(raw.map(s => ({ ...s, expires_at: undefined }))).effectiveSignals.filter(s =>
    s.verification_status !== "rejected" && (s.verification_status === "confirmed" || (s.confidence ?? 0) >= .8));
  const latestReset = Date.parse(getLastRandomRecoveryResetAt(data, now, staticHistory, context) ?? "");
  const linked = new Set((data.reset_execution_estimates ?? [])
    .filter(e => Date.parse(e.displayExecutionAt) === latestReset)
    .flatMap(e => [...e.tiboSourceTweetIds, e.tiboPrimaryTweetId, e.officialNoticeTweetId].filter(Boolean)));
  const candidate = signals.filter(s => {
    if (s.is_reply || isBankedDistributionNotice(s.text)) return false;
    const created = Date.parse(s.tweet_created_at);
    if (FINALE_LANGUAGE.test(s.text ?? "") && (s.signal_type === "official_notice" || s.signal_type === "reset_executed")) {
      return linked.has(s.tweet_id) || linked.has(s.logical_post_id);
    }
    return PAUSE_LANGUAGE.test(s.text ?? "") && (!Number.isFinite(latestReset) || created >= latestReset);
  }).sort((a,b) => Date.parse(b.tweet_created_at) - Date.parse(a.tweet_created_at))[0];
  if (!candidate) return result;
  const anchor = Math.max(Date.parse(candidate.tweet_created_at), Number.isFinite(latestReset) ? latestReset : 0);
  // A new positive developer signal overrides the earlier pause, even if the
  // prediction window is not yet active. Do not multiply two pause statements.
  if (signals.some(s => Date.parse(s.tweet_created_at) > Date.parse(candidate.tweet_created_at) &&
    (s.signal_type === "official_notice" || s.signal_type === "teaser" || s.signal_type === "reset_executed") &&
    !linked.has(s.tweet_id) && !isBankedDistributionNotice(s.text) &&
    !FINALE_LANGUAGE.test(s.text ?? "") && !PAUSE_LANGUAGE.test(s.text ?? ""))) return result;
  const age = Math.max(0, (time - anchor) / HOUR);
  if (age >= MAX_AGE_HOURS) return result;
  const progress = Math.max(0, age - FULL_EFFECT_HOURS) / (MAX_AGE_HOURS - FULL_EFFECT_HOURS);
  const hazardMultiplier = INITIAL_HAZARD_MULTIPLIER + (1 - INITIAL_HAZARD_MULTIPLIER) * progress;
  // Scale cumulative hazard rather than subtracting percentage points. This
  // preserves order across horizons and leaves nonzero risk of a surprise reset.
  const adjust = (p: number) => 1 - Math.pow(1 - p, hazardMultiplier);
  const original = { probability12h: result.probability12h, probability24h: result.probability24h, probability48h: result.probability48h, probability72h: result.probability72h };
  return {
    ...result,
    probability12h: adjust(original.probability12h), probability24h: adjust(original.probability24h),
    probability48h: adjust(original.probability48h), probability72h: adjust(original.probability72h),
    resetPauseAdjustment: { policyVersion: "explicit-reset-pause-v1", sourceTweetId: candidate.tweet_id, sourceAt: candidate.tweet_created_at, hazardMultiplier, original },
  };
}
