import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import test from "node:test";

import { NextRequest } from "next/server";

import { POST } from "../app/api/webhook/tibo/route";
import { getLocalRadarData } from "../lib/radar";
import { toPublicRadarSnapshot } from "../lib/radar/publicDto";
import { monitorRecoveryObservationsFor } from "./fixtures/monitorRecovery";
import { TARGET_TIBO_TWEET_CREATED_AT, TARGET_TIBO_TWEET_ID, TARGET_TIBO_TWEET_TEXT, TARGET_TIBO_TWEET_URL } from "./fixtures/tiboLongFormReset";
import { TIBO_APOLOGY_RESET_NOTICE } from "./fixtures/tiboApologyResetNotice";
import { TIBO_RESET_PROPAGATION_COMPLETION } from "./fixtures/tiboResetPropagationCompletion";
import deadlineReplyFixture from "./fixtures/tibo-deadline-window-reply-2026-10-22.json";

const ENV_KEYS = [
  "TIBO_WEBHOOK_SECRET",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "GEMINI_CLASSIFICATION_MODE",
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "GEMINI_TRANSLATION_MODE",
  "RESET_DISPLAY_NAME_CANDIDATE_MODE",
  "RESET_DISPLAY_NAME_CANDIDATE_ADOPTION_AT",
] as const;

function restoreEnvironment(previous: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>) {
  for (const key of ENV_KEYS) {
    const value = previous[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function buildRequest(overrides: Record<string, unknown> = {}) {
  const body = {
    tweetId: "2084000000000000200",
    text: "I reset usage limits for Codex.",
    tweetUrl: "https://x.com/thsottiaux/status/2084000000000000200",
    tweetCreatedAt: "2026-08-04T00:00:00.000Z",
    ...overrides,
  };
  return new NextRequest("http://localhost/api/webhook/tibo", {
    method: "POST",
    headers: {
      authorization: "Bearer test-webhook-secret",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function installGeminiClassificationMock(result: Record<string, unknown>, capturedPayloads?: unknown[]) {
  const originalHttpsRequest = https.request;
  https.request = ((...args: any[]) => {
    const callback = args[2] as (response: EventEmitter & { statusCode?: number }) => void;
    const request = new EventEmitter() as EventEmitter & {
      write: (body: string) => boolean;
      end: () => void;
    };
    request.write = (body: string) => {
      if (capturedPayloads) capturedPayloads.push(JSON.parse(body));
      return true;
    };
    request.end = () => {
      const response = new EventEmitter() as EventEmitter & { statusCode?: number };
      response.statusCode = 200;
      callback(response);
      queueMicrotask(() => {
        response.emit("data", JSON.stringify({
          candidates: [{
            content: {
              parts: [{ text: JSON.stringify(result) }],
            },
          }],
        }));
        response.emit("end");
      });
    };
    return request;
  }) as typeof https.request;

  return () => {
    https.request = originalHttpsRequest;
  };
}

function installTransientThenSuccessGeminiMock(result: Record<string, unknown>) {
  const originalHttpsRequest = https.request;
  let calls = 0;
  https.request = ((...args: any[]) => {
    const callback = args[2] as (response: EventEmitter & { statusCode?: number }) => void;
    const request = new EventEmitter() as EventEmitter & {
      write: (body: string) => boolean;
      end: () => void;
    };
    request.write = () => true;
    request.end = () => {
      calls += 1;
      const callNumber = calls;
      const response = new EventEmitter() as EventEmitter & { statusCode?: number };
      response.statusCode = callNumber === 1 ? 503 : 200;
      callback(response);
      queueMicrotask(() => {
        if (callNumber > 1) {
          response.emit("data", JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }],
          }));
        }
        response.emit("end");
      });
    };
    return request;
  }) as typeof https.request;

  return {
    restore: () => {
      https.request = originalHttpsRequest;
    },
    getCalls: () => calls,
  };
}

function installGeminiHttpErrorMock(statusCode = 503) {
  const originalHttpsRequest = https.request;
  https.request = ((...args: any[]) => {
    const callback = args[2] as (response: EventEmitter & { statusCode?: number }) => void;
    const request = new EventEmitter() as EventEmitter & {
      write: (body: string) => boolean;
      end: () => void;
    };
    request.write = () => true;
    request.end = () => {
      const response = new EventEmitter() as EventEmitter & { statusCode?: number };
      response.statusCode = statusCode;
      callback(response);
      queueMicrotask(() => response.emit("end"));
    };
    return request;
  }) as typeof https.request;

  return () => {
    https.request = originalHttpsRequest;
  };
}

function installSupabaseWebhookMock(requestBodies: unknown[]) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    const url = _input instanceof Request ? _input.url : String(_input);
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    const method = init?.method ?? "GET";
    if (url.includes("/rpc/claim_tibo_formal_adoption")) {
      const input = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      const now = new Date().toISOString();
      return new Response(JSON.stringify({
        status: "claimed_new",
        record: {
          id: "00000000-0000-0000-0000-000000000001",
          logical_post_id: input.p_logical_post_id,
          logical_post_tweet_ids: input.p_logical_post_tweet_ids,
          reset_event_key: input.p_reset_event_key,
          representative_tweet_id: input.p_representative_tweet_id,
          source_tweet_ids: input.p_source_tweet_ids,
          claim_source: input.p_claim_source,
          adopted_at: input.p_adopted_at,
          claimed_at: input.p_claimed_at ?? now,
          created_at: now,
          updated_at: now,
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: [], error: null }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  return () => {
    globalThis.fetch = originalFetch;
  };
}

function candidateSeedRecord(
  tweetId: string,
  candidateEventKind: "reset_execution" | "banked_distribution" = "reset_execution",
) {
  const now = "2026-09-08T00:00:00.000Z";
  return {
    candidate_id: "00000000-0000-0000-0000-000000000010",
    candidate_event_kind: candidateEventKind,
    notice_dedupe_key: `official-notice:${tweetId}`,
    official_notice_tweet_id: tweetId,
    logical_post_id: null,
    notice_tweet_ids: [tweetId],
    source_tweet_ids: [tweetId],
    source_snapshot_hash: null,
    input_hash: null,
    next_retry_at: null,
    ai_name_ja: null,
    ai_name_en: null,
    ai_name_zh: null,
    ai_confidence: null,
    ai_evidence: null,
    ai_reason: null,
    ai_flags: [],
    ai_model: null,
    ai_prompt_version: null,
    ai_input_mode: null,
    ai_status: "unprocessed",
    lifecycle_status: "provisional",
    generation_attempts: 0,
    last_generated_at: null,
    promoted_event_key: null,
    promoted_at: null,
    created_at: now,
    updated_at: now,
  };
}

function installCandidateSeedWebhookMock(
  requestBodies: unknown[],
  options: { seedError?: boolean } = {},
) {
  const originalFetch = globalThis.fetch;
  let seedWrites = 0;
  let geminiCalls = 0;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    if (url.includes("generativelanguage.googleapis.com")) geminiCalls += 1;
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    if (url.includes("/rpc/upsert_reset_display_name_candidate_seed")) {
      seedWrites += 1;
      if (options.seedError) {
        return new Response(JSON.stringify({ code: "PGRST_TEST", message: "seed unavailable" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      const body = init?.body ? JSON.parse(String(init.body)) as {
        p_seed?: {
          candidate_event_kind?: "reset_execution" | "banked_distribution";
          official_notice_tweet_id?: string;
        };
      } : {};
      const tweetId = body.p_seed?.official_notice_tweet_id ?? "2084000000000000200";
      const eventKind = body.p_seed?.candidate_event_kind ?? "reset_execution";
      return new Response(JSON.stringify(candidateSeedRecord(tweetId, eventKind)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: [], error: null }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  return {
    get seedWrites() { return seedWrites; },
    get geminiCalls() { return geminiCalls; },
    restore() { globalThis.fetch = originalFetch; },
  };
}

test("official notice webhook writes an identity-only candidate seed without AI work", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  process.env.RESET_DISPLAY_NAME_CANDIDATE_MODE = "seed";
  process.env.RESET_DISPLAY_NAME_CANDIDATE_ADOPTION_AT = "2026-08-01T00:00:00.000Z";
  const mock = installCandidateSeedWebhookMock(requestBodies);

  try {
    const response = await POST(buildRequest({
      tweetId: "2084000000000000200",
      text: "We will reset usage limits tomorrow.",
      tweetUrl: "https://x.com/thsottiaux/status/2084000000000000200",
      tweetCreatedAt: "2026-08-04T00:00:00.000Z",
    }));

    assert.equal(response.status, 200);
    assert.equal(mock.seedWrites, 1);
    assert.equal(mock.geminiCalls, 0);
    const seedBody = requestBodies.find((body): body is { p_seed: Record<string, unknown> } =>
      typeof body === "object" && body !== null && "p_seed" in body,
    );
    assert.ok(seedBody);
    assert.deepEqual(Object.keys(seedBody.p_seed).sort(), [
      "candidate_event_kind",
      "logical_post_id",
      "notice_tweet_ids",
      "official_notice_tweet_id",
      "source_tweet_ids",
    ]);
    assert.equal(seedBody.p_seed.candidate_event_kind, "reset_execution");
    assert.equal("expected_end_at" in seedBody.p_seed, false);
    assert.equal("scope" in seedBody.p_seed, false);
  } finally {
    mock.restore();
    restoreEnvironment(previous);
  }
});

test("candidate seed failure does not fail official notice handling", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  process.env.RESET_DISPLAY_NAME_CANDIDATE_MODE = "full";
  process.env.RESET_DISPLAY_NAME_CANDIDATE_ADOPTION_AT = "2026-08-01T00:00:00.000Z";
  const mock = installCandidateSeedWebhookMock(requestBodies, { seedError: true });

  try {
    const response = await POST(buildRequest({
      tweetId: "2084000000000000201",
      text: "We will reset usage limits tomorrow.",
      tweetUrl: "https://x.com/thsottiaux/status/2084000000000000201",
      tweetCreatedAt: "2026-08-04T00:00:00.000Z",
    }));

    assert.equal(response.status, 200);
    assert.equal(mock.seedWrites, 1);
    assert.equal(requestBodies.some((body: any) => body.tweet_id === "2084000000000000201"), true);
  } finally {
    mock.restore();
    restoreEnvironment(previous);
  }
});

test("candidate mode off and persisted tweet cutoff are fail-closed", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  try {
    process.env.RESET_DISPLAY_NAME_CANDIDATE_MODE = "off";
    process.env.RESET_DISPLAY_NAME_CANDIDATE_ADOPTION_AT = "2026-08-01T00:00:00.000Z";
    const offMock = installCandidateSeedWebhookMock([]);
    const offResponse = await POST(buildRequest({
      text: "We will reset usage limits tomorrow.",
    }));
    assert.equal(offResponse.status, 200);
    assert.equal(offMock.seedWrites, 0);
    offMock.restore();

    process.env.RESET_DISPLAY_NAME_CANDIDATE_MODE = "seed";
    process.env.RESET_DISPLAY_NAME_CANDIDATE_ADOPTION_AT = "2026-09-01T00:00:00.000Z";
    const cutoffMock = installCandidateSeedWebhookMock([]);
    const cutoffResponse = await POST(buildRequest({
      tweetId: "2084000000000000202",
      text: "We will reset usage limits tomorrow.",
      tweetUrl: "https://x.com/thsottiaux/status/2084000000000000202",
      tweetCreatedAt: "2026-08-04T00:00:00.000Z",
    }));
    assert.equal(cutoffResponse.status, 200);
    assert.equal(cutoffMock.seedWrites, 0);
    cutoffMock.restore();
  } finally {
    restoreEnvironment(previous);
  }
});

test("Tibo state SELECT failure fails closed before upsert or formal adoption", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  const fetchMethods: string[] = [];
  const infoMessages: unknown[][] = [];

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  globalThis.fetch = async (input, init) => {
    fetchMethods.push(init?.method ?? (input instanceof Request ? input.method : "GET"));
    return new Response(JSON.stringify({ code: "PGRST_TEST", message: "lookup failed" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };
  console.info = (...args: unknown[]) => {
    infoMessages.push(args);
  };

  try {
    const response = await POST(buildRequest());
    const body = await response.json();

    assert.equal(response.status, 503);
    assert.deepEqual(body, { error: "Tibo state lookup unavailable" });
    assert.deepEqual(fetchMethods, ["GET"]);
    assert.equal(infoMessages.length, 0);
    assert.equal(JSON.stringify(body).includes("test-service-role-key"), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
    restoreEnvironment(previous);
  }
});

test("webhook persists effective operational status without changing reset classification", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);

  try {
    const resetCompletionRaw = {
      signalType: "reset_executed",
      confidence: 0.98,
      temporalDirection: "completed_now",
      evidenceQuote: "Resets all propagated",
      reasonJa: "利用上限のリセットが反映されました。",
      resetTypeJa: null,
      teaserStrength: "none",
      teaserStrengthConfidence: 0.95,
      teaserStrengthEvidenceQuote: "Resets all propagated",
      teaserStrengthReasonJa: "完了報告です。",
      codexOperationalStatus: "recovered",
      codexOperationalConfidence: 0.9,
      codexOperationalEvidenceQuote: "Resets all propagated",
      codexOperationalReasonJa: "リセットが全アカウントに反映されました。",
    };
    const restoreResetGemini = installGeminiClassificationMock(resetCompletionRaw);
    try {
      const response = await POST(buildRequest({
        tweetId: TIBO_RESET_PROPAGATION_COMPLETION.tweetId,
        text: TIBO_RESET_PROPAGATION_COMPLETION.text,
        tweetUrl: TIBO_RESET_PROPAGATION_COMPLETION.tweetUrl,
        tweetCreatedAt: "2026-09-26T20:00:00.000Z",
      }));
      assert.equal(response.status, 200);
    } finally {
      restoreResetGemini();
    }

    const apologyRaw = {
      signalType: "reset_executed",
      confidence: 0.98,
      temporalDirection: "completed_now",
      evidenceQuote: "we’ll reset usage limits for all paid users",
      reasonJa: "全有料ユーザーの利用上限をリセットします。",
      resetTypeJa: "詫びリセット",
      teaserStrength: "none",
      teaserStrengthConfidence: 0.95,
      teaserStrengthEvidenceQuote: "we’ll reset usage limits for all paid users",
      teaserStrengthReasonJa: "具体的な告知です。",
      codexOperationalStatus: "recovered",
      codexOperationalConfidence: 0.9,
      codexOperationalEvidenceQuote: "we’re back in action",
      codexOperationalReasonJa: "一時的なサービス障害から復旧しました。",
    };
    const restoreApologyGemini = installGeminiClassificationMock(apologyRaw);
    try {
      const response = await POST(buildRequest({
        tweetId: TIBO_APOLOGY_RESET_NOTICE.tweetId,
        text: TIBO_APOLOGY_RESET_NOTICE.text,
        tweetUrl: TIBO_APOLOGY_RESET_NOTICE.tweetUrl,
        tweetCreatedAt: TIBO_APOLOGY_RESET_NOTICE.tweetCreatedAt,
      }));
      assert.equal(response.status, 200);
    } finally {
      restoreApologyGemini();
    }

    const persisted = (tweetId: string) => requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    const resetCompletionPayload = persisted(TIBO_RESET_PROPAGATION_COMPLETION.tweetId);
    const apologyPayload = persisted(TIBO_APOLOGY_RESET_NOTICE.tweetId);

    assert.ok(resetCompletionPayload);
    assert.equal(resetCompletionPayload.signal_type, "reset_executed");
    assert.equal(resetCompletionPayload.ai_signal_type, "reset_executed");
    assert.equal(resetCompletionPayload.ai_temporal_direction, "completed_now");
    assert.equal(resetCompletionPayload.codex_operational_status, "none");
    assert.equal(resetCompletionPayload.codex_operational_confidence, null);
    assert.equal(resetCompletionPayload.codex_operational_evidence_quote, null);
    assert.equal(resetCompletionPayload.codex_operational_reason_ja, null);
    assert.equal(resetCompletionPayload.codex_operational_expires_at, null);

    assert.ok(apologyPayload);
    assert.equal(apologyPayload.signal_type, "official_notice");
    assert.equal(apologyPayload.ai_reset_type_ja, "詫びリセット");
    assert.equal(apologyPayload.codex_operational_status, "recovered");
    assert.equal(apologyPayload.codex_operational_evidence_quote, "we’re back in action");
    assert.equal(apologyPayload.codex_operational_expires_at, "2026-09-26T02:07:13.000Z");
  } finally {
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("empty and whitespace-only source text are rejected before any database call", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ data: null, error: null }), { status: 200 });
  };

  try {
    for (const text of ["", "   \n\t"]) {
      const response = await POST(buildRequest({ text }));
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: "Invalid text" });
    }
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("duplicate source-context enrichment exits before classification, translation, edit lookup, and adoption", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const originalHttpsRequest = https.request;
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  let modelCalls = 0;
  let revisionHash = "";
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "test-model";
  process.env.GEMINI_TRANSLATION_MODE = "on";
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    requests.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (url.endsWith("/rest/v1/rpc/merge_tibo_source_context_enrichment")) {
      revisionHash = (requests.at(-1)?.body as Record<string, string>).p_revision_hash;
      return new Response(JSON.stringify({ status: "duplicate" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (new URL(url).pathname.endsWith("/rest/v1/tibo_signals") && method === "GET") {
      return new Response(JSON.stringify([{
        tweet_id: "2084000000000000200",
        text: "I reset usage limits for Codex.",
        tweet_url: "https://x.com/thsottiaux/status/2084000000000000200",
        tweet_created_at: "2026-08-04T00:00:00.000Z",
        verification_status: "auto_unverified",
        is_reply: true,
        reply_context_text: "Verified parent context",
        source_context_snapshot: { parent: {
          tweetId: "123456789012345678",
          tweetUrl: "https://x.com/parent_author/status/123456789012345678",
          authorHandle: "@parent_author",
          text: "Verified parent context",
        } },
        source_context_revision_hashes: [revisionHash],
        source_context_classified_revision_hashes: [revisionHash],
        source_context_generation: 0,
      }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ status: "duplicate" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  https.request = ((...args: any[]) => {
    modelCalls += 1;
    return originalHttpsRequest.apply(https, args as any);
  }) as typeof https.request;

  try {
    const response = await POST(buildRequest({
      kind: "source_context_enrichment",
      isReply: true,
      replyToHandles: ["@Parent_Author"],
      replyParentTweetId: "123456789012345678",
      replyParentTweetUrl: "https://x.com/Parent_Author/status/123456789012345678",
      replyContextText: "Verified parent context",
      sourceTimeline: "with_replies",
      detectedAt: "2026-10-18T01:00:00.000Z",
      clientRevisionHash: "not-trusted",
    }));

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, status: "duplicate" });
    assert.equal(modelCalls, 0);
    assert.equal(requests.length, 4);
    assert.equal(requests[0].url.endsWith("/rest/v1/rpc/merge_tibo_source_context_enrichment"), true);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[1].method, "GET");
    assert.equal(requests[2].method, "GET");
    assert.equal(requests[3].method, "GET");
    assert.equal(requests[3].url.includes("/rest/v1/tibo_signals"), true);
    const args = requests[0].body as Record<string, any>;
    assert.equal(args.p_tweet_id, "2084000000000000200");
    assert.equal(args.p_snapshot.parent.authorHandle, "@parent_author");
    assert.notEqual(args.p_revision_hash, "not-trusted");
    assert.match(args.p_revision_hash, /^[a-f0-9]{64}$/);
  } finally {
    globalThis.fetch = originalFetch;
    https.request = originalHttpsRequest;
    restoreEnvironment(previous);
  }
});

test("source-context schema failures are retryable and never fall through to legacy upsert", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  globalThis.fetch = async (input) => {
    urls.push(input instanceof Request ? input.url : String(input));
    return new Response(JSON.stringify({ code: "PGRST202", message: "function missing" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await POST(buildRequest({
      kind: "source_context_enrichment",
      isReply: true,
      replyToHandles: ["@parent"],
      replyParentTweetId: "123456789012345678",
      replyParentTweetUrl: "https://x.com/parent/status/123456789012345678",
      replyContextText: "parent",
    }));
    assert.equal(response.status, 503);
    assert.equal(urls.length, 1);
    assert.equal(urls[0].endsWith("/rest/v1/rpc/merge_tibo_source_context_enrichment"), true);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("long-form current reset announcement is accepted by the webhook", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const requestBodies: unknown[] = [];

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  globalThis.fetch = async (_input, init) => {
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    const method = init?.method ?? "GET";
    return new Response(JSON.stringify(method === "GET" ? null : []), {
      status: method === "GET" ? 200 : 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(buildRequest({
      tweetId: TARGET_TIBO_TWEET_ID,
      text: TARGET_TIBO_TWEET_TEXT,
      tweetUrl: TARGET_TIBO_TWEET_URL,
      tweetCreatedAt: TARGET_TIBO_TWEET_CREATED_AT,
    }));

    assert.notEqual(response.status, 400);
    assert.equal(response.status, 200);
    assert.equal(requestBodies.some((body: any) => body.tweet_id === TARGET_TIBO_TWEET_ID), true);
    const persistedBody = requestBodies.find(
      (body): body is { tweet_id: string; signal_type: string } =>
        typeof body === "object" &&
        body !== null &&
        "tweet_id" in body &&
        "signal_type" in body &&
        body.tweet_id === TARGET_TIBO_TWEET_ID,
    );
    assert.equal(persistedBody?.signal_type, "reset_executed");
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("context-only item receipt does not persist Gemini teaser as an effective teaser", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const requestBodies: unknown[] = [];

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  globalThis.fetch = async (_input, init) => {
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    const method = init?.method ?? "GET";
    if (method === "GET") {
      return new Response(JSON.stringify(null), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  const originalHttpsRequest = https.request;
  https.request = ((...args: any[]) => {
    const callback = args[2] as (response: EventEmitter & { statusCode?: number }) => void;
    const request = new EventEmitter() as EventEmitter & {
      write: (body: string) => boolean;
      end: () => void;
    };
    request.write = () => true;
    request.end = () => {
      const response = new EventEmitter() as EventEmitter & { statusCode?: number };
      response.statusCode = 200;
      callback(response);
      queueMicrotask(() => {
        response.emit("data", JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  signalType: "teaser",
                  confidence: 0.91,
                  temporalDirection: "unclear",
                  evidenceQuote: "me receiving this very important item",
                  reasonJa: "意味深な受領投稿です。",
                  resetTypeJa: null,
                  noticeToExecution: null,
                  teaserStrength: "strong",
                  teaserStrengthConfidence: 0.9,
                  teaserStrengthEvidenceQuote: "very important item",
                  teaserStrengthReasonJa: "強い匂わせです。",
                }),
              }],
            },
          }],
        }));
        response.emit("end");
      });
    };
    return request;
  }) as typeof https.request;

  try {
    const response = await POST(buildRequest({
      tweetId: "2089999999999999999",
      text: "me receiving this very important item",
      tweetUrl: "https://x.com/thsottiaux/status/2089999999999999999",
      tweetCreatedAt: "2026-08-19T05:03:00.000Z",
      isReply: true,
      replyToHandles: ["@someone"],
      replyContextText: "haven't used it yet, but I'll take a look. Codex for scale.",
      sourceTimeline: "with_replies",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "irrelevant");
    assert.equal(upsertBody.teaser_strength, "none");
    assert.equal(upsertBody.ai_signal_type, "teaser");
    assert.equal(upsertBody.ai_teaser_strength, "strong");
    assert.match(String(upsertBody.classification_reason), /context|文脈|物品/);
    const responseBody = await response.json();
    assert.equal(responseBody.signalType, "irrelevant");
    assert.equal(responseBody.teaserStrength, "none");
  } finally {
    https.request = originalHttpsRequest;
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("physical-item showcase is persisted as irrelevant while raw Gemini teaser is retained", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "teaser",
    confidence: 0.95,
    temporalDirection: "unclear",
    evidenceQuote: "Codex for scale",
    reasonJa: "物品の展示です。",
    teaserStrength: "strong",
    teaserStrengthConfidence: 0.95,
    teaserStrengthEvidenceQuote: "Codex for scale",
    teaserStrengthReasonJa: "強い匂わせです。",
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2090116476414136830",
      text: "It has not been used yet, but would you look at that. Codex for scale.",
      tweetUrl: "https://x.com/thsottiaux/status/2090116476414136830",
      tweetCreatedAt: "2026-08-19T17:52:30.000Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "irrelevant");
    assert.equal(upsertBody.teaser_strength, "none");
    assert.equal(upsertBody.ai_signal_type, "teaser");
    assert.equal(upsertBody.ai_teaser_strength, "strong");
    assert.equal(upsertBody.expected_start_at, null);
    assert.equal(upsertBody.expected_end_at, null);
    assert.equal(upsertBody.temporal_resolution_status, null);
    const responseBody = await response.json();
    assert.equal(responseBody.signalType, "irrelevant");
    assert.equal(responseBody.teaserStrength, "none");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("ambiguous future surprise keeps teaser classification and persists its hinted day window", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.97,
    temporalDirection: "future",
    evidenceQuote: "Little surprise for you tomorrow",
    reasonJa: "明日の予告です。",
    teaserStrength: "strong",
    teaserStrengthConfidence: 0.95,
    teaserStrengthEvidenceQuote: "surprise",
    teaserStrengthReasonJa: "強い匂わせです。",
    temporalExpression: "tomorrow",
    temporalKind: "relative_day",
    temporalPrecision: "day",
    relativeDayOffset: 1,
    temporalConfidence: 0.95,
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2087423996115681767",
      text: "I previously promised a reset for every 1M in additional active users for Codex, until 10M. We blew past that and have been silent since 10M. Little surprise for you tomorrow.",
      tweetUrl: "https://x.com/thsottiaux/status/2087423996115681767",
      tweetCreatedAt: "2026-08-19T00:00:00.000Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "teaser");
    assert.equal(upsertBody.teaser_strength, "strong");
    assert.equal(upsertBody.ai_signal_type, "official_notice");
    assert.equal(upsertBody.ai_teaser_strength, "strong");
    assert.equal(upsertBody.ai_temporal_expression, "tomorrow");
    assert.equal(upsertBody.temporal_expression, "tomorrow");
    assert.equal(upsertBody.temporal_kind, "relative_day");
    assert.equal(upsertBody.temporal_precision, "day");
    assert.equal(upsertBody.temporal_timezone, "America/Los_Angeles");
    assert.equal(upsertBody.expected_start_at, "2026-08-19T07:00:00.000Z");
    assert.equal(upsertBody.expected_end_at, "2026-08-20T07:00:00.000Z");
    assert.equal(upsertBody.temporal_resolution_status, "resolved");
    const responseBody = await response.json();
    assert.equal(responseBody.signalType, "teaser");
    assert.equal(responseBody.teaserStrength, "strong");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("an upcoming Codex update remains irrelevant without a context-safety promotion", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  const text = "Tomorrow we will bring back the 5h limit for Plus accounts across ChatGPT Work and Codex.";
  const tweetId = "2093000000000000001";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "irrelevant",
    confidence: 0.97,
    temporalDirection: "future",
    evidenceQuote: "Tomorrow we will bring back the 5h limit",
    reasonJa: "Codexの更新予告ですが、reset自体は明示されていません。",
    teaserStrength: "none",
    teaserStrengthConfidence: 0.97,
    teaserStrengthEvidenceQuote: null,
    teaserStrengthReasonJa: "resetの匂わせではありません。",
  });

  try {
    const response = await POST(buildRequest({
      tweetId,
      text,
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: "2026-08-27T00:00:00.000Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    assert.ok(upsertBody);
    assert.equal(upsertBody.signal_type, "irrelevant");
    assert.equal(upsertBody.teaser_strength, null);
    assert.equal(upsertBody.ai_signal_type, "irrelevant");
    assert.equal(upsertBody.ai_teaser_strength, "none");
    assert.equal(upsertBody.expected_start_at, null);
    assert.equal(upsertBody.expected_end_at, null);

    const responseBody = await response.json();
    assert.equal(responseBody.signalType, "irrelevant");
    assert.equal(responseBody.teaserStrength, "none");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("composite completion is saved as reset_executed with independent weak teaser metadata", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  const text = "Good Sunday. Reset has been propagated to accounts and we landed some fixes to usage for things mentioned yesterday as issues we found. You should feel a positive difference. More to come tomorrow and will keep communicating.";
  const tweetId = "2092000000000000001";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.98,
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    reasonJa: "完了報告と別の将来示唆を含む複合投稿です。",
    teaserStrength: "weak",
    teaserStrengthConfidence: 0.9,
    teaserStrengthEvidenceQuote: "More to come tomorrow",
    futureSignal: {
      signalType: "teaser",
      teaserStrength: "weak",
      confidence: 0.9,
      evidenceQuote: "More to come tomorrow",
      reasonJa: "完了後の追加予告ですが、次回resetの具体性は弱いです。",
      temporalDirection: "future",
    },
  });

  try {
    const response = await POST(buildRequest({
      tweetId,
      text,
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: "2026-08-24T00:07:43.201Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    assert.ok(upsertBody);
    assert.equal(upsertBody.signal_type, "reset_executed");
    assert.equal(upsertBody.rule_signal_type, "reset_executed");
    assert.equal(upsertBody.teaser_strength, null);
    assert.equal(upsertBody.ai_teaser_strength, "weak");
    const secondarySignal = upsertBody.secondary_signal as Record<string, unknown>;
    assert.equal(secondarySignal.signalType, "teaser");
    assert.equal(secondarySignal.teaserStrength, "weak");
    assert.equal(secondarySignal.evidenceQuote, "More to come tomorrow");
    assert.equal(upsertBody.ai_temporal_direction, "completed_now");
    assert.equal(upsertBody.ai_evidence_quote, "Reset has been propagated to accounts");
    assert.equal(upsertBody.expected_start_at, null);
    assert.equal(upsertBody.temporal_resolution_status, null);

    const responseBody = await response.json();
    assert.equal(responseBody.signalType, "reset_executed");
    assert.equal(responseBody.teaserStrength, "weak");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("composite completion with timed teaser secondary signal retains resolved expected_start_at and expected_end_at", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  const text = "Good Sunday. Reset has been propagated to accounts. Might press the reset button again tomorrow.";
  const tweetId = "2092000000000000002";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.98,
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    reasonJa: "完了報告と明日の追加リセット示唆を含む複合投稿です。",
    teaserStrength: "strong",
    teaserStrengthConfidence: 0.95,
    teaserStrengthEvidenceQuote: "Might press the reset button again tomorrow",
    futureSignal: {
      signalType: "teaser",
      teaserStrength: "strong",
      confidence: 0.95,
      evidenceQuote: "Might press the reset button again tomorrow",
      reasonJa: "明日の追加リセット予告です。",
      temporalDirection: "future",
      temporalExpression: "tomorrow",
      temporalKind: "relative_day",
      temporalPrecision: "day",
      relativeDayOffset: 1,
      temporalConfidence: 0.95,
    },
  });

  try {
    const response = await POST(buildRequest({
      tweetId,
      text,
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: "2026-08-24T00:07:43.201Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    assert.ok(upsertBody);
    assert.equal(upsertBody.signal_type, "reset_executed");
    const secondarySignal = upsertBody.secondary_signal as Record<string, unknown>;
    assert.ok(secondarySignal);
    assert.equal(secondarySignal.signalType, "teaser");
    assert.equal(secondarySignal.teaserStrength, "strong");
    const temporal = secondarySignal.temporal as Record<string, unknown> | null;
    assert.ok(temporal, "Secondary signal should have resolved temporal schedule");
    assert.equal(temporal.status, "resolved");
    assert.ok(temporal.expectedStartAt, "Should have expectedStartAt");
    assert.ok(temporal.expectedEndAt, "Should have expectedEndAt");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("generic account-wide completion cannot create a formal reset from a Gemini execution result", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  const tweetId = "2108040921044639779";
  const text = "Confirmed landed across all accounts. How are we doing so far?";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const baseFetch = globalThis.fetch;
  const fetchUrls: string[] = [];
  globalThis.fetch = async (input, init) => {
    fetchUrls.push(input instanceof Request ? input.url : String(input));
    return baseFetch(input, init);
  };
  const restoreGemini = installGeminiClassificationMock({
    signalType: "reset_executed",
    confidence: 0.98,
    temporalDirection: "completed_now",
    evidenceQuote: "Confirmed landed across all accounts",
    reasonJa: "全アカウントへの適用が完了しました。",
    teaserStrength: "none",
    teaserStrengthConfidence: 0.98,
    teaserStrengthEvidenceQuote: null,
  });

  try {
    const response = await POST(buildRequest({
      tweetId,
      text,
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: "2026-10-07T23:00:00.000Z",
    }));

    assert.equal(response.status, 200);
    const payload = requestBodies.find((body) =>
      typeof body === "object" && body !== null &&
      (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    assert.ok(payload);
    assert.equal(payload.signal_type, "irrelevant");
    assert.equal(payload.ai_signal_type, "reset_executed");
    assert.equal(payload.ai_confidence, 0.98);
    assert.equal(payload.ai_temporal_direction, "completed_now");
    assert.equal(payload.expected_start_at, null);
    assert.equal(payload.expected_end_at, null);
    assert.equal(payload.temporal_resolution_status, null);
    assert.equal(fetchUrls.some((url) => url.includes("/rpc/claim_tibo_formal_adoption")), false);
    assert.equal(fetchUrls.some((url) => url.includes("reset_execution_estimates")), false);

    const responseBody = await response.json();
    assert.equal(responseBody.signalType, "irrelevant");
    assert.equal(responseBody.formalAdoption?.newlyAdopted, false);
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("future all-paid-user reset notices persist without formal adoption when Gemini is off or fails", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  const tweetText = "We plan to reset all paid users' usage limits at 10:00 UTC on Thursday, October 22.";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const baseFetch = globalThis.fetch;
  const fetchUrls: string[] = [];
  globalThis.fetch = async (input, init) => {
    fetchUrls.push(input instanceof Request ? input.url : String(input));
    return baseFetch(input, init);
  };
  let restoreGemini: (() => void) | null = null;

  try {
    process.env.GEMINI_CLASSIFICATION_MODE = "primary";
    process.env.GEMINI_API_KEY = "test-gemini-key";
    process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
    restoreGemini = installGeminiHttpErrorMock(503);

    const failedResponse = await POST(buildRequest({
      tweetId: "2100000000000000010",
      text: tweetText,
      tweetUrl: "https://x.com/thsottiaux/status/2100000000000000010",
      tweetCreatedAt: "2026-10-21T00:00:00.000Z",
    }));

    assert.equal(failedResponse.status, 200);
    const failedPayload = requestBodies.find((body) =>
      typeof body === "object" && body !== null &&
      (body as Record<string, unknown>).tweet_id === "2100000000000000010",
    ) as Record<string, unknown> | undefined;
    assert.ok(failedPayload);
    assert.equal(failedPayload.signal_type, "official_notice");
    assert.equal(failedPayload.rule_signal_type, "official_notice");
    assert.equal(failedPayload.ai_classification_status, "api_error");
    assert.equal(failedPayload.classification_source, "rule_fallback");
    assert.equal(fetchUrls.some((url) => url.includes("/rpc/claim_tibo_formal_adoption")), false);
    const failedBody = await failedResponse.json();
    assert.equal(failedBody.signalType, "official_notice");
    assert.equal(failedBody.formalAdoption?.newlyAdopted, false);

    restoreGemini();
    restoreGemini = null;
    process.env.GEMINI_CLASSIFICATION_MODE = "off";
    const offResponse = await POST(buildRequest({
      tweetId: "2100000000000000011",
      text: tweetText,
      tweetUrl: "https://x.com/thsottiaux/status/2100000000000000011",
      tweetCreatedAt: "2026-10-21T00:00:00.000Z",
    }));

    assert.equal(offResponse.status, 200);
    const offPayload = requestBodies.find((body) =>
      typeof body === "object" && body !== null &&
      (body as Record<string, unknown>).tweet_id === "2100000000000000011",
    ) as Record<string, unknown> | undefined;
    assert.ok(offPayload);
    assert.equal(offPayload.signal_type, "official_notice");
    assert.equal(offPayload.classification_source, "rule");
    assert.equal(fetchUrls.some((url) => url.includes("/rpc/claim_tibo_formal_adoption")), false);
    const offBody = await offResponse.json();
    assert.equal(offBody.signalType, "official_notice");
    assert.equal(offBody.formalAdoption?.newlyAdopted, false);
  } finally {
    restoreGemini?.();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("BANKED delivery completion cannot create a second forced-reset history row", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  const tweetId = "2108080000000000001";
  const text = "BANKED reset credits have now been distributed to all paid users.";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const baseFetch = globalThis.fetch;
  const fetchUrls: string[] = [];
  globalThis.fetch = async (input, init) => {
    fetchUrls.push(input instanceof Request ? input.url : String(input));
    return baseFetch(input, init);
  };
  const restoreGemini = installGeminiClassificationMock({
    signalType: "reset_executed",
    confidence: 0.99,
    temporalDirection: "completed_now",
    evidenceQuote: "BANKED reset credits have now been distributed",
    reasonJa: "BANKEDリセット権の配布完了です。",
    teaserStrength: "none",
    teaserStrengthConfidence: 0.99,
    teaserStrengthEvidenceQuote: null,
  });

  try {
    const response = await POST(buildRequest({
      tweetId,
      text,
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: "2026-10-08T00:00:00.000Z",
    }));

    assert.equal(response.status, 200);
    const payload = requestBodies.find((body) =>
      typeof body === "object" && body !== null &&
      (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    assert.ok(payload);
    assert.equal(payload.signal_type, "irrelevant");
    assert.equal(payload.ai_signal_type, "reset_executed");
    assert.equal(fetchUrls.some((url) => url.includes("/rpc/claim_tibo_formal_adoption")), false);
    assert.equal(fetchUrls.some((url) => url.includes("reset_execution_estimates")), false);
    assert.equal(fetchUrls.some((url) => url.includes("formal_tibo_adoptions")), false);
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("explicit secondary none is stored as raw AI provenance for later manual review", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  const tweetId = "2091688655828246890";
  const text = "Good Sunday. Reset has been propagated to accounts and we landed some fixes to usage for things mentioned yesterday as issues we found. You should feel a positive difference. More to come tomorrow and will keep communicating.";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "reset_executed",
    confidence: 1,
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    reasonJa: "完了済みのresetです。",
    teaserStrength: "none",
    teaserStrengthConfidence: 1,
    teaserStrengthEvidenceQuote: null,
    futureSignal: {
      signalType: "none",
      teaserStrength: null,
      confidence: 1,
      evidenceQuote: null,
      reasonJa: "翌日の追加更新であり、次回resetの予告ではありません。",
      temporalDirection: "future",
    },
  });

  try {
    const response = await POST(buildRequest({
      tweetId,
      text,
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: "2026-08-23T23:37:43.201Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    assert.ok(upsertBody);
    assert.deepEqual(upsertBody.secondary_signal, {
      signalType: "none",
      teaserStrength: null,
      confidence: 1,
      evidenceQuote: null,
      reasonJa: "翌日の追加更新であり、次回resetの予告ではありません。",
      expiresAt: "2026-08-24T23:37:43.201Z",
      temporal: null,
    });
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("webhook reclassification updates secondary AI fields but preserves a manual weak override", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const requestBodies: unknown[] = [];
  const tweetId = "2091688655828246890";
  const text = "Good Sunday. Reset has been propagated to accounts and we landed some fixes to usage for things mentioned yesterday as issues we found. You should feel a positive difference. More to come tomorrow and will keep communicating.";
  const existingSecondary = {
    signalType: "none",
    teaserStrength: null,
    confidence: 1,
    evidenceQuote: null,
    reasonJa: "AIは一般的な追加更新と判定しました。",
    manualOverride: {
      source: "manual",
      signalType: "teaser",
      teaserStrength: "weak",
      reasonJa: "手動確認: 完了済みreset後の次回resetを弱く示唆するsecondary teaserとして補正。",
      reviewedAt: "2026-08-24T10:00:00.000Z",
    },
  };

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreGemini = installGeminiClassificationMock({
    signalType: "reset_executed",
    confidence: 0.98,
    temporalDirection: "completed_now",
    evidenceQuote: "Reset has been propagated to accounts",
    reasonJa: "完了済みのresetです。",
    teaserStrength: "none",
    teaserStrengthConfidence: 1,
    teaserStrengthEvidenceQuote: null,
    futureSignal: {
      signalType: "teaser",
      teaserStrength: "strong",
      confidence: 0.95,
      evidenceQuote: "More to come tomorrow",
      reasonJa: "次の展開を強く示唆しています。",
      temporalDirection: "future",
    },
  });
  globalThis.fetch = async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const url = input instanceof Request ? input.url : String(input);
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    if (method === "GET" && url.includes("/tibo_signals")) {
      const signal = {
        tweet_id: tweetId,
        text,
        tweet_url: `https://x.com/thsottiaux/status/${tweetId}`,
        tweet_created_at: "2026-08-23T23:37:43.201Z",
        detected_at: "2026-08-24T00:00:00.000Z",
        expires_at: "2026-08-25T00:00:00.000Z",
        signal_type: "reset_executed",
        confidence: 0.98,
        classification_reason: "完了済みのresetです。",
        verification_status: "auto_unverified",
        classification_source: "gemini",
        teaser_strength: null,
        secondary_signal: existingSecondary,
        is_reply: false,
        reply_to_handles: null,
        reply_context_text: null,
        source_timeline: "profile",
        translated_text_ja: null,
        translated_text_zh: null,
        ai_teaser_strength: "none",
        ai_teaser_strength_confidence: 1,
        ai_teaser_strength_evidence_quote: null,
        ai_teaser_strength_reason_ja: "AIは追加更新と判定しました。",
        logical_post_id: tweetId,
        edit_history_tweet_ids: [tweetId],
        edit_version: 1,
        edit_metadata_source: "none",
        source_context_revision_hashes: [],
      };
      return new Response(JSON.stringify(url.includes("tweet_id=in.") ? [signal] : signal), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/rpc/claim_tibo_formal_adoption")) {
      const input = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      const now = new Date().toISOString();
      return new Response(JSON.stringify({
        status: "claimed_new",
        record: {
          id: "00000000-0000-0000-0000-000000000001",
          logical_post_id: input.p_logical_post_id,
          logical_post_tweet_ids: input.p_logical_post_tweet_ids,
          reset_event_key: input.p_reset_event_key,
          representative_tweet_id: input.p_representative_tweet_id,
          source_tweet_ids: input.p_source_tweet_ids,
          claim_source: input.p_claim_source,
          adopted_at: input.p_adopted_at,
          claimed_at: input.p_claimed_at ?? now,
          created_at: now,
          updated_at: now,
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "PATCH") {
      return new Response(JSON.stringify([{
        tweet_id: tweetId,
        source_context_revision_hashes: [],
      }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "POST") {
      return new Response(JSON.stringify([]), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(buildRequest({
      tweetId,
      text,
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: "2026-08-23T23:37:43.201Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown> | undefined;
    assert.ok(upsertBody);
    const secondarySignal = upsertBody.secondary_signal as Record<string, any>;
    assert.equal(secondarySignal.signalType, "teaser");
    assert.equal(secondarySignal.teaserStrength, "strong");
    assert.equal(secondarySignal.manualOverride.teaserStrength, "weak");
    assert.equal(secondarySignal.manualOverride.source, "manual");
  } finally {
    restoreGemini();
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("source clock fallback resolves an official 14pm PST tomorrow notice when Gemini omits temporal fields", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.98,
    temporalDirection: "future",
    evidenceQuote: "Reset will land around 14pm PST tomorrow.",
    reasonJa: "明日の予告です。",
    noticeToExecution: "tomorrow around 14pm PST",
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2091412393368945027",
      text: "Reset will land around 14pm PST tomorrow.",
      tweetUrl: "https://x.com/thsottiaux/status/2091412393368945027",
      tweetCreatedAt: "2026-08-23T06:29:05.000Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "official_notice");
    assert.equal(upsertBody.ai_temporal_kind, null);
    assert.equal(upsertBody.ai_temporal_precision, null);
    assert.equal(upsertBody.ai_temporal_timezone, null);
    assert.equal(upsertBody.temporal_kind, "relative_day");
    assert.equal(upsertBody.temporal_precision, "exact_time");
    assert.equal(upsertBody.temporal_timezone, "PST");
    assert.equal(upsertBody.temporal_resolution_source, "deterministic");
    assert.equal(upsertBody.expected_start_at, "2026-08-23T22:00:00.000Z");
    assert.equal(upsertBody.expected_end_at, "2026-08-23T22:00:00.000Z");
    assert.equal(upsertBody.temporal_resolution_status, "resolved");
    assert.equal(upsertBody.temporal_resolution_version, "tibo-temporal-v10");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("persists the source-relative day schedule while retaining Gemini temporal audit fields", async () => {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]])) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.99,
    temporalDirection: "future",
    evidenceQuote: "Today is reset day; it lands at 18:00 UTC.",
    reasonJa: "本日の18:00 UTCにリセットが実施される予告です。",
    noticeTimingStatus: "known",
    noticeToExecution: "18:00 UTC",
    temporalExpression: "18:00 UTC",
    temporalKind: "absolute",
    temporalPrecision: "exact_time",
    explicitDateParts: { year: null, month: 10, day: 26 },
    explicitTimeParts: { hour: 18, minute: 0 },
    explicitTimezone: "UTC",
    temporalConfidence: 0.98,
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "910000000000002005",
      text: "Today is reset day; it lands at 18:00 UTC.",
      tweetUrl: "https://x.com/thsottiaux/status/910000000000002005",
      tweetCreatedAt: "2026-10-10T17:00:00.000Z",
    }));

    assert.equal(response.status, 200, await response.clone().text());
    const body = requestBodies[0] as Record<string, unknown>;
    assert.equal(body.signal_type, "official_notice");
    assert.equal(body.ai_temporal_expression, "18:00 UTC");
    assert.equal(body.ai_temporal_kind, "absolute");
    assert.equal(body.ai_temporal_timezone, "UTC");
    assert.equal(body.temporal_kind, "relative_day");
    assert.equal(body.temporal_precision, "exact_time");
    assert.equal(body.temporal_timezone, "UTC");
    assert.equal(body.temporal_resolution_source, "merged");
    assert.equal(body.expected_start_at, "2026-10-10T18:00:00.000Z");
    assert.equal(body.expected_end_at, "2026-10-10T18:00:00.000Z");
    assert.equal(body.temporal_resolution_status, "resolved");
    assert.equal(body.temporal_resolution_version, "tibo-temporal-v10");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("persists a source-grounded EOD deadline while retaining Gemini temporal audit fields", async () => {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]])) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice", confidence: 0.98, temporalDirection: "future",
    temporalExpression: "by EOD", temporalKind: "daypart", temporalPrecision: "daypart",
    daypart: null, temporalConfidence: 0.9, evidenceQuote: "Global reset by EOD.",
    reasonJa: "本日中に実施される予告です。", noticeToExecution: "by EOD",
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2109045392684032299",
      text: "Global reset by EOD. May the tokens do good things for you.",
      tweetUrl: "https://x.com/thsottiaux/status/2109045392684032299",
      tweetCreatedAt: "2026-10-10T22:16:20.000Z",
    }));
    assert.equal(response.status, 200);
    const body = requestBodies[0] as Record<string, unknown>;
    assert.equal(body.signal_type, "official_notice");
    assert.equal(body.ai_temporal_expression, "by EOD");
    assert.equal(body.ai_temporal_kind, "daypart");
    assert.equal(body.temporal_resolution_source, "merged");
    assert.equal(body.temporal_kind, "daypart");
    assert.equal(body.temporal_precision, "daypart");
    assert.equal(body.temporal_timezone, "America/Los_Angeles");
    assert.equal(body.expected_start_at, "2026-10-10T22:16:20.000Z");
    assert.equal(body.expected_end_at, "2026-10-11T07:00:00.000Z");
    assert.equal(body.temporal_resolution_status, "resolved");
    assert.equal(body.temporal_resolution_version, "tibo-temporal-v10");
    assert.equal(body.expires_at, "2026-10-11T15:00:00.000Z");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("resolves and stores EOD notices when Gemini is off or returns an API error", async () => {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]])) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  let restoreGemini: (() => void) | null = null;

  try {
    process.env.GEMINI_CLASSIFICATION_MODE = "off";
    const base = {
      text: "Global reset by EOD. May the tokens do good things for you.",
      tweetCreatedAt: "2026-10-10T22:16:20.000Z",
    };
    let response = await POST(buildRequest({ ...base, tweetId: "2109045392684032299" }));
    assert.equal(response.status, 200);
    let body = requestBodies.find((item): item is Record<string, unknown> => (item as Record<string, unknown>).tweet_id === "2109045392684032299");
    assert.ok(body);
    assert.equal(body.signal_type, "official_notice");
    assert.equal(body.classification_source, "rule");
    assert.equal(body.expected_start_at, "2026-10-10T22:16:20.000Z");
    assert.equal(body.expected_end_at, "2026-10-11T07:00:00.000Z");
    assert.equal(body.expires_at, "2026-10-11T15:00:00.000Z");

    process.env.GEMINI_CLASSIFICATION_MODE = "primary";
    process.env.GEMINI_API_KEY = "test-gemini-key";
    process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
    restoreGemini = installGeminiHttpErrorMock(503);
    response = await POST(buildRequest({ ...base, tweetId: "2109045392684032300" }));
    assert.equal(response.status, 200);
    body = requestBodies.find((item): item is Record<string, unknown> => (item as Record<string, unknown>).tweet_id === "2109045392684032300");
    assert.ok(body);
    assert.equal(body.signal_type, "official_notice");
    assert.equal(body.ai_classification_status, "api_error");
    assert.equal(body.classification_source, "rule_fallback");
    assert.equal(body.expected_start_at, "2026-10-10T22:16:20.000Z");
    assert.equal(body.expected_end_at, "2026-10-11T07:00:00.000Z");
    assert.equal(body.expires_at, "2026-10-11T15:00:00.000Z");
  } finally {
    restoreGemini?.();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("accepted concealed teaser persists its own today window without becoming an official notice", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "teaser",
    confidence: 0.85,
    temporalDirection: "unclear",
    evidenceQuote: "all good news",
    reasonJa: "近いイベントと秘匿された発表を合わせた匂わせです。",
    teaserStrength: "strong",
    teaserStrengthConfidence: 0.85,
    teaserStrengthEvidenceQuote: "kept it all under wraps",
    teaserStrengthReasonJa: "発表を意図的に秘匿しています。",
    temporalExpression: "today",
    temporalKind: "relative_day",
    temporalPrecision: "day",
    relativeDayOffset: 0,
    temporalConfidence: 0.9,
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2104838506363408740",
      text: "That was yesterday, today is DevDay. And it's all good news. I'm surprised we've kept it all under wraps.",
      tweetUrl: "https://x.com/thsottiaux/status/2104838506363408740",
      tweetCreatedAt: "2026-09-29T07:39:40.000Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === "2104838506363408740",
    ) as Record<string, unknown> | undefined;
    assert.ok(upsertBody);
    assert.equal(upsertBody.signal_type, "teaser");
    assert.equal(upsertBody.teaser_strength, "strong");
    assert.equal(upsertBody.ai_teaser_strength, "strong");
    assert.equal(upsertBody.ai_temporal_direction, "unclear");
    assert.equal(upsertBody.ai_temporal_expression, "today");
    assert.equal(upsertBody.ai_temporal_kind, "relative_day");
    assert.equal(upsertBody.ai_temporal_precision, "day");
    assert.equal(upsertBody.temporal_expression, "today");
    assert.equal(upsertBody.temporal_kind, "relative_day");
    assert.equal(upsertBody.temporal_precision, "day");
    assert.equal(upsertBody.temporal_timezone, "America/Los_Angeles");
    assert.equal(upsertBody.temporal_resolution_source, "gemini");
    assert.equal(upsertBody.expected_start_at, "2026-09-29T07:00:00.000Z");
    assert.equal(upsertBody.expected_end_at, "2026-09-30T07:00:00.000Z");
    assert.equal(upsertBody.temporal_resolution_status, "resolved");
    assert.equal(upsertBody.temporal_resolution_version, "tibo-temporal-v10");
    assert.equal(upsertBody.codex_operational_status, null);
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("official notice deadline resolves source midnight and expires after the deadline grace period", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.98,
    temporalDirection: "future",
    evidenceQuote: "A reset is also landing by midnight today.",
    reasonJa: "本日中のリセット予告です。",
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2098612714704891959",
      text: "A reset is also landing by midnight today.",
      tweetUrl: "https://x.com/thsottiaux/status/2098612714704891959",
      tweetCreatedAt: "2026-09-12T03:20:36.000Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "official_notice");
    assert.equal(upsertBody.temporal_kind, "relative_day");
    assert.equal(upsertBody.temporal_precision, "range");
    assert.equal(upsertBody.temporal_timezone, "America/Los_Angeles");
    assert.equal(upsertBody.expected_start_at, "2026-09-12T03:20:36.000Z");
    assert.equal(upsertBody.expected_end_at, "2026-09-12T07:00:00.000Z");
    assert.equal(upsertBody.temporal_resolution_status, "resolved");
    assert.equal(upsertBody.expires_at, "2026-09-12T15:00:00.000Z");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

const validatedSelfReplyDeadlineScenarios = [
  {
    name: "original three-hour estimate",
    createdAt: deadlineReplyFixture.reply.createdAt,
    detectedAt: "2026-10-22T06:56:00.000Z",
    text: deadlineReplyFixture.reply.text,
    temporalExpression: "tomorrow before 10am PST",
    relativeDayOffset: 1,
    hour: 10,
    expectedStartAt: "2026-10-22T15:00:00.000Z",
    expectedEndAt: "2026-10-22T18:00:00.000Z",
    calculationNow: "2026-10-22T10:00:00.000Z",
    resetAt: "2026-10-22T10:00:00.000Z",
    completionNow: "2026-10-22T10:05:00.000Z",
    noticeToExecution: "3 hours 4 minutes",
  },
  {
    name: "short deadline clamps to reply creation",
    createdAt: "2026-10-22T08:30:00.000Z",
    detectedAt: "2026-10-22T08:30:30.000Z",
    text: "Lands today before 2am PST.",
    temporalExpression: "today before 2am PST",
    relativeDayOffset: 0,
    hour: 2,
    expectedStartAt: "2026-10-22T08:30:00.000Z",
    expectedEndAt: "2026-10-22T10:00:00.000Z",
    calculationNow: "2026-10-22T08:40:00.000Z",
    resetAt: "2026-10-22T09:00:00.000Z",
    completionNow: "2026-10-22T09:05:00.000Z",
    noticeToExecution: "30 minutes",
  },
  {
    name: "standalone explicit deadline in a self-reply to a greeting",
    standalone: true,
    createdAt: "2026-10-22T08:30:00.000Z",
    detectedAt: "2026-10-22T08:30:30.000Z",
    text: "Reset lands before 2am PST today. Hope you have a fabulous day.",
    temporalExpression: "before 2am PST today",
    relativeDayOffset: 0,
    hour: 2,
    expectedStartAt: "2026-10-22T08:30:00.000Z",
    expectedEndAt: "2026-10-22T10:00:00.000Z",
    calculationNow: "2026-10-22T08:40:00.000Z",
    resetAt: "2026-10-22T09:00:00.000Z",
    completionNow: "2026-10-22T09:05:00.000Z",
    noticeToExecution: "30 minutes",
  },
] as const;

for (const scenario of validatedSelfReplyDeadlineScenarios) {
test(`a validated self-reply keeps source context through its deadline and completion (${scenario.name})`, async () => {
  const fixture = {
    ...deadlineReplyFixture,
    parent: {...deadlineReplyFixture.parent, text: "standalone" in scenario ? "Merry Christmas" : deadlineReplyFixture.parent.text},
    reply: {
      ...deadlineReplyFixture.reply,
      createdAt: scenario.createdAt,
      text: scenario.text,
    },
  };
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const requestBodies: unknown[] = [];
  const geminiPayloads: unknown[] = [];
  const mutatedTweetIds: string[] = [];
  let storedSnapshot: Record<string, unknown> | null = null;
  let revisionHash: string | null = null;
  const manualParentStartAt = "2026-10-22T09:30:00.000Z";

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (body !== null) requestBodies.push(body);
    if (method === "PATCH" && url.includes("/rest/v1/tibo_signals")) {
      const targetTweetId = new URL(url).searchParams.get("tweet_id")?.replace(/^eq\./, "");
      if (targetTweetId) mutatedTweetIds.push(targetTweetId);
    }

    if (url.includes("/rpc/merge_tibo_source_context_enrichment")) {
      const rpcBody = body as { p_snapshot?: Record<string, unknown>; p_revision_hash?: string };
      storedSnapshot = rpcBody.p_snapshot ?? null;
      revisionHash = rpcBody.p_revision_hash ?? null;
      return new Response(JSON.stringify({ status: "applied" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.includes("/rest/v1/tibo_signals")) {
      if (method === "GET") {
        const query = new URL(url).searchParams.get("tweet_id")?.replace(/^eq\./, "");
        if (query === fixture.reply.tweetId) {
          return new Response(JSON.stringify([{
            tweet_id: fixture.reply.tweetId,
            text: fixture.reply.text,
            tweet_url: fixture.reply.tweetUrl,
            tweet_created_at: fixture.reply.createdAt,
            verification_status: "auto_unverified",
            is_reply: true,
            reply_context_text: fixture.parent.text,
            source_context_snapshot: storedSnapshot,
            source_context_revision_hashes: revisionHash ? [revisionHash] : [],
            source_context_classified_revision_hashes: [],
            source_context_generation: 1,
          }]), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (query === fixture.parent.tweetId) {
          return new Response(JSON.stringify([{
            tweet_id: fixture.parent.tweetId,
            text: fixture.parent.text,
            tweet_url: fixture.parent.tweetUrl,
            tweet_created_at: fixture.parent.createdAt,
            verification_status: "confirmed",
            classification_source: "manual",
            is_reply: false,
            expected_start_at: manualParentStartAt,
            expected_end_at: "2026-10-22T12:30:00.000Z",
            source_context_snapshot: null,
            source_context_revision_hashes: [],
            source_context_classified_revision_hashes: [],
            source_context_generation: 0,
          }]), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (method === "PATCH") {
        return new Response(JSON.stringify([{ tweet_id: fixture.reply.tweetId }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), { status: 201, headers: { "content-type": "application/json" } });
    }

    return new Response(JSON.stringify(method === "GET" ? [] : { data: [], error: null }), {
      status: method === "GET" ? 200 : 201,
      headers: { "content-type": "application/json" },
    });
  };

  const aiResult = {
    signalType: "official_notice",
    confidence: 0.95,
    temporalDirection: "future",
    evidenceQuote: fixture.reply.text,
    reasonJa: "検証済みの親投稿に続くリセット期限の返信です。",
    noticeTimingStatus: "known",
    contextualResetAssessment: "standalone" in scenario ? "not_applicable" : "same_global_reset",
    contextualResetTweetId: "standalone" in scenario ? null : fixture.parent.tweetId,
    temporalExpression: scenario.temporalExpression,
    temporalKind: "relative_day",
    temporalPrecision: "range",
    relativeDayOffset: scenario.relativeDayOffset,
    explicitTimeParts: { hour: scenario.hour, minute: 0 },
    explicitTimezone: "PST",
    temporalConfidence: 0.95,
  };
  const restoreGemini = installGeminiClassificationMock(aiResult, geminiPayloads);

  try {
    const response = await POST(buildRequest({
      kind: "source_context_enrichment",
      tweetId: fixture.reply.tweetId,
      text: fixture.reply.text,
      tweetUrl: fixture.reply.tweetUrl,
      tweetCreatedAt: fixture.reply.createdAt,
      detectedAt: scenario.detectedAt,
      isReply: true,
      replyToHandles: fixture.reply.replyToHandles,
      replyParentTweetId: fixture.parent.tweetId,
      replyParentTweetUrl: fixture.parent.tweetUrl,
      replyContextText: fixture.parent.text,
      sourceTimeline: "with_replies",
    }));

    assert.equal(response.status, 200);
    const persisted = requestBodies.find((body) =>
      Boolean(body && typeof body === "object" && "expected_start_at" in body),
    ) as Record<string, unknown> | undefined;
    assert.ok(persisted);
    assert.equal(persisted.signal_type, "official_notice");
    assert.equal(persisted.verification_status, "auto_unverified");
    assert.equal(persisted.classification_source, "gemini");
    assert.equal(persisted.ai_temporal_expression, scenario.temporalExpression);
    assert.equal(persisted.ai_temporal_timezone, "PST");
    assert.equal(persisted.temporal_expression, scenario.temporalExpression);
    assert.equal(persisted.expected_start_at, scenario.expectedStartAt);
    assert.equal(persisted.expected_end_at, scenario.expectedEndAt);
    assert.equal(persisted.temporal_resolution_version, "tibo-temporal-v9-deadline-start-estimate");
    assert.equal(persisted.formal_reply_admission_proof, null);
    assert.equal(persisted.ai_contextual_reset_assessment, "standalone" in scenario ? "not_applicable" : "same_global_reset");
    assert.equal(persisted.ai_contextual_reset_tweet_id, "standalone" in scenario ? null : fixture.parent.tweetId);
    assert.equal(persisted.is_reply, true);
    assert.deepEqual(persisted.source_context_revision_hashes, [revisionHash]);
    assert.ok(mutatedTweetIds.length > 0);
    assert.ok(mutatedTweetIds.every((tweetId) => tweetId === fixture.reply.tweetId));

    const savedSignal = {
      ...persisted,
      tweet_id: fixture.reply.tweetId,
      tweet_url: fixture.reply.tweetUrl,
      tweet_created_at: fixture.reply.createdAt,
      verification_status: "auto_unverified",
      source_context_snapshot: storedSnapshot,
      source_context_revision_hashes: [revisionHash],
      source_context_classified_revision_hashes: [revisionHash],
      source_context_generation: 1,
    } as never;
    const noticeSource = fixture.reply.tweetUrl;
    const publicBeforeReset = toPublicRadarSnapshot(
      getLocalRadarData({
        calculationNow: new Date(scenario.calculationNow),
        activeTiboSignals: [savedSignal],
        recentTiboSignals: [savedSignal],
      }),
      "en",
      { calculationNow: new Date(scenario.calculationNow) },
    );
    assert.equal(publicBeforeReset.viewModel.activeWindow.kind, "official");
    assert.equal(publicBeforeReset.viewModel.activeWindow.expectedAt, scenario.expectedStartAt);
    assert.equal(publicBeforeReset.viewModel.activeWindow.expectedEndAt, scenario.expectedEndAt);
    assert.equal(publicBeforeReset.viewModel.activeWindow.source, noticeSource);

    const completionSignal = {
      tweet_id: "2113163000000000000",
      tweet_created_at: scenario.resetAt,
    };
    const publicAfterReset = toPublicRadarSnapshot(
      getLocalRadarData({
        calculationNow: new Date(scenario.completionNow),
        activeTiboSignals: [savedSignal],
        recentTiboSignals: [savedSignal],
        formalTiboResets: [{
          ...completionSignal,
          text: "We reset usage limits for all Codex users.",
          tweet_url: "https://x.com/thsottiaux/status/2113163000000000000",
          signal_type: "reset_executed",
          confidence: 0.99,
          verification_status: "confirmed",
          classification_source: "gemini",
          ai_signal_type: "reset_executed",
          ai_classification_status: "success",
          ai_evidence_quote: "We reset usage limits for all Codex users.",
        }],
        codexRecoveryObservations: monitorRecoveryObservationsFor([completionSignal]),
      }),
      "en",
      { calculationNow: new Date(scenario.completionNow) },
    );
    assert.notEqual(publicAfterReset.viewModel.activeWindow.source, noticeSource);
    const completion = publicAfterReset.viewModel.recentHistory.find((item) =>
      item.key.includes("2113163000000000000"),
    );
    assert.ok(completion);
    assert.equal(completion.source, noticeSource);
    assert.equal(completion.details?.noticeType, "Announcement");
    assert.equal(completion.details?.noticeToExecution, scenario.noticeToExecution);

    const geminiRequest = geminiPayloads[0] as { contents?: Array<{ parts?: Array<{ text?: string }> }> };
    const promptText = geminiRequest.contents?.flatMap((content) => content.parts ?? [])
      .map((part) => part.text ?? "").join("\n") ?? "";
    assert.ok(promptText.includes(fixture.parent.text));
    assert.ok(promptText.includes(fixture.reply.text));
  } finally {
    globalThis.fetch = originalFetch;
    restoreGemini();
    restoreEnvironment(previous);
  }
});
}

test("an AI-confirmed direct reset deadline is estimated with or without a matching rule", async () => {
  const cases = [
    {
      tweetId: "2114000000000000032",
      text: "A reset will land before 10am PST tomorrow.",
      quote: "A reset will land before 10am PST tomorrow.",
      expression: "before 10am PST tomorrow",
      expectedRule: "official_notice",
    },
    {
      tweetId: "2114000000000000033",
      text: "Expect a Codex reset by 10am PST tomorrow.",
      quote: "Expect a Codex reset by 10am PST tomorrow.",
      expression: "by 10am PST tomorrow",
      expectedRule: "irrelevant",
    },
  ];

  for (const scenario of cases) {
    const previous = Object.fromEntries(
      ENV_KEYS.map((key) => [key, process.env[key]]),
    ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
    const requestBodies: unknown[] = [];
    process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    process.env.GEMINI_CLASSIFICATION_MODE = "primary";
    process.env.GEMINI_API_KEY = "test-gemini-key";
    process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
    process.env.GEMINI_TRANSLATION_MODE = "off";

    const restoreFetch = installSupabaseWebhookMock(requestBodies);
    const restoreGemini = installGeminiClassificationMock({
      signalType: "official_notice",
      confidence: 0.98,
      temporalDirection: "future",
      evidenceQuote: scenario.quote,
      reasonJa: "利用上限リセットの期限を明示しています。",
      noticeTimingStatus: "known",
      temporalExpression: scenario.expression,
      temporalKind: "relative_day",
      temporalPrecision: "range",
      relativeDayOffset: 1,
      explicitTimeParts: { hour: 10, minute: 0 },
      explicitTimezone: "PST",
      temporalConfidence: 0.95,
    });

    try {
      const response = await POST(buildRequest({
        tweetId: scenario.tweetId,
        text: scenario.text,
        tweetUrl: `https://x.com/thsottiaux/status/${scenario.tweetId}`,
        tweetCreatedAt: "2026-10-22T06:00:00.000Z",
      }));
      assert.equal(response.status, 200);
      const persisted = requestBodies.find((body) =>
        Boolean(body && typeof body === "object" && (body as Record<string, unknown>).tweet_id === scenario.tweetId),
      ) as Record<string, unknown> | undefined;
      assert.ok(persisted);
      assert.equal(persisted.rule_signal_type, scenario.expectedRule);
      assert.equal(persisted.ai_signal_type, "official_notice");
      assert.equal(persisted.expected_start_at, "2026-10-22T15:00:00.000Z");
      assert.equal(persisted.expected_end_at, "2026-10-22T18:00:00.000Z");
      assert.equal(persisted.temporal_resolution_version, "tibo-temporal-v9-deadline-start-estimate");
    } finally {
      restoreGemini();
      restoreFetch();
      restoreEnvironment(previous);
    }
  }
});

test("does not estimate a deadline window for an unrelated account deadline", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.98,
    temporalDirection: "future",
    evidenceQuote: "Account sign-up closes by 10am tomorrow.",
    reasonJa: "アカウント登録の期限を告知しています。",
    noticeTimingStatus: "known",
    temporalExpression: "by 10am tomorrow",
    temporalKind: "relative_day",
    temporalPrecision: "range",
    relativeDayOffset: 1,
    explicitTimeParts: { hour: 10, minute: 0 },
    explicitTimezone: "PST",
    temporalConfidence: 0.95,
  });

  try {
    const tweetId = "2114000000000000001";
    const createdAt = "2026-10-22T06:00:00.000Z";
    const response = await POST(buildRequest({
      tweetId,
      text: "Account sign-up closes by 10am tomorrow.",
      tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
      tweetCreatedAt: createdAt,
    }));
    assert.equal(response.status, 200);
    const persisted = requestBodies.find((body) =>
      Boolean(body && typeof body === "object" && (body as Record<string, unknown>).tweet_id === tweetId),
    ) as Record<string, unknown> | undefined;
    assert.ok(persisted);
    assert.equal(persisted.signal_type, "official_notice");
    assert.equal(persisted.temporal_resolution_version, "tibo-temporal-v10");
    assert.equal(persisted.expected_start_at, null);
    assert.equal(persisted.expected_end_at, null);
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("official notice source fallback is used when Gemini is unavailable", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiHttpErrorMock(503);

  try {
    const response = await POST(buildRequest({
      tweetId: "2091412393368945028",
      text: "Reset scheduled tomorrow at 2pm PST.",
      tweetUrl: "https://x.com/thsottiaux/status/2091412393368945028",
      tweetCreatedAt: "2026-08-23T06:29:05.000Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.ai_classification_status, "api_error");
    assert.equal(upsertBody.ai_temporal_expression, null);
    assert.equal(upsertBody.temporal_kind, "relative_day");
    assert.equal(upsertBody.temporal_precision, "exact_time");
    assert.equal(upsertBody.temporal_timezone, "PST");
    assert.equal(upsertBody.temporal_resolution_source, "deterministic");
    assert.equal(upsertBody.expected_start_at, "2026-08-23T22:00:00.000Z");
    assert.equal(upsertBody.temporal_resolution_status, "resolved");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("a transient Gemini API error is retried once and the BANKED notice is stored as an official notice", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const text = "GPT-6 Sol and Luna are out. We are loading a banked reset into all accounts of our Plus, Pro and Business users. Let's go!";
  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const gemini = installTransientThenSuccessGeminiMock({
    signalType: "official_notice",
    confidence: 0.98,
    temporalDirection: "future",
    evidenceQuote: "We are loading a banked reset into all accounts",
    reasonJa: "全有料アカウントへのBANKED配布告知です。",
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2102463847714247142",
      text,
      tweetUrl: "https://x.com/thsottiaux/status/2102463847714247142",
      tweetCreatedAt: "2026-09-22T18:23:37.000Z",
    }));

    assert.equal(response.status, 200);
    assert.equal(gemini.getCalls(), 2);
    const upsertBody = requestBodies.find((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === "2102463847714247142",
    ) as Record<string, unknown> | undefined;
    assert.ok(upsertBody);
    assert.equal(upsertBody.signal_type, "official_notice");
    assert.equal(upsertBody.rule_signal_type, "official_notice");
    assert.equal(upsertBody.classification_source, "gemini");
    assert.equal(upsertBody.ai_classification_status, "success");
    assert.deepEqual(upsertBody.ai_failure_diagnostics, [
      { category: "provider_server", httpStatus: 503 },
    ]);
    assert.equal(upsertBody.expected_start_at, null);
    assert.equal(upsertBody.expected_end_at, null);
    assert.doesNotMatch(await response.clone().text(), /ai_failure_diagnostics|provider_server|503/);
  } finally {
    gemini.restore();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("a later clean Gemini classification clears the prior diagnostic for the same tweet", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  let restoreGemini = installGeminiHttpErrorMock(503);
  const tweetId = "2102463847714247199";

  try {
    const failedResponse = await POST(buildRequest({ tweetId, text: "Ordinary post." }));
    assert.equal(failedResponse.status, 200);
    assert.doesNotMatch(await failedResponse.clone().text(), /ai_failure_diagnostics|provider_server|503/);
    restoreGemini();
    restoreGemini = installGeminiClassificationMock({
      signalType: "irrelevant",
      confidence: 0.9,
      temporalDirection: "historical",
      evidenceQuote: null,
      reasonJa: "通常の投稿です。",
    });

    const successResponse = await POST(buildRequest({ tweetId, text: "Ordinary post." }));
    assert.equal(successResponse.status, 200);
    assert.doesNotMatch(await successResponse.clone().text(), /ai_failure_diagnostics|provider_server|503/);

    const writes = requestBodies.filter((body) =>
      typeof body === "object" && body !== null && (body as Record<string, unknown>).tweet_id === tweetId,
    ) as Record<string, unknown>[];
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0]?.ai_failure_diagnostics, [
      { category: "provider_server", httpStatus: 503 },
      { category: "provider_server", httpStatus: 503 },
    ]);
    assert.equal(writes[0]?.ai_classification_status, "api_error");
    assert.equal(writes[1]?.ai_failure_diagnostics, null);
    assert.equal(writes[1]?.ai_classification_status, "success");
  } finally {
    restoreGemini();
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("reply metadata remains compatible while unknown contextual reset meaning is held", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const fetchMethods: string[] = [];
  const requestBodies: unknown[] = [];

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  globalThis.fetch = async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    fetchMethods.push(init?.method ?? (input instanceof Request ? input.method : "GET"));
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    if (method === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(
      buildRequest({
        isReply: true,
        replyToHandles: ["alice"],
        replyContextText: "A reset is coming soon.",
        sourceTimeline: "with_replies",
        isQuote: true,
        quoteContextText: "So what about our reset?",
        quoteTweetUrl: "https://x.com/blueemi99/status/9876543210",
        quoteAuthorHandle: "@blueemi99",
      }),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(fetchMethods, ["GET", "GET", "GET", "POST"]);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.is_reply, true);
    assert.deepEqual(upsertBody.reply_to_handles, ["@alice"]);
    assert.equal(upsertBody.reply_context_text, "A reset is coming soon.");
    assert.equal(upsertBody.source_timeline, "with_replies");
    assert.equal(upsertBody.is_quote, true);
    assert.equal(upsertBody.quote_context_text, "So what about our reset?");
    assert.equal(upsertBody.quote_tweet_url, "https://x.com/blueemi99/status/9876543210");
    assert.equal(upsertBody.quote_author_handle, "@blueemi99");
    assert.equal(upsertBody.ai_teaser_strength, null);
    assert.equal(upsertBody.ai_teaser_strength_confidence, null);
    assert.equal(upsertBody.signal_type, "irrelevant");
    assert.equal(upsertBody.teaser_strength, "none");
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("webhook reprocessing preserves a manual final teaser state", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const requestBodies: unknown[] = [];
  let fetchCalls = 0;

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  globalThis.fetch = async (_input, init) => {
    fetchCalls += 1;
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    const method = init?.method ?? (_input instanceof Request ? _input.method : "GET");
    const url = _input instanceof Request ? _input.url : String(_input);
    if (method === "GET" && url.includes("/tibo_signals")) {
      return new Response(JSON.stringify({
        tweet_id: "2089063967301730789",
        text: "Maybe",
        tweet_url: "https://x.com/thsottiaux/status/2089063967301730789",
        tweet_created_at: "2026-08-16T18:57:17.000Z",
        detected_at: "2026-08-16T19:06:58.000Z",
        expires_at: "2026-08-17T18:57:17.000Z",
        signal_type: "teaser",
        confidence: 0.95,
        classification_reason: "手動修正: 親投稿への条件付き返信としてweak teaserと確認。",
        verification_status: "confirmed",
        classification_source: "manual",
        teaser_strength: "weak",
        is_reply: true,
        reply_to_handles: ["@Ananth7e"],
        reply_context_text: "are we going to get a reset when codex crosses 20M users?",
        source_timeline: "with_replies",
        translated_text_ja: null,
        translated_text_zh: null,
        ai_signal_type: "irrelevant",
        ai_confidence: 0.95,
        ai_reason_ja: "文脈のない短い返信として判定しました。",
        ai_teaser_strength: null,
        source_context_revision_hashes: [],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (method === "PATCH" && url.includes("/tibo_signals")) {
      return new Response(JSON.stringify([{
        tweet_id: "2089063967301730789",
        source_context_revision_hashes: [],
      }]), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ data: [], error: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(buildRequest({
      tweetId: "2089063967301730789",
      text: "Maybe",
      tweetUrl: "https://x.com/thsottiaux/status/2089063967301730789",
      tweetCreatedAt: "2026-08-16T18:57:17.000Z",
    }));
    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "teaser");
    assert.equal(upsertBody.confidence, 0.95);
    assert.equal(upsertBody.classification_source, "manual");
    assert.equal(upsertBody.teaser_strength, "weak");
    assert.equal(upsertBody.is_reply, true);
    assert.deepEqual(upsertBody.reply_to_handles, ["@Ananth7e"]);
    assert.equal(upsertBody.reply_context_text, "are we going to get a reset when codex crosses 20M users?");
    assert.equal(upsertBody.expires_at, "2026-08-17T18:57:17.000Z");
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("fresh Usage Monitor coverage defers an uncorroborated Tibo reset", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const requestBodies: unknown[] = [];
  const fetchMethods: string[] = [];

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  const receivedAt = Date.now();
  globalThis.fetch = async (input, init) => {
    fetchMethods.push(init?.method ?? (input instanceof Request ? input.method : "GET"));
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/codex_usage_monitor_state")) {
      return new Response(JSON.stringify({
        source_key: "local-codex-app-server",
        observed_at: new Date(receivedAt - 30_000).toISOString(),
        received_at: new Date(receivedAt - 29_000).toISOString(),
        limit_id: "codex",
        plan_type: "plus",
        used_percent: 32,
        window_duration_mins: 10080,
        resets_at: 1787198370,
        coverage_started_at: new Date(receivedAt - 10 * 60_000).toISOString(),
        updated_at: new Date(receivedAt - 29_000).toISOString(),
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: fetchMethods.at(-1) === "GET" ? 200 : 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(buildRequest({
      tweetCreatedAt: new Date(receivedAt - 60_000).toISOString(),
    }));

    assert.equal(response.status, 200);
    assert.deepEqual(fetchMethods, ["GET", "GET", "GET", "GET", "POST"]);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "irrelevant");
    assert.equal(upsertBody.rule_signal_type, "reset_executed");
    assert.equal(upsertBody.classification_reason, "Usage Monitorがfreshですが、quota recoveryが未確認のため正式resetとして保留しています。");
    const responseBody = await response.json();
    assert.equal(responseBody.formalAdoption.newlyAdopted, false);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("automatically stores Gemini Japanese and Chinese translations without changing the webhook response", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const fetchMethods: string[] = [];
  const requestBodies: unknown[] = [];
  const requestUrls: string[] = [];

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "on";
  globalThis.fetch = async (input, init) => {
    fetchMethods.push(init?.method ?? (input instanceof Request ? input.method : "GET"));
    const url = input instanceof Request ? input.url : String(input);
    requestUrls.push(url);
    if (init?.body) requestBodies.push(JSON.parse(String(init.body)));
    if (url.includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      ja: "Codexの利用上限をリセットしました。",
                      zh: "我已重置 Codex 的使用上限。",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/rpc/claim_tibo_formal_adoption")) {
      const input = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      const now = new Date().toISOString();
      return new Response(JSON.stringify({
        status: "claimed_new",
        record: {
          id: "00000000-0000-0000-0000-000000000001",
          logical_post_id: input.p_logical_post_id,
          logical_post_tweet_ids: input.p_logical_post_tweet_ids,
          reset_event_key: input.p_reset_event_key,
          representative_tweet_id: input.p_representative_tweet_id,
          source_tweet_ids: input.p_source_tweet_ids,
          claim_source: input.p_claim_source,
          adopted_at: input.p_adopted_at,
          claimed_at: input.p_claimed_at ?? now,
          created_at: now,
          updated_at: now,
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(
      buildRequest({
        text: "I reset usage limits for Codex.\nEnjoy!",
      }),
    );

    assert.equal(response.status, 200);
    assert.equal(fetchMethods.length, requestUrls.length);
    assert.equal(requestUrls.some((url) => url.includes("/reset_display_names")), false);
    const upsertBody = requestBodies[1] as Record<string, unknown>;
    assert.equal(upsertBody.translated_text_ja, "Codexの利用上限をリセットしました。");
    assert.equal(upsertBody.translated_text_zh, "我已重置 Codex 的使用上限。");
    const responseBody = await response.json();
    assert.equal(responseBody.success, true);
    assert.equal(responseBody.teaserStrength, null);
    assert.equal("translated_text_ja" in responseBody, false);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("preserves an existing locale translation while filling only the missing locale", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const upserts: Record<string, unknown>[] = [];
  let translationCalls = 0;

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "on";
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    if (url.includes("generativelanguage.googleapis.com")) {
      translationCalls += 1;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ ja: "上書き禁止", zh: "新的中文" }) }] } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if ((method === "POST" || method === "PATCH") && url.includes("/tibo_signals")) {
      upserts.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(method === "PATCH"
        ? [{ tweet_id: "2084000000000000200", source_context_revision_hashes: [] }]
        : []), {
        status: method === "PATCH" ? 200 : 201,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "GET" && url.includes("/tibo_signals") && url.includes("tweet_id=eq.2084000000000000200")) {
      return new Response(JSON.stringify({
        tweet_id: "2084000000000000200",
        text: "Previously stored post",
        tweet_url: "https://x.com/thsottiaux/status/2084000000000000200",
        tweet_created_at: "2026-08-04T00:00:00.000Z",
        detected_at: "2026-08-04T00:00:00.000Z",
        signal_type: "irrelevant",
        confidence: 0.8,
        classification_reason: "existing semantic state",
        verification_status: "unverified",
        classification_source: "rule",
        is_reply: false,
        source_context_revision_hashes: [],
        translated_text_ja: "既存の日本語",
        translated_text_zh: null,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (method === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: [], error: null }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(buildRequest({
      tweetId: "2084000000000000200",
      text: "Just saying hello.",
    }));

    assert.equal(response.status, 200);
    assert.equal(translationCalls, 1);
    assert.equal(upserts.length, 1);
    assert.equal(upserts[0]?.translated_text_ja, "既存の日本語");
    assert.equal(upserts[0]?.translated_text_zh, "新的中文");
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("persists the source event after the bounded translation retry is exhausted", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const originalFetch = globalThis.fetch;
  const upserts: Record<string, unknown>[] = [];
  let translationCalls = 0;

  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "on";
  const sourceText = "Just saying hello.";
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    if (url.includes("generativelanguage.googleapis.com")) {
      translationCalls += 1;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ ja: sourceText, zh: sourceText }) }] } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (method === "POST" && url.includes("/tibo_signals")) {
      upserts.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ data: [], error: null }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: [], error: null }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await POST(buildRequest({
      tweetId: "2084000000000000203",
      text: sourceText,
    }));

    assert.equal(response.status, 200);
    assert.equal(translationCalls, 2);
    assert.equal(upserts.length, 1);
    assert.equal(upserts[0]?.tweet_id, "2084000000000000203");
    assert.equal(upserts[0]?.translated_text_ja, null);
    assert.equal(upserts[0]?.translated_text_zh, null);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(previous);
  }
});

test("resolves official notice timing for repeated weekday post anchored by evidenceQuote", async () => {
  const previous = {
    TIBO_WEBHOOK_SECRET: process.env.TIBO_WEBHOOK_SECRET,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GEMINI_CLASSIFICATION_MODE: process.env.GEMINI_CLASSIFICATION_MODE,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    GEMINI_TRANSLATION_MODE: process.env.GEMINI_TRANSLATION_MODE,
  };

  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "http://localhost:54321";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  const restoreGemini = installGeminiClassificationMock({
    signalType: "official_notice",
    confidence: 0.95,
    temporalDirection: "future",
    evidenceQuote: "I promised a reset for Tuesday.",
    reasonJa: "火曜日のリセットを約束しているため、公式な事前告知（official_notice）に該当します。",
    teaserStrength: null,
    teaserStrengthConfidence: null,
    teaserStrengthEvidenceQuote: null,
    teaserStrengthReasonJa: null,
    temporalExpression: "Tuesday",
    temporalKind: "weekday",
    temporalPrecision: "day",
    weekday: "tuesday",
    temporalConfidence: 0.95,
  });

  try {
    const response = await POST(buildRequest({
      tweetId: "2102254445082116335",
      text: "Ladies and gentlemen... start... your... ENGINES. We are almost Tuesday and I promised a reset for Tuesday. Among some other things. See you soon.",
      tweetUrl: "https://x.com/thsottiaux/status/2102254445082116335",
      tweetCreatedAt: "2026-09-22T04:31:32Z",
    }));

    assert.equal(response.status, 200);
    const upsertBody = requestBodies[0] as Record<string, unknown>;
    assert.equal(upsertBody.signal_type, "official_notice");
    assert.equal(upsertBody.ai_signal_type, "official_notice");
    assert.equal(upsertBody.ai_temporal_expression, "Tuesday");
    assert.equal(upsertBody.temporal_kind, "weekday");
    assert.equal(upsertBody.temporal_precision, "day");
    assert.equal(upsertBody.temporal_resolution_status, "resolved");
    assert.equal(upsertBody.temporal_timezone, "America/Los_Angeles");
    assert.equal(upsertBody.expected_start_at, "2026-09-22T07:00:00.000Z");
    assert.equal(upsertBody.expected_end_at, "2026-09-23T07:00:00.000Z");
  } finally {
    restoreFetch();
    restoreGemini();
    restoreEnvironment(previous);
  }
});

test("future and loading-form BANKED notices seed and retry with the BANKED candidate kind", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_TRANSLATION_MODE = "off";
  process.env.RESET_DISPLAY_NAME_CANDIDATE_MODE = "seed";
  process.env.RESET_DISPLAY_NAME_CANDIDATE_ADOPTION_AT = "2026-08-01T00:00:00.000Z";
  const mock = installCandidateSeedWebhookMock(requestBodies);

  try {
    const posts = [
      {
        tweetId: "2107913674593644710",
        text: "The banked reset will be there by 8pm PST. For all paid users of ChatGPT Work and Codex.",
      },
      {
        tweetId: "2107913674593644712",
        text: "We are loading a banked reset into all accounts of our Plus, Pro and Business users.",
      },
      {
        tweetId: "2107913674593644711",
        text: [
          "Day 3/",
          "",
          "The big one is GPT-6 in Chat, but today is also a little celebration day with a new high of 40M active users across Codex and ChatGPT Work.",
          "",
          "Loading a banked reset in everyone's paid accounts. See you again tomorrow!",
        ].join("\n"),
      },
    ].map((post) => ({
      ...post,
      tweetUrl: `https://x.com/thsottiaux/status/${post.tweetId}`,
      tweetCreatedAt: post.tweetId === "2107913674593644711"
        ? "2026-10-07T19:19:17.000Z"
        : "2026-10-07T16:00:00.000Z",
    }));
    for (const post of posts) {
      const firstResponse = await POST(buildRequest(post));
      const retryResponse = await POST(buildRequest(post));
      assert.equal(firstResponse.status, 200);
      assert.equal(retryResponse.status, 200);
    }

    assert.equal(mock.seedWrites, 6);
    const seedPayloads = requestBodies.flatMap((body) =>
      typeof body === "object" && body !== null && "p_seed" in body
        ? [(body as { p_seed: Record<string, unknown> }).p_seed]
        : [],
    );
    assert.equal(seedPayloads.length, 6);
    assert.deepEqual(seedPayloads.map((seed) => seed.candidate_event_kind), Array(6).fill("banked_distribution"));
    assert.deepEqual(seedPayloads.map((seed) => seed.official_notice_tweet_id), [
      "2107913674593644710",
      "2107913674593644710",
      "2107913674593644712",
      "2107913674593644712",
      "2107913674593644711",
      "2107913674593644711",
    ]);
    const targetSignalWrite = requestBodies.find((body) =>
      typeof body === "object" && body !== null &&
      (body as Record<string, unknown>).tweet_id === "2107913674593644711",
    ) as Record<string, unknown> | undefined;
    assert.ok(targetSignalWrite);
    assert.equal(targetSignalWrite.signal_type, "official_notice");
    assert.equal(targetSignalWrite.rule_signal_type, "official_notice");
  } finally {
    mock.restore();
    restoreEnvironment(previous);
  }
});

test("one AI call preserves the audit and recovers direct and secondary reset notices", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "primary";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  try {
    const cases = [
      {
        text: "Two reasons to celebrate. Reset lands by 8pm PST. Enjoy.",
        ai: { signalType: "official_notice", confidence: 0.93, temporalDirection: "future", evidenceQuote: "Reset lands by 8pm PST" },
      },
      {
        text: "Reset lands by 8pm PST.",
        ai: { signalType: "irrelevant", confidence: 0.95, temporalDirection: "unclear", evidenceQuote: null },
      },
      {
        text: "Took a while longer to propagate, but all done. Tomorrow, we reset again. Will just say that it will by by EOD and not a specific time to give a little more flexibility.",
        ai: { signalType: "reset_executed", confidence: 0.93, temporalDirection: "completed_now", evidenceQuote: "all done" },
      },
      {
        text: "Reset is complete. Second reset landing tomorrow by 4pm PST. Enjoy the holidays.",
        ai: { signalType: "reset_executed", confidence: 0.98, temporalDirection: "completed_now", evidenceQuote: "Reset is complete" },
      },
    ];
    for (const [index, { text, ai }] of Array.from(cases.entries())) {
      const tweetId = "213149430457321504" + index;
      const calls: unknown[] = [];
      const restoreGemini = installGeminiClassificationMock({ ...ai, reasonJa: "Test classification" }, calls);
      try {
        const response = await POST(buildRequest({
          tweetId, text, tweetUrl: `https://x.com/thsottiaux/status/${tweetId}`,
          tweetCreatedAt: "2026-12-11T21:00:18.000Z",
        }));
        assert.equal(response.status, 200);
        assert.equal(calls.length, 1);
        const row = requestBodies.find((body) =>
          (body as Record<string, unknown>)?.tweet_id === tweetId,
        ) as Record<string, any>;
        assert.equal(row.ai_signal_type, ai.signalType);
        assert.equal(row.ai_confidence, ai.confidence);
        if (ai.signalType === "reset_executed") {
          assert.equal(row.signal_type, "reset_executed");
          assert.equal(row.confidence, ai.confidence);
          assert.equal(row.secondary_signal.signalType, "official_notice");
          assert.equal(row.secondary_signal.evidenceQuote, text.startsWith("Reset is complete") ? "Second reset landing tomorrow by 4pm PST" : "Tomorrow, we reset again");
          assert.equal(row.secondary_signal.temporal.expectedStartAt, "2026-12-12T08:00:00.000Z");
          if (text.startsWith("Reset is complete")) assert.equal(row.secondary_signal.temporal.expectedEndAt, "2026-12-13T00:00:00.000Z");
        } else {
          assert.equal(row.signal_type, "official_notice");
          assert.equal(row.confidence, 0.96);
          assert.equal(row.expected_end_at, "2026-12-12T04:00:00.000Z");
        }
      } finally {
        restoreGemini();
      }
    }
  } finally {
    restoreFetch();
    restoreEnvironment(previous);
  }
});

test("rule-only webhook persists hint strength without inventing an AI classification", async () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  ) as Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;
  const requestBodies: unknown[] = [];
  process.env.TIBO_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.GEMINI_CLASSIFICATION_MODE = "off";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_TRANSLATION_MODE = "off";

  const restoreFetch = installSupabaseWebhookMock(requestBodies);
  try {
    const tweetId = "2131494304573215099";
    const response = await POST(buildRequest({
      tweetId, tweetUrl: 'https://x.com/thsottiaux/status/' + tweetId,
      text: "I might reset usage limits for everyone tomorrow. No promises.",
    }));
    assert.equal(response.status, 200);
    const row = requestBodies.find((body) =>
      (body as Record<string, unknown>)?.tweet_id === tweetId,
    ) as Record<string, unknown>;
    assert.equal(row.signal_type, "teaser");
    assert.equal(row.teaser_strength, "strong");
    assert.equal(row.ai_teaser_strength, null);
    assert.equal(row.ai_classification_status, "skipped");
    assert.equal((await response.json()).teaserStrength, "strong");
  } finally {
    restoreFetch();
    restoreEnvironment(previous);
  }
});
