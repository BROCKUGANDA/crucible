import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { canTransition, ENGINEERING_REQUIREMENTS, type RunState } from "@crucible/eval";
import { __resetRunsForTests, createWorkloadRoutes } from "../src/workloads.js";

/**
 * The run lifecycle, served.
 *
 * These routes existed and the state machine existed; nothing joined them. A run
 * was created with whatever verdict the verifier returned and no record of how
 * it got there, so "the run passed" could not be checked against "the run was
 * verified first" — the diagram described a process no code enforced. The tests
 * below drive the API and assert the recorded path, not just the final status.
 */

const DEV_SECRET = "crucible-local-dev-secret-not-for-production";

// The API refuses the dev session secret unless the host says so explicitly;
// the other route suites set the same flag. It is a test-only switch, not a
// default: a deployment that never sets AUTH_SECRET cannot sign anybody in.
process.env.AUTH_ALLOW_DEV_SECRET = "1";

function cookieFor(address: string): string {
  const now = Date.now();
  const payload = {
    address,
    issuedAt: Math.floor(now / 1000),
    expiresAt: Math.floor(now / 1000) + 60 * 60 * 24 * 7,
    aud: "http://localhost:3000",
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", DEV_SECRET).update(encoded).digest("base64url");
  return `__Host-crucible_session=${encoded}.${sig}`;
}

const CREATOR = "0x1111111111111111111111111111111111111111";

function app() {
  const instance = new Hono();
  // Client evidence is the demo/local switch; a production host refuses it and
  // the verdict is EVIDENCE_INCOMPLETE instead. That refusal has its own test.
  instance.route("/v1", createWorkloadRoutes({ allowClientEvidence: true }));
  return instance;
}

function task(over: Record<string, unknown> = {}) {
  return {
    slug: "worker-idempotency-repair",
    version: "1.0.0",
    repositorySnapshot: "sha256:" + "a".repeat(64),
    baseCommit: "abc123",
    baselineCommand: ["npm", "test"],
    expectedExitCode: 1,
    checks: [
      { id: "baseline_reproduction", required: true },
      { id: "public_regression", required: true },
      { id: "hidden_regression", required: true },
      { id: "forbidden_diff", required: true },
    ],
    rubricId: "engineering-regression",
    allowedPaths: ["src/**"],
    runnerImageDigest: "registry.example/runner@sha256:" + "b".repeat(64),
    ...over,
  };
}

type Event = { sequence: number; from: RunState; to: RunState };

function assertLegalPath(events: Event[]) {
  expect(events.length).toBeGreaterThan(0);
  events.forEach((event, index) => {
    expect(event.sequence).toBe(index + 1);
    // Every recorded move is one the machine allows. If this fails, the server
    // wrote a state it never proved.
    expect(canTransition(event.from, event.to), `${event.from} -> ${event.to}`).toBe(true);
    if (index > 0) expect(event.from).toBe(events[index - 1]!.to);
  });
}

describe("POST /v1/runs records a legal lifecycle", () => {
  beforeEach(() => __resetRunsForTests());

  it("goes queued → … → provisional result → dispute window on a passing run", async () => {
    const instance = app();
    const res = await instance.request("/v1/runs", {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({
        profile: "SOFTWARE_ENGINEERING",
        task: task(),
        // Every requirement the adapter will ask about. A partial set is
        // correctly INCOMPLETE, which is the next test's subject.
        evidence: ENGINEERING_REQUIREMENTS.map((requirement) => ({
          id: requirement.id,
          passed: true,
          detail: `${requirement.id} passed`,
        })),
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { run: { runId: string; status: string; state: string } };
    expect(body.run.status).toBe("PASS");
    expect(body.run.state).toBe("DISPUTE_WINDOW");

    const events = await instance.request(`/v1/runs/${body.run.runId}/events`, {
      headers: { cookie: cookieFor(CREATOR) },
    });
    expect(events.status).toBe(200);
    const log = (await events.json()) as { state: string; events: Event[] };
    assertLegalPath(log.events);
    expect(log.events[0]!.from).toBe("QUEUED");
    expect(log.events.at(-1)!.to).toBe("DISPUTE_WINDOW");
    // The window opens after the provisional result, never instead of it.
    expect(log.events.at(-2)!.to).toBe("PROVISIONAL_RESULT");
    // The verify step is in the record, not inferred from the final status.
    expect(log.events.some((e) => e.to === "VERIFYING")).toBe(true);
  });

  it("stops at EVIDENCE_INCOMPLETE when nothing observed the checks", async () => {
    const instance = app();
    const res = await instance.request("/v1/runs", {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ profile: "SOFTWARE_ENGINEERING", task: task() }),
    });
    const body = (await res.json()) as { run: { runId: string; status: string; state: string }; scorecard: { aggregate: number | null } };
    expect(body.run.status).toBe("INCOMPLETE");
    expect(body.run.state).toBe("EVIDENCE_INCOMPLETE");
    expect(body.scorecard.aggregate).toBeNull();

    const events = await instance.request(`/v1/runs/${body.run.runId}/events`, {
      headers: { cookie: cookieFor(CREATOR) },
    });
    const log = (await events.json()) as { events: Event[] };
    assertLegalPath(log.events);
    // A run with no evidence never reaches SCORING.
    expect(log.events.some((e) => e.to === "SCORING")).toBe(false);
  });

  it("stops at NEEDS_REVIEW for a detection task's unconfirmed finding", async () => {
    const instance = app();
    const res = await instance.request("/v1/runs", {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({
        profile: "SOFTWARE_ENGINEERING",
        task: task({ mode: "contract_detect" }),
        evidence: ENGINEERING_REQUIREMENTS.map((requirement) => ({
          id: requirement.id,
          passed: requirement.id !== "security_invariant",
          detail:
            requirement.id === "security_invariant"
              ? "candidate finding reproduced; severity unconfirmed"
              : `${requirement.id} passed`,
        })),
      }),
    });
    const body = (await res.json()) as {
      run: { runId: string; status: string; state: string; withheldReason: string | null };
      scorecard: { aggregate: number | null };
    };
    expect(body.run.status).toBe("NEEDS_REVIEW");
    expect(body.run.state).toBe("NEEDS_REVIEW");
    expect(body.run.withheldReason).toMatch(/reviewer/);
    expect(body.scorecard.aggregate).toBeNull();
  });

  it("serves the run's artifacts by digest", async () => {
    const instance = app();
    const created = await instance.request("/v1/runs", {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ profile: "SOFTWARE_ENGINEERING", task: task() }),
    });
    const { run } = (await created.json()) as { run: { runId: string } };
    const res = await instance.request(`/v1/runs/${run.runId}/artifacts`, {
      headers: { cookie: cookieFor(CREATOR) },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { artifacts: unknown[] };
    // The adapter executed nothing and says so; an empty list is the answer, not
    // an omission the caller has to guess at.
    expect(Array.isArray(body.artifacts)).toBe(true);
  });
});

describe("appeals preserve the original decision (§3.11)", () => {
  beforeEach(() => __resetRunsForTests());

  const STRANGER = "0x2222222222222222222222222222222222222222";

  async function scoredRun(instance: Hono) {
    const res = await instance.request("/v1/runs", {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({
        profile: "SOFTWARE_ENGINEERING",
        task: task(),
        evidence: ENGINEERING_REQUIREMENTS.map((requirement) => ({
          id: requirement.id,
          passed: true,
          detail: `${requirement.id} passed`,
        })),
      }),
    });
    const body = (await res.json()) as {
      run: { runId: string; state: string };
      report: { reportDigest: string };
    };
    return body;
  }

  it("opens the dispute window after the provisional result", async () => {
    const instance = app();
    const { run } = await scoredRun(instance);
    expect(run.state).toBe("DISPUTE_WINDOW");
  });

  it("accepts an appeal only from the dispute window", async () => {
    const instance = app();
    const { run } = await scoredRun(instance);

    // A run that has never been scored is not in the window.
    const unscored = await instance.request("/v1/runs", {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ profile: "SOFTWARE_ENGINEERING", task: task() }),
    });
    const unscoredBody = (await unscored.json()) as { run: { runId: string; state: string } };
    expect(unscoredBody.run.state).toBe("EVIDENCE_INCOMPLETE");
    const refused = await instance.request(`/v1/runs/${unscoredBody.run.runId}/appeals`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ reason: "no window" }),
    });
    expect(refused.status).toBe(409);
    const refusedBody = (await refused.json()) as { code: string };
    expect(refusedBody.code).toBe("illegal-transition");

    // From the window it is accepted, and a second appeal is refused: the run
    // has left the window for DISPUTED.
    const first = await instance.request(`/v1/runs/${run.runId}/appeals`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ reason: "the score ignored a passing check" }),
    });
    expect(first.status).toBe(201);
    const second = await instance.request(`/v1/runs/${run.runId}/appeals`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ reason: "again" }),
    });
    expect(second.status).toBe(409);
  });

  it("is creator-only, 404 for a stranger", async () => {
    const instance = app();
    const { run } = await scoredRun(instance);
    const res = await instance.request(`/v1/runs/${run.runId}/appeals`, {
      method: "POST",
      headers: { cookie: cookieFor(STRANGER), "content-type": "application/json" },
      body: JSON.stringify({ reason: "not mine" }),
    });
    expect(res.status).toBe(404);
  });

  it("leaves the original report digest unchanged after an appeal", async () => {
    const instance = app();
    const { run, report } = await scoredRun(instance);
    const originalDigest = report.reportDigest;

    const appealed = await instance.request(`/v1/runs/${run.runId}/appeals`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ reason: "recheck", evidenceDigest: "sha256:" + "c".repeat(64) }),
    });
    expect(appealed.status).toBe(201);

    const resolved = await instance.request(`/v1/runs/${run.runId}/appeals/resolve`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ note: "reviewed" }),
    });
    expect(resolved.status).toBe(200);

    const read = await instance.request(`/v1/runs/${run.runId}`, {
      headers: { cookie: cookieFor(CREATOR) },
    });
    const body = (await read.json()) as {
      run: {
        state: string;
        report: { reportDigest: string };
        scorecard: unknown;
        appeals: { status: string; resolutionNote: string | null }[];
      };
    };
    expect(body.run.report.reportDigest).toBe(originalDigest);
    expect(body.run.scorecard).not.toBeNull();
    expect(body.run.appeals).toHaveLength(1);
    expect(body.run.appeals[0]!.status).toBe("DISMISSED");
    expect(body.run.appeals[0]!.resolutionNote).toBe("reviewed");
    // Dismissed: the original decision stands, so the run is final again.
    expect(body.run.state).toBe("FINAL_RESULT");
  });

  it("records a superseding decision when the appeal is overturned", async () => {
    const instance = new Hono();
    instance.route(
      "/v1",
      createWorkloadRoutes({
        allowClientEvidence: true,
        adjudicate: () => "OVERTURNED",
      }),
    );
    const { run, report } = await scoredRun(instance);
    await instance.request(`/v1/runs/${run.runId}/appeals`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ reason: "wrong rubric" }),
    });
    const resolved = await instance.request(`/v1/runs/${run.runId}/appeals/resolve`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
    });
    expect(resolved.status).toBe(200);

    const read = await instance.request(`/v1/runs/${run.runId}`, {
      headers: { cookie: cookieFor(CREATOR) },
    });
    const body = (await read.json()) as {
      run: { state: string; report: { reportDigest: string }; appeals: { status: string }[] };
    };
    expect(body.run.state).toBe("SUPERSEDED");
    // The superseding decision is a state and an appeal record; the report it
    // superseded is byte-for-byte the one that was published.
    expect(body.run.report.reportDigest).toBe(report.reportDigest);
    expect(body.run.appeals[0]!.status).toBe("OVERTURNED");
  });

  it("refuses a caller-supplied outcome and an illegal resolution", async () => {
    const instance = app();
    const { run } = await scoredRun(instance);

    // No appeal yet: nothing to resolve.
    const early = await instance.request(`/v1/runs/${run.runId}/appeals/resolve`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
    });
    expect(early.status).toBe(409);

    await instance.request(`/v1/runs/${run.runId}/appeals`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ reason: "contest" }),
    });
    const stamped = await instance.request(`/v1/runs/${run.runId}/appeals/resolve`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
      body: JSON.stringify({ outcome: "OVERTURNED" }),
    });
    expect(stamped.status).toBe(400);
    const stampedBody = (await stamped.json()) as { code: string };
    expect(stampedBody.code).toBe("stamp_client_verdict_refused");

    // Resolving twice: the run has left DISPUTED.
    const once = await instance.request(`/v1/runs/${run.runId}/appeals/resolve`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
    });
    expect(once.status).toBe(200);
    const twice = await instance.request(`/v1/runs/${run.runId}/appeals/resolve`, {
      method: "POST",
      headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
    });
    expect(twice.status).toBe(409);
  });
});
