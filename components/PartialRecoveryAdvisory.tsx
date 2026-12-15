"use client";

import React, { useEffect, useState } from "react";
import type { Locale } from "@/lib/radar/types";

const START_AT = Date.parse("2026-12-15T10:25:00Z");
const END_AT = START_AT + 7 * 24 * 60 * 60 * 1000;

const COPY = {
  ja: {
    title: "一部アカウントで利用枠の回復報告",
    body: "12月15日、一部のCodexユーザーから利用枠が回復したとの報告がありました。対象や理由は公式発表されておらず、全体リセットは確認されていません。ChatGPTとCodexの利用枠統合との関係も未確認です。",
    source: "利用者の報告（Reddit）",
  },
  en: {
    title: "Usage recovery reported on some accounts",
    body: "On December 15, some Codex users reported that their usage allowance had refreshed. OpenAI has not announced the scope or cause, and a global reset has not been confirmed. A connection to the rollout of shared ChatGPT and Codex limits is unconfirmed.",
    source: "User reports (Reddit)",
  },
  zh: {
    title: "部分账户报告用量额度恢复",
    body: "12月15日，部分 Codex 用户报告用量额度恢复。官方尚未公布适用范围或原因，也未确认全量重置。此事是否与 ChatGPT 和 Codex 用量额度合并有关，仍未确认。",
    source: "用户报告（Reddit）",
  },
} satisfies Record<Locale, { title: string; body: string; source: string }>;

function isVisible(now: number) {
  return START_AT <= now && now < END_AT;
}

export function PartialRecoveryAdvisory({
  locale,
  snapshotAt,
}: {
  locale: Locale;
  snapshotAt?: string | null;
}) {
  const [visible, setVisible] = useState(() =>
    snapshotAt ? isVisible(Date.parse(snapshotAt)) : false,
  );

  useEffect(() => {
    const now = Date.now();
    setVisible(isVisible(now));
    if (now >= END_AT) return;

    const startTimer = now < START_AT
      ? window.setTimeout(() => setVisible(isVisible(Date.now())), START_AT - now)
      : undefined;
    const endTimer = window.setTimeout(() => setVisible(false), END_AT - now);
    return () => {
      if (startTimer !== undefined) window.clearTimeout(startTimer);
      window.clearTimeout(endTimer);
    };
  }, []);

  if (!visible) return null;
  const copy = COPY[locale];
  return (
    <aside
      aria-labelledby="partial-recovery-advisory"
      className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950"
    >
      <h2 id="partial-recovery-advisory" className="font-semibold">{copy.title}</h2>
      <p className="mt-1">{copy.body}</p>
      <a
        className="mt-1 inline-block underline underline-offset-4"
        href="https://www.reddit.com/r/codex/comments/1yl1d27/i_just_got_a_free_reset_check_your_app/"
      >
        {copy.source}
      </a>
    </aside>
  );
}
