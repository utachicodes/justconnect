import type { AgentInfo, EnvironmentInfo } from "@justconnect/protocol";

/**
 * Pure helpers for environments: named bridge endpoints a viewer has
 * paired with over time. The web client persists `SavedEnvironment`
 * entries per device and switches by resuming that environment's
 * room; the relay and core never store viewer tokens server-side
 * beyond the room's own resume map.
 */

export interface SavedEnvironment {
  environment: EnvironmentInfo;
  /** Viewer resume token for this environment's room, when paired before. */
  token?: string;
  /** Last paired/seen time (epoch ms). */
  lastSeenAt: number;
  online?: boolean;
}

/** The environment an agent declares on itself, if any. */
export function environmentFromAgent(agent: AgentInfo | null | undefined): EnvironmentInfo | undefined {
  return agent?.environment;
}

/** Normalizes a bridge-declared environment, or undefined when unusable. */
export function normalizeEnvironment(value: unknown): EnvironmentInfo | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!id || !name) return undefined;
  return {
    id,
    name,
    ...(typeof raw.platform === "string" && raw.platform.trim()
      ? { platform: raw.platform.trim() }
      : {}),
  };
}

/** Upserts a saved environment by id, newest metadata winning. */
export function upsertSavedEnvironment(
  list: readonly SavedEnvironment[],
  saved: SavedEnvironment,
): SavedEnvironment[] {
  const rest = list.filter((entry) => entry.environment.id !== saved.environment.id);
  return [saved, ...rest];
}

export function removeSavedEnvironment(
  list: readonly SavedEnvironment[],
  environmentID: string,
): SavedEnvironment[] {
  return list.filter((entry) => entry.environment.id !== environmentID);
}

/** Online first, then most recently seen, then name. */
export function sortEnvironments(list: readonly SavedEnvironment[]): SavedEnvironment[] {
  return [...list].sort((a, b) => {
    if (Boolean(a.online) !== Boolean(b.online)) return a.online ? -1 : 1;
    if (a.lastSeenAt !== b.lastSeenAt) return b.lastSeenAt - a.lastSeenAt;
    return a.environment.name.localeCompare(b.environment.name);
  });
}

/**
 * Groups relay room summaries by environment. Pure mirror of the
 * relay's own `listEnvironments()` shape so clients and tests share
 * one grouping rule.
 */
export interface EnvironmentRoomSummary {
  environment: EnvironmentInfo;
  online: boolean;
}

export interface EnvironmentSummary {
  environment: EnvironmentInfo;
  online: boolean;
  rooms: number;
}

export function groupEnvironments(
  rooms: readonly EnvironmentRoomSummary[],
): EnvironmentSummary[] {
  const byID = new Map<string, EnvironmentSummary>();
  for (const room of rooms) {
    const existing = byID.get(room.environment.id);
    if (existing) {
      existing.online = existing.online || room.online;
      existing.rooms += 1;
    } else {
      byID.set(room.environment.id, {
        environment: room.environment,
        online: room.online,
        rooms: 1,
      });
    }
  }
  return [...byID.values()].sort((a, b) =>
    a.environment.name.localeCompare(b.environment.name),
  );
}
