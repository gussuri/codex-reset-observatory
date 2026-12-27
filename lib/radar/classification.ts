import {
  hasFutureBankedDistributionIntent,
  hasScheduledBroadGrant,
  isBankedDistributionNotice,
  isBankedDistributionCompletionSignal,
  isBroadBankedDistributionNotice,
} from "./bankedReset";

export type ClassificationSignalType =
  | "official_notice"
  | "reset_executed"
  | "teaser"
  | "irrelevant";

export type ClassificationResult = {
  signalType: ClassificationSignalType;
  confidence: number;
  reason: string;
  isReply: boolean;
  isQuote: boolean;
  directNoticeEvidence?: string;
  pragmaticTeaserEvidence?: string;
  teaserStrength?: "strong" | "weak" | null;
};

export type TiboReplyClassificationMetadata = {
  isReply?: boolean;
  isQuote?: boolean;
};

export type TiboClassificationSafetyReason =
  | "non_usage_reset_object"
  | "non_usage_activation"
  | "banked_distribution_completion"
  | "banked_distribution_notice"
  | "pure_hypothetical"
  | "explicit_negation"
  | "current_execution"
  | "historical_reset"
  | "historical_then_future"
  | "future_reschedule"
  | "explicit_future_notice"
  | "missing_reset_assertion"
  | null;

export type TiboClassificationSafetyDecision = {
  signalType: ClassificationSignalType;
  reasonJa: string | null;
  reasonCode: TiboClassificationSafetyReason;
  suppressTeaserStrength: boolean;
};

const NON_USAGE_RESET_OBJECT_PATTERN = /(?:\b(?:reset|resetting|restart|restarting|reboot|rebooting)\s+(?:the|my|our|a|an)?\s*(?:cache(?:s)?|server(?:s)?|benchmark(?:s)?|model(?:s)?(?:'s)?|conversation(?:s)?|chat(?:s)?|thread(?:s)?|sleep\s+schedule|laptop(?:s)?|(?:test\s+)?database(?:s)?|db|ui|interface|test\s+(?:environment|suite)|app(?:s)?|application(?:s)?)\b|\b(?:cache(?:s)?|server(?:s)?|benchmark(?:s)?|model(?:s)?(?:'s)?|conversation(?:s)?|chat(?:s)?|thread(?:s)?|sleep\s+schedule|laptop(?:s)?|(?:test\s+)?database(?:s)?|db|ui|interface|test\s+(?:environment|suite)|app(?:s)?|application(?:s)?)\s+(?:reset|restart|reboot)\b)/i;
const USAGE_LIMIT_CONTEXT_PATTERN = /\b(?:usage\s+(?:limits?|allowances?)|rate\s+limits?|quotas?|allowances?|capacity|paid\s+users?|all\s+users?|everyone(?:'s)?\s+limits?|fresh\s+limits?|topped\s+up|codex\s+(?:usage\s+)?limits?|chatgpt\s+work\s+(?:usage\s+)?limits?)\b/i;
const NON_USAGE_ACTIVATION_OBJECT_PATTERN = /\b(?:context\s+windows?|features?|models?(?:\s+availability)?|api\s+keys?|chatgpt\s+accounts?|account\s+support|rollouts?|deployments?|availability|products?|settings?|switch)\b/i;
const NON_USAGE_ACTIVATION_ACTION_PATTERN = /\b(?:flipped\s+the\s+switch|turned\s+(?:it|that|this|the)\s+on|enabled|activated|now\s+live|is\s+live|are\s+live|works?\s+(?:through|for|with)|support(?:s|ed)?|rolled\s+out|deployed|released|expanded|extended)\b/i;
const EXPLICIT_USAGE_LIMIT_RESET_PATTERN = /(?:\b(?:usage\s+limits?|rate\s+limits?|quotas?|allowances?|fresh\s+limits?|everyone(?:'s)?\s+limits?)\b[^.!?]{0,100}\b(?:reset|refreshed|topped\s+up|restored|replenished|landed|done|complete(?:d)?)\b|\b(?:reset|refreshed|topped\s+up|restored|replenished|landed|done|complete(?:d)?)\b[^.!?]{0,100}\b(?:usage\s+limits?|rate\s+limits?|quotas?|allowances?|fresh\s+limits?|everyone(?:'s)?\s+limits?)\b)/i;
const EXPLICIT_RESET_EXECUTION_ASSERTION_PATTERN =
  /(?:\breset(?:s)?\b[^.!?]{0,100}\b(?:refreshed|topped\s+up|restored|replenished|landed|done|complete(?:d)?|propagated|applied)\b|\b(?:refreshed|topped\s+up|restored|replenished|landed|done|complete(?:d)?|propagated|applied)\b[^.!?]{0,100}\breset(?:s)?\b|\busage\b[^.!?]{0,80}\b(?:refreshed|topped\s+up|restored|replenished|reset)\b|\b(?:refreshed|topped\s+up|restored|replenished|reset)\b[^.!?]{0,80}\busage\b)/i;
const GENERIC_ACCOUNT_WIDE_COMPLETION_PATTERN =
  /\b(?:confirm(?:ed|ing)?|land(?:ed|ing)?|appl(?:y|ied)|complet(?:e|ed|ion)|done|propagat(?:e|ed|ion)|restor(?:e|ed|ation)|rolled\s+out)\b[^.!?]{0,120}\b(?:across|to|for)\s+(?:all|every|everyone(?:'s)?)\s+(?:paid\s+)?(?:accounts?|users?|plans?)\b/i;
const PURE_HYPOTHETICAL_PATTERN = /\b(?:what\s+if|would\s+be\s+nice\s+to|imagine\s+if|i\s+wish|if\s+only)\b|\b(?:could|would)\s+use\s+(?:a\s+)?reset\b|\bworld\s+with\s+unlimited\s+resets?\b/i;
const INDEPENDENT_INTENT_AFTER_HYPOTHETICAL_PATTERN = /\b(?:but|however|so)\b[^.!?]{0,100}\b(?:i|we)\s+(?:will|might|may|could)\b/i;
const HISTORICAL_RESET_PATTERN = /\b(?:yesterday|last\s+(?:week|month|night|year)|(?:one|two|three|four|five|six|seven|ten|\d+)\s+days?\s+ago|back\s+in\s+(?:the\s+)?(?:day|days|week|weeks|month|months|year|years|19\d{2}|20\d{2})|earlier|old\s+news|previously|remember\s+when|was\s+(?:completed|planned)|the\s+reset\s+button.*history)\b/i;
const UNRELATED_HISTORICAL_REFERENCE_PATTERN = /\b(?:things?|issues?|problems?|fixes?|topics?)\s+(?:mentioned|discussed|found|raised)\s+(?:yesterday|last\s+(?:week|month|night|year))\b/i;
const FUTURE_RESET_PATTERN = /\b(?:will|going\s+to|coming|tonight|tomorrow|later|soon|next|scheduled|planned|in\s+(?:an?|one|two|half\s+an?|\d+)\s+(?:minute|minutes|hour|hours|day|days))\b/i;
const CANCELLATION_PATTERN = /\b(?:no|not|never|cancel(?:led|ed)?|canceled|not\s+anymore|changed\s+my\s+mind|scratch\s+that)\b/i;
const EXPLICIT_FUTURE_RESET_RESCHEDULE_PATTERN =
  /(?:\b(?:reset|usage\s+limits?|rate\s+limits?|quotas?|allowances?)\b[^.!?]{0,140}\b(?:moved|postponed|delayed|rescheduled|pushed\s+back|put\s+off)\b[^.!?]{0,100}\b(?:tomorrow|later|next\s+(?:day|week|month|year)|(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b|\b(?:moved|postponed|delayed|rescheduled|pushed\s+back|put\s+off)\b[^.!?]{0,100}\b(?:reset|usage\s+limits?|rate\s+limits?|quotas?|allowances?)\b[^.!?]{0,100}\b(?:tomorrow|later|next\s+(?:day|week|month|year)|(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b)/i;
const CANCELLED_FUTURE_RESET_PATTERN =
  /(?:\b(?:reset|usage\s+limits?|rate\s+limits?|quotas?|allowances?|celebration)\b[^.!?]{0,140}\b(?:cancel(?:led|ed)?|canceled|no\s+longer|not\s+happening|scrapped)\b|\b(?:cancel(?:led|ed)?|canceled|no\s+longer|not\s+happening|scrapped)\b[^.!?]{0,140}\b(?:reset|usage\s+limits?|rate\s+limits?|quotas?|allowances?|celebration)\b)/i;
const NEGATED_FUTURE_RESET_PATTERN =
  /\b(?:no|not|never)\s+(?:[^.!?]{0,40}\b)?(?:reset|celebration)\b[^.!?]{0,80}\b(?:tomorrow|tonight|later|soon|next\s+(?:day|week|month|year))\b/i;
const EXPLICIT_RESET_NEGATION_PATTERN =
  /\b(?:no\s+reset|(?:(?:will|would|going\s+to|can|could|should|do|does|did|am|is|are)\s+not|don't|doesn't|didn't)\s+(?:(?:going\s+to|plan(?:ned|ning)?\s+to)\s+)?(?:reset|restart|reboot)|(?:will|would|going\s+to)\s+not\s+(?:happen|occur)|not\s+(?:reset|happen|occur)\b)/i;
const RECENT_RESET_BUTTON_ACQUISITION_PATTERN =
  /\b(?:i|we)\s+(?:(?:was|were)\s+)?(?:just\s+)?(?:gifted|given|got|received|acquired)\b[^.!?]{0,100}\b(?:new\s+)?reset\s+button\b/i;
const RECENT_RESET_BUTTON_CUE_PATTERN = /\b(?:just|today|recently|new)\b/i;
const HISTORICAL_RESET_BUTTON_ACQUISITION_PATTERN =
  /\b(?:years?|months?|long)\s+ago\b|\blast\s+(?:year|month)\b/i;

const FIRST_PERSON_USAGE_RESET_COMPLETION_PATTERN =
  /\b(?:i|we)(?:\s+have|'ve)\s+(?:now\s+)?reset\s+(?:(?:all\s+(?:paid\s+)?users?['’]?s?|everyone['’]s)\s+)?(?:(?:the|our|all)\s+)?usage(?:\s+(?:limits?|allowances?))?(?=\s*(?:for|across|to|on|of|[.!?,;:]|$))/i;

const CURRENT_EXECUTION_PATTERNS = [
  /\b(?:one\s+|a\s+)?reset\s+now\b/i,
  /\b(?:reset|limits?|usage\s+limits?)\s+(?:is|are|was|were)\s+(?:already\s+)?(?:done|complete|completed|landed|reset|refreshed)\b/i,
  /\b(?:reset|usage\s+limits?)\s+(?:has|have|was|were|are)\s+been\s+(?:reset|completed|refreshed)\b/i,
  /\b(?:reset|usage\s+limits?|rate\s+limits?)\s+(?:has|have)\s+been\s+(?:propagated|applied)\s+to\s+(?:accounts?|users?|everyone)\b/i,
  FIRST_PERSON_USAGE_RESET_COMPLETION_PATTERN,
  /\b(?:i|we)\s+(?:have|has|just|already)\s+reset\b/i,
  /\b(?:i|we)\s+reset\b[^.!?]{0,80}\bnow\b/i,
  /\b(?:enjoy|go\s+use)\s+(?:a\s+)?reset\b/i,
  /\bfresh\s+limits\b/i,
  /\btopped\s+up\s+now\b/i,
  /\breset\s+landed\b/i,
];

// A present-progressive usage-limit announcement describes an execution that
// is being carried out now. Keep the domain narrow so technical resets such as
// "resetting the server" do not enter the usage-reset taxonomy.
const CURRENT_USAGE_RESET_ANNOUNCEMENT_PATTERN =
  /\b(?:i(?:\s+am|'m)|we(?:\s+are|'re))\s+reset(?:t)?ing\s+(?:(?:the|our|all)\s+)?(?:(?:all\s+(?:paid\s+)?users?['’]?s?|everyone['’]s)\s+)?(?:usage(?:\s+(?:limits?|allowances?))?|rate\s+limits?|quotas?|allowances?)\b/i;
const ALL_USER_RESET_SCOPE_PATTERN = String.raw`(?:all\s+(?:paid\s+)?users?['’]?s?|everyone['’]s)`;
const USAGE_LIMIT_RESET_TARGET_PATTERN = String.raw`(?:(?:${ALL_USER_RESET_SCOPE_PATTERN}\s+)?(?:usage\s+(?:limits?|allowances?)|rate\s+limits?|quotas?|allowances?)|${ALL_USER_RESET_SCOPE_PATTERN}\s+limits?|for\s+all\s+users)`;
const EXPLICIT_FUTURE_USAGE_RESET_PATTERN = new RegExp(
  String.raw`(?:\b(?:will|shall|going\s+to|plan(?:ned|ning)?\s+to|intend(?:ed|ing)?\s+to|scheduled\s+to)\b[^.!?]{0,120}\b(?:reset|resetting)\s+(?:(?:the|our|all)\s+)?${USAGE_LIMIT_RESET_TARGET_PATTERN}\b|\b(?:i|we)'ll\b[^.!?]{0,120}\b(?:reset|resetting)\s+(?:(?:the|our|all)\s+)?${USAGE_LIMIT_RESET_TARGET_PATTERN}\b|\b(?:reset|resetting)\s+(?:(?:the|our|all)\s+)?${USAGE_LIMIT_RESET_TARGET_PATTERN}\b[^.!?]{0,120}\b(?:tonight|tomorrow|later|soon|next\s+(?:day|week|month|year)|in\s+(?:an?|one|two|\d+)\s+(?:hour|hours|day|days))\b|\b${USAGE_LIMIT_RESET_TARGET_PATTERN}\b[^.!?]{0,100}\b(?:will|shall|going\s+to|plan(?:ned|ning)?\s+to|intend(?:ed|ing)?\s+to|scheduled\s+to|expected\s+to|set\s+to)\s+(?:be\s+)?(?:reset|refreshed|topped\s+up|restored|replenished)\b)`,
  "i",
);
const EXPLICIT_EOD_DEADLINE_PATTERN = /\bby\s+(?:eod|end\s+of\s+(?:the\s+)?day)\b/i;

function normalizedClassificationText(text: string) {
  return text.toLowerCase().replace(/[’‘]/g, "'");
}

export function isCurrentUsageResetAnnouncement(text: string) {
  return CURRENT_USAGE_RESET_ANNOUNCEMENT_PATTERN.test(normalizedClassificationText(text));
}

function hasRecentResetButtonAcquisition(text: string) {
  const normalized = normalizedClassificationText(text);
  return (
    RECENT_RESET_BUTTON_ACQUISITION_PATTERN.test(normalized) &&
    RECENT_RESET_BUTTON_CUE_PATTERN.test(normalized) &&
    !HISTORICAL_RESET_BUTTON_ACQUISITION_PATTERN.test(normalized)
  );
}

export function hasExplicitNonUsageResetObject(text: string) {
  const normalized = normalizedClassificationText(text);
  return NON_USAGE_RESET_OBJECT_PATTERN.test(normalized) && !USAGE_LIMIT_CONTEXT_PATTERN.test(normalized);
}

/**
 * Feature, model, account-support, rollout, and deployment completions are
 * not usage-limit resets. Keep this semantic guard broad enough to cover
 * product activations, but let an explicit quota/limit reset take priority.
 */
export function hasNonUsageActivationCompletion(text: string) {
  const normalized = normalizedClassificationText(text);
  if (hasCurrentResetExecution(normalized) || EXPLICIT_USAGE_LIMIT_RESET_PATTERN.test(normalized)) {
    return false;
  }

  return (
    NON_USAGE_ACTIVATION_OBJECT_PATTERN.test(normalized) &&
    NON_USAGE_ACTIVATION_ACTION_PATTERN.test(normalized)
  );
}

export function isPureHypotheticalReset(text: string) {
  const normalized = normalizedClassificationText(text);
  return PURE_HYPOTHETICAL_PATTERN.test(normalized) && !INDEPENDENT_INTENT_AFTER_HYPOTHETICAL_PATTERN.test(normalized);
}

function isQuotedAt(text: string, index: number) {
  const before = text.slice(0, index);
  return (before.match(/"/g)?.length ?? 0) % 2 === 1 ||
    (before.match(/“/g)?.length ?? 0) > (before.match(/”/g)?.length ?? 0);
}

function hasExplicitResetEodDeadlineNotice(text: string) {
  const segments: Array<{ text: string; start: number }> = [];
  const boundary = /[.!?;\n]+/g;
  let start = 0;
  for (const match of Array.from(text.matchAll(boundary))) {
    const index = match.index ?? start;
    const raw = text.slice(start, index);
    const leading = raw.length - raw.trimStart().length;
    if (raw.trim()) segments.push({ text: raw.trim(), start: start + leading });
    start = index + match[0].length;
  }
  const tail = text.slice(start);
  if (tail.trim()) segments.push({ text: tail.trim(), start: start + tail.length - tail.trimStart().length });
  return segments.some(({ text: segment, start: segmentStart }) => {
    const deadline = EXPLICIT_EOD_DEADLINE_PATTERN.exec(segment);
    if (!deadline || deadline.index === undefined) return false;
    const resetMatches = Array.from(segment.matchAll(/\breset\b/gi));
    const reset = resetMatches
      .filter((match) => (match.index ?? Number.POSITIVE_INFINITY) < deadline.index)
      .at(-1);
    if (!reset || reset.index === undefined) return false;

    const beforeReset = segment.slice(0, reset.index);
    const afterReset = segment.slice(reset.index + reset[0].length, deadline.index).trim();
    if (isQuotedAt(text, segmentStart + deadline.index)) return false;
    if (/\b(?:if|unless|assuming|suppose|what\s+if)\b/i.test(beforeReset)) return false;
    if (/\b(?:no|not|never|cancel(?:led|ed)?|canceled|wish|imagine|could|would|might|maybe|perhaps)\b/i.test(beforeReset)) return false;
    if (/\b(?:no|not|never|cancel(?:led|ed)?|canceled|wish|imagine|could|would|might|maybe|perhaps)\b/i.test(afterReset)) return false;
    if (HISTORICAL_RESET_PATTERN.test(segment) || hasExplicitNonUsageResetObject(segment)) return false;
    if (/\b(?:registration|register|sign\s*up|signup|application|upgrade|subscribe|enroll)\b/i.test(beforeReset)) return false;
    if (/\b(?:close[sd]?|expires?|eligibility|eligible|registration|register|sign\s*up|signup|application|upgrade|subscribe|enroll)\b/i.test(afterReset)) return false;
    if (/\bbanked\b/i.test(segment)) return false;

    if (!afterReset) return true;
    if (/^(?:UTC|GMT|JST|PST|PDT|EST|EDT|PT|ET|[A-Za-z]+\/[A-Za-z_]+)$/i.test(afterReset)) return true;
    return /^(?:(?:UTC|GMT|JST|PST|PDT|EST|EDT|PT|ET|[A-Za-z]+\/[A-Za-z_]+)\s+)?(?:(?:will|shall|is|are|going\s+to|planned\s+to|scheduled\s+to|expected\s+to|set\s+to)\s+)?(?:land(?:s|ed|ing)?|happen(?:s|ed|ing)?|occur(?:s|red|ring)?|be\s+(?:reset|done|completed|executed)|reset|scheduled|planned|expected)\s*$/i.test(afterReset);
  });
}

export function hasCurrentResetExecution(text: string) {
  const normalized = normalizedClassificationText(text);
  const hasHistoricalReset = HISTORICAL_RESET_PATTERN.test(normalized) &&
    !UNRELATED_HISTORICAL_REFERENCE_PATTERN.test(normalized);
  const hasHistoricalTimestampAfterFirstPersonExecution =
    /\b(?:i|we)(?:\s+(?:have|has|just|already)|'ve)(?:\s+now)?\s+reset\b[^.!?]{0,100}\b(?:yesterday|last\s+(?:week|month|night|year)|(?:one|two|three|four|five|six|seven|ten|\d+)\s+days?\s+ago)\b/i.test(
      normalized,
    );
  if (hasHistoricalTimestampAfterFirstPersonExecution) return false;

  const hasDirectExecution = isCurrentUsageResetAnnouncement(normalized) ||
    CURRENT_EXECUTION_PATTERNS.some((pattern) => pattern.test(normalized));
  const hasReconsideredExecution =
    (/\bchanged\s+my\s+mind\b[^\r\n]{0,80}\benjoy\b/i.test(normalized) && /\breset\b/i.test(normalized)) ||
    (/\b(?:changed\s+my\s+mind|reconsidered)\b[^\r\n]{0,80}\b(?:done|complete|reset\s+now|reset\s+(?:everyone|limits?))\b/i.test(
      normalized,
    ) && !/\b(?:not|no)\s+(?:reset|going\s+to\s+reset)\b/i.test(normalized));

  if (
    hasHistoricalReset &&
    !/\b(?:now|today|just)\b/i.test(normalized) &&
    !hasReconsideredExecution &&
    !/\benjoy\s+(?:a\s+)?reset\b/i.test(normalized)
  ) {
    return false;
  }

  return hasDirectExecution || hasReconsideredExecution;
}

export function getTiboClassificationSafetyDecision(
  text: string,
  candidate: ClassificationSignalType,
): TiboClassificationSafetyDecision {
  if (isBankedDistributionCompletionSignal(text) && candidate !== "irrelevant") {
    const hasFutureBankedDistribution = hasFutureBankedDistributionIntent(text);
    return {
      signalType: hasFutureBankedDistribution ? "official_notice" : "irrelevant",
      reasonJa: hasFutureBankedDistribution
        ? "完了済みのBANKED配布は全体resetとして扱わず、明示された将来のBANKED配布予告のみを採用します。"
        : "BANKEDリセット権の配布完了であり、全体の利用上限リセット実施とは別のため、正式resetには採用しません。",
      reasonCode: "banked_distribution_completion",
      suppressTeaserStrength: true,
    };
  }

  if (
    candidate === "reset_executed" &&
    isBroadBankedDistributionNotice(text) &&
    !isBankedDistributionCompletionSignal(text)
  ) {
    return {
      signalType: "official_notice",
      reasonJa: "広範囲のBANKEDリセット配布告知であり、全体の利用上限リセット実施とは区別します。",
      reasonCode: "banked_distribution_notice",
      suppressTeaserStrength: true,
    };
  }

  if (hasExplicitNonUsageResetObject(text) && candidate !== "irrelevant") {
    return {
      signalType: "irrelevant",
      reasonJa: "利用枠ではなく、別の対象のresetを示しているため無関係として扱います。",
      reasonCode: "non_usage_reset_object",
      suppressTeaserStrength: true,
    };
  }

  if (hasNonUsageActivationCompletion(text) && candidate !== "irrelevant") {
    return {
      signalType: "irrelevant",
      reasonJa: "利用上限のresetではなく、機能・モデル・アカウント対応などの有効化完了を示しているため無関係として扱います。",
      reasonCode: "non_usage_activation",
      suppressTeaserStrength: true,
    };
  }

  if (isPureHypotheticalReset(text) && candidate !== "irrelevant") {
    return {
      signalType: "irrelevant",
      reasonJa: "純粋な仮定や願望であり、現在のreset実施意思・予告ではないため無関係として扱います。",
      reasonCode: "pure_hypothetical",
      suppressTeaserStrength: true,
    };
  }

  if (
    EXPLICIT_RESET_NEGATION_PATTERN.test(normalizedClassificationText(text)) &&
    !hasCurrentResetExecution(text) &&
    candidate !== "irrelevant"
  ) {
    return {
      signalType: "irrelevant",
      reasonJa: "resetの否定または取り消しを示しているため、現在のresetシグナルにはしません。",
      reasonCode: "explicit_negation",
      suppressTeaserStrength: true,
    };
  }

  const normalizedText = normalizedClassificationText(text);
  if (
    (CANCELLED_FUTURE_RESET_PATTERN.test(normalizedText) || NEGATED_FUTURE_RESET_PATTERN.test(normalizedText)) &&
    !hasCurrentResetExecution(text) &&
    candidate !== "irrelevant"
  ) {
    return {
      signalType: "irrelevant",
      reasonJa: "resetの延期・予定ではなく、取り消しまたは否定を示しているため、現在のresetシグナルにはしません。",
      reasonCode: "explicit_negation",
      suppressTeaserStrength: true,
    };
  }

  if (
    candidate === "reset_executed" &&
    EXPLICIT_FUTURE_USAGE_RESET_PATTERN.test(normalizedText) &&
    !hasCurrentResetExecution(text)
  ) {
    return {
      signalType: "official_notice",
      reasonJa: "利用上限リセットの明示的な未来形を確認したため、実施完了ではなく公式予告として扱います。",
      reasonCode: "explicit_future_notice",
      suppressTeaserStrength: false,
    };
  }

  if (hasCurrentResetExecution(text)) {
    if (candidate !== "reset_executed") {
      return {
        signalType: "reset_executed",
        reasonJa: "現在のreset実施を示す表現を優先します。",
        reasonCode: "current_execution",
        suppressTeaserStrength: true,
      };
    }
    return {
      signalType: candidate,
      reasonJa: null,
      reasonCode: "current_execution",
      // A completed reset is never a teaser, even when Gemini returns the
      // correct primary class but an inconsistent auxiliary strength.
      suppressTeaserStrength: true,
    };
  }

  if (
    EXPLICIT_FUTURE_RESET_RESCHEDULE_PATTERN.test(normalizedText) &&
    candidate === "reset_executed"
  ) {
    return {
      signalType: "official_notice",
      reasonJa: "resetの実施予定が延期・変更されており、完了ではなく未来の予告として扱います。",
      reasonCode: "future_reschedule",
      suppressTeaserStrength: false,
    };
  }

  const normalized = normalizedText;
  // Words such as "yesterday" can refer to an unrelated event in a post that
  // contains a separate current teaser. Only apply the historical reset guard
  // when the author text actually names a reset/usage-limit subject.
  const hasResetSubject = /\b(?:reset(?:s|ting)?|usage\s+(?:limits?|allowances?)|rate\s+limits?|quotas?|allowances?)\b/i.test(normalized);
  const hasHistoricalReset = HISTORICAL_RESET_PATTERN.test(normalized) && hasResetSubject;
  if (hasHistoricalReset && candidate !== "irrelevant") {
    const hasFutureEvent = FUTURE_RESET_PATTERN.test(normalized);
    const isCancelled = CANCELLATION_PATTERN.test(normalized);
    if (hasFutureEvent && !isCancelled && candidate === "reset_executed") {
      return {
        signalType: "official_notice",
        reasonJa: "過去のresetではなく、後続の未来予告を現在のシグナルとして扱います。",
        reasonCode: "historical_then_future",
        suppressTeaserStrength: false,
      };
    }
    if (!hasFutureEvent || isCancelled) {
      return {
        signalType: "irrelevant",
        reasonJa: "過去または取り消されたresetの回顧であり、現在の実施ではないため無関係として扱います。",
        reasonCode: "historical_reset",
        suppressTeaserStrength: true,
      };
    }
  }

  // Account-wide completion wording is not a reset claim by itself. This
  // narrowly guards a Gemini reset_executed result unless the author text
  // asserts a reset or usage restoration. It does not constrain notices,
  // teasers, or the dedicated BANKED distribution path above.
  if (
    candidate === "reset_executed" &&
    GENERIC_ACCOUNT_WIDE_COMPLETION_PATTERN.test(normalized) &&
    !EXPLICIT_RESET_EXECUTION_ASSERTION_PATTERN.test(normalized) &&
    !EXPLICIT_USAGE_LIMIT_RESET_PATTERN.test(normalized)
  ) {
    return {
      signalType: "irrelevant",
      reasonJa: "全アカウントへの一般的な完了表現だけでは、resetや利用枠復旧の実施を確認できないため無関係として扱います。",
      reasonCode: "missing_reset_assertion",
      suppressTeaserStrength: true,
    };
  }

  return {
    signalType: candidate,
    reasonJa: null,
    reasonCode: null,
    suppressTeaserStrength: false,
  };
}

// Only explicit usage-reset clues qualify for rule-only strength. A product
// announcement, date, or emoji by itself needs the semantic classifier.
const TECHNICAL_RESET = /\b(?:password|passcode|database|server|cache|settings|factory|device|test)\s+reset\b|\breset\s+(?:(?:my|your|the|a)\s+)?(?:password|passcode|device)\b|\breset(?:\s+button)?\s+(?:in|for|on)\s+(?:the\s+)?(?:test\s+)?(?:database|settings|preferences|app|desktop|ui|server|device)\b/i;
const PERSONAL_RESET = /\b(?:my|your|his|her)\s+(?:(?:personal|weekly|daily|own|usage|rate|limits?)\s+){0,4}resets?\b(?!\s+button)/i;
const RETRACTION = /\b(?:just kidding|just joking|scratch that|never mind|actually no|not happening)\b/i;
const DENIED_BUTTON = /\b(?:won't|will not|not going to|never|don't)\s+(?:press|hit|push|use)\b[^.!?]{0,40}\breset button\b/i;
const TENTATIVE_RESET = /\b(?:maybe|perhaps|possibly|might|considering|thinking about|tempted to)\b[^.!?\n]{0,65}\breset\b|\breset\b[^.!?\n]{0,45}\b(?:maybe|perhaps|possibly|might)\b/i;
const RESET_QUESTION = /\breset\b[^.!?\n]{0,90}\?/i;
const TIME_CUE = /\b(?:tonight|tomorrow|later today|this (?:morning|evening|afternoon)|in (?:an?|\d+|one|two|three) (?:minutes?|hours?)|(?:at|by) \d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i;

export function getResetIntentConstraint(text: string): "exclude" | "tentative" | "question" | null {
  if (!/\bresets?\b/i.test(text) || hasCurrentResetExecution(text)) return null;
  const normalized = normalizedClassificationText(text);
  if (TECHNICAL_RESET.test(text) || PERSONAL_RESET.test(text) || hasExplicitNonUsageResetObject(text) || DENIED_BUTTON.test(normalized) ||
      (RETRACTION.test(text) && /\breset\b/i.test(text.split(RETRACTION)[0]))) return "exclude";
  if (RESET_QUESTION.test(text) && !/\b(?:should (?:i|we)|thinking about|tempted to)\b/i.test(text)) return "question";
  if (TENTATIVE_RESET.test(text) && !isPureHypotheticalReset(text) &&
      !hasExplicitNonUsageResetObject(text)) return "tentative";
  return null;
}

// Conservative weak-only fallback for playful/cryptic author text. The
// model still judges subtle implications and may assign strong; a keyword
// alone is never an automatic formal announcement or completion.
function getPragmaticWeakTeaserEvidence(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || getResetIntentConstraint(trimmed) === "exclude" ||
      HISTORICAL_RESET_PATTERN.test(trimmed) ||
      HISTORICAL_RESET_BUTTON_ACQUISITION_PATTERN.test(trimmed) ||
      /\b(?:factory|password|personal|account|cache|server|device|phone|router|laptop|database|UI|app|game|settings)\s+reset\b/i.test(trimmed) ||
      /\breset\s+button\s+(?:on|in|of|for)\s+(?:(?:my|our|the|a|an|this)\s+)?(?:phone|router|device|laptop|controller|game|browser|application|app|settings|database|server|UI)\b/i.test(trimmed) ||
      /\breset\s+button\b[^.!?]{0,90}\b(?:put away (?:forever|for good)|staying untouched|not pressing|never pressing|will not be used)\b/i.test(trimmed)) return null;
  const decision = getTiboClassificationSafetyDecision(trimmed, "teaser");
  if (decision.signalType !== "teaser" || decision.suppressTeaserStrength) return null;
  const ownButton = /\b(?:my|our)\s+(?:own\s+)?reset\s+button\b/i.exec(trimmed);
  if (ownButton && !isQuotedAt(trimmed, ownButton.index)) return ownButton[0];
  const reset = /\breset(?:s|ting)?\b/i.exec(trimmed);
  if (!reset || isQuotedAt(trimmed, reset.index)) return null;
  if (new RegExp(String.raw`^(?:reset(?:s)?)[\s.!?…\-]*(?:\p{Extended_Pictographic}[\uFE0F\s.!?…\-]*)*$`, "iu").test(trimmed)) return reset[0];
  if (trimmed.length <= 160 &&
      /(?:\b(?:lol|lmao|hehe|hmm|vibes|suspicious(?:ly)?|mysterious(?:ly)?|just saying|who knows|for (?:absolutely )?no particular reason|for absolutely no reason|for no reason)\b|(?:👀|🤭|😉|😏|🤔))/i.test(trimmed) &&
      !/\b(?:how (?:do|can|to)|what (?:is|does)|why (?:is|does)|what if|imagine if)\b/i.test(trimmed)) return reset[0];
  return null;
}

function getRuleTeaserStrength(text: string): "strong" | "weak" | null {
  if (getResetIntentConstraint(text) === "exclude" || hasExplicitNonUsageResetObject(text)) return null;
  if (isQuotedAt(text, text.search(/\breset\b/i))) return null;
  if (hasRecentResetButtonAcquisition(text)) return "strong";
  if (HISTORICAL_RESET_PATTERN.test(text)) return null;
  const button = /\breset button\b/i.test(text);
  const intent = TENTATIVE_RESET.test(text) || (button && /\b(?:press|push|hit|use|should we|tempted|incoming)\b/i.test(text));
  if (!intent) return null;
  return TIME_CUE.test(text) && ((button && /\b(?:press|push|hit|use)\b/i.test(text)) || /\b(?:usage limits?|global reset|reset everyone)\b/i.test(text))
    ? "strong" : "weak";
}

// Require a whole author sentence. A clock alone, an embedded question or a
// reference to someone else's reset is insufficient to override an AI miss.
const NOTICE_CLOCK = String.raw`(?:(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3]):[0-5]\d)(?:\s+(?:PST|PDT|PT|UTC|GMT|EST|EDT|ET|JST))?`;
const NOTICE_SUBJECT = String.raw`(?:(?:the|another|a)\s+)?(?:(?:global|full|second|third|next)\s+)?reset`;
const NOTICE_DELIVERY = String.raw`(?:(?:lands?|landing|will\s+land)\s+)?`;
const NOTICE_TIME = String.raw`(?:(?:(?:today|tomorrow)\s+(?:by|before|at|around)\s+${NOTICE_CLOCK}|(?:by|before|at|around)\s+${NOTICE_CLOCK}(?:\s+(?:today|tomorrow))?)|(?:in|within)\s+(?:the\s+next\s+)?(?:an?|one|two|three|four|\d+)\s+(?:minutes?|hours?|days?)|in\s+the\s+next\s+(?:minute|hour|day)|tomorrow|tonight|coming\s+soon)`;
const DIRECT_NOTICE_SENTENCE = new RegExp(
  String.raw`(?:^|[.!]\s+|\n\s*)(?:day\s+\d+\s*\/\s*)?(${NOTICE_SUBJECT}\s+${NOTICE_DELIVERY}${NOTICE_TIME}|tomorrow,?\s+we\s+reset\s+again)(?:\s*\p{Extended_Pictographic}\uFE0F?)*(?=[.!](?:\s|$)|$)`,
  "iu",
);
const UNSAFE_NOTICE_CONTEXT = /\b(?:if|unless|maybe|perhaps|might|could|hypothetical|kidding|joking|cancelled|canceled|yesterday|previously|personal|weekly|daily|password|server|cache|database|example|testing|actually no|never mind|scratch that|not happening)\b|\b(?:my|your|his|her)\s+(?:own\s+)?(?:reset|limits?|quota|account)\b/i;

 // An explicit completion can establish the referent of "another one".
export function getExplicitAnaphoricResetNoticeEvidence(text: string): string | undefined {
  if (UNSAFE_NOTICE_CONTEXT.test(text)) return undefined;
  const pattern = new RegExp(String.raw`(?:^|[.!]\s+)(?:(?:plus|pro|codex|global|usage)\s+)?reset\b[^.!?]{0,100}\b(?:done|completed|propagated)\s+now[.!]\s+(tomorrow,?\s+there\s+is\s+another\s+one(?:\s+to\s+celebrate\s+[^.!?]{1,50})?[.!]\s+lands?\s+(?:by|before|at|around)\s+${NOTICE_CLOCK}\.?)(?=\s|$)`, "iu");
  const quote = pattern.exec(text.trim())?.[1];
  return quote && !isQuotedAt(text, text.indexOf(quote)) ? quote : undefined;
}

export function getDirectResetNoticeEvidence(text: string): string | undefined {
  if (UNSAFE_NOTICE_CONTEXT.test(text)) return undefined;
  const quote = DIRECT_NOTICE_SENTENCE.exec(text.trim())?.[1] ?? getExplicitAnaphoricResetNoticeEvidence(text);
  if (!quote || isQuotedAt(text, text.indexOf(quote)) || getTiboClassificationSafetyDecision(quote, "official_notice").signalType !== "official_notice") {
    return undefined;
  }
  return quote;
}

function applyRuleSafetyDecision(text: string, result: ClassificationResult): ClassificationResult {
  const decision = getTiboClassificationSafetyDecision(text, result.signalType);
  if (decision.signalType === "teaser" && !result.isReply && !result.isQuote) {
    return { ...result, signalType: "teaser", reason: decision.reasonJa ?? result.reason,
      teaserStrength: getRuleTeaserStrength(text) };
  }
  if (decision.signalType === result.signalType && !decision.reasonJa) return result;
  return {
    ...result,
    signalType: decision.signalType,
    reason: decision.reasonJa ?? result.reason,
  };
}

/**
 * Tibo氏のポストテキストを分類・解析し、シグナル種別・信頼度スコアを算出する
 * Supabase実データ分析に基づく高精度ルールエンジン
 */
export function classifyTiboTweet(
  text: string,
  url: string = "",
  metadata?: TiboReplyClassificationMetadata,
): ClassificationResult {
  const normalized = text.toLowerCase();

  const isReply = typeof metadata?.isReply === "boolean"
    ? metadata.isReply
    : url.includes("/status/") &&
      (text.startsWith("@") || /^replying\s+to\b/i.test(text.trim()));
  const isQuote = typeof metadata?.isQuote === "boolean"
    ? metadata.isQuote
    : /^quoting\b|\bquote\s+tweet\b/i.test(normalized);

  // 1. 否定・過去・昔話回想パターンの先頭評価 (Negative / Past / Retrospective Exclusion -> irrelevant)
  const negativeOrPastPatterns = [
    "already reset everyone yesterday",
    "reset was completed last week",
    "no reset tonight",
    "not going to reset",
    "don't think we should reset",
    "dont think we should reset",
    "no reset scheduled",
    "won't be a reset",
    "wont be a reset",
    "one day we created the reset button",
    "created the reset button a long time ago",
    "remember when we built the reset button",
    "remember when we created the reset button",
    "rest is history",
  ];

  for (const pattern of negativeOrPastPatterns) {
    if (normalized.includes(pattern)) {
      return applyRuleSafetyDecision(text, {
        signalType: "irrelevant",
        confidence: 0.1,
        reason: `Matched negative, past, or retrospective pattern: "${pattern}"`,
        isReply,
        isQuote,
      });
    }
  }

  if (
    isBankedDistributionNotice(text) &&
    isBroadBankedDistributionNotice(text) &&
    !getResetIntentConstraint(text) &&
    !isBankedDistributionCompletionSignal(text)
  ) {
    return applyRuleSafetyDecision(text, {
      signalType: "official_notice",
      confidence: 0.96,
      reason: "Matched explicit broad BANKED account distribution announcement.",
      ...(!isReply && !isQuote && !UNSAFE_NOTICE_CONTEXT.test(text) &&
        (hasScheduledBroadGrant(text) || /\bbanked reset has been activated and should land in everyone['’]?s accounts\b/i.test(text))
        ? { directNoticeEvidence: text } : {}),
      isReply,
      isQuote,
    });
  }

  const constraint = getResetIntentConstraint(text);
  if (constraint === "exclude" || (constraint === "question" && !/\breset button\b/i.test(text) && !getPragmaticWeakTeaserEvidence(text))) {
    return { signalType: "irrelevant", confidence: 0.2, reason: "No committed usage reset.", isReply, isQuote };
  }
  if (constraint === "tentative" && !isReply && !isQuote) {
    return applyRuleSafetyDecision(text, {
      signalType: "teaser", confidence: 0.85,
      reason: "Tentative reset intent, without a commitment.", isReply, isQuote,
    });
  }

  // 2. 即時実施・完了報告 (reset_executed)
  // An explicit future usage-limit announcement wins over broad execution
  // wording, unless the same post also supplies current completion evidence.
  if (
    EXPLICIT_FUTURE_USAGE_RESET_PATTERN.test(normalizedClassificationText(text)) &&
    !hasCurrentResetExecution(text)
  ) {
    return applyRuleSafetyDecision(text, {
      signalType: "official_notice",
      confidence: 0.96,
      reason: "Matched explicit future usage-limit reset announcement.",
      isReply,
      isQuote,
    });
  }

  if (hasExplicitResetEodDeadlineNotice(text)) {
    return applyRuleSafetyDecision(text, {
      signalType: "official_notice",
      confidence: 0.96,
      reason: "Matched an explicit reset implementation deadline by end of day.",
      isReply,
      isQuote,
    });
  }

  if (FIRST_PERSON_USAGE_RESET_COMPLETION_PATTERN.test(normalizedClassificationText(text))) {
    return applyRuleSafetyDecision(text, {
      signalType: "reset_executed",
      confidence: 0.98,
      reason: "Matched first-person present-perfect usage reset completion.",
      isReply,
      isQuote,
    });
  }

  const executedPatterns = [
    "i've reset usage limits",
    "i have reset usage limits",
    "i've reset the usage limits",
    "i reset usage limits for all paid users",
    "reset usage limits",
    "just reset",
    "reset is complete",
    "reset completed",
    "limits have been reset",
    "reset done",
    "already reset",
    "reset everyone's limits",
    "rate limits are reset",
    "fresh limits for everyone",
    "reset for all users",
  ];

  for (const pattern of executedPatterns) {
    if (normalized.includes(pattern)) {
      return applyRuleSafetyDecision(text, {
        signalType: "reset_executed",
        confidence: 0.98,
        reason: `Matched immediate reset execution pattern: "${pattern}"`,
        isReply,
        isQuote,
      });
    }
  }

  const directNoticeEvidence = !isReply && !isQuote && getDirectResetNoticeEvidence(text);
  if (directNoticeEvidence && !hasCurrentResetExecution(text) && !/\ball done\b/i.test(text)) {
    return applyRuleSafetyDecision(text, {
      signalType: "official_notice",
      confidence: 0.96,
      reason: "Matched an explicit standalone reset announcement.",
      directNoticeEvidence,
      isReply,
      isQuote,
    });
  }

  // 3. 今後の実施予告 (official_notice)
  // A bare "reset in" also occurs in product names and idioms. Require
  // an actual duration, a schedule, or an explicit commitment.
  const commitment = /\b(?:i|we)\s+(?:will|(?:am|are) going to)\s+reset\b|\b(?:usage|codex|rate)\s+limits?\s+will reset\b|\b(?:reset scheduled|full reset coming|preparing a reset)\b/i;
  if (commitment.test(text) && !constraint && !UNSAFE_NOTICE_CONTEXT.test(text) &&
      !isQuotedAt(text, text.search(commitment))) {
    return applyRuleSafetyDecision(text, {
      signalType: "official_notice", confidence: 0.96,
      reason: "Matched a reset commitment.", isReply, isQuote,
    });
  }

  // A recent first-person acquisition of the reset mechanism is a narrow
  // teaser case; it does not assert that the reset has already been used.
  if (hasRecentResetButtonAcquisition(text)) {
    return applyRuleSafetyDecision(text, {
      signalType: "teaser",
      confidence: 0.85,
      reason: "Matched recent first-person reset button acquisition",
      isReply,
      isQuote,
    });
  }

  // 4. 将来の可能性の示唆 (teaser) - 明示的なreset機構と未来志向表現の同居を必須化
  // Generic productivity, capacity, and progress language belongs to Gemini's
  // semantic pass rather than the deterministic fallback.
  const teaserBaseKeywords = [
    "reset button",
    "working on reset",
    "thinking about a reset",
    "sol model caps",
  ];

  const futureIndicators = [
    "incoming",
    "soon",
    "should we",
    "time to press",
    "might press",
    "tempted to press",
    "tonight",
    "tomorrow",
    "working on",
    "next",
    "later",
    "there will be",
  ];

  const matchedBase = teaserBaseKeywords.find((kw) => normalized.includes(kw));

  if (matchedBase) {
    // Check if future-oriented indicator co-occurs
    const hasFutureIndicator = futureIndicators.some((ind) => normalized.includes(ind));

    if (hasFutureIndicator) {
      return applyRuleSafetyDecision(text, {
        signalType: "teaser",
        confidence: 0.85,
        reason: `Matched teaser keyword "${matchedBase}" with future indicator`,
        isReply,
        isQuote,
      });
    }
  }

  const pragmaticTeaserEvidence = getPragmaticWeakTeaserEvidence(text);
  if (pragmaticTeaserEvidence) {
    return {
      signalType: "teaser",
      confidence: 0.75,
      reason: "Conservative weak hint: playful author-owned or cryptic reset allusion.",
      isReply,
      isQuote,
      teaserStrength: "weak",
      pragmaticTeaserEvidence,
    };
  }

  // 5. デフォルト (irrelevant)
  return applyRuleSafetyDecision(text, {
    signalType: "irrelevant",
    confidence: 0.2,
    reason: "No reset notice or execution patterns matched.",
    isReply,
    isQuote,
  });
}
