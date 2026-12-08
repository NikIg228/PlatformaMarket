import { afterEach, describe, expect, it, vi } from "vitest";
import { agentReconciliationDeadline, agentReconciliationTestDeadline } from "./agent-reconciliation-deadline";

const intervals = [{ fromMinute: 540, toMinute: 1080 }];
const week = Array.from({ length: 7 }, (_, index) => ({ day: index + 1, intervals: index < 5 ? intervals : [] }));

describe("agent reconciliation deadline", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps a working 15th and rolls over to January", () => {
    const calendar = { week, exceptions: [] };
    expect(agentReconciliationDeadline("2026-11", calendar)).toEqual({ nominalDate: "2026-12-15", dueDate: "2026-12-15" });
    expect(agentReconciliationDeadline("2026-12", calendar)).toEqual({ nominalDate: "2027-01-15", dueDate: "2027-01-15" });
  });

  it("moves Sunday back to Friday and skips a Friday exception", () => {
    expect(agentReconciliationDeadline("2026-10", { week, exceptions: [] })).toEqual({ nominalDate: "2026-11-15", dueDate: "2026-11-13" });
    expect(agentReconciliationDeadline("2026-10", { week, exceptions: [{ date: "2026-11-13", intervals: [] }] }))
      .toEqual({ nominalDate: "2026-11-15", dueDate: "2026-11-12" });
  });

  it("recognizes a working Saturday exception", () => {
    expect(agentReconciliationDeadline("2026-10", { week, exceptions: [{ date: "2026-11-14", intervals }] }))
      .toEqual({ nominalDate: "2026-11-15", dueDate: "2026-11-14" });
  });

  it("limits the synthetic calendar to a flagged isolated test database", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AGENT_RECONCILIATION_TEST_MODE", "true");
    vi.stubEnv("GITHUB_ACTIONS", "");
    const isolated = "postgresql://test@127.0.0.1:5432/dentmarket_audit_20260914?schema=public";
    vi.stubEnv("DATABASE_URL", isolated);
    vi.stubEnv("POSTGRES_TEST_DATABASE_URL", isolated);
    expect(agentReconciliationTestDeadline("2026-10")?.dueDate).toBe("2026-11-13");
    vi.stubEnv("AGENT_RECONCILIATION_TEST_MODE", "false");
    expect(agentReconciliationTestDeadline("2026-10")).toBeNull();
    vi.stubEnv("AGENT_RECONCILIATION_TEST_MODE", "true");
    vi.stubEnv("NODE_ENV", "production");
    expect(agentReconciliationTestDeadline("2026-10")).toBeNull();
    vi.stubEnv("NODE_ENV", "test");
    const work = "postgresql://test@127.0.0.1:5432/marketplace?schema=public";
    vi.stubEnv("DATABASE_URL", work);
    vi.stubEnv("POSTGRES_TEST_DATABASE_URL", work);
    expect(agentReconciliationTestDeadline("2026-10")).toBeNull();
  });
});
