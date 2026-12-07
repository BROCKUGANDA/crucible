import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { ENGINEERING_REQUIREMENTS, computeVerdict } from "@crucible/eval";
import { __resetRunsForTests, createWorkloadRoutes } from "../src/workloads.js";
import {
  createRunVerificationRoutes,
  type VerifiableRun,
  type VerificationAttempt,
} from "../src/run-verification.js";

/**
 * Independent verification (§1 lifecycle step 7, §3.11).
 *
 * The route re-derives a run's verdict from evidence and compares digests. The
 * tests below prove the comparison actually decides the answer: matching
 * evidence agrees, altered evidence disagrees, and a disagreement never
 * rewrites the stored report.
 */

const DEV_SECRET = "crucible-local-dev-secret-not-for-production";
process.env.AUTH_ALLOW_DEV_SECRET = "1";

const CREATOR = "0x1111111111111111111111111111111111111111";
const STRANGER = "0x2222222222222222222222222222222222222222";

function cookieFor(address: string): string {
  const now = Date.now();
  const payload = {
    address,
    issuedAt: Math.floor(now / 1000),
    expiresAt: Math.floor(now / 1000) + 60 * 60 * 24 * 7,
    aud: "http://localhost:3000",
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", DEV_SECRET)
    .update(encoded)
    .digest("base64url");
  return `__Host-crucible_session=${encoded}.${sig}`;
}

function task() {
  return {
    slug: "worker-idempotency-repair",
    version: "1.0.0",
    repositorySnapshot: "sha256:" + "a".repeat(64),
    baseCommit: "abc123",
    baselineCommand: ["npm", "test"],
    expectedExitCode: 1,
    checks: ENGINEERING_REQUIREMENTS.map((r) => ({
      id: r.id,
      required: r.required,
    })),
    rubricId: "engineering-regression",
    allowedPaths: ["src/**"],
    runnerImageDigest: "registry.example/runner@sha256:" + "b".repeat(64),
  };
}

function passingEvidence() {
  return ENGINEERING_REQUIREMENTS.map((requirement) => ({
    id: requirement.id,
    passed: true,
    detail: `${requirement.id} passed`,
  }));
}

type Body = {
  run: { runId: string; status: string; report: { reportDigest: string } };
};

/** Create a real run through POST /v1/runs, so the stored report is the server's own. */
async function createRun(instance: Hono): Promise<Body["run"]> {
  const res = await instance.request("/v1/runs", {
    method: "POST",
    headers: { cookie: cookieFor(CREATOR), "content-type": "application/json" },
    body: JSON.stringify({
      profile: "SOFTWARE_ENGINEERING",
      task: task(),
      evidence: passingEvidence(),
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as Body).run;
}

async function verify(
  instance: Hono,
  runId: string,
  body: unknown,
  address = CREATOR,
): Promise<Response> {
  return instance.request(`/v1/runs/${runId}/verify`, {
    method: "POST",
    headers: { cookie: cookieFor(address), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /v1/runs/:runId/verify", () => {
  let instance: Hono;
  beforeEach(() => {
    __resetRunsForTests();
    instance = new Hono();
    instance.route("/v1", createWorkloadRoutes({ allowClientEvidence: true }));
  });

  it("matching evidence agrees with the stored report", async () => {
    const run = await createRun(instance);
    const res = await verify(instance, run.runId, {
      evidence: passingEvidence(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      matches: boolean;
      derived: { status: string; reportDigest: string };
      stored: { status: string; reportDigest: string };
    };
    expect(body.matches).toBe(true);
    expect(body.derived.reportDigest).toBe(body.stored.reportDigest);
    expect(body.derived.status).toBe("PASS");

    // Evidence order is irrelevant: the digest is over a sorted check set.
    const reordered = await verify(instance, run.runId, {
      evidence: [...passingEvidence()].reverse(),
    });
    const again = (await reordered.json()) as {
      matches: boolean;
      derived: { reportDigest: string };
    };
    expect(again.matches).toBe(true);
    expect(again.derived.reportDigest).toBe(body.derived.reportDigest);
  });

  it("altered evidence disagrees and leaves the stored report unchanged", async () => {
    const run = await createRun(instance);
    const before = (await (
      await instance.request(`/v1/runs/${run.runId}`, {
        headers: { cookie: cookieFor(CREATOR) },
      })
    ).json()) as { run: { report: { reportDigest: string; status: string } } };

    const altered = passingEvidence().map((entry) =>
      entry.id === "hidden_regression"
        ? { ...entry, passed: false, detail: "hidden suite failed" }
        : entry,
    );
    const res = await verify(instance, run.runId, { evidence: altered });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      matches: boolean;
      derived: { status: string; reportDigest: string };
      stored: { status: string; reportDigest: string };
    };
    expect(body.matches).toBe(false);
    expect(body.derived.reportDigest).not.toBe(body.stored.reportDigest);
    expect(body.derived.status).toBe("FAIL");

    const after = (await (
      await instance.request(`/v1/runs/${run.runId}`, {
        headers: { cookie: cookieFor(CREATOR) },
      })
    ).json()) as {
      run: {
        report: { reportDigest: string; status: string };
        verifications: VerificationAttempt[];
      };
    };
    expect(after.run.report).toEqual(before.run.report);
    // The attempt is recorded, not applied.
    expect(after.run.verifications).toHaveLength(1);
    expect(after.run.verifications[0]!.matches).toBe(false);
    expect(after.run.verifications[0]!.derivedDigest).toBe(
      body.derived.reportDigest,
    );
  });

  it("refuses a caller-supplied status", async () => {
    const run = await createRun(instance);
    const res = await verify(instance, run.runId, {
      evidence: passingEvidence(),
      status: "PASS",
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("stamp_client_verdict_refused");
  });

  it("404s a stranger and never records their attempt", async () => {
    const run = await createRun(instance);
    const res = await verify(
      instance,
      run.runId,
      { evidence: passingEvidence() },
      STRANGER,
    );
    expect(res.status).toBe(404);

    const record = (await (
      await instance.request(`/v1/runs/${run.runId}`, {
        headers: { cookie: cookieFor(CREATOR) },
      })
    ).json()) as { run: { verifications: VerificationAttempt[] } };
    expect(record.run.verifications).toHaveLength(0);
  });

  it("refuses duplicate evidence ids", async () => {
    const run = await createRun(instance);
    const evidence = passingEvidence();
    const res = await verify(instance, run.runId, {
      evidence: [...evidence, evidence[0]],
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/duplicate/);
  });

  it("refuses more evidence than the requirement set", async () => {
    const run = await createRun(instance);
    const res = await verify(instance, run.runId, {
      evidence: [
        ...passingEvidence(),
        { id: "extra", passed: true, detail: "extra" },
      ],
    });
    expect(res.status).toBe(400);
  });

  it("is idempotent: the same evidence twice yields the same derivedDigest", async () => {
    const run = await createRun(instance);
    const first = (await (
      await verify(instance, run.runId, { evidence: passingEvidence() })
    ).json()) as {
      derived: { reportDigest: string };
    };
    const second = (await (
      await verify(instance, run.runId, { evidence: passingEvidence() })
    ).json()) as {
      derived: { reportDigest: string };
    };
    expect(second.derived.reportDigest).toBe(first.derived.reportDigest);
  });
});

describe("digest comparison is the deciding branch", () => {
  const requirements = ENGINEERING_REQUIREMENTS;
  const stored = computeVerdict({
    requirements,
    evidence: passingEvidence(),
    outcome: "completed",
    verifierVersion: "test/1.0.0",
  }).report;

  function recordRun(reportDigest: string): VerifiableRun {
    return {
      runId: "run-fixed",
      workloadProfile: "SOFTWARE_ENGINEERING",
      createdBy: CREATOR,
      manifest: { adapterVersion: "test/1.0.0" },
      requirements,
      report: { status: "PASS", reportDigest },
      verifications: [],
    };
  }

  it("matches when digests are equal and not when the stored one differs", async () => {
    const attempts: { runId: string; attempt: VerificationAttempt }[] = [];
    const run = recordRun(stored.reportDigest);
    const instance = new Hono();
    instance.route(
      "/v1",
      createRunVerificationRoutes({
        getRun: () => run,
        recordVerification: (runId, attempt) => {
          attempts.push({ runId, attempt });
          run.verifications.push(attempt);
        },
      }),
    );

    const equal = await verify(instance, run.runId, {
      evidence: passingEvidence(),
    });
    expect(((await equal.json()) as { matches: boolean }).matches).toBe(true);

    run.report = { status: "PASS", reportDigest: "sha256:" + "0".repeat(64) };
    const unequal = await verify(instance, run.runId, {
      evidence: passingEvidence(),
    });
    expect(((await unequal.json()) as { matches: boolean }).matches).toBe(
      false,
    );
    expect(attempts).toHaveLength(2);
    expect(attempts[0]!.attempt.matches).toBe(true);
    expect(attempts[1]!.attempt.matches).toBe(false);
  });
});
