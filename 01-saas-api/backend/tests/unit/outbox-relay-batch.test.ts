import { beforeEach, describe, expect, it, vi } from "vitest";

const { queues, audit } = vi.hoisted(() => ({
  queues: {
    enqueuePasswordResetEmail: vi.fn(async () => undefined),
    enqueueTaskAssignedNotification: vi.fn(async () => undefined),
    enqueueVerificationEmail: vi.fn(async () => undefined),
    enqueueWelcomeEmail: vi.fn(async () => undefined),
  },
  audit: { recordEvent: vi.fn(async () => ({})) },
}));

vi.mock("../../src/jobs/queues", () => queues);
vi.mock("../../src/modules/audit/audit.service", () => ({ auditService: audit }));
vi.mock("../../src/config/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../src/metrics/queue.metrics", () => ({ outboxEventsFailedTotal: { inc: vi.fn() } }));
vi.mock("../../src/modules/outbox/outbox.repository", () => ({
  OUTBOX_LEASE_SECONDS: 120,
  outboxRepository: {},
}));
vi.mock("../../src/services/webhook-dispatcher.service", () => ({
  webhookDispatcherService: {},
}));

import {
  type OutboxEventRecord,
  type OutboxRepository,
} from "../../src/modules/outbox/outbox.repository";
import { OutboxRelayService } from "../../src/services/outbox-relay.service";

function evt(id: string, eventType: OutboxEventRecord["event_type"]): OutboxEventRecord {
  return {
    id,
    tenant_id: "t1",
    event_type: eventType,
    payload: { tenantId: "t1", action: "a", resourceType: "r" },
    status: "PROCESSING",
    attempts: 0,
    max_attempts: 10,
    next_attempt_at: new Date(),
    last_error: null,
    processed_at: null,
    created_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date(),
  };
}

function fakeRepo(events: OutboxEventRecord[]) {
  return {
    claimBatch: vi.fn(async () => events),
    markProcessed: vi.fn(async () => undefined),
    markFailedAttempt: vi.fn(async () => "PENDING"),
    releaseClaims: vi.fn(async () => undefined),
  };
}

describe("outbox relay batch handling", () => {
  beforeEach(() => vi.clearAllMocks());

  it("dispatches emails/webhooks before audit intents claimed in the same batch", async () => {
    const order: string[] = [];
    audit.recordEvent.mockImplementation(async () => {
      order.push("audit");
      return {};
    });
    queues.enqueuePasswordResetEmail.mockImplementation(async () => {
      order.push("reset");
    });
    const repo = fakeRepo([evt("a1", "audit.record"), evt("p1", "job.password_reset")]);

    await new OutboxRelayService(repo as unknown as OutboxRepository).processBatch();

    expect(order).toEqual(["reset", "audit"]);
  });

  it("passes the outbox event to the audit service so earlier intents chain first", async () => {
    const repo = fakeRepo([evt("a1", "audit.record")]);
    await new OutboxRelayService(repo as unknown as OutboxRepository).processBatch();
    expect(audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }), {
      outboxEvent: { id: "a1", createdAt: expect.any(Date) },
    });
  });

  it("stops at the time budget and hands unstarted events back instead of letting the lease lapse", async () => {
    let clock = 0;
    audit.recordEvent.mockImplementation(async () => {
      clock += 40_000; // each audit write is slow
      return {};
    });
    const repo = fakeRepo([
      evt("a1", "audit.record"),
      evt("a2", "audit.record"),
      evt("a3", "audit.record"),
    ]);

    const relayed = await new OutboxRelayService(repo as unknown as OutboxRepository, undefined, {
      batchTimeBudgetMs: 60_000,
      now: () => clock,
    }).processBatch();

    expect(relayed).toBe(2);
    expect(repo.releaseClaims).toHaveBeenCalledWith(["a3"]);
    expect(repo.markProcessed).toHaveBeenCalledTimes(2);
  });

  it("a trigger that joins a running batch waits for the rerun it requested", async () => {
    const relay = new OutboxRelayService(fakeRepo([]) as unknown as OutboxRepository);
    let releaseFirst!: () => void;
    const order: string[] = [];
    vi.spyOn(relay, "processBatch")
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (releaseFirst = resolve));
        order.push("first batch done");
        return 0;
      })
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push("rerun done");
        return 1;
      });

    const kicked = relay.trigger(); // e.g. the kick from the previous request
    await Promise.resolve();
    // An event committed mid-batch: this caller needs the rerun, not just the first batch.
    const joined = relay.trigger().then(() => order.push("joined caller resolved"));
    releaseFirst();
    await Promise.all([kicked, joined]);

    expect(order).toEqual(["first batch done", "rerun done", "joined caller resolved"]);
  });
});
