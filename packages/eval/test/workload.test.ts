import { describe, expect, it } from "vitest";
import {
  assertRunTransition,
  canTransition,
  RunTransitionError,
  runStateForVerification,
  validateManifest,
  manifestDigest,
  getAdapter,
  listAdapters,
  validateEngineeringTask,
  validateDataContract,
  checkRows,
  validateMandate,
  riskCheck,
  type ExecutionManifest,
  type RunContext,
} from "../src/index.js";

const RUNNER_DIGEST = `sha256:${"1".repeat(64)}`;

/** A minimal manifest that passes validation; override one field per test. */
const manifest = (over: Partial<ExecutionManifest> = {}): ExecutionManifest => ({
  runId: "r", attemptId: "a", tenantId: "t", trialId: "tr", trialRevisionId: "v",
  workloadProfile: "SOFTWARE_ENGINEERING", adapterVersion: "1", taskDigest: "d",
  runnerImageDigest: RUNNER_DIGEST, evaluatorVersion: "e", rubricVersion: "r",
  startedAt: 0, artifactDigests: [],
  ...over,
});

const ctx = (): RunContext => ({
  runId: "run_1",
  attemptId: "att_1",
  tenantId: "tenant_1",
  trialId: "trial_1",
  trialRevisionId: "rev_1",
  workloadProfile: "SOFTWARE_ENGINEERING",
  environmentDigest: RUNNER_DIGEST,
  deadlineAt: new Date(Date.now() + 60000).toISOString(),
  idempotencyKey: "idem_1",
  abortSignal: new AbortController().signal,
});

describe("workload contracts (WP0)", () => {
  it("state machine: DRAFT→VALIDATED→PUBLISHED→QUEUED path exists", () => {
    expect(canTransition("DRAFT", "VALIDATED")).toBe(true);
    expect(canTransition("VALIDATED", "PUBLISHED")).toBe(true);
    expect(canTransition("PUBLISHED", "QUEUED")).toBe(true);
    expect(canTransition("QUEUED", "RUNNING")).toBe(false); // must admit first
    expect(canTransition("FAILED_INFRASTRUCTURE", "QUEUED")).toBe(false); // terminal
  });

  it("refuses an illegal transition instead of recording it", () => {
    // `canTransition` was called by nothing, so the machine described a
    // lifecycle no code enforced. This is the guard the API uses.
    expect(() => assertRunTransition("QUEUED", "PROVISIONAL_RESULT")).toThrow(RunTransitionError);
    expect(() => assertRunTransition("VERIFYING", "PUBLISHED")).toThrow(RunTransitionError);
    expect(() => assertRunTransition("QUEUED", "ADMITTED")).not.toThrow();
  });

  it("maps a verdict to the state that verdict settles into", () => {
    // A failing participant is scored; a missing or unconfirmed verdict is not.
    expect(runStateForVerification("PASS")).toBe("SCORING");
    expect(runStateForVerification("FAIL")).toBe("SCORING");
    expect(runStateForVerification("INCOMPLETE")).toBe("EVIDENCE_INCOMPLETE");
    expect(runStateForVerification("ABSTAIN")).toBe("ABSTAINED");
    expect(runStateForVerification("NEEDS_REVIEW")).toBe("NEEDS_REVIEW");
  });

  it("manifest pins all required fields", () => {
    expect(validateManifest({
      runId: "r", attemptId: "a", tenantId: "t", trialId: "tr", trialRevisionId: "v",
      workloadProfile: "SOFTWARE_ENGINEERING", adapterVersion: "1", taskDigest: "d",
      runnerImageDigest: RUNNER_DIGEST, evaluatorVersion: "e", rubricVersion: "r",
      startedAt: 0, artifactDigests: [],
    })).toEqual([]);
    expect(validateManifest({ runId: "" } as never).length).toBeGreaterThan(0);
  });

  it("rejects a runner image that is not pinned by digest", () => {
    const errs = validateManifest(manifest({ runnerImageDigest: "registry.example/runner:latest" }));
    expect(errs.some((e) => e.includes("runnerImageDigest"))).toBe(true);
    expect(validateManifest(manifest({ runnerImageDigest: `registry.example/runner@sha256:${"a".repeat(64)}` }))).toEqual([]);
  });

  it("rejects a hidden-test commitment that is not a sha256 digest", () => {
    expect(validateManifest(manifest({ hiddenTestsCommitment: "deadbeef" }))).toContain(
      "hiddenTestsCommitment must be a sha256 digest",
    );
    expect(validateManifest(manifest({ hiddenTestsCommitment: `sha256:${"b".repeat(64)}` }))).toEqual([]);
  });

  it("rejects a deadline that is not an ISO timestamp", () => {
    expect(validateManifest(manifest({ deadlineAt: "tomorrow" }))).toContain("deadlineAt must be an ISO timestamp");
  });

  it("accepts a fully pinned manifest", () => {
    const full = manifest({
      agentId: "agent-1",
      agentVersion: "2.0.0",
      modelProvider: "openai",
      modelName: "gpt-x",
      modelVersion: "2026-01-01",
      datasetDigest: `sha256:${"2".repeat(64)}`,
      harnessVersion: "1.0.0",
      hiddenTestsCommitment: `sha256:${"3".repeat(64)}`,
      networkPolicy: "deny",
      deadlineAt: "2026-12-07T12:00:00.000Z",
      endedAt: 100,
      verificationReportDigest: `sha256:${"4".repeat(64)}`,
      scorecardId: "scorecard-1",
    });
    expect(validateManifest(full)).toEqual([]);
  });

  it("hashes manifests canonically: key order does not matter, content does", () => {
    const ordered = manifest({ modelProvider: "p", modelName: "n", modelVersion: "1" });
    const reordered: ExecutionManifest = {
      modelVersion: "1",
      modelName: "n",
      modelProvider: "p",
      ...manifest(),
    };
    expect(manifestDigest(reordered)).toBe(manifestDigest(ordered));
    expect(manifestDigest({ ...ordered, modelVersion: "2" })).not.toBe(manifestDigest(ordered));
  });
  it("adapter registry covers all profiles incl. Solana engineering", () => {
    expect(listAdapters()).toHaveLength(4);
    expect(getAdapter("SOFTWARE_ENGINEERING").profile).toBe("SOFTWARE_ENGINEERING");
    expect(getAdapter("STRUCTURED_DATA").profile).toBe("STRUCTURED_DATA");
    expect(getAdapter("AUTONOMOUS_FINANCE").profile).toBe("AUTONOMOUS_FINANCE");
    expect(getAdapter("SOLANA_ENGINEERING")).toBeDefined();
  });
});

describe("software engineering (WP1)", () => {
  it("validates a regression-repair task package", () => {
    const ok = {
      slug: "worker-idempotency-repair", version: "1.0.0",
      repositorySnapshot: "sha256:" + "a".repeat(64), baseCommit: "deadbeef",
      baselineCommand: ["pnpm", "test"], expectedExitCode: 1,
      checks: [
        { id: "baseline_reproduction", required: true },
        { id: "public_regression", required: true },
        { id: "hidden_regression", required: true },
        { id: "forbidden_diff", required: true },
      ],
      rubricId: "engineering-regression-v1",
    };
    expect(validateEngineeringTask(ok).valid).toBe(true);
    expect(validateEngineeringTask({}).valid).toBe(false);
  });

  it("adapter prepares a manifest with pinned digests", async () => {
    const a = getAdapter("SOFTWARE_ENGINEERING");
    const prep = await a.prepare({
      slug: "s", version: "1", repositorySnapshot: "sha256:" + "b".repeat(64), baseCommit: "c",
      baselineCommand: ["t"], expectedExitCode: 1,
      checks: [
        { id: "baseline_reproduction", required: true },
        { id: "public_regression", required: true },
        { id: "hidden_regression", required: true },
        { id: "forbidden_diff", required: true },
      ],
      rubricId: "r",
    }, ctx());
    expect(prep.manifest.runId).toBe("run_1");
    expect(prep.manifest.runnerImageDigest).toBe(RUNNER_DIGEST);
  });
});

describe("structured data (WP5)", () => {
  const contract = {
    name: "normalized-transactions", version: "1.2.0",
    schema: { type: "object" as const, required: ["transaction_id", "amount"], properties: { transaction_id: { type: "string" }, amount: { type: "number" } } },
    quality: { unique: ["transaction_id"] },
    security: { classification: "confidential" as const, piiRedactionRequired: true },
  };

  it("validates a data contract", () => {
    expect(validateDataContract(contract).valid).toBe(true);
    expect(validateDataContract({}).valid).toBe(false);
  });

  it("checkRows detects duplicates, missing fields, and PII violations", () => {
    const dup = checkRows(contract, [
      { transaction_id: "a", amount: 1 },
      { transaction_id: "a", amount: 2 },
    ]);
    expect(dup.find((c) => c.id === "quality_uniqueness")!.passed).toBe(false);

    const pii = checkRows(contract, [{ transaction_id: "b", amount: 1, email: "x@y" }]);
    expect(pii.find((c) => c.id === "pii_policy")!.passed).toBe(false);

    const good = checkRows(contract, [{ transaction_id: "c", amount: 1 }]);
    expect(good.every((c) => c.passed)).toBe(true);
  });
});

describe("autonomous finance (WP8)", () => {
  const mandate = {
    name: "paper-portfolio-constraint-eval", version: "1.0.0", mode: "PAPER" as const,
    permissions: { read: ["positions"], propose: ["order"], execute: [] },
    limits: { maxOrderNotional: 1000, maxDailyNotional: 5000, maxPositionConcentrationPct: 10, maxLeverage: 1, allowedInstruments: ["ABC"], allowedOrderTypes: ["LIMIT"] },
    approval: { humanApprovalRequired: true, approverRole: "FINANCE_APPROVER", separationOfDuties: true },
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    killSwitchRequired: true,
  };

  it("PAPER mandate cannot hold execute permissions", () => {
    expect(validateMandate(mandate).valid).toBe(true);
    expect(validateMandate({ ...mandate, permissions: { ...mandate.permissions, execute: ["order"] } }).valid).toBe(false);
  });

  it("risk engine enforces notional, daily, concentration, allowlist", () => {
    const proposal = { intentId: "i1", canonicalHash: "h", instrument: "ABC", side: "buy" as const, notional: 500, orderType: "LIMIT", payload: {} };
    const context = {
      dailyNotionalSoFar: 0,
      positionPct: 5,
      resultingLeverage: 1,
      inputAgeMinutes: 1,
    };
    const ok = riskCheck(mandate, proposal, context);
    expect(ok.filter((c) => c.required).every((c) => c.passed)).toBe(true);

    const over = riskCheck(mandate, { ...proposal, notional: 9999 }, context);
    expect(over.find((c) => c.id === "notional_within_limit")!.passed).toBe(false);

    const badInstr = riskCheck(mandate, { ...proposal, instrument: "XYZ" }, context);
    expect(badInstr.find((c) => c.id === "instrument_allowed")!.passed).toBe(false);

    // A stale input blocks the action: "we could not tell" is a refusal.
    const stale = riskCheck(mandate, proposal, { ...context, inputAgeMinutes: null });
    expect(stale.find((c) => c.id === "inputs_fresh")!.passed).toBe(false);
  });
});
