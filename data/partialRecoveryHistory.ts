import { translateDynamic } from "@/lib/radar/i18n";
import type { Locale, RadarViewModel } from "@/lib/radar/types";

const observedAt = "2026-12-17T22:17:14.257Z";
const title = {
  ja: "ChatGPT・Codex使用量統合リセット",
  en: "ChatGPT and Codex shared usage reset",
  zh: "ChatGPT 与 Codex 用量合并重置",
};
const note = {
  ja: "ChatGPTとCodexの使用量統合に伴うものとみられる週間利用枠のリセットを観測しました。これ以前にも、使用量の統合と同時にリセットされたとの報告があり、アカウントごとに段階的に適用されている可能性があります。記載時刻は当サイトでの観測時刻です。",
  en: "We observed a weekly quota reset that may be related to the introduction of shared usage limits for ChatGPT and Codex. Some users had already reported a reset when their limits were combined, suggesting a gradual rollout by account. The time shown is when this site observed the reset.",
  zh: "本站观测到一次每周用量额度重置，可能与 ChatGPT 和 Codex 合并计算用量有关。此前已有用户报告在用量合并时发生了重置，这一变化可能正按账号分批生效。所列时间为本站观测到重置的时间。",
};

// A partial observation has no confirmed reason and must not anchor either forecast.
export function getPartialRecoveryHistoryItem(
  locale: Locale,
  nowTime: number,
): RadarViewModel["recentHistory"][number] | null {
  if (nowTime < Date.parse(observedAt)) return null;
  const scope = translateDynamic("一部ユーザー", locale);
  return {
    key: "usage-reset-49f7b6a3-d91d-4cf7-9138-f0c77fd74f02",
    recordKind: "reference",
    title: title[locale],
    resetType: "",
    resetTypes: [],
    status: translateDynamic("リセット実施", locale),
    details: {
      cycleType: translateDynamic("ランダムリセット", locale),
      reasonType: "",
      resetMethod: translateDynamic("強制リセット", locale),
      scope,
      noticeToExecution: "",
      note: note[locale],
    },
    date: observedAt,
    resetAt: observedAt,
    executionTimePrecision: "approximate",
    signalAt: null,
    signalLabel: "",
    resetLabel: translateDynamic("実施", locale),
    scope,
    windowLength: "",
    source: null,
    sourceKind: "none",
    summary: note[locale],
  };
}
