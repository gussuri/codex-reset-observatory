import assert from "node:assert/strict";
import test from "node:test";

import { LOCAL_OPENAI_STATUS_HISTORY } from "../data/statusHistory";
import { fetchOpenAIStatusSignals } from "../lib/openaiStatus";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("retains stored history when both status requests fail", async () => {
  const result = await fetchOpenAIStatusSignals({}, async () => {
    throw new Error("raw network failure details");
  });

  assert.deepStrictEqual(result.data.history, LOCAL_OPENAI_STATUS_HISTORY);
  assert.deepStrictEqual(result.health, {
    state: "degraded",
    detail: "request_failed",
  });
  assert.equal(result.data.codexOperationalStatus, "unknown");
  assert.doesNotMatch(JSON.stringify(result), /raw network failure details/);
});

function statusFixtureFetch(
  incident: Record<string, unknown> | null,
  components: Array<Record<string, unknown>> = [
    { name: "Codex Web", status: "operational" },
    { name: "Codex API", status: "operational" },
  ],
) {
  return async (url: string | URL | Request) => {
    if (String(url).includes("summary.json")) {
      return jsonResponse({
        page: { updated_at: new Date().toISOString() },
        components,
      });
    }

    return jsonResponse({
      page: { updated_at: new Date().toISOString() },
      incidents: incident ? [incident] : [],
    });
  };
}

function relativeIso(hoursAgo: number) {
  return new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
}

function codexIncident(overrides: Record<string, unknown> = {}) {
  return {
    id: "codex-status-fixture",
    name: "Investigating an unexpected service issue",
    status: "monitoring",
    impact: "minor",
    created_at: relativeIso(2),
    updated_at: relativeIso(1),
    resolved_at: null,
    incident_updates: [
      {
        body: "Some Codex users may be experiencing unexpected usage limit resets.",
        status: "monitoring",
        created_at: relativeIso(1),
        updated_at: relativeIso(1),
      },
    ],
    ...overrides,
  };
}

test("keeps a fresh investigating major Codex incident active for display when components are operational", async () => {
  const result = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(codexIncident({ status: "investigating", impact: "major" })),
  );

  assert.ok(
    result.data.history.some((item) => item.id === "codex-status-fixture"),
  );
  assert.equal(result.data.suppressCodexIncidents, true);
  assert.equal(result.data.activeCodexIncidents, 0);
  assert.equal(result.data.codexOperationalStatus, "active");
});

test("treats only partial_outage or major_outage Codex component statuses as active outages", async () => {
  for (const severeStatus of ["partial_outage", "major_outage"]) {
    const result = await fetchOpenAIStatusSignals(
      {},
      statusFixtureFetch(null, [{ name: "Codex Web", status: severeStatus }]),
    );
    assert.equal(result.data.codexOperationalStatus, "active");
  }

  for (const mildStatus of ["degraded_performance", "under_maintenance", "degraded"]) {
    const result = await fetchOpenAIStatusSignals(
      {},
      statusFixtureFetch(null, [{ name: "Codex Web", status: mildStatus }]),
    );
    assert.equal(result.data.codexOperationalStatus, "none");
  }
});

test("marks a major Codex incident resolved within two hours as recovered and ignores resolved minor incidents", async () => {
  const resolvedAt = relativeIso(1.5);
  const majorResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      codexIncident({
        status: "resolved",
        impact: "major",
        updated_at: resolvedAt,
        resolved_at: resolvedAt,
      }),
    ),
  );
  assert.equal(majorResult.data.codexOperationalStatus, "recovered");

  const minorResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      codexIncident({
        status: "resolved",
        impact: "minor",
        updated_at: resolvedAt,
        resolved_at: resolvedAt,
      }),
    ),
  );
  assert.equal(minorResult.data.codexOperationalStatus, "none");
});

test("stops showing a resolved major Codex incident as recovered after two hours", async () => {
  const resolvedAt = relativeIso(2.1);
  const result = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      codexIncident({
        status: "resolved",
        impact: "major",
        updated_at: resolvedAt,
        resolved_at: resolvedAt,
      }),
    ),
  );

  assert.equal(result.data.codexOperationalStatus, "none");
});

test("does not classify a ChatGPT-only incident as a Codex display incident", async () => {
  const result = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch({
      id: "chatgpt-status-fixture",
      name: "ChatGPT conversation errors",
      status: "monitoring",
      impact: "minor",
      created_at: relativeIso(1),
      updated_at: relativeIso(1),
      resolved_at: null,
      incident_updates: [
        { body: "Some ChatGPT users may be affected.", status: "monitoring" },
      ],
    }),
  );

  assert.equal(result.data.codexOperationalStatus, "none");
  assert.equal(
    result.data.history.some((item) => item.id === "chatgpt-status-fixture"),
    false,
  );
});

test("excludes a FedRAMP-only Codex incident from the general display status", async () => {
  const result = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch({
      id: "fedramp-status-fixture",
      name: "FedRAMP workspace issue",
      status: "monitoring",
      impact: "minor",
      created_at: relativeIso(1),
      updated_at: relativeIso(1),
      resolved_at: null,
      incident_updates: [
        {
          body: "Some Codex users in FedRAMP workspaces may be affected.",
          status: "monitoring",
        },
      ],
    }),
  );

  assert.equal(result.data.codexOperationalStatus, "none");
  assert.equal(
    result.data.history.some((item) => item.id === "fedramp-status-fixture"),
    false,
  );
});

test("treats a Work-only active incident as none when Codex is operational", async () => {
  const result = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch({
      id: "work-mode-status-fixture",
      name: "Elevated Work Mode errors",
      status: "monitoring",
      impact: "minor",
      created_at: relativeIso(1),
      updated_at: relativeIso(1),
      resolved_at: null,
      incident_updates: [
        {
          body: "We are observing elevated Work Mode errors. Scheduled tasks may also be impacted.",
          status: "monitoring",
        },
      ],
    }),
  );

  assert.equal(result.data.codexOperationalStatus, "none");
  assert.equal(result.data.activeCodexIncidents, 0);
  assert.equal(
    result.data.history.some((item) => item.id === "work-mode-status-fixture"),
    false,
  );
});

test("does not classify a Work-only incident as Codex when update body contains an incidental Codex mention", async () => {
  const result = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch({
      id: "work-mode-with-incidental-codex-fixture",
      name: "Elevated Work Mode errors",
      status: "monitoring",
      impact: "minor",
      created_at: relativeIso(1),
      updated_at: relativeIso(1),
      resolved_at: null,
      incident_updates: [
        {
          body: "Scheduled tasks and Work Mode are experiencing elevated error rates. Note: Codex usage pools are shared with ChatGPT Work, but Codex service itself is not affected.",
          status: "monitoring",
        },
      ],
    }),
  );

  assert.equal(result.data.codexOperationalStatus, "none");
  assert.equal(result.data.activeCodexIncidents, 0);
  assert.equal(
    result.data.history.some(
      (item) => item.id === "work-mode-with-incidental-codex-fixture",
    ),
    false,
  );
});

test("does not treat host integration degradation alone as an active Codex outage when no Codex incident exists", async () => {
  const result = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      {
        id: "work-mode-monitoring-fixture",
        name: "Elevated Work Mode errors",
        status: "monitoring",
        impact: "minor",
        created_at: relativeIso(1),
        updated_at: relativeIso(1),
        resolved_at: null,
        incident_updates: [
          {
            body: "We have mitigated the issue, and are monitoring recovery.",
            status: "monitoring",
          },
        ],
      },
      [
        { name: "Codex in ChatGPT Desktop", status: "degraded_performance" },
        { name: "Codex Web", status: "operational" },
        { name: "Codex API", status: "operational" },
      ],
    ),
  );

  assert.equal(result.data.codexOperationalStatus, "none");
  assert.equal(result.data.affectedCodexComponents, 0);
  assert.equal(result.data.statusIncidents24h, 0);
  assert.equal(result.data.activeCodexIncidents, 0);
});

test("treats host integration partial_outage as active when accompanied by a fresh major Codex incident", async () => {
  const severeResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      {
        id: "codex-desktop-incident-fixture",
        name: "Issues with Codex in ChatGPT Desktop",
        status: "investigating",
        impact: "major",
        created_at: relativeIso(1),
        updated_at: relativeIso(1),
        resolved_at: null,
        incident_updates: [
          {
            body: "Some Codex desktop users may experience unexpected errors.",
            status: "investigating",
          },
        ],
      },
      [
        { name: "Codex in ChatGPT Desktop", status: "partial_outage" },
        { name: "Codex Web", status: "operational" },
        { name: "Codex API", status: "operational" },
      ],
    ),
  );

  assert.equal(severeResult.data.codexOperationalStatus, "active");
  assert.equal(severeResult.data.affectedCodexComponents, 1);
  assert.equal(severeResult.data.activeCodexIncidents, 0); // suppressed count due to core operational, but status is active

  const mildResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      {
        id: "codex-desktop-minor-fixture",
        name: "Issues with Codex in ChatGPT Desktop",
        status: "investigating",
        impact: "minor",
        created_at: relativeIso(1),
        updated_at: relativeIso(1),
        resolved_at: null,
        incident_updates: [
          {
            body: "Some Codex desktop users may experience unexpected errors.",
            status: "investigating",
          },
        ],
      },
      [
        { name: "Codex in ChatGPT Desktop", status: "degraded_performance" },
        { name: "Codex Web", status: "operational" },
        { name: "Codex API", status: "operational" },
      ],
    ),
  );

  assert.equal(mildResult.data.codexOperationalStatus, "none");
  assert.equal(mildResult.data.affectedCodexComponents, 0);
  assert.equal(mildResult.data.activeCodexIncidents, 0);
});

test("classifies two non-JSON status responses as invalid", async () => {
  const result = await fetchOpenAIStatusSignals({}, async () =>
    new Response("not json", {
      status: 200,
      headers: { "content-type": "text/html" },
    }),
  );

  assert.deepStrictEqual(result.health, {
    state: "degraded",
    detail: "invalid_response",
  });
});

test("classifies malformed JSON status responses as invalid", async () => {
  const result = await fetchOpenAIStatusSignals({}, async () =>
    new Response("{ malformed", {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );

  assert.deepStrictEqual(result.health, {
    state: "degraded",
    detail: "invalid_response",
  });
});

test("classifies valid JSON objects with missing status payload fields as invalid", async () => {
  const result = await fetchOpenAIStatusSignals({}, async () =>
    jsonResponse({}),
  );

  assert.deepStrictEqual(result.health, {
    state: "degraded",
    detail: "invalid_response",
  });
});

test("classifies non-record status entries as invalid", async () => {
  const result = await fetchOpenAIStatusSignals({}, async (url) => {
    if (String(url).includes("summary.json")) {
      return jsonResponse({
        page: { updated_at: "2026-08-01T00:00:00.000Z" },
        components: [null],
      });
    }

    return jsonResponse({
      page: { updated_at: "2026-08-01T00:00:00.000Z" },
      incidents: [
        {
          name: "Codex incident",
          incident_updates: [null],
        },
      ],
    });
  });

  assert.deepStrictEqual(result.health, {
    state: "degraded",
    detail: "invalid_response",
  });
});

test("marks one usable status response as partial", async () => {
  let request = 0;
  const result = await fetchOpenAIStatusSignals({}, async () => {
    request += 1;
    if (request === 1) {
      return jsonResponse({
        page: { updated_at: "2026-08-01T00:00:00.000Z" },
        components: [{ name: "Codex", status: "operational" }],
      });
    }

    throw new Error("network failure");
  });

  assert.deepStrictEqual(result.health, {
    state: "degraded",
    detail: "partial_response",
  });
  assert.equal(result.data.suppressCodexIncidents, true);
});

test("marks two usable status responses as ok", async () => {
  let request = 0;
  const result = await fetchOpenAIStatusSignals({}, async () => {
    request += 1;
    return request === 1
      ? jsonResponse({
          page: { updated_at: "2026-08-01T00:00:00.000Z" },
          components: [{ name: "Codex", status: "operational" }],
        })
      : jsonResponse({
          page: { updated_at: "2026-08-01T00:00:00.000Z" },
          incidents: [],
        });
  });

  assert.deepStrictEqual(result.health, { state: "ok" });
  assert.deepStrictEqual(result.data.history, LOCAL_OPENAI_STATUS_HISTORY);
});

test("ignores monitoring, minor, and stale OpenAI Codex incidents so non-reset issues do not show as active", async () => {
  // 1. Reproduction of real stale monitoring/none ticket (01M917EE0Y1DMFPWYC5PNV4KP1)
  const zombieResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      {
        id: "01M917EE0Y1DMFPWYC5PNV4KP1",
        name: "Intermittent errors starting and resuming Codex Cloud tasks",
        status: "monitoring",
        impact: "none",
        created_at: relativeIso(62.5),
        updated_at: relativeIso(62),
        resolved_at: null,
        incident_updates: [
          {
            body: "Codex Cloud is currently operating normally. We're monitoring for a recurrence.",
            status: "monitoring",
          },
        ],
      },
      [{ name: "Codex in ChatGPT Desktop", status: "operational" }],
    ),
  );
  assert.equal(zombieResult.data.codexOperationalStatus, "none");
  assert.equal(zombieResult.data.activeCodexIncidents, 0);
  assert.equal(zombieResult.data.statusIncidents24h, 0);

  // 2. Fresh major incident already in monitoring (mitigated) -> none
  const monitoringMajorResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      codexIncident({ status: "monitoring", impact: "major" }),
    ),
  );
  assert.equal(monitoringMajorResult.data.codexOperationalStatus, "none");

  // 3. Fresh investigating minor incident -> none
  const minorInvestigatingResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      codexIncident({ status: "investigating", impact: "minor" }),
    ),
  );
  assert.equal(minorInvestigatingResult.data.codexOperationalStatus, "none");

  // 4. Stale (>24h) investigating major incident -> none
  const staleMajorResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      codexIncident({
        status: "investigating",
        impact: "major",
        created_at: relativeIso(30),
        updated_at: relativeIso(24.5),
      }),
    ),
  );
  assert.equal(staleMajorResult.data.codexOperationalStatus, "none");

  // 5. Fresh identified critical incident -> active
  const criticalIdentifiedResult = await fetchOpenAIStatusSignals(
    {},
    statusFixtureFetch(
      codexIncident({ status: "identified", impact: "critical" }),
    ),
  );
  assert.equal(criticalIdentifiedResult.data.codexOperationalStatus, "active");
});
