import type { CachedRadarData, Locale, PublicRadarSnapshot } from "./types";

export type RadarLoadState = {
  data: PublicRadarSnapshot | null;
  fetchedAt: string | null;
  isStale: boolean;
  refreshError: "request_failed" | null;
};

export type DashboardDataState = "ready" | "degraded" | "stale" | "unavailable";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidIsoDate(value: unknown) {
  return typeof value === "string" && Number.isFinite(new Date(value).getTime());
}

function hasRequiredPublicSnapshotFields(data: unknown): data is PublicRadarSnapshot {
  if (!isRecord(data)) return false;
  if (data.schemaVersion !== "public-v1" || !isValidIsoDate(data.checkedAt)) return false;
  if (!isRecord(data.dataHealth) || !isRecord(data.viewModel)) return false;
  if (data.dataHealth.overall !== "ok" && data.dataHealth.overall !== "degraded") return false;
  const viewModel = data.viewModel;

  return [
    "status",
    "expectation",
    "regularResetForecast",
    "activeWindow",
    "latestWindow",
    "recentHistory",
  ].every((key) => key in viewModel);
}

export function parseCachedRadarData(
  raw: string | null,
  locale: Locale,
): CachedRadarData | null {
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (parsed.schemaVersion !== "public-v1" || parsed.locale !== locale) return null;
    if (!isValidIsoDate(parsed.fetchedAt) || !hasRequiredPublicSnapshotFields(parsed.data)) {
      return null;
    }

    return parsed as CachedRadarData;
  } catch {
    return null;
  }
}

export function shouldKeepCurrentSnapshot(
  current: PublicRadarSnapshot | null,
  incoming: PublicRadarSnapshot,
): boolean {
  if (!current) return false;
  const generation = (data: PublicRadarSnapshot) =>
    Date.parse(data.dataHealth.generatedAt || data.checkedAt);
  const previous = generation(current);
  const next = generation(incoming);
  // A cold fallback can be timestamped later than the recovered healthy core.
  const recovering = (current.dataHealth.stale || current.dataHealth.overall === "degraded") &&
    !incoming.dataHealth.stale && incoming.dataHealth.overall === "ok";
  if (next < previous && !recovering) return true;

  const boundary = Date.parse(current.lastRandomResetAt ?? "");
  const candidate = Date.parse(incoming.lastRandomResetAt ?? "");
  if (!Number.isFinite(boundary) || candidate >= boundary) return false;
  // A newer healthy generation can legitimately correct or retract a reset.
  return !(next > previous) || incoming.dataHealth.stale || incoming.dataHealth.overall !== "ok";
}

export function applyRefreshSuccess(
  data: PublicRadarSnapshot,
  fetchedAt: string,
): RadarLoadState {
  return {
    data,
    fetchedAt,
    isStale: data.dataHealth.stale,
    refreshError: null,
  };
}

export function applyRefreshFailure(
  current: RadarLoadState,
  cached: CachedRadarData | null,
): RadarLoadState {
  if (current.data) {
    return {
      data: current.data,
      fetchedAt: current.fetchedAt,
      isStale: true,
      refreshError: "request_failed",
    };
  }

  return {
    data: cached?.data ?? null,
    fetchedAt: cached?.fetchedAt ?? null,
    isStale: true,
    refreshError: "request_failed",
  };
}

export function getDashboardDataState(
  state: RadarLoadState,
): DashboardDataState {
  if (!state.data) {
    return "unavailable";
  }

  if (state.isStale) {
    return "stale";
  }

  if (state.data.dataHealth.overall === "degraded") {
    return "degraded";
  }

  return "ready";
}
