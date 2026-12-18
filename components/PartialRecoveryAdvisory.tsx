"use client";

import React, { useEffect, useState } from "react";
import type { Locale } from "@/lib/radar/types";

const START_AT = Date.parse("2026-12-15T10:25:00Z");
const END_AT = START_AT + 7 * 24 * 60 * 60 * 1000;

const COPY = {
  ja: {
    title: "一部アカウントで週間利用枠がリセット",
    body: "一部のCodexユーザーから利用枠が回復したとの報告があり、当サイトでも12月18日 07:17（日本時間）に週間利用枠のリセットを観測しました。ChatGPTとCodexの利用枠統合に伴い、アカウントごとに順次リセットされている可能性があります。全ユーザーを対象としたリセットは確認されていません。",
    source: "利用者の報告（Reddit）",
  },
  en: {
    title: "Weekly limits reset for some accounts",
    body: "Some Codex users reported that their usage allowance had refreshed. We also observed a weekly limit reset on December 18 at 07:17 JST. Resets may be happening account by account as ChatGPT and Codex move to shared usage limits. We have not confirmed a reset for all users.",
    source: "User reports (Reddit)",
  },
  zh: {
    title: "部分账户的每周用量额度已重置",
    body: "部分 Codex 用户报告用量额度已恢复。本站也于 12 月 18 日 07:17（日本时间）观测到每周用量额度重置。随着 ChatGPT 和 Codex 合并计算用量，重置可能正按账户分批进行。目前尚未确认所有用户的额度都已重置。",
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
