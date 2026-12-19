/** Completion copy is separate from predictions about the next reset. */
export const RESET_REFILL_QUOTE_MAX_AGE_MS = 90 * 60_000;

export function tiboStatusId(url: string | null | undefined) {
  return /^https:\/\/(?:x|twitter)\.com\/thsottiaux\/status\/(\d{1,30})$/i.exec(url?.trim() ?? "")?.[1] ?? null;
}

type RefillQuote = {
  text?: string | null;
  is_reply?: boolean | null;
  is_quote?: boolean | null;
  quote_author_handle?: string | null;
  quote_tweet_url?: string | null;
};

export function getResetRefillQuoteNoticeId(row: RefillQuote) {
  if (row.is_quote !== true || row.is_reply === true ||
      row.quote_author_handle?.trim().toLowerCase().replace(/^@/, "") !== "thsottiaux") return null;
  const match = /^back to\s+100\s*%\.(?:\s|$)([\s\S]*)$/i.exec(row.text?.trim() ?? "");
  // Do not hide a post that also says something about a later reset.
  if (!match || !/^(?:what will you do this weekend\?)?$/i.test(match[1].trim())) return null;
  return tiboStatusId(row.quote_tweet_url);
}

export function isCompletionOnlyRefillQuote(row: RefillQuote & {
  tweet_id?: string;
  tweet_url?: string | null;
  quote_context_text?: string | null;
  verification_status?: string | null;
}) {
  const noticeId = getResetRefillQuoteNoticeId(row);
  return Boolean(noticeId && row.tweet_id && row.tweet_id !== noticeId &&
    tiboStatusId(row.tweet_url) === row.tweet_id && row.quote_context_text?.trim() &&
    row.verification_status !== "rejected");
}
