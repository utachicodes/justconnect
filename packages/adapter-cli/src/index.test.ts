import { describe, expect, it } from "vitest";
import type { AdapterContext, Event, EventProperties } from "@justconnect/core";
import { CliAdapter } from "./index.js";

const makeContext = () => {
  const emitted: Event[] = [];
  const ctx: AdapterContext = {
    emit: <K extends Event["type"]>(type: K, properties: EventProperties<K>) => {
      emitted.push({ seq: emitted.length + 1, at: 0, type, properties } as Event);
    },
    log: () => undefined,
    selectedSessionID: () => null,
  };
  return { ctx, emitted };
};

describe("CliAdapter archive/restore", () => {
  it("keeps archived sessions listable and restores them", async () => {
    const adapter = new CliAdapter();
    const { ctx, emitted } = makeContext();
    await adapter.start(ctx);

    const session = await adapter.createSession({ title: "Work", directory: "/work" });
    await adapter.archiveSession(session.id);

    const archived = (await adapter.listSessions()).find((s) => s.id === session.id);
    expect(archived).toBeDefined();
    expect(archived?.archivedAt).toEqual(expect.any(Number));
    expect(
      emitted.filter((e) => e.type === "session.upsert").at(-1),
    ).toMatchObject({ properties: { session: { id: session.id, archivedAt: expect.any(Number) } } });

    const restored = await adapter.restoreSession(session.id);
    expect(restored.archivedAt).toBeUndefined();
    const listed = (await adapter.listSessions()).find((s) => s.id === session.id);
    expect(listed?.archivedAt).toBeUndefined();
  });

  it("rejects restoring a session the adapter no longer has", async () => {
    const adapter = new CliAdapter();
    const { ctx } = makeContext();
    await adapter.start(ctx);

    await expect(adapter.restoreSession("missing")).rejects.toThrow(/no longer available to restore/);
  });
});
