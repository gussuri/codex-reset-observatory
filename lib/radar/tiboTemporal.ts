/**
 * Deterministic interpretation of temporal semantics extracted from a Tibo
 * post. Gemini may identify the words and their meaning, but it never supplies
 * a trusted timestamp. All timestamps below are derived from the tweet instant
 * and an IANA timezone in this module.
 */

export const TIBO_TEMPORAL_RESOLUTION_VERSION = "tibo-temporal-v10";
export const TIBO_TEMPORAL_DEADLINE_ESTIMATE_VERSION = "tibo-temporal-v9-deadline-start-estimate";
export const TIBO_SOURCE_TIME_ZONE = "America/Los_Angeles";
export const TIBO_NOTICE_GRACE_MS = 8 * 60 * 60 * 1000;
export const TIBO_NOTICE_EARLY_CONSUMPTION_GRACE_MS = 3 * 60 * 60 * 1000;
export const TIBO_RESET_DEADLINE_LEAD_WINDOW_MS = 3 * 60 * 60 * 1000;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const TIBO_DAYPARTS = {
  day: [0, 24],
  morning: [6, 12],
  afternoon: [12, 17],
  evening: [17, 21],
  tonight: [18, 24],
} as const;

const TEMPORAL_KINDS = [
  "none",
  "absolute",
  "weekday",
  "relative_day",
  "relative_duration",
  "daypart",
  "range",
  "vague",
] as const;
const TEMPORAL_PRECISIONS = ["exact_time", "day", "daypart", "range", "unknown", "window"] as const;
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
const DAYPART_NAMES = ["day", "morning", "afternoon", "evening", "tonight"] as const;
const RANGE_KINDS = ["this_week", "this_weekend", "next_week"] as const;

export type TemporalKind = (typeof TEMPORAL_KINDS)[number];
export type TemporalPrecision = (typeof TEMPORAL_PRECISIONS)[number];
export type TemporalWeekday = (typeof WEEKDAYS)[number];
export type TemporalDaypart = (typeof DAYPART_NAMES)[number];
export type TemporalRangeKind = (typeof RANGE_KINDS)[number];
export type TemporalResolutionStatus = "resolved" | "unresolved" | "rejected";
export type TemporalResolutionSource = "gemini" | "deterministic" | "merged";

export type TemporalDateParts = {
  year: number | null;
  month: number;
  day: number;
};

export type TemporalTimeParts = {
  hour: number;
  minute: number;
};

export type TiboTemporalSemantics = {
  temporalExpression: string | null;
  temporalKind: TemporalKind;
  temporalPrecision: TemporalPrecision;
  weekday: TemporalWeekday | null;
  relativeDayOffset: number | null;
  relativeAmount: number | null;
  relativeUnit: "minutes" | "hours" | "days" | null;
  explicitDateParts: TemporalDateParts | null;
  explicitTimeParts: TemporalTimeParts | null;
  daypart: TemporalDaypart | null;
  rangeKind: TemporalRangeKind | null;
  explicitTimezone: string | null;
  temporalConfidence: number;
  resolutionSource?: TemporalResolutionSource;
  isDeadline?: boolean;
};

export type TiboTemporalResolution = {
  status: TemporalResolutionStatus;
  version: string;
  temporalExpression: string | null;
  temporalKind: TemporalKind;
  temporalPrecision: TemporalPrecision;
  timezone: string | null;
  confidence: number | null;
  expectedStartAt: string | null;
  expectedEndAt: string | null;
  resolutionSource: TemporalResolutionSource;
  isDeadline?: boolean;
};

export type TiboTemporalResolveOptions = {
  /** Apply the Observatory's estimated lower bound to an official reset deadline. */
  applyThreeHourDeadlineEstimate?: boolean;
};

export type ResetExecutionWindow = {
  executionWindowStartAt?: string | null;
  executionWindowEndAt?: string | null;
};

export type TemporalExecutionWindowRelation = "before" | "overlap" | "after" | "unknown";

/**
 * Compares a resolved signal forecast window with the observed reset window.
 * Unknown or incomplete temporal data deliberately stays on the legacy path.
 */
export function getTemporalExecutionWindowRelation(
  resolution: Pick<
    TiboTemporalResolution,
    "status" | "expectedStartAt" | "expectedEndAt"
  > & {
    isDeadline?: boolean;
    temporalExpression?: string | null;
    sourceStartAt?: string | null;
  } | null | undefined,
  executionWindow: ResetExecutionWindow | null | undefined,
  options?: {
    graceMs?: number;
    earlyGraceMs?: number;
  },
): TemporalExecutionWindowRelation {
  if (!resolution || resolution.status !== "resolved" || !executionWindow) {
    return "unknown";
  }

  const displayExpectedStart = resolution.expectedStartAt
    ? Date.parse(resolution.expectedStartAt)
    : Number.NaN;
  const sourceStart = resolution.sourceStartAt ? Date.parse(resolution.sourceStartAt) : Number.NaN;
  const expectedStart = hasDeadlineSemantics(resolution) && Number.isFinite(sourceStart)
    ? sourceStart
    : displayExpectedStart;
  const expectedEnd = resolution.expectedEndAt
    ? Date.parse(resolution.expectedEndAt)
    : expectedStart;
  const executionEnd = executionWindow.executionWindowEndAt
    ? Date.parse(executionWindow.executionWindowEndAt)
    : Number.NaN;
  const executionStart = executionWindow.executionWindowStartAt
    ? Date.parse(executionWindow.executionWindowStartAt)
    : executionEnd;

  if (
    !Number.isFinite(displayExpectedStart) ||
    !Number.isFinite(expectedStart) ||
    !Number.isFinite(expectedEnd) ||
    expectedEnd < expectedStart ||
    !Number.isFinite(executionStart) ||
    !Number.isFinite(executionEnd) ||
    executionEnd < executionStart
  ) {
    return "unknown";
  }

  const earlyGraceMs = options?.earlyGraceMs ?? 0;
  const graceMs = options?.graceMs ?? 0;

  if (executionEnd < expectedStart - earlyGraceMs) return "before";
  if (executionStart > expectedEnd + graceMs) return "after";
  return "overlap";
}

export type EffectiveTemporalPrecisionInput = {
  status?: TemporalResolutionStatus | null;
  temporalPrecision?: TemporalPrecision | null;
  expectedStartAt?: string | null;
  expectedEndAt?: string | null;
};

export function getEffectiveTemporalPrecision(
  resolution: EffectiveTemporalPrecisionInput | null | undefined,
): TemporalPrecision | null {
  if (!resolution) return null;
  const start = resolution.expectedStartAt ? Date.parse(resolution.expectedStartAt) : Number.NaN;
  const end = resolution.expectedEndAt ? Date.parse(resolution.expectedEndAt) : Number.NaN;
  if (resolution.status === "resolved" && Number.isFinite(start) && Number.isFinite(end) && start !== end) {
    return "range";
  }
  return resolution.temporalPrecision ?? null;
}

type LocalDateTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

type ResolvedTimeZone = {
  name: string;
  offsetMinutes?: number;
};

function isEnumValue<T extends readonly string[]>(value: unknown, values: T): value is T[number] {
  return typeof value === "string" && values.includes(value as T[number]);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function isValidDateParts(value: unknown): value is TemporalDateParts {
  if (!value || typeof value !== "object") return false;
  const parts = value as Partial<TemporalDateParts>;
  return (
    (parts.year === null || parts.year === undefined || isInteger(parts.year)) &&
    isInteger(parts.month) && parts.month >= 1 && parts.month <= 12 &&
    isInteger(parts.day) && parts.day >= 1 && parts.day <= 31
  );
}

function isValidTimeParts(value: unknown): value is TemporalTimeParts {
  if (!value || typeof value !== "object") return false;
  const parts = value as Partial<TemporalTimeParts>;
  return (
    isInteger(parts.hour) && parts.hour >= 0 && parts.hour <= 23 &&
    isInteger(parts.minute) && parts.minute >= 0 && parts.minute <= 59
  );
}

const DETERMINISTIC_TEMPORAL_CONFIDENCE = 0.95;
const SOURCE_CLOCK_PATTERN =
  /\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b|\b([01]?\d|2[0-3]):([0-5]\d)\b|\b(noon|midnight)\b/gi;
const INVALID_MERIDIEM_CLOCK_PATTERN =
  /\b(?:0|(?:1[3-9]|2[0-3])|\d{3,})\s*(?::\d{2})?\s*am\b|\b(?:0|\d{3,})\s*(?::\d{2})?\s*pm\b/i;
const SOURCE_TIMEZONE_PATTERN =
  /\b(?:UTC|GMT)(?:[+-][A-Za-z0-9:]*)?(?![A-Za-z0-9:+-])|\b(?:PST|PDT|EST|EDT|PT|ET|JST)\b|\b[A-Za-z]+\/[A-Za-z_]+\b/gi;
const SOURCE_DAY_PATTERN =
  /\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;
const DAY_COUNT_HEADING_PATTERN = /\bday\s*(\d{1,3})\s*[/|:—–-]/i;
const SOURCE_SEGMENT_BREAK_PATTERN = /[.!?;,\n—–]+/g;
const RESET_CUE_PATTERN =
  /\b(?:reset|resets|resetting|quota|usage limits?|rate limits?|land(?:s|ed|ing)?|refresh(?:ed|es|ing)?|performative)\b/i;
const ANAPHORIC_RESET_EXECUTION_CLAUSE_PATTERN =
  /^\s*it\s+(?:lands?|will\s+land)\s+at\b/i;
const RESET_DAY_LABEL_SEGMENT_PATTERN =
  /^\s*(?:today|tomorrow)\s+is\s+(?:(?:a|the)\s+)?reset\s+day(?:\s+for\s+(?:(?:all\s+paid\s+)?(?:Codex|ChatGPT\s+Work)(?:\s*(?:,|and)\s*(?:Codex|ChatGPT\s+Work))*(?:\s+users?)?|all\s+(?:paid\s+)?users))?\s*$/i;
const CONDITIONAL_OR_UNCERTAIN_SCHEDULE_PATTERN =
  /\b(?:if|unless|or|maybe|might|may|could|possibly|perhaps|not|never|no|isn['’]?t|wasn['’]?t|aren['’]?t|cannot|can['’]?t|won['’]?t|wouldn['’]?t|doesn['’]?t|didn['’]?t)\b/i;
const TRAILING_AMBIGUOUS_SCHEDULE_PATTERN =
  /^\s*(?:[.!?;,:—–]+\s*)?(?:or|maybe|perhaps|possibly|if|unless)\b/i;
const NON_EXECUTION_CLOCK_CONTEXT_PATTERN =
  /\b(?:create|open|make)\s+(?:(?:a|an|the|your)\s+)?(?:new\s+)?account\b|\b(?:sign\s*up|signup|register(?:ed|ing)?|registration|apply|application|upgrade|subscribe|enroll(?:ed|ing)?|enrollment)\b/i;
const RESET_BUTTON_REUSE_ACTION_PATTERN =
  /\b(?:find|press|hit|use|reuse)\s+(?:it|the\s+reset\s+button)\b|\b(?:dust\s+it\s+up|bring\s+it\s+back|take\s+it\s+out)\b/i;
const RESET_BUTTON_REUSE_NEGATION_PATTERN =
  /\b(?:can(?:not|'t)|won't|will\s+not|not\s+going\s+to)\b[^.!?]{0,100}\b(?:find|press|hit|use|reuse|dust|bring|take)\b/i;
const NON_USAGE_RESET_BUTTON_CONTEXT_PATTERN =
  /\b(?:keyboard|laptop|phone|router|server|device|controller|console|game|car|factory\s+reset)\b/i;
const VAGUE_DAY_PATTERN = /\b(?:sometime|some time|soon|later|in a while)\b/i;
const RESCHEDULE_VERB_PATTERN =
  /\b(?:moved|postponed|delayed|rescheduled|pushed\s+back|put\s+off)\b/i;
const RESCHEDULE_TARGET_DAY_PATTERN =
  /\b(?:tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;
const RESCHEDULE_RESET_CONTEXT_PATTERN =
  /\b(?:reset|usage\s+limits?|rate\s+limits?|quotas?|allowances?|celebration|(?:reset\s+)?button)\b/i;

type DeterministicTemporalExtraction = {
  semantics: TiboTemporalSemantics | null;
  candidates: SourceTemporalCandidate[];
  rejected: boolean;
};

type SourceClock = {
  hour: number;
  minute: number;
  namedToken: "noon" | "midnight" | null;
  index: number;
  end: number;
};

type SourceDay = {
  value: string;
  index: number;
  end: number;
};

type SourceTimezone = {
  value: string;
  index: number;
  end: number;
};

type SourceTemporalCandidate = {
  semantics: TiboTemporalSemantics;
  clock: SourceClock | null;
  day: SourceDay | null;
  timezone: SourceTimezone | null;
};

type SourceSegment = {
  text: string;
  start: number;
  end: number;
};

type ConditionalClauseRelation = "antecedent" | "consequent" | "outside" | "ambiguous";

const CONDITIONAL_MARKER_PATTERN = /\b(?:if|unless)\b/gi;
const CONDITIONAL_CLAUSE_BOUNDARY_PATTERN = /[,;]|\bthen\b/i;
const CONDITIONAL_SENTENCE_BOUNDARY_PATTERN = /[.!?\n—–]/;
const CONDITIONAL_RESET_EXECUTION_CLAUSE_PATTERN =
  /\b(?:(?:the|a|your|this|another)\s+)?reset\s+(?:will\s+|is\s+|gets?\s+|should\s+|may\s+|might\s+|can\s+|could\s+)?(?:land(?:s|ed|ing)?|arriv(?:e|es|ed|ing)|come|comes|coming|hit|happen(?:s|ed|ing)?|take\s+effect)\b/i;
const CONDITIONAL_RESET_BUTTON_ACTION_PATTERN =
  /\b(?:I|we)(?:['’]ll)?\s+(?:(?:(?:might|may|could|should|will|would|can|have\s+to|need\s+to)\s+){0,3})(?:press|hit|use|find|reuse)\s+(?:(?:the|that|this|a)\s+)?(?:reset\s+)?button\b/i;

function getSourceSegments(sourceText: string): SourceSegment[] {
  const segments: SourceSegment[] = [];
  let start = 0;
  for (const boundary of Array.from(sourceText.matchAll(SOURCE_SEGMENT_BREAK_PATTERN))) {
    const boundaryIndex = boundary.index ?? start;
    // In "Tomorrow, we reset again" the comma joins the date to its reset cue.
    if (boundary[0] === "," && /^\s*tomorrow$/i.test(sourceText.slice(start, boundaryIndex)) &&
      /^\s*we reset again\b/i.test(sourceText.slice(boundaryIndex + 1))) continue;
    const segment = sourceText.slice(start, boundaryIndex).trim();
    if (segment) {
      const segmentStart = start + sourceText.slice(start, boundaryIndex).indexOf(segment);
      segments.push({ text: segment, start: segmentStart, end: segmentStart + segment.length });
    }
    start = boundaryIndex + boundary[0].length;
  }
  const tail = sourceText.slice(start).trim();
  if (tail) {
    const tailStart = start + sourceText.slice(start).indexOf(tail);
    segments.push({ text: tail, start: tailStart, end: tailStart + tail.length });
  }
  return segments;
}

function getNoPunctuationConditionalConsequentBoundary(
  sourceText: string,
  markerEnd: number,
  sentenceEnd: number,
): number | null {
  const conditionalClause = sourceText.slice(markerEnd, sentenceEnd);
  const matches = [
    CONDITIONAL_RESET_EXECUTION_CLAUSE_PATTERN.exec(conditionalClause),
    CONDITIONAL_RESET_BUTTON_ACTION_PATTERN.exec(conditionalClause),
  ]
    .filter((match): match is RegExpExecArray => match !== null && match.index !== undefined)
    .map((match) => markerEnd + match.index)
    .sort((left, right) => left - right);

  return matches.find((matchIndex) => {
    const antecedentWords = sourceText
      .slice(markerEnd, matchIndex)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return antecedentWords.length >= 2;
  }) ?? null;
}

function getConditionalClauseRelation(sourceText: string, anchorIndex: number): ConditionalClauseRelation {
  const relations: ConditionalClauseRelation[] = [];

  for (const marker of Array.from(sourceText.matchAll(CONDITIONAL_MARKER_PATTERN))) {
    const markerIndex = marker.index ?? -1;
    if (markerIndex < 0) continue;

    const markerPrefix = sourceText.slice(Math.max(0, markerIndex - 48), markerIndex);
    if (/\b(?:see|know|wonder|ask|check|find\s+out|determine|learn)\s*$/i.test(markerPrefix)) {
      continue;
    }

    const markerEnd = markerIndex + marker[0].length;
    if (anchorIndex < markerEnd) continue;

    const afterMarker = sourceText.slice(markerEnd);
    const sentenceBoundary = CONDITIONAL_SENTENCE_BOUNDARY_PATTERN.exec(afterMarker);
    const sentenceEnd = markerEnd + (sentenceBoundary?.index ?? afterMarker.length);
    if (anchorIndex >= sentenceEnd) continue;

    const conditionalClause = sourceText.slice(markerEnd, sentenceEnd);
    const clauseBoundary = CONDITIONAL_CLAUSE_BOUNDARY_PATTERN.exec(conditionalClause);
    const inferredBoundary = clauseBoundary?.index === undefined
      ? getNoPunctuationConditionalConsequentBoundary(sourceText, markerEnd, sentenceEnd)
      : null;
    const boundaryIndex = clauseBoundary?.index !== undefined
      ? markerEnd + clauseBoundary.index
      : inferredBoundary ?? sentenceEnd;
    relations.push(anchorIndex < boundaryIndex ? "antecedent" : "consequent");
  }

  if (relations.length === 0) return "outside";
  const hasAntecedent = relations.includes("antecedent");
  const hasConsequent = relations.includes("consequent");
  if (hasAntecedent && hasConsequent) return "ambiguous";
  return hasAntecedent ? "antecedent" : "consequent";
}

function getTextMatchIndices(sourceText: string, value: string): number[] {
  const normalizedSource = sourceText.toLocaleLowerCase();
  const normalizedValue = value.toLocaleLowerCase();
  if (!normalizedValue) return [];

  const indices: number[] = [];
  let searchFrom = 0;
  while (searchFrom < normalizedSource.length) {
    const index = normalizedSource.indexOf(normalizedValue, searchFrom);
    if (index < 0) break;
    indices.push(index);
    searchFrom = index + Math.max(normalizedValue.length, 1);
  }
  return indices;
}

function getTemporalExpressionAnchorIndices(
  sourceText: string,
  semantics: TiboTemporalSemantics,
): number[] {
  const expression = semantics.temporalExpression?.trim();
  if (expression) {
    const expressionMatches = getTextMatchIndices(sourceText, expression);
    if (expressionMatches.length > 0) return expressionMatches;
  }

  const fallbackTokens = [
    semantics.relativeDayOffset === 0 ? "today" : null,
    semantics.relativeDayOffset === 1 ? "tomorrow" : null,
    semantics.weekday,
    semantics.daypart,
  ].filter((token): token is string => Boolean(token));
  return Array.from(new Set(fallbackTokens.flatMap((token) => getTextMatchIndices(sourceText, token))));
}

function isConditionalAntecedentAnchor(sourceText: string, anchorIndex: number) {
  return getConditionalClauseRelation(sourceText, anchorIndex) === "antecedent";
}

function filterConditionalTemporalCandidates(
  sourceText: string,
  candidates: SourceTemporalCandidate[],
): SourceTemporalCandidate[] {
  return candidates.filter((candidate) => {
    const anchorIndices = [candidate.clock?.index, candidate.day?.index]
      .filter((index): index is number => index !== undefined);
    return !anchorIndices.some((index) => {
      const relation = getConditionalClauseRelation(sourceText, index);
      return relation === "antecedent" || relation === "ambiguous";
    });
  });
}

function isConditionalAntecedentTemporal(sourceText: string, semantics: TiboTemporalSemantics) {
  const anchorIndices = getTemporalExpressionAnchorIndices(sourceText, semantics);
  if (anchorIndices.length === 0) return false;
  return anchorIndices.every((index) => isConditionalAntecedentAnchor(sourceText, index));
}

function isAmbiguousConditionalTemporal(sourceText: string, semantics: TiboTemporalSemantics) {
  const anchorIndices = getTemporalExpressionAnchorIndices(sourceText, semantics);
  if (anchorIndices.length === 0) return false;
  const relations = anchorIndices.map((index) => getConditionalClauseRelation(sourceText, index));
  return relations.includes("ambiguous") || (
    relations.includes("antecedent") &&
    relations.some((relation) => relation !== "antecedent")
  );
}

function normalizeSourceClock(match: RegExpMatchArray, offset: number): { clock: SourceClock | null; rejected: boolean } {
  const namedToken = match[6]?.toLowerCase() as "noon" | "midnight" | undefined;
  if (namedToken) {
    return {
      clock: {
        hour: namedToken === "noon" ? 12 : 0,
        minute: 0,
        namedToken,
        index: offset + (match.index ?? 0),
        end: offset + (match.index ?? 0) + match[0].length,
      },
      rejected: false,
    };
  }

  const hour = Number(match[1] ?? match[4]);
  const minute = Number(match[2] ?? match[5] ?? 0);
  const meridiem = match[3]?.toLowerCase() ?? null;
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
    return { clock: null, rejected: true };
  }

  let normalizedHour = hour;
  if (meridiem) {
    if (hour >= 13 && hour <= 23) {
      if (meridiem !== "pm") return { clock: null, rejected: true };
    } else if (hour >= 1 && hour <= 12) {
      normalizedHour = hour % 12 + (meridiem === "pm" ? 12 : 0);
    } else {
      return { clock: null, rejected: true };
    }
  } else if (hour < 0 || hour > 23) {
    return { clock: null, rejected: true };
  }

  return {
    clock: {
      hour: normalizedHour,
      minute,
      namedToken: null,
      index: offset + (match.index ?? 0),
      end: offset + (match.index ?? 0) + match[0].length,
    },
    rejected: false,
  };
}

function getSourceClockMatches(segment: SourceSegment): { clocks: SourceClock[]; rejected: boolean } {
  if (INVALID_MERIDIEM_CLOCK_PATTERN.test(segment.text)) {
    return { clocks: [], rejected: true };
  }
  const clocks: SourceClock[] = [];
  for (const match of Array.from(segment.text.matchAll(SOURCE_CLOCK_PATTERN))) {
    const normalized = normalizeSourceClock(match, segment.start);
    if (normalized.rejected || !normalized.clock) return { clocks: [], rejected: true };
    clocks.push(normalized.clock);
  }
  return { clocks, rejected: false };
}

function getSourceDayMatches(segment: SourceSegment): SourceDay[] {
  return Array.from(segment.text.matchAll(SOURCE_DAY_PATTERN)).map((match) => ({
    value: match[1].toLowerCase(),
    index: segment.start + (match.index ?? 0),
    end: segment.start + (match.index ?? 0) + match[0].length,
  }));
}

function getSourceTimezoneMatch(segment: SourceSegment, clock: Pick<SourceClock, "end">): SourceTimezone | null {
  const candidates = Array.from(segment.text.matchAll(SOURCE_TIMEZONE_PATTERN))
    .filter((match) => {
      const index = segment.start + (match.index ?? 0);
      return Math.abs(index - clock.end) <= 80;
    })
    .map((match) => ({
      value: match[0],
      index: segment.start + (match.index ?? 0),
      end: segment.start + (match.index ?? 0) + match[0].length,
    }));

  return candidates.length === 1 ? candidates[0] : null;
}

const SOURCE_EOD_DEADLINE_PATTERN = /\bby\s+(?:eod|end\s+of\s+(?:the\s+)?day)\b/gi;
const UNSAFE_EOD_CONTEXT_PATTERN = /\b(?:if|unless|wish|hope|hopefully|maybe|might|could|would|perhaps|not|never|no|was|were|had|landed|reset\s+landed|yesterday|ago|used\s+to|cache|server|registration|register|sign\s*up|signup|eligibility)\b/i;
const NON_TIMEZONE_ADJACENT_TOKENS = new Set([
  "AND", "ALL", "FOR", "GLOBAL", "PLUS", "PRO", "USER", "USERS", "CODEX", "RESET", "RESETS", "TODAY", "WILL",
]);

function getUnknownAdjacentEodTimezone(
  segment: SourceSegment,
  phraseStart: number,
  phraseEnd: number,
): SourceTimezone | null {
  const beforePhrase = segment.text.slice(0, phraseStart);
  const afterPhrase = segment.text.slice(phraseEnd);
  const before = /\b([A-Z]{3})\s+$/.exec(beforePhrase);
  const after = /^\s+([A-Z]{3})\b(?=$|[.!?;,\s])/.exec(afterPhrase);
  const token = before?.[1] ?? after?.[1];
  if (!token || NON_TIMEZONE_ADJACENT_TOKENS.has(token)) return null;
  if (new RegExp(SOURCE_TIMEZONE_PATTERN.source, SOURCE_TIMEZONE_PATTERN.flags.replace("g", "")).test(token)) return null;

  const index = before
    ? segment.start + phraseStart - token.length - (beforePhrase.endsWith(" ") ? 1 : 0)
    : segment.start + phraseEnd + afterPhrase.indexOf(token);
  return { value: token, index, end: index + token.length };
}

function isInsideSourceQuote(sourceText: string, index: number) {
  const before = sourceText.slice(0, index);
  const straightOpen = (before.match(/"/g)?.length ?? 0) % 2 === 1;
  let curlyOpen = false;
  for (const char of before) {
    if (char === "“") curlyOpen = true;
    if (char === "”") curlyOpen = false;
  }
  return straightOpen || curlyOpen;
}

function isUnsafeEodBeforeContext(before: string, resetCueIndex: number): boolean {
  if (/\b(?:if|unless|wish|hope|hopefully|maybe|might|could|would|perhaps)\b/i.test(before)) {
    return true;
  }
  if (/\b(?:cache|server|registration|register|sign\s*up|signup|eligibility)\b/i.test(before)) {
    return true;
  }
  if (
    /\bno\s+(?:(?:global|usage|codex|rate|all|paid|another)\s+)*resets?\b/i.test(before) ||
    /\b(?:not|never)\s+(?:going\s+to\s+)?(?:do\s+a\s+)?resets?\b/i.test(before)
  ) {
    return true;
  }
  if (
    /\b(?:reset|quota|limits?)\s+(?:was|were|had\s+been|landed)\b/i.test(before) ||
    /\b(?:was|were|had)\s+(?:already\s+)?(?:reset|landed|distributed|executed)\b/i.test(before) ||
    /\b(?:yesterday|ago|used\s+to|reset\s+landed)\b/i.test(before)
  ) {
    return true;
  }

  const clauseDelimiters = /[,;—–]|\b(?:and|but|so|yet|because|although|though)\b/gi;
  let clauseStart = 0;
  for (const delim of Array.from(before.matchAll(clauseDelimiters))) {
    const delimIndex = delim.index ?? 0;
    if (delimIndex + delim[0].length <= resetCueIndex) {
      clauseStart = delimIndex + delim[0].length;
    }
  }
  const resetClause = before.slice(clauseStart);

  const sanitizedClause = resetClause.replace(
    /\bno\s+(?:problems?|worries|doubt|delay|issues?|blockers?)\b/gi,
    "",
  );
  if (/\b(?:not|never|no)\b/i.test(sanitizedClause)) {
    return true;
  }

  const sanitizedPast = sanitizedClause
    .replace(/\b(?:was|were)\s+(?:fixed|resolved|addressed|cleared|mitigated)\b/gi, "")
    .replace(
      /\b(?:was|were|had)\s+(?:an?\s+|the\s+|some\s+)?(?:issue|bug|outage|downtime|glitch|problem|incident|delay|disruption)\b/gi,
      "",
    );
  if (/\b(?:was|were|had|landed)\b/i.test(sanitizedPast)) {
    return true;
  }

  return false;
}

function buildSourceEodCandidate(sourceText: string, segment: SourceSegment): SourceTemporalCandidate[] {
  if (!RESET_CUE_PATTERN.test(segment.text) || NON_USAGE_RESET_BUTTON_CONTEXT_PATTERN.test(segment.text)) return [];
  const result: SourceTemporalCandidate[] = [];
  for (const match of Array.from(segment.text.matchAll(SOURCE_EOD_DEADLINE_PATTERN))) {
    const localIndex = match.index ?? 0;
    const index = segment.start + localIndex;
    const before = segment.text.slice(0, localIndex);
    const tail = segment.text.slice(localIndex + match[0].length);
    const clauseBoundary = /\b(?:and\s+)?if\b|[,;]|\bbut\b/i.exec(tail);
    const after = tail.slice(0, clauseBoundary?.index ?? tail.length);
    const resetCue = RESET_CUE_PATTERN.exec(before);
    if (!resetCue || isUnsafeEodBeforeContext(before, resetCue.index) || UNSAFE_EOD_CONTEXT_PATTERN.test(after)) continue;
    if (/\bbanked\b/i.test(before) && /\b(?:distributed|completed|sent|arrived)\b/i.test(before)) continue;
    if (/\b(?:if|unless)\b/i.test(sourceText.slice(Math.max(0, index - 160), index))) continue;
    if (/\b(?:account|registration|register|signup|sign\s*up|eligibility)\b/i.test(before)) continue;
    if (isInsideSourceQuote(sourceText, index)) continue;
    const phraseStart = localIndex;
    const phraseEnd = localIndex + match[0].length;
    const timezoneMatches = Array.from(segment.text.matchAll(SOURCE_TIMEZONE_PATTERN))
      .filter((zone) => {
        const zoneIndex = zone.index ?? 0;
        return Math.abs(zoneIndex - phraseStart) <= 24 || Math.abs(zoneIndex - phraseEnd) <= 24;
      })
      .map((zone) => ({ value: zone[0], index: segment.start + (zone.index ?? 0), end: segment.start + (zone.index ?? 0) + zone[0].length }));
    const unknownZone = getUnknownAdjacentEodTimezone(segment, phraseStart, phraseEnd);
    if (unknownZone) timezoneMatches.push(unknownZone);
    if (timezoneMatches.length > 1) continue;
    const timezone = timezoneMatches[0] ?? null;
    const day: SourceDay = { value: "today", index, end: index + match[0].length };
    const temporalExpression = sourceText.slice(Math.min(index, timezone?.index ?? index), Math.max(day.end, timezone?.end ?? day.end)).trim();
    result.push({
      clock: null, day, timezone,
      semantics: {
        temporalExpression, temporalKind: "daypart", temporalPrecision: "daypart",
        weekday: null, relativeDayOffset: 0, relativeAmount: null, relativeUnit: null,
        explicitDateParts: null, explicitTimeParts: null, daypart: "day", rangeKind: null,
        explicitTimezone: timezone?.value ?? null, temporalConfidence: DETERMINISTIC_TEMPORAL_CONFIDENCE,
        resolutionSource: "deterministic", isDeadline: true,
      },
    });
  }
  return result;
}

const SOURCE_RELATIVE_DURATION_PATTERN =
  /\b(within\s+(?:the\s+next\s+)?|in\s+(?:the\s+next\s+)?|in\s+)(\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty[- ]four|forty[- ]eight)\s*(hours?|hrs?|hr|h|minutes?|mins?|min|m)\b/gi;

function parseRelativeAmountToken(token: string): number | null {
  const num = parseFloat(token);
  if (!Number.isNaN(num)) return num;
  const wordMap: Record<string, number> = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12,
    "twenty-four": 24, "twenty four": 24, "forty-eight": 48, "forty eight": 48,
  };
  return wordMap[token.toLowerCase()] ?? null;
}

function parseRelativeUnitToken(token: string): "hours" | "minutes" | null {
  if (/^(?:hours?|hrs?|hr|h)$/i.test(token)) return "hours";
  if (/^(?:minutes?|mins?|min|m)$/i.test(token)) return "minutes";
  return null;
}

function buildSourceRelativeDurationCandidate(
  sourceText: string,
  segment: SourceSegment,
): SourceTemporalCandidate[] {
  if (!RESET_CUE_PATTERN.test(segment.text) || NON_USAGE_RESET_BUTTON_CONTEXT_PATTERN.test(segment.text)) return [];
  const result: SourceTemporalCandidate[] = [];
  SOURCE_RELATIVE_DURATION_PATTERN.lastIndex = 0;
  for (const match of Array.from(segment.text.matchAll(SOURCE_RELATIVE_DURATION_PATTERN))) {
    const localIndex = match.index ?? 0;
    const index = segment.start + localIndex;
    if (isInsideSourceQuote(sourceText, index)) continue;
    const prefix = match[1];
    const amountToken = match[2];
    const unitToken = match[3];
    const amount = parseRelativeAmountToken(amountToken);
    const unit = parseRelativeUnitToken(unitToken);
    if (amount === null || unit === null) continue;
    const beforeMatch = segment.text.slice(0, localIndex);
    if (/\b(?:not|never|won't|can't)\b/i.test(beforeMatch)) continue;
    if (/\bno\s+(?:(?:global|usage|codex|rate|all|paid|another)\s+)*resets?\b/i.test(beforeMatch)) continue;

    const isWithin = /\bwithin\b/i.test(prefix);
    const temporalExpression = match[0].trim();
    result.push({
      clock: null,
      day: null,
      timezone: null,
      semantics: {
        temporalExpression,
        temporalKind: "relative_duration",
        temporalPrecision: isWithin ? "window" : "exact_time",
        weekday: null,
        relativeDayOffset: null,
        relativeAmount: amount,
        relativeUnit: unit,
        explicitDateParts: null,
        explicitTimeParts: null,
        daypart: null,
        rangeKind: null,
        explicitTimezone: null,
        temporalConfidence: DETERMINISTIC_TEMPORAL_CONFIDENCE,
        resolutionSource: "deterministic",
        isDeadline: isWithin,
      },
    });
  }
  return result;
}

function getSourceTemporalExpression(
  sourceText: string,
  clock: SourceClock,
  day: SourceDay | null,
  timezone: SourceTimezone | null,
  segment: SourceSegment,
) {
  let start = Math.min(clock.index, day?.index ?? clock.index, timezone?.index ?? clock.index);
  const prefix = sourceText.slice(segment.start, start).match(/\b(?:around|at|on|by|before)\s*$/i);
  if (prefix?.index !== undefined) start = segment.start + prefix.index;

  const end = Math.max(clock.end, day?.end ?? clock.end, timezone?.end ?? clock.end);
  return sourceText.slice(start, end).trim();
}

function getSourceDayOnlyExpression(sourceText: string, day: SourceDay, segment: SourceSegment) {
  const start = Math.max(segment.start, day.index - 24);
  return sourceText.slice(start, day.end).trim();
}

function getLastPatternIndex(value: string, pattern: RegExp) {
  const globalPattern = new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`);
  let lastIndex = -1;
  for (const match of Array.from(value.matchAll(globalPattern))) {
    if (match.index !== undefined) lastIndex = match.index;
  }
  return lastIndex;
}

function isNonExecutionClockCandidate(sourceText: string, segment: SourceSegment, clock: SourceClock) {
  const beforeClock = sourceText.slice(segment.start, clock.index);
  const lastResetCueIndex = getLastPatternIndex(beforeClock, RESET_CUE_PATTERN);
  const lastNonExecutionContextIndex = getLastPatternIndex(
    beforeClock,
    NON_EXECUTION_CLOCK_CONTEXT_PATTERN,
  );
  return lastNonExecutionContextIndex > lastResetCueIndex;
}

function buildSourceClockCandidate(
  sourceText: string,
  segment: SourceSegment,
  clock: SourceClock,
  days: SourceDay[],
): SourceTemporalCandidate | null {
  if (!RESET_CUE_PATTERN.test(segment.text) || days.length > 1) return null;
  const day = days[0] ?? null;
  const timezone = getSourceTimezoneMatch(segment, clock);
  if (isNonExecutionClockCandidate(sourceText, segment, clock)) return null;
  if (day) {
    const betweenClockAndDay = day.index > clock.end
      ? sourceText.slice(clock.end, day.index).trim()
      : "";
    if (
      betweenClockAndDay &&
      !getTimeZone(betweenClockAndDay) &&
      !/^(?:at|on|around|by)$/i.test(betweenClockAndDay)
    ) {
      return null;
    }
  }

  const clockPrefix = sourceText
    .slice(segment.start, clock.index)
    .match(/\b(?:around|at|on|by|before)\s*$/i);
  if (!day && !timezone && !clockPrefix) return null;

  const weekday = day && WEEKDAYS.includes(day.value as TemporalWeekday)
    ? day.value as TemporalWeekday
    : null;
  const relativeDayOffset = day?.value === "today" ? 0 : day?.value === "tomorrow" ? 1 : null;
  const temporalKind: TemporalKind = relativeDayOffset !== null
    ? "relative_day"
    : weekday
      ? "weekday"
      : "absolute";

  const temporalExpression = getSourceTemporalExpression(sourceText, clock, day, timezone, segment);
  const isDeadline = isDeadlineTimeExpression(temporalExpression);

  return {
    clock,
    day,
    timezone,
    semantics: {
      temporalExpression,
      temporalKind,
      temporalPrecision: "exact_time",
      weekday,
      relativeDayOffset,
      relativeAmount: null,
      relativeUnit: null,
      explicitDateParts: null,
      explicitTimeParts: { hour: clock.hour, minute: clock.minute },
      daypart: null,
      rangeKind: null,
      explicitTimezone: timezone?.value ?? null,
      temporalConfidence: DETERMINISTIC_TEMPORAL_CONFIDENCE,
      resolutionSource: "deterministic",
      ...(isDeadline ? { isDeadline: true } : {}),
    },
  };
}

function buildSourceDayCandidate(
  sourceText: string,
  segment: SourceSegment,
  day: SourceDay,
): SourceTemporalCandidate | null {
  if (!RESET_CUE_PATTERN.test(segment.text) || VAGUE_DAY_PATTERN.test(segment.text)) return null;
  const weekday = WEEKDAYS.includes(day.value as TemporalWeekday)
    ? day.value as TemporalWeekday
    : null;
  const relativeDayOffset = day.value === "today" ? 0 : day.value === "tomorrow" ? 1 : null;
  if (relativeDayOffset === null && !weekday) return null;

  return {
    clock: null,
    day,
    timezone: null,
    semantics: {
      temporalExpression: getSourceDayOnlyExpression(sourceText, day, segment),
      temporalKind: relativeDayOffset !== null ? "relative_day" : "weekday",
      temporalPrecision: "day",
      weekday,
      relativeDayOffset,
      relativeAmount: null,
      relativeUnit: null,
      explicitDateParts: null,
      explicitTimeParts: null,
      daypart: null,
      rangeKind: null,
      explicitTimezone: null,
      temporalConfidence: DETERMINISTIC_TEMPORAL_CONFIDENCE,
      resolutionSource: "deterministic",
    },
  };
}

/**
 * A reschedule sentence can contain both the original day and the new day.
 * Prefer the destination day instead of treating both tokens as ambiguous.
 * This stays limited to reset/celebration context so ordinary postponed work
 * does not acquire a reset schedule.
 */
function buildRescheduledDayCandidate(
  sourceText: string,
  segment: SourceSegment,
): SourceTemporalCandidate | null {
  if (!RESCHEDULE_RESET_CONTEXT_PATTERN.test(segment.text)) return null;
  const movement = RESCHEDULE_VERB_PATTERN.exec(segment.text);
  if (!movement || movement.index === undefined) return null;

  const tail = segment.text.slice(movement.index + movement[0].length);
  const targetMatch = Array.from(tail.matchAll(RESCHEDULE_TARGET_DAY_PATTERN))[0];
  if (!targetMatch || targetMatch.index === undefined) return null;

  const targetValue = targetMatch[0].toLowerCase();
  const targetIndex = segment.start + movement.index + movement[0].length + targetMatch.index;
  const targetDay: SourceDay = {
    value: targetValue,
    index: targetIndex,
    end: targetIndex + targetMatch[0].length,
  };
  const weekday = WEEKDAYS.includes(targetValue as TemporalWeekday)
    ? targetValue as TemporalWeekday
    : null;
  const relativeDayOffset = targetValue === "tomorrow" ? 1 : null;
  if (relativeDayOffset === null && !weekday) return null;

  return {
    clock: null,
    day: targetDay,
    timezone: null,
    semantics: {
      temporalExpression: sourceText.slice(segment.start, targetDay.end).trim(),
      temporalKind: relativeDayOffset !== null ? "relative_day" : "weekday",
      temporalPrecision: "day",
      weekday,
      relativeDayOffset,
      relativeAmount: null,
      relativeUnit: null,
      explicitDateParts: null,
      explicitTimeParts: null,
      daypart: null,
      rangeKind: null,
      explicitTimezone: null,
      temporalConfidence: DETERMINISTIC_TEMPORAL_CONFIDENCE,
      resolutionSource: "deterministic",
    },
  };
}

function buildResetButtonReuseDayCandidate(sourceText: string): SourceTemporalCandidate | null {
  const resetButton = /\breset\s+button\b/i.exec(sourceText);
  if (!resetButton || NON_USAGE_RESET_BUTTON_CONTEXT_PATTERN.test(sourceText)) return null;

  const tailStart = (resetButton.index ?? 0) + resetButton[0].length;
  const tail = sourceText.slice(tailStart, tailStart + 320);
  if (!RESET_BUTTON_REUSE_ACTION_PATTERN.test(tail) || RESET_BUTTON_REUSE_NEGATION_PATTERN.test(tail)) return null;

  const dayMatches = Array.from(tail.matchAll(SOURCE_DAY_PATTERN));
  if (dayMatches.length !== 1) return null;
  const dayMatch = dayMatches[0];
  const value = dayMatch[1].toLowerCase();
  const weekday = WEEKDAYS.includes(value as TemporalWeekday) ? value as TemporalWeekday : null;
  const relativeDayOffset = value === "today" ? 0 : value === "tomorrow" ? 1 : null;
  if (relativeDayOffset === null && !weekday) return null;

  const index = tailStart + (dayMatch.index ?? 0);
  const day: SourceDay = { value, index, end: index + dayMatch[0].length };
  return {
    clock: null,
    day,
    timezone: null,
    semantics: {
      temporalExpression: sourceText.slice(day.index, day.end),
      temporalKind: relativeDayOffset !== null ? "relative_day" : "weekday",
      temporalPrecision: "day",
      weekday,
      relativeDayOffset,
      relativeAmount: null,
      relativeUnit: null,
      explicitDateParts: null,
      explicitTimeParts: null,
      daypart: null,
      rangeKind: null,
      explicitTimezone: null,
      temporalConfidence: DETERMINISTIC_TEMPORAL_CONFIDENCE,
      resolutionSource: "deterministic",
    },
  };
}

function parseDeterministicTemporalSemantics(sourceText: string): DeterministicTemporalExtraction {
  const candidates: SourceTemporalCandidate[] = [];
  let rejected = false;
  for (const segment of getSourceSegments(sourceText)) {
    candidates.push(...buildSourceEodCandidate(sourceText, segment));
    const relativeCandidates = buildSourceRelativeDurationCandidate(sourceText, segment);
    if (relativeCandidates.length > 0) {
      candidates.push(...relativeCandidates);
      continue;
    }
    const rescheduled = buildRescheduledDayCandidate(sourceText, segment);
    if (rescheduled) {
      candidates.push(rescheduled);
      continue;
    }

    const clockResult = getSourceClockMatches(segment);
    if (clockResult.rejected) {
      rejected = true;
      continue;
    }
    const days = getSourceDayMatches(segment);
    for (const clock of clockResult.clocks) {
      const isUtcOffsetClock = Array.from(segment.text.matchAll(SOURCE_TIMEZONE_PATTERN)).some((zone) => {
        const zoneStart = segment.start + (zone.index ?? 0);
        const zoneEnd = zoneStart + zone[0].length;
        return /^UTC[+-]\d{2}:\d{2}$/i.test(zone[0]) && clock.index >= zoneStart && clock.end <= zoneEnd;
      });
      if (isUtcOffsetClock) continue;
      const candidate = buildSourceClockCandidate(sourceText, segment, clock, days);
      if (candidate) candidates.push(candidate);
    }
    if (clockResult.clocks.length === 0) {
      for (const day of days) {
        if (day.value === "today" && /\bby\s+(?:eod|end\s+of\s+(?:the\s+)?day)\b/i.test(segment.text)) continue;
        const candidate = buildSourceDayCandidate(sourceText, segment, day);
        if (candidate) candidates.push(candidate);
      }
    }
  }

  if (candidates.length === 0 && !rejected) {
    const resetButtonReuse = buildResetButtonReuseDayCandidate(sourceText);
    if (resetButtonReuse) candidates.push(resetButtonReuse);
  }

  return {
    semantics: candidates.length === 1 ? candidates[0].semantics : null,
    candidates,
    rejected,
  };
}

function hasClockExpression(value: string) {
  return /\b(?:at\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:am|pm)?\b|\b(?:noon|midnight)\b/i.test(value);
}

export function isDeadlineTimeExpression(value: string) {
  return (
    /\bby\s+(?:(?:at\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:am|pm)?|noon|midnight|end\s+of\s+(?:the\s+)?day|eod|cob|close\s+of\s+business)\b/i.test(value) ||
    /\b(?:before|until)\s+(?:(?:at\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:am|pm)?|noon|midnight)\b/i.test(value) ||
    /(?:までに|まで[にへと]|本日中)/.test(value)
  );
}

export function isExplicitClockDeadlineExpression(value: string | null | undefined) {
  if (!value) return false;
  return (
    /\b(?:by|before|until)\b[^.!?;]{0,80}?\b(?:(?:at\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?)?|noon|midnight)\b/i.test(value) ||
    /(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?|時)(?:\s*\d{1,2}分)?\s*(?:までに|まで)/i.test(value)
  );
}

function hasConflictingClockDeadlineAlternative(value: string) {
  return /\b(?:by|before|until)\b[^.!?;]{0,80}\b(?:or|and)\b[^.!?;]{0,45}\b(?:(?:by|before|until)\s+)?(?:(?:at\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?)?|noon|midnight)\b/i.test(value);
}

function isDeadlineMidnightExpression(value: string) {
  return isDeadlineTimeExpression(value) && /\bmidnight\b/i.test(value);
}

export function hasDeadlineSemantics(
  resolution: {
    isDeadline?: boolean;
    temporalPrecision?: string | null;
    temporalExpression?: string | null;
    expectedStartAt?: string | null;
    expectedEndAt?: string | null;
  } | null | undefined,
  sourceText?: string | null,
): boolean {
  if (!resolution && !sourceText) return false;
  if (resolution?.isDeadline === true) return true;
  if (resolution?.isDeadline === false) return false;
  if (resolution?.temporalExpression && isDeadlineTimeExpression(resolution.temporalExpression)) {
    return true;
  }
  if (sourceText && isDeadlineTimeExpression(sourceText)) {
    return true;
  }
  return false;
}

function isValidRelativeDuration(
  expression: string,
  amount: number,
  unit: "minutes" | "hours" | "days",
): boolean {
  if (!expression || typeof expression !== "string") return false;
  const lower = expression.toLowerCase();

  // 1. Verify Unit presence in source expression
  const hasUnit =
    unit === "hours"
      ? /\b(?:hour|hours|hr|hrs)\b/i.test(lower)
      : unit === "minutes"
        ? /\b(?:minute|minutes|min)\b/i.test(lower)
        : /\b(?:day|days)\b/i.test(lower);

  if (!hasUnit) return false;

  // 2. Reject vague / non-quantified expressions
  if (/\b(?:soon|later|in a while|coming hours|sometime)\b/i.test(lower)) {
    return false;
  }

  // 3. Check for numeric digits in source expression
  const digitMatch = lower.match(/\b(\d+(?:\.\d+)?)\b/);
  if (digitMatch) {
    const numericVal = parseFloat(digitMatch[1]);
    return Math.abs(numericVal - amount) < 0.01;
  }

  // 4. Check for natural language 1-unit duration (amount = 1)
  if (amount === 1) {
    if (/\b(?:an|a|one|next|first)\b/i.test(lower)) {
      return true;
    }
  }

  // 5. Check for word-number representations
  const wordNumbers: Record<number, RegExp> = {
    1: /\b(?:one)\b/i,
    2: /\b(?:two)\b/i,
    3: /\b(?:three)\b/i,
    4: /\b(?:four)\b/i,
    5: /\b(?:five)\b/i,
    6: /\b(?:six)\b/i,
    7: /\b(?:seven)\b/i,
    8: /\b(?:eight)\b/i,
    9: /\b(?:nine)\b/i,
    10: /\b(?:ten)\b/i,
    12: /\b(?:twelve)\b/i,
    24: /\b(?:twenty[- ]four)\b/i,
    48: /\b(?:forty[- ]eight)\b/i,
  };

  const wordPattern = wordNumbers[amount];
  if (wordPattern && wordPattern.test(lower)) {
    return true;
  }

  return false;
}

function hasTemporalText(value: string, text: string) {
  return Boolean(value) && text.includes(value);
}

/** Validate and sanitize only semantic fields returned by Gemini. */
export function parseGeminiTemporalSemantics(value: unknown, sourceText: string): TiboTemporalSemantics | null {
  if (!value || typeof value !== "object") return null;
  const parsed = value as Record<string, unknown>;
  const expression = typeof parsed.temporalExpression === "string"
    ? parsed.temporalExpression.trim()
    : null;
  const kind = parsed.temporalKind;
  const precision = parsed.temporalPrecision;
  const confidence = parsed.temporalConfidence;
  if (
    !isEnumValue(kind, TEMPORAL_KINDS) ||
    !isEnumValue(precision, TEMPORAL_PRECISIONS) ||
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence < 0 || confidence > 1
  ) {
    return null;
  }

  if (expression && (expression.length > 300 || !hasTemporalText(expression, sourceText))) {
    return null;
  }

  const rawWeekday = parsed.weekday === null || parsed.weekday === undefined
    ? null
    : isEnumValue(parsed.weekday, WEEKDAYS) ? parsed.weekday : null;
  const weekday = rawWeekday ?? (
    kind === "weekday" && expression && isEnumValue(expression.toLowerCase(), WEEKDAYS)
      ? expression.toLowerCase() as TemporalWeekday
      : null
  );
  const daypart = parsed.daypart === null || parsed.daypart === undefined
    ? null
    : isEnumValue(parsed.daypart, DAYPART_NAMES) ? parsed.daypart : null;
  const rangeKind = parsed.rangeKind === null || parsed.rangeKind === undefined
    ? null
    : isEnumValue(parsed.rangeKind, RANGE_KINDS) ? parsed.rangeKind : null;
  const explicitTimezone = parsed.explicitTimezone === null || parsed.explicitTimezone === undefined
    ? null
    : typeof parsed.explicitTimezone === "string" && parsed.explicitTimezone.trim()
      ? parsed.explicitTimezone.trim()
      : null;
  if (explicitTimezone && !sourceText.toLowerCase().includes(explicitTimezone.toLowerCase())) {
    return null;
  }

  const explicitDateParts = parsed.explicitDateParts === null || parsed.explicitDateParts === undefined
    ? null
    : isValidDateParts(parsed.explicitDateParts) ? parsed.explicitDateParts : null;
  if (parsed.explicitDateParts !== null && parsed.explicitDateParts !== undefined && !explicitDateParts) {
    return null;
  }

  const explicitTimeParts = parsed.explicitTimeParts === null || parsed.explicitTimeParts === undefined
    ? null
    : isValidTimeParts(parsed.explicitTimeParts) ? parsed.explicitTimeParts : null;
  if (
    parsed.explicitTimeParts !== null &&
    parsed.explicitTimeParts !== undefined &&
    (!explicitTimeParts || !hasClockExpression(expression ?? ""))
  ) {
    return null;
  }

  const relativeDayOffset = parsed.relativeDayOffset === null || parsed.relativeDayOffset === undefined
    ? null
    : isInteger(parsed.relativeDayOffset) ? parsed.relativeDayOffset : null;
  if (parsed.relativeDayOffset !== null && parsed.relativeDayOffset !== undefined && relativeDayOffset === null) {
    return null;
  }
  const relativeAmount = parsed.relativeAmount === null || parsed.relativeAmount === undefined
    ? null
    : typeof parsed.relativeAmount === "number" && Number.isFinite(parsed.relativeAmount) && parsed.relativeAmount > 0
      ? parsed.relativeAmount
      : null;
  const relativeUnit = parsed.relativeUnit === null || parsed.relativeUnit === undefined
    ? null
    : isEnumValue(parsed.relativeUnit, ["minutes", "hours", "days"] as const)
      ? parsed.relativeUnit
      : null;
  if (
    parsed.relativeAmount !== null &&
    parsed.relativeAmount !== undefined &&
    (relativeAmount === null ||
      !relativeUnit ||
      !isValidRelativeDuration(expression ?? "", relativeAmount, relativeUnit))
  ) {
    return null;
  }

  const isDeadline = Boolean(
    (parsed as any).isDeadline ||
    isDeadlineTimeExpression(expression ?? "")
  );

  return {
    temporalExpression: expression,
    temporalKind: kind,
    temporalPrecision: precision,
    weekday,
    relativeDayOffset,
    relativeAmount,
    relativeUnit,
    explicitDateParts,
    explicitTimeParts,
    daypart,
    rangeKind,
    explicitTimezone,
    temporalConfidence: confidence,
    resolutionSource: "gemini",
    ...(isDeadline ? { isDeadline: true } : {}),
  };
}

function extractEvidenceQuote(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  const quote = typeof obj.evidenceQuote === "string" && obj.evidenceQuote.trim()
    ? obj.evidenceQuote.trim()
    : typeof obj.evidence_quote === "string" && obj.evidence_quote.trim()
      ? obj.evidence_quote.trim()
      : null;
  if (quote) return quote;
  if (obj.futureSignal && typeof obj.futureSignal === "object") {
    const fs = obj.futureSignal as Record<string, unknown>;
    if (typeof fs.evidenceQuote === "string" && fs.evidenceQuote.trim()) {
      return fs.evidenceQuote.trim();
    }
    if (typeof fs.evidence_quote === "string" && fs.evidence_quote.trim()) {
      return fs.evidence_quote.trim();
    }
  }
  return null;
}

function getUniqueEvidenceQuoteRange(
  quote: string,
  sourceText: string,
): { start: number; end: number } | null {
  let normalizedQuote = quote.trim();
  if (
    normalizedQuote.length >= 2 &&
    ((normalizedQuote.startsWith('"') && normalizedQuote.endsWith('"')) ||
      (normalizedQuote.startsWith("'") && normalizedQuote.endsWith("'")) ||
      (normalizedQuote.startsWith("“") && normalizedQuote.endsWith("”"))) &&
    !sourceText.includes(normalizedQuote)
  ) {
    normalizedQuote = normalizedQuote.slice(1, -1).trim();
  }
  if (!normalizedQuote) return null;
  const firstIndex = sourceText.indexOf(normalizedQuote);
  if (firstIndex === -1) return null;
  const lastIndex = sourceText.lastIndexOf(normalizedQuote);
  if (firstIndex !== lastIndex) return null;
  return {
    start: firstIndex,
    end: firstIndex + normalizedQuote.length,
  };
}

function isCandidateWithinSpan(
  candidate: SourceTemporalCandidate,
  start: number,
  end: number,
): boolean {
  const tokens: Array<{ index: number; end: number }> = [];
  if (candidate.day) tokens.push(candidate.day);
  if (candidate.clock) tokens.push(candidate.clock);
  if (tokens.length === 0) return false;
  return tokens.every((token) => token.index >= start && token.end <= end);
}

/**
 * Gemini may omit the structured clock fields even when the source contains a
 * single explicit schedule. In that case, use only source tokens that can be
 * resolved deterministically; never invent a day, clock, or timezone.
 */
function isIndependentScheduleCandidate(candidate: SourceTemporalCandidate) {
  const semantics = candidate.semantics;
  return semantics.explicitTimeParts !== null ||
    semantics.explicitDateParts !== null ||
    semantics.weekday !== null ||
    semantics.rangeKind !== null ||
    semantics.relativeAmount !== null ||
    semantics.relativeUnit !== null ||
    semantics.daypart !== null && semantics.daypart !== "day" ||
    semantics.relativeDayOffset !== null && semantics.relativeDayOffset !== 0 ||
    semantics.temporalKind === "weekday" ||
    semantics.temporalKind === "range";
}

function isDayCountOnlyTemporalClaim(semantics: TiboTemporalSemantics, sourceText: string) {
  const match = DAY_COUNT_HEADING_PATTERN.exec(sourceText);
  if (!match || match.index === undefined) return false;
  const headingEnd = match.index + match[0].length;
  const counterValue = Number(match[1]);
  const expressionRange = semantics.temporalExpression
    ? getUniqueEvidenceQuoteRange(semantics.temporalExpression, sourceText)
    : null;

  if (expressionRange && expressionRange.start < headingEnd && expressionRange.end <= headingEnd) {
    return true;
  }
  if (!expressionRange && (
    semantics.explicitDateParts?.day === counterValue ||
    semantics.relativeDayOffset === counterValue
  )) {
    return true;
  }
  return false;
}

/**
 * Join one relative reset day to one explicit clock only when a standalone
 * reset-day label is followed by "it lands at ...". Requiring the whole
 * preceding clause to match prevents an adjacent event from owning the clock.
 */
function combineSemicolonRelativeDayClockCandidates(
  sourceText: string,
  segments: SourceSegment[],
  candidates: SourceTemporalCandidate[],
): SourceTemporalCandidate[] {
  if (candidates.length !== 2) return candidates;

  const dayOnly = candidates.filter((candidate) => candidate.day && !candidate.clock);
  const clockOnly = candidates.filter((candidate) => candidate.clock && !candidate.day);
  if (dayOnly.length !== 1 || clockOnly.length !== 1) return candidates;

  const dayCandidate = dayOnly[0];
  const clockCandidate = clockOnly[0];
  const relativeDayOffset = dayCandidate.semantics.relativeDayOffset;
  const day = dayCandidate.day;
  const clock = clockCandidate.clock;
  const timezone = clockCandidate.timezone;
  if (
    !day ||
    relativeDayOffset === null ||
    !clock ||
    !timezone ||
    clockCandidate.semantics.isDeadline ||
    isDeadlineTimeExpression(clockCandidate.semantics.temporalExpression ?? "") ||
    isInsideSourceQuote(sourceText, day.index) ||
    isInsideSourceQuote(sourceText, clock.index)
  ) {
    return candidates;
  }

  const daySegment = segments.find((segment) => day.index >= segment.start && day.end <= segment.end);
  const clockSegment = segments.find((segment) => clock.index >= segment.start && clock.end <= segment.end);
  if (
    !daySegment ||
    !clockSegment ||
    daySegment === clockSegment ||
    daySegment.end >= clockSegment.start ||
    !/^\s*;\s*$/.test(sourceText.slice(daySegment.end, clockSegment.start)) ||
    !RESET_DAY_LABEL_SEGMENT_PATTERN.test(daySegment.text) ||
    CONDITIONAL_OR_UNCERTAIN_SCHEDULE_PATTERN.test(clockSegment.text) ||
    !ANAPHORIC_RESET_EXECUTION_CLAUSE_PATTERN.test(clockSegment.text)
  ) {
    return candidates;
  }

  const afterTimezone = sourceText.slice(timezone.end);
  const sentenceBoundary = /[.!?\n—–]/.exec(afterTimezone);
  const sameSentenceTail = sentenceBoundary
    ? afterTimezone.slice(0, sentenceBoundary.index)
    : afterTimezone;
  const followingText = sentenceBoundary
    ? afterTimezone.slice(sentenceBoundary.index + sentenceBoundary[0].length)
    : "";
  if (
    /[A-Za-z0-9]/.test(sameSentenceTail) ||
    TRAILING_AMBIGUOUS_SCHEDULE_PATTERN.test(followingText)
  ) {
    return candidates;
  }

  const sourceDays = segments.flatMap(getSourceDayMatches);
  const sourceClocks = segments.flatMap((segment) => getSourceClockMatches(segment).clocks);
  if (
    sourceDays.length !== 1 ||
    sourceClocks.length !== 1 ||
    sourceClocks[0].index !== clock.index
  ) {
    return candidates;
  }

  const end = Math.max(clock.end, timezone.end);
  return [{
    ...clockCandidate,
    day,
    semantics: {
      ...clockCandidate.semantics,
      temporalExpression: sourceText.slice(day.index, end).trim(),
      temporalKind: dayCandidate.semantics.temporalKind,
      temporalPrecision: "exact_time",
      weekday: dayCandidate.semantics.weekday,
      relativeDayOffset,
      explicitDateParts: null,
      explicitTimeParts: clockCandidate.semantics.explicitTimeParts,
      explicitTimezone: clockCandidate.semantics.explicitTimezone,
      temporalConfidence: Math.min(
        dayCandidate.semantics.temporalConfidence,
        clockCandidate.semantics.temporalConfidence,
      ),
      resolutionSource: "deterministic",
    },
  }];
}

export function parseTiboTemporalSemantics(value: unknown, sourceText: string): TiboTemporalSemantics | null {
  if (RESET_CUE_PATTERN.test(sourceText) &&
    !NON_EXECUTION_CLOCK_CONTEXT_PATTERN.test(sourceText) &&
    hasConflictingClockDeadlineAlternative(sourceText)) {
    return null;
  }
  const sourceExtraction = parseDeterministicTemporalSemantics(sourceText);
  if (sourceExtraction.rejected) return null;

  const geminiSemantics = parseGeminiTemporalSemantics(value, sourceText);
  if (geminiSemantics && isDayCountOnlyTemporalClaim(geminiSemantics, sourceText)) return null;
  const candidates = combineSemicolonRelativeDayClockCandidates(
    sourceText,
    getSourceSegments(sourceText),
    filterConditionalTemporalCandidates(sourceText, sourceExtraction.candidates),
  );
  const hasEod = SOURCE_EOD_DEADLINE_PATTERN.test(sourceText);
  SOURCE_EOD_DEADLINE_PATTERN.lastIndex = 0;
  const eodCandidates = candidates.filter((candidate) => candidate.semantics.daypart === "day" && candidate.semantics.isDeadline);
  if (hasEod && eodCandidates.length === 1) {
    const otherResetSchedules = candidates.filter((candidate) => candidate !== eodCandidates[0] && isIndependentScheduleCandidate(candidate));
    if (otherResetSchedules.length > 0) return null;
    if (geminiSemantics && geminiSemantics.temporalKind !== "none" && geminiSemantics.temporalKind !== "vague" &&
      ((geminiSemantics.relativeDayOffset !== null && geminiSemantics.relativeDayOffset !== 0) || geminiSemantics.explicitDateParts || geminiSemantics.explicitTimeParts || geminiSemantics.weekday || geminiSemantics.rangeKind || (geminiSemantics.daypart && geminiSemantics.daypart !== "day") || !["daypart", "relative_day"].includes(geminiSemantics.temporalKind))) return null;
  }
  if (hasEod && eodCandidates.length !== 1 && candidates.length !== 1) return null;
  const sourceSemantics = eodCandidates?.length === 1 ? eodCandidates[0].semantics : candidates.length === 1 ? candidates[0].semantics : null;
  const untrustedGeminiClock = Boolean(
    value &&
      typeof value === "object" &&
      ((value as Record<string, unknown>).explicitTimeParts !== null &&
        (value as Record<string, unknown>).explicitTimeParts !== undefined ||
        (typeof (value as Record<string, unknown>).temporalExpression === "string" &&
          hasClockExpression((value as Record<string, unknown>).temporalExpression as string))),
  );
  const untrustedGeminiDuration = Boolean(
    value &&
      typeof value === "object" &&
      ((value as Record<string, unknown>).relativeAmount !== null &&
        (value as Record<string, unknown>).relativeAmount !== undefined ||
        (value as Record<string, unknown>).relativeUnit !== null &&
        (value as Record<string, unknown>).relativeUnit !== undefined),
  );
  if (
    geminiSemantics &&
    (isConditionalAntecedentTemporal(sourceText, geminiSemantics) ||
      isAmbiguousConditionalTemporal(sourceText, geminiSemantics))
  ) {
    return sourceSemantics;
  }
  if (!geminiSemantics) {
    if (untrustedGeminiClock && !candidates.some((candidate) => Boolean(candidate.clock))) {
      return null;
    }
    if (untrustedGeminiDuration) {
      return null;
    }
    return sourceSemantics;
  }
  if (candidates.length === 0) return geminiSemantics;
  if (
    candidates.length === 1 &&
    (geminiSemantics.temporalKind === "none" || geminiSemantics.temporalKind === "vague")
  ) {
    return candidates[0].semantics;
  }

  const matchesGeminiDay = (candidate: SourceTemporalCandidate) => {
    if (
      geminiSemantics.relativeDayOffset !== null &&
      geminiSemantics.relativeDayOffset !== candidate.semantics.relativeDayOffset
    ) {
      return false;
    }
    if (geminiSemantics.weekday && geminiSemantics.weekday !== candidate.semantics.weekday) {
      return false;
    }
    if (
      geminiSemantics.explicitDateParts &&
      (candidate.semantics.relativeDayOffset === null || candidate.semantics.explicitTimeParts === null)
    ) return false;
    return true;
  };
  const matchesGeminiCandidate = (candidate: SourceTemporalCandidate) => {
    if (geminiSemantics.explicitTimeParts) {
      if (!candidate.clock ||
        candidate.clock.hour !== geminiSemantics.explicitTimeParts.hour ||
        candidate.clock.minute !== geminiSemantics.explicitTimeParts.minute) {
        return false;
      }
    }
    if (geminiSemantics.explicitTimezone) {
      if (!candidate.timezone || candidate.timezone.value.toLowerCase() !== geminiSemantics.explicitTimezone.toLowerCase()) {
        return false;
      }
    }
    return matchesGeminiDay(candidate);
  };

  const evidenceQuote = extractEvidenceQuote(value);
  const quoteRange = evidenceQuote ? getUniqueEvidenceQuoteRange(evidenceQuote, sourceText) : null;

  if (geminiSemantics.explicitTimeParts) {
    const matches = candidates.filter(matchesGeminiCandidate);
    let candidate = matches.length === 1 ? matches[0] : null;
    if (!candidate && matches.length > 1 && quoteRange) {
      const anchored = matches.filter((c) => isCandidateWithinSpan(c, quoteRange.start, quoteRange.end));
      if (anchored.length === 1) {
        candidate = anchored[0];
      }
    }
    if (candidate) {
      const needsSourceTimezone = !geminiSemantics.explicitTimezone && Boolean(candidate.semantics.explicitTimezone);
      const sourceDeadline = isDeadlineTimeExpression(candidate.semantics.temporalExpression ?? "");
      const sourceRelativeDay = candidate.semantics.relativeDayOffset !== null;
      return {
        ...geminiSemantics,
        temporalExpression: sourceDeadline
          ? candidate.semantics.temporalExpression
          : geminiSemantics.temporalExpression,
        temporalKind: sourceDeadline || sourceRelativeDay ? candidate.semantics.temporalKind : geminiSemantics.temporalKind,
        temporalPrecision: sourceDeadline || sourceRelativeDay
          ? candidate.semantics.temporalPrecision
          : geminiSemantics.temporalPrecision,
        weekday: sourceDeadline || sourceRelativeDay
          ? candidate.semantics.weekday
          : (geminiSemantics.weekday ?? candidate.semantics.weekday),
        relativeDayOffset: sourceDeadline || sourceRelativeDay
          ? candidate.semantics.relativeDayOffset
          : (geminiSemantics.relativeDayOffset ?? candidate.semantics.relativeDayOffset),
        explicitDateParts: sourceDeadline || sourceRelativeDay
          ? candidate.semantics.explicitDateParts
          : geminiSemantics.explicitDateParts,
        explicitTimeParts: sourceDeadline
          ? candidate.semantics.explicitTimeParts
          : geminiSemantics.explicitTimeParts,
        daypart: sourceDeadline ? candidate.semantics.daypart : geminiSemantics.daypart,
        rangeKind: sourceDeadline ? candidate.semantics.rangeKind : geminiSemantics.rangeKind,
        explicitTimezone: needsSourceTimezone
          ? candidate.semantics.explicitTimezone
          : geminiSemantics.explicitTimezone,
        temporalConfidence: sourceDeadline || sourceRelativeDay
          ? Math.min(geminiSemantics.temporalConfidence, candidate.semantics.temporalConfidence)
          : geminiSemantics.temporalConfidence,
        resolutionSource: sourceDeadline || sourceRelativeDay || needsSourceTimezone ? "merged" : "gemini",
      };
    }
    if (!candidates.some((candidate) => Boolean(candidate.clock))) return null;
    return sourceExtraction.semantics;
  }

  const dayMatches = candidates.filter(matchesGeminiDay);
  let candidate = dayMatches.length === 1 ? dayMatches[0] : null;
  if (!candidate && dayMatches.length > 1 && quoteRange) {
    const anchored = dayMatches.filter((c) => isCandidateWithinSpan(c, quoteRange.start, quoteRange.end));
    if (anchored.length === 1) {
      candidate = anchored[0];
    }
  }
  if (!candidate) return sourceSemantics;
  if (!candidate.clock) {
    if (candidate.semantics.daypart === "day") {
      const aiHasSchedule = geminiSemantics.temporalKind !== "none" && geminiSemantics.temporalKind !== "vague";
      if (aiHasSchedule && ((geminiSemantics.relativeDayOffset !== null && geminiSemantics.relativeDayOffset !== 0) || geminiSemantics.explicitDateParts || geminiSemantics.explicitTimeParts || (geminiSemantics.daypart && geminiSemantics.daypart !== "day"))) return null;
      return {
        ...geminiSemantics,
        ...candidate.semantics,
        temporalExpression: typeof (value as Record<string, unknown> | null)?.temporalExpression === "string" &&
          /\b(?:eod|end\s+of\s+(?:the\s+)?day)\b/i.test(String((value as Record<string, unknown>).temporalExpression)) &&
          !candidate.semantics.explicitTimezone
          ? String((value as Record<string, unknown>).temporalExpression)
          : candidate.semantics.temporalExpression,
        temporalConfidence: Math.min(geminiSemantics.temporalConfidence, candidate.semantics.temporalConfidence),
        resolutionSource: "merged",
        isDeadline: true,
      };
    }
    return {
      ...geminiSemantics,
      temporalExpression: candidate.semantics.temporalExpression,
      weekday: geminiSemantics.weekday ?? candidate.semantics.weekday,
      relativeDayOffset: geminiSemantics.relativeDayOffset ?? candidate.semantics.relativeDayOffset,
      resolutionSource: "merged",
    };
  }

  return {
    ...geminiSemantics,
    temporalExpression: candidate.semantics.temporalExpression,
    temporalKind: candidate.semantics.temporalKind,
    temporalPrecision: candidate.semantics.temporalPrecision,
    weekday: candidate.semantics.weekday,
    relativeDayOffset: candidate.semantics.relativeDayOffset,
    explicitDateParts: candidate.semantics.explicitDateParts,
    explicitTimeParts: candidate.semantics.explicitTimeParts,
    daypart: candidate.semantics.daypart,
    rangeKind: candidate.semantics.rangeKind,
    explicitTimezone: candidate.semantics.explicitTimezone,
    temporalConfidence: Math.min(
      geminiSemantics.temporalConfidence,
      candidate.semantics.temporalConfidence,
    ),
    resolutionSource: "merged",
  };
}

function getDateTimeParts(instant: Date, timeZone: string): LocalDateTime | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "iso8601",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(instant);
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const result = {
      year: get("year"),
      month: get("month"),
      day: get("day"),
      hour: get("hour"),
      minute: get("minute"),
    };
    return Object.values(result).every(Number.isFinite) ? result : null;
  } catch {
    return null;
  }
}

function getWeekdayIndex(instant: Date, timeZone: string) {
  try {
    const weekday = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
    }).format(instant).toLowerCase();
    const index = WEEKDAYS.indexOf(weekday as TemporalWeekday);
    return index === -1 ? null : index;
  } catch {
    return null;
  }
}

function getTimeZone(value: string | null): ResolvedTimeZone | null {
  if (!value) return { name: TIBO_SOURCE_TIME_ZONE };
  const normalized = value.trim();
  const aliases: Record<string, string> = {
    PT: "America/Los_Angeles",
    "PACIFIC TIME": "America/Los_Angeles",
    ET: "America/New_York",
    "EASTERN TIME": "America/New_York",
    UTC: "UTC",
    GMT: "UTC",
    JST: "Asia/Tokyo",
  };
  const alias = aliases[normalized.toUpperCase()];
  if (alias) return { name: alias };
  const fixedOffset = normalized.match(/^(PDT|PST|EDT|EST)$/i);
  if (fixedOffset) {
    const offsets: Record<string, number> = { PDT: -420, PST: -480, EDT: -240, EST: -300 };
    return { name: normalized.toUpperCase(), offsetMinutes: offsets[normalized.toUpperCase()] };
  }
  const explicitOffset = normalized.match(/^UTC([+-])(\d{2}):(\d{2})$/i);
  if (explicitOffset) {
    const hours = Number(explicitOffset[2]);
    const minutePart = Number(explicitOffset[3]);
    const minutes = hours * 60 + minutePart;
    if (minutePart > 59 || minutes > 14 * 60 || (hours === 14 && minutePart !== 0)) return null;
    return { name: normalized.toUpperCase(), offsetMinutes: explicitOffset[1] === "+" ? minutes : -minutes };
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: normalized }).format();
    return { name: normalized };
  } catch {
    return null;
  }
}

function sameLocalDateTime(left: LocalDateTime | null, right: LocalDateTime) {
  return Boolean(
    left &&
      left.year === right.year &&
      left.month === right.month &&
      left.day === right.day &&
      left.hour === right.hour &&
      left.minute === right.minute,
  );
}

/** Return one instant only; DST gaps and overlaps are intentionally unresolved. */
function localDateTimeToInstant(local: LocalDateTime, timeZone: ResolvedTimeZone) {
  const naive = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  if (timeZone.offsetMinutes !== undefined) {
    return new Date(naive - timeZone.offsetMinutes * MINUTE_MS);
  }

  const candidates: number[] = [];
  for (let offset = -36 * HOUR_MS; offset <= 36 * HOUR_MS; offset += MINUTE_MS) {
    const candidate = naive + offset;
    if (sameLocalDateTime(getDateTimeParts(new Date(candidate), timeZone.name), local)) {
      candidates.push(candidate);
      if (candidates.length > 1) return null;
    }
  }
  return candidates.length === 1 ? new Date(candidates[0]) : null;
}

function addLocalDays(local: LocalDateTime, days: number): LocalDateTime {
  const date = new Date(Date.UTC(local.year, local.month - 1, local.day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: local.hour,
    minute: local.minute,
  };
}

function atLocalTime(local: LocalDateTime, hour: number, minute = 0): LocalDateTime {
  return { ...local, hour, minute };
}

function resolveWeekdayDate(
  createdLocal: LocalDateTime,
  createdWeekday: number,
  targetWeekday: TemporalWeekday,
  expression: string,
  explicitTimeParts: TemporalTimeParts | null,
  allowCurrentDayForDeadlineMidnight = false,
) {
  const target = WEEKDAYS.indexOf(targetWeekday);
  const lower = expression.toLowerCase();
  if (lower.includes("next ")) {
    const currentWeekMonday = addLocalDays(createdLocal, -createdWeekday);
    return addLocalDays(currentWeekMonday, 7 + target);
  }
  if (lower.includes("this ")) {
    const currentWeekMonday = addLocalDays(createdLocal, -createdWeekday);
    if (target < createdWeekday) {
      return addLocalDays(currentWeekMonday, target + 7);
    }
    return addLocalDays(currentWeekMonday, target);
  }
  const delta = (target - createdWeekday + 7) % 7;
  if (delta === 0) {
    if (allowCurrentDayForDeadlineMidnight) return createdLocal;
    if (!explicitTimeParts) return null;
    const createdMinutes = createdLocal.hour * 60 + createdLocal.minute;
    const targetMinutes = explicitTimeParts.hour * 60 + explicitTimeParts.minute;
    return targetMinutes > createdMinutes
      ? createdLocal
      : addLocalDays(createdLocal, 7);
  }
  return addLocalDays(createdLocal, delta);
}

function resolveDay(
  semantics: TiboTemporalSemantics,
  createdLocal: LocalDateTime,
  createdWeekday: number,
) {
  const expression = semantics.temporalExpression ?? "";
  const lower = expression.toLowerCase();
  if (lower.includes("tomorrow")) return addLocalDays(createdLocal, 1);
  if (lower.includes("today")) return createdLocal;
  if (semantics.relativeDayOffset !== null) return addLocalDays(createdLocal, semantics.relativeDayOffset);
  if (semantics.daypart === "day" || semantics.daypart === "tonight") return createdLocal;
  if (semantics.weekday) {
    return resolveWeekdayDate(
      createdLocal,
      createdWeekday,
      semantics.weekday,
      expression,
      semantics.explicitTimeParts,
      isDeadlineMidnightExpression(expression),
    );
  }
  return null;
}

function resolveExplicitClockSchedule(
  day: LocalDateTime,
  semantics: TiboTemporalSemantics,
  created: Date,
  timeZone: ResolvedTimeZone,
  rejectPastPoint = false,
) {
  const explicitTimeParts = semantics.explicitTimeParts;
  if (!explicitTimeParts) return null;

  const expression = semantics.temporalExpression ?? "";
  const isDeadline = isDeadlineTimeExpression(expression) || Boolean(semantics.isDeadline);
  const localTarget = isDeadlineMidnightExpression(expression)
    ? atLocalTime(addLocalDays(day, 1), 0)
    : atLocalTime(day, explicitTimeParts.hour, explicitTimeParts.minute);
  const candidate = localDateTimeToInstant(localTarget, timeZone);

  if (isDeadline) {
    if (!candidate || candidate.getTime() <= created.getTime()) {
      return {
        expectedStart: null,
        expectedEnd: null,
        precision: "range" as const,
        unresolved: true,
        isDeadline: true,
      };
    }
    return {
      expectedStart: created,
      expectedEnd: candidate,
      precision: "range" as const,
      unresolved: false,
      isDeadline: true,
    };
  }

  if (rejectPastPoint && (!candidate || candidate.getTime() <= created.getTime())) {
    return {
      expectedStart: null,
      expectedEnd: null,
      precision: "exact_time" as const,
      unresolved: true,
      isDeadline: false,
    };
  }

  return {
    expectedStart: candidate,
    expectedEnd: candidate,
    precision: "exact_time" as const,
    unresolved: false,
    isDeadline: false,
  };
}

function startOfIsoWeek(local: LocalDateTime) {
  const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  const mondayOffset = (weekday + 6) % 7;
  return addLocalDays(local, -mondayOffset);
}

function buildWindow(
  start: LocalDateTime,
  end: LocalDateTime,
  timeZone: ResolvedTimeZone,
) {
  const expectedStart = localDateTimeToInstant(start, timeZone);
  const expectedEnd = localDateTimeToInstant(end, timeZone);
  if (!expectedStart || !expectedEnd || expectedEnd.getTime() <= expectedStart.getTime()) return null;
  return { expectedStart, expectedEnd };
}

function rejected(semantics: TiboTemporalSemantics): TiboTemporalResolution {
  return {
    status: "rejected",
    version: TIBO_TEMPORAL_RESOLUTION_VERSION,
    temporalExpression: semantics.temporalExpression,
    temporalKind: semantics.temporalKind,
    temporalPrecision: semantics.temporalPrecision,
    timezone: null,
    confidence: semantics.temporalConfidence,
    expectedStartAt: null,
    expectedEndAt: null,
    resolutionSource: semantics.resolutionSource ?? "gemini",
  };
}

export function unresolvedTemporal(
  semantics: Partial<TiboTemporalSemantics> | null = null,
): TiboTemporalResolution {
  return {
    status: "unresolved",
    version: TIBO_TEMPORAL_RESOLUTION_VERSION,
    temporalExpression: typeof semantics?.temporalExpression === "string" ? semantics.temporalExpression : null,
    temporalKind: isEnumValue(semantics?.temporalKind, TEMPORAL_KINDS) ? semantics.temporalKind : "none",
    temporalPrecision: isEnumValue(semantics?.temporalPrecision, TEMPORAL_PRECISIONS) ? semantics.temporalPrecision : "unknown",
    timezone: null,
    confidence: typeof semantics?.temporalConfidence === "number" ? semantics.temporalConfidence : null,
    expectedStartAt: null,
    expectedEndAt: null,
    resolutionSource: semantics?.resolutionSource ?? "gemini",
  };
}

export function resolveTiboTemporalSchedule(
  semantics: TiboTemporalSemantics | null,
  tweetCreatedAt: string,
  sourceTimeZone = TIBO_SOURCE_TIME_ZONE,
  options: TiboTemporalResolveOptions = {},
): TiboTemporalResolution {
  if (!semantics || semantics.temporalKind === "none" || semantics.temporalKind === "vague") {
    return unresolvedTemporal(semantics);
  }
  if (semantics.temporalConfidence < 0.85 || !semantics.temporalExpression) {
    return unresolvedTemporal(semantics);
  }

  const created = new Date(tweetCreatedAt);
  if (!Number.isFinite(created.getTime())) return rejected(semantics);
  const timeZone = getTimeZone(semantics.explicitTimezone ?? sourceTimeZone);
  if (!timeZone) return unresolvedTemporal(semantics);
  const createdLocal = timeZone.offsetMinutes === undefined
    ? getDateTimeParts(created, timeZone.name)
    : getDateTimeParts(
        new Date(created.getTime() + timeZone.offsetMinutes * MINUTE_MS),
        "UTC",
      );
  const createdWeekday = getWeekdayIndex(created, timeZone.offsetMinutes === undefined ? timeZone.name : "UTC");
  if (!createdLocal || createdWeekday === null) return rejected(semantics);

  let expectedStart: Date | null = null;
  let expectedEnd: Date | null = null;
  let precision = semantics.temporalPrecision;
  let unresolvedInterpretation = false;
  let resolvedIsDeadline = false;
  if (semantics.isDeadline) resolvedIsDeadline = true;

  if (semantics.temporalKind === "relative_duration" && semantics.relativeAmount && semantics.relativeUnit) {
    if (semantics.relativeUnit === "days") {
      const localDay = addLocalDays(createdLocal, Math.round(semantics.relativeAmount));
      const window = buildWindow(atLocalTime(localDay, 0), atLocalTime(addLocalDays(localDay, 1), 0), timeZone);
      expectedStart = window?.expectedStart ?? null;
      expectedEnd = window?.expectedEnd ?? null;
      precision = "day";
    } else {
      const duration = semantics.relativeAmount * (semantics.relativeUnit === "hours" ? HOUR_MS : MINUTE_MS);
      const isWithinWindow =
        Boolean(semantics.temporalExpression && /\bwithin\b/i.test(semantics.temporalExpression)) ||
        semantics.temporalPrecision === "window";
      if (isWithinWindow) {
        expectedStart = created;
        expectedEnd = new Date(created.getTime() + duration);
        precision = "window";
      } else {
        expectedStart = new Date(created.getTime() + duration);
        expectedEnd = expectedStart;
        precision = "exact_time";
      }
    }
  } else if (semantics.temporalKind === "absolute" && semantics.explicitDateParts) {
    const year = semantics.explicitDateParts.year ?? createdLocal.year;
    let date = { ...createdLocal, year, month: semantics.explicitDateParts.month, day: semantics.explicitDateParts.day };
    if (date.year === createdLocal.year && Date.UTC(date.year, date.month - 1, date.day) < Date.UTC(createdLocal.year, createdLocal.month - 1, createdLocal.day)) {
      date = { ...date, year: date.year + 1 };
    }
    if (semantics.explicitTimeParts) {
      const schedule = resolveExplicitClockSchedule(date, semantics, created, timeZone);
      expectedStart = schedule?.expectedStart ?? null;
      expectedEnd = schedule?.expectedEnd ?? null;
      precision = schedule?.precision ?? precision;
      unresolvedInterpretation = schedule?.unresolved ?? false;
      if (schedule?.isDeadline) {
        resolvedIsDeadline = true;
      }
    } else {
      const window = buildWindow(atLocalTime(date, 0), atLocalTime(addLocalDays(date, 1), 0), timeZone);
      expectedStart = window?.expectedStart ?? null;
      expectedEnd = window?.expectedEnd ?? null;
      precision = "day";
    }
  } else if (
    semantics.temporalKind === "absolute" &&
    !semantics.explicitDateParts &&
    semantics.explicitTimeParts
  ) {
    const schedule = resolveExplicitClockSchedule(createdLocal, semantics, created, timeZone, true);
    expectedStart = schedule?.expectedStart ?? null;
    expectedEnd = schedule?.expectedEnd ?? null;
    precision = schedule?.precision ?? precision;
    unresolvedInterpretation = schedule?.unresolved ?? false;
    if (schedule?.isDeadline) {
      resolvedIsDeadline = true;
    }
  } else if (semantics.temporalKind === "range" && semantics.rangeKind) {
    const weekStart = startOfIsoWeek(createdLocal);
    const start = semantics.rangeKind === "this_weekend"
      ? addLocalDays(weekStart, 5)
      : semantics.rangeKind === "next_week"
        ? addLocalDays(weekStart, 7)
        : weekStart;
    const end = semantics.rangeKind === "this_weekend"
      ? addLocalDays(weekStart, 7)
      : addLocalDays(start, 7);
    const window = buildWindow(atLocalTime(start, 0), atLocalTime(end, 0), timeZone);
    expectedStart = window?.expectedStart ?? null;
    expectedEnd = window?.expectedEnd ?? null;
    precision = "range";
  } else {
    const day = resolveDay(semantics, createdLocal, createdWeekday);
    if (day && semantics.temporalKind === "daypart" && semantics.daypart) {
      const [startHour, endHour] = TIBO_DAYPARTS[semantics.daypart];
      if (semantics.daypart === "day") {
        // "During the day" for today starts when the post is made, then ends at the
        // next midnight in Tibo's source-local calendar. For a future day (e.g. tomorrow),
        // it starts at the start of that target day.
        const isCurrentDay =
          day.year === createdLocal.year &&
          day.month === createdLocal.month &&
          day.day === createdLocal.day;
        expectedStart = isCurrentDay
          ? created
          : localDateTimeToInstant(atLocalTime(day, startHour), timeZone);
        expectedEnd = localDateTimeToInstant(
          atLocalTime(addLocalDays(day, 1), 0),
          timeZone,
        );
      } else {
        const endDay = endHour === 24 ? addLocalDays(day, 1) : day;
        const window = buildWindow(atLocalTime(day, startHour), atLocalTime(endDay, endHour === 24 ? 0 : endHour), timeZone);
        expectedStart = window?.expectedStart ?? null;
        expectedEnd = window?.expectedEnd ?? null;
      }
      precision = "daypart";
    } else if (day && semantics.temporalKind === "weekday") {
      if (semantics.explicitTimeParts) {
        const schedule = resolveExplicitClockSchedule(day, semantics, created, timeZone);
        expectedStart = schedule?.expectedStart ?? null;
        expectedEnd = schedule?.expectedEnd ?? null;
        precision = schedule?.precision ?? precision;
        unresolvedInterpretation = schedule?.unresolved ?? false;
        if (schedule?.isDeadline) {
          resolvedIsDeadline = true;
        }
      } else {
        const window = buildWindow(atLocalTime(day, 0), atLocalTime(addLocalDays(day, 1), 0), timeZone);
        expectedStart = window?.expectedStart ?? null;
        expectedEnd = window?.expectedEnd ?? null;
        precision = "day";
      }
    } else if (day && semantics.temporalKind === "relative_day") {
      if (semantics.explicitTimeParts) {
        const schedule = resolveExplicitClockSchedule(day, semantics, created, timeZone);
        expectedStart = schedule?.expectedStart ?? null;
        expectedEnd = schedule?.expectedEnd ?? null;
        precision = schedule?.precision ?? precision;
        unresolvedInterpretation = schedule?.unresolved ?? false;
        if (schedule?.isDeadline) {
          resolvedIsDeadline = true;
        }
      } else {
        const window = buildWindow(atLocalTime(day, 0), atLocalTime(addLocalDays(day, 1), 0), timeZone);
        expectedStart = window?.expectedStart ?? null;
        expectedEnd = window?.expectedEnd ?? null;
        precision = "day";
      }
    } else {
      unresolvedInterpretation = true;
    }
  }

  if (!expectedStart || !expectedEnd) {
    return unresolvedInterpretation ? unresolvedTemporal(semantics) : rejected(semantics);
  }
  const appliesThreeHourDeadlineEstimate =
    options.applyThreeHourDeadlineEstimate === true &&
    resolvedIsDeadline &&
    semantics.explicitTimeParts !== null &&
    isExplicitClockDeadlineExpression(semantics.temporalExpression);
  if (appliesThreeHourDeadlineEstimate) {
    expectedStart = new Date(Math.max(
      created.getTime(),
      expectedEnd.getTime() - TIBO_RESET_DEADLINE_LEAD_WINDOW_MS,
    ));
  }
  return {
    status: "resolved",
    version: appliesThreeHourDeadlineEstimate
      ? TIBO_TEMPORAL_DEADLINE_ESTIMATE_VERSION
      : TIBO_TEMPORAL_RESOLUTION_VERSION,
    temporalExpression: semantics.temporalExpression,
    temporalKind: semantics.temporalKind,
    temporalPrecision: precision,
    timezone: timeZone.name,
    confidence: semantics.temporalConfidence,
    expectedStartAt: expectedStart.toISOString(),
    expectedEndAt: expectedEnd.toISOString(),
    resolutionSource: semantics.resolutionSource ?? "gemini",
    ...(resolvedIsDeadline ? { isDeadline: true } : {}),
  };
}

export function getTemporalNoticeExpiry(resolution: TiboTemporalResolution, fallbackCreatedAt: string) {
  if (resolution.status !== "resolved") {
    const created = new Date(fallbackCreatedAt);
    return Number.isFinite(created.getTime())
      ? new Date(created.getTime() + 24 * HOUR_MS).toISOString()
      : null;
  }
  const end = resolution.expectedEndAt
    ? new Date(resolution.expectedEndAt)
    : resolution.expectedStartAt
      ? new Date(resolution.expectedStartAt)
      : null;
  return end && Number.isFinite(end.getTime())
    ? new Date(end.getTime() + TIBO_NOTICE_GRACE_MS).toISOString()
    : null;
}

export function getTemporalNoticeCoverage(
  resolution: (Pick<
    TiboTemporalResolution,
    "status" | "temporalPrecision" | "confidence" | "expectedStartAt" | "expectedEndAt"
  > & {
    isDeadline?: boolean;
    temporalExpression?: string | null;
  }) | null | undefined,
  now: Date,
  horizonHours: number,
  options?: {
    latestResetAt?: string | Date | null;
  },
) {
  if (!resolution || resolution.status !== "resolved" || !Number.isFinite(horizonHours) || horizonHours <= 0) return null;
  const nowTime = now.getTime();
  const start = resolution.expectedStartAt ? Date.parse(resolution.expectedStartAt) : Number.NaN;
  const end = resolution.expectedEndAt ? Date.parse(resolution.expectedEndAt) : start;
  if (!Number.isFinite(nowTime) || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;

  const isDeadline = hasDeadlineSemantics(resolution);

  if (resolution.temporalPrecision === "exact_time" && !isDeadline) {
    const distance = start - nowTime;
    if (distance >= 0) {
      return distance <= horizonHours * HOUR_MS ? 1 : 0;
    }
    const overdueMs = nowTime - start;
    if (overdueMs <= TIBO_NOTICE_GRACE_MS) {
      if (options?.latestResetAt && isTemporalNoticeConsumedAtReset(resolution, options.latestResetAt)) {
        return 0;
      }
      return Math.max(0, Math.min(1, 1 - overdueMs / TIBO_NOTICE_GRACE_MS));
    }
    return 0;
  }

  if (isDeadline) {
    if (options?.latestResetAt && isTemporalNoticeConsumedAtReset(resolution, options.latestResetAt)) {
      return 0;
    }
    if (nowTime < end) {
      const remainingStart = Math.max(nowTime, start);
      const remainingDuration = end - remainingStart;
      if (remainingDuration <= 0) return 1;
      const intersection = Math.max(0, Math.min(nowTime + horizonHours * HOUR_MS, end) - remainingStart);
      const confidence = typeof resolution.confidence === "number" && Number.isFinite(resolution.confidence)
        ? Math.min(1, Math.max(0, resolution.confidence))
        : 1;
      return Math.min(1, Math.max(0, (intersection / remainingDuration) * confidence));
    }
    const overdueMs = nowTime - end;
    if (overdueMs <= TIBO_NOTICE_GRACE_MS) {
      return 1;
    }
    return 0;
  }

  const remainingStart = Math.max(nowTime, start);
  const remainingDuration = end - remainingStart;
  if (remainingDuration <= 0) return 0;
  const intersection = Math.max(0, Math.min(nowTime + horizonHours * HOUR_MS, end) - remainingStart);
  const confidence = typeof resolution.confidence === "number" && Number.isFinite(resolution.confidence)
    ? Math.min(1, Math.max(0, resolution.confidence))
    : 0;
  return Math.min(1, Math.max(0, (intersection / remainingDuration) * confidence));
}

/**
 * Returns the time-window CDF used when a resolved teaser reallocates
 * probability mass. This deliberately reuses the notice coverage semantics,
 * but treats the resolved window as a timing distribution rather than applying
 * the resolver's confidence as a second probability multiplier.
 */
export function getTemporalTeaserCdf(
  resolution: Pick<
    TiboTemporalResolution,
    "status" | "temporalPrecision" | "confidence" | "expectedStartAt" | "expectedEndAt"
  > & { isDeadline?: boolean; temporalExpression?: string | null } | null | undefined,
  now: Date,
  horizonHours: number,
) {
  if (!resolution || resolution.status !== "resolved") return null;
  const nowTime = now.getTime();
  const endTime = resolution.expectedEndAt
    ? Date.parse(resolution.expectedEndAt)
    : resolution.expectedStartAt
      ? Date.parse(resolution.expectedStartAt)
      : Number.NaN;
  if (!Number.isFinite(nowTime) || !Number.isFinite(endTime)) return null;
  if (endTime <= nowTime) return 0;

  const coverage = getTemporalNoticeCoverage(
    { ...resolution, confidence: 1 },
    now,
    horizonHours,
  );
  return coverage === null ? null : Math.max(0, Math.min(1, coverage));
}

/**
 * Timing weight for teaser signals. A resolved teaser follows the hinted
 * window instead of aging out from the post timestamp. After the window ends,
 * the effect fades through the existing eight-hour grace period.
 */
export function getTemporalTeaserCoverage(
  resolution: Pick<TiboTemporalResolution, "status" | "temporalPrecision" | "confidence" | "expectedStartAt" | "expectedEndAt"> | null | undefined,
  now: Date,
  horizonHours: number,
) {
  const coverage = getTemporalNoticeCoverage(resolution, now, horizonHours);
  if (coverage === null || !resolution?.expectedStartAt) return null;

  const nowTime = now.getTime();
  const start = Date.parse(resolution.expectedStartAt);
  const end = resolution.expectedEndAt ? Date.parse(resolution.expectedEndAt) : start;
  if (!Number.isFinite(nowTime) || !Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return null;
  }

  if (nowTime <= end) return coverage;

  const overdueMs = nowTime - end;
  if (overdueMs >= TIBO_NOTICE_GRACE_MS) return 0;

  const confidence = typeof resolution.confidence === "number" && Number.isFinite(resolution.confidence)
    ? Math.min(1, Math.max(0, resolution.confidence))
    : 0;
  return confidence * Math.max(0, 1 - overdueMs / TIBO_NOTICE_GRACE_MS);
}

export function isOverdueNoticePending(
  resolution: (Pick<
    TiboTemporalResolution,
    "status" | "temporalPrecision" | "expectedStartAt" | "expectedEndAt"
  > & {
    isDeadline?: boolean;
    temporalExpression?: string | null;
  }) | null | undefined,
  latestResetAt: string | Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!resolution || resolution.status !== "resolved") {
    return false;
  }
  const isDeadline = hasDeadlineSemantics(resolution);
  if (resolution.temporalPrecision !== "exact_time" && !isDeadline) {
    return false;
  }
  if (!resolution.expectedStartAt && !resolution.expectedEndAt) return false;
  const nowTime = now.getTime();
  if (!Number.isFinite(nowTime)) return false;

  const targetEnd = resolution.expectedEndAt
    ? Date.parse(resolution.expectedEndAt)
    : Date.parse(resolution.expectedStartAt!);
  if (!Number.isFinite(targetEnd)) return false;

  if (nowTime <= targetEnd || nowTime > targetEnd + TIBO_NOTICE_GRACE_MS) {
    return false;
  }
  return !isTemporalNoticeConsumedAtReset(resolution, latestResetAt);
}

export function isTemporalNoticeConsumedAtReset(
  resolution: (Pick<
    TiboTemporalResolution,
    "status" | "temporalPrecision" | "expectedStartAt" | "expectedEndAt"
  > & {
    isDeadline?: boolean;
    temporalExpression?: string | null;
    sourceStartAt?: string | null;
  }) | null | undefined,
  resetAt: string | Date | null | undefined,
) {
  if (!resetAt) return false;
  const resetTime = resetAt instanceof Date ? resetAt.getTime() : Date.parse(resetAt);
  if (!Number.isFinite(resetTime)) return false;
  if (
    !resolution ||
    resolution.status !== "resolved" ||
    !resolution.expectedStartAt ||
    !Number.isFinite(Date.parse(resolution.expectedStartAt))
  ) {
    return true;
  }

  const displayExpectedStart = Date.parse(resolution.expectedStartAt);
  const expectedEnd = resolution.expectedEndAt ? Date.parse(resolution.expectedEndAt) : displayExpectedStart;
  if (!Number.isFinite(displayExpectedStart) || !Number.isFinite(expectedEnd)) return false;

  const isDeadline = hasDeadlineSemantics(resolution);
  const sourceStart = resolution.sourceStartAt ? Date.parse(resolution.sourceStartAt) : Number.NaN;
  const expectedStart = isDeadline && Number.isFinite(sourceStart)
    ? sourceStart
    : displayExpectedStart;

  if (isDeadline) {
    if (resetTime < expectedStart) return false;
    return resetTime <= expectedEnd + TIBO_NOTICE_GRACE_MS;
  }
  if (resolution.temporalPrecision === "exact_time") {
    if (resetTime < expectedStart) {
      return expectedStart - resetTime <= TIBO_NOTICE_EARLY_CONSUMPTION_GRACE_MS;
    }
    return resetTime - expectedStart <= TIBO_NOTICE_GRACE_MS;
  }
  if (resetTime < expectedStart - TIBO_NOTICE_EARLY_CONSUMPTION_GRACE_MS) return false;
  return resetTime <= expectedEnd + TIBO_NOTICE_GRACE_MS;
}
