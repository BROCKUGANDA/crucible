/**
 * @file run-verification.ts — independent re-derivation of a run's verdict.
 *
 * Blueprint §1 lifecycle step 7 and §3.11: a verifier other than the one that
 * produced the report re-derives the verdict from the evidence and says
 * whether it still agrees. The full Argus class needs a chain, a committee and
 * a sandbox; this route needs none of them, because the only thing it does is
 * the part that matters here: take evidence, run the same `computeVerdict` the
 * runner's report was computed by, and compare the digests.
 *
 * It never writes the stored report. A disagreement is a recorded fact about
 * the run, not a correction of it: overwriting would let a later caller rewrite
 * history, and the dispute flow (§2.2) is where a disagreement is acted on.
 */
import { Hono } from "hono";
import {
  ENGINEERING_REQUIREMENTS,
  DATA_REQUIREMENTS,
  FINANCE_REQUIREMENTS,
  computeVerdict,
  type CheckEvidence,
  type RequiredCheck,
  type WorkloadProfile,
} from "@crucible/eval";
import { verifiedSessionFromContext } from "./auth.js";

/** One immutable record of an independent verification. */
export interface VerificationAttempt {
  at: number;
  matches: boolean;
  derivedDigest: string;
  derivedStatus: string;
  storedDigest: string | null;
}

/** The run fields this route reads. The store stays owned by workloads.ts. */
export interface VerifiableRun {
  runId: string;
  workloadProfile: WorkloadProfile;
  /** The session address that created the run; the only reader of the record. */
  createdBy: string;
  /** The pinned manifest; its adapterVersion names the verifier. */
  manifest: unknown;
  /** The requirement set the run was prepared under, when the record kept it. */
  requirements?: readonly RequiredCheck[];
  /** The stored verification report. Read-only here. */
  report?: unknown;
  /** Every verification attempt so far, oldest first. */
  verifications: VerificationAttempt[];
}

export interface RunVerificationDeps {
  /** Look up a run. Returns undefined for an unknown id. */
  getRun: (runId: string) => VerifiableRun | undefined;
  /**
   * Append an attempt to the run record. Must append, never replace: the
   * history of verifications is what makes a later one meaningful.
   */
  recordVerification: (runId: string, attempt: VerificationAttempt) => void;
  now?: () => number;
}

/**
 * Fields a caller may not supply: the verdict is the server's to compute, and
 * a verifier that is handed a status is not verifying anything.
 */
const FORBIDDEN_FIELDS = [
  "status",
  "score",
  "verdict",
  "aggregate",
  "verified",
  "report",
] as const;

/** The requirement set a profile is verified under. Exported for seeding/tests. */
export function requirementsForProfile(
  profile: WorkloadProfile,
): readonly RequiredCheck[] {
  switch (profile) {
    case "STRUCTURED_DATA":
      return DATA_REQUIREMENTS;
    case "AUTONOMOUS_FINANCE":
      return FINANCE_REQUIREMENTS;
    case "SOFTWARE_ENGINEERING":
    default:
      return ENGINEERING_REQUIREMENTS;
  }
}

/**
 * The verifier version for a re-derivation.
 *
 * `verifierVersion` is carried into the report but not into the check set the
 * digest covers, so it cannot change whether the digests agree. The run's own
 * adapter version is the honest value when the manifest has one.
 */
function verifierVersionFor(manifest: unknown): string {
  if (
    manifest &&
    typeof manifest === "object" &&
    "adapterVersion" in manifest
  ) {
    const version = manifest.adapterVersion;
    if (typeof version === "string" && version) return version;
  }
  return "independent-verifier/1.0.0";
}

/** The requirement set the run was prepared under: the record's, else the profile's. */
function requirementsForRun(run: VerifiableRun): readonly RequiredCheck[] {
  if (run.requirements && run.requirements.length > 0) return run.requirements;
  return requirementsForProfile(run.workloadProfile);
}

function storedReport(
  run: VerifiableRun,
): { status: string; reportDigest: string } | null {
  const report = run.report;
  if (!report || typeof report !== "object") return null;
  if (!("status" in report) || typeof report.status !== "string") return null;
  if (!("reportDigest" in report) || typeof report.reportDigest !== "string")
    return null;
  return { status: report.status, reportDigest: report.reportDigest };
}

function parseEvidence(
  value: unknown,
): { evidence: CheckEvidence[] } | { error: string } {
  if (!Array.isArray(value)) return { error: '"evidence" must be an array' };
  const evidence: CheckEvidence[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object")
      return { error: "each evidence entry must be an object" };
    // Foreign JSON: every field is narrowed before it is used.
    const e: Record<string, unknown> = entry;
    const { id, passed, detail, artifactDigest } = e;
    if (typeof id !== "string" || !id)
      return { error: "each evidence entry needs a string id" };
    if (typeof passed !== "boolean")
      return { error: `evidence "${id}" needs a boolean passed` };
    if (typeof detail !== "string")
      return { error: `evidence "${id}" needs a string detail` };
    if (artifactDigest !== undefined && typeof artifactDigest !== "string") {
      return { error: `evidence "${id}" artifactDigest must be a string` };
    }
    evidence.push({
      id,
      passed,
      detail,
      ...(typeof artifactDigest === "string" ? { artifactDigest } : {}),
    });
  }
  return { evidence };
}

export function createRunVerificationRoutes(deps: RunVerificationDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => Date.now());

  /**
   * Independently verify a run's evidence.
   *
   * Idempotent by construction: the same evidence against the same run yields
   * the same `derivedDigest`, so a retry records a second identical attempt and
   * nothing else. Evidence order does not matter either: `computeVerdict` keys
   * evidence by id and `checksDigest` sorts.
   */
  app.post("/runs/:runId/verify", async (c) => {
    const session = verifiedSessionFromContext(c);
    if (!session)
      return c.json({ error: "unauthenticated", code: "no-credential" }, 401);
    const run = deps.getRun(c.req.param("runId"));
    // 404, not 403: a stranger learns nothing about whether the run exists.
    if (!run || run.createdBy !== session.payload.address.toLowerCase()) {
      return c.json({ error: "run not found", code: "not-found" }, 404);
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: "invalid body" }, 400);
    }
    for (const forbidden of FORBIDDEN_FIELDS) {
      if (body[forbidden] !== undefined) {
        return c.json(
          {
            error: `"${forbidden}" is computed by the verifier and may not be supplied by a caller`,
            code: "stamp_client_verdict_refused",
          },
          400,
        );
      }
    }

    const parsed = parseEvidence(body.evidence);
    if ("error" in parsed)
      return c.json({ error: parsed.error, code: "bad-request" }, 400);
    const evidence = parsed.evidence;

    const requirements = requirementsForRun(run);
    const seen = new Set<string>();
    for (const entry of evidence) {
      if (seen.has(entry.id)) {
        return c.json(
          { error: `duplicate evidence id "${entry.id}"`, code: "bad-request" },
          400,
        );
      }
      seen.add(entry.id);
    }
    if (evidence.length > requirements.length) {
      return c.json(
        {
          error: `evidence has ${evidence.length} entries but the run requires ${requirements.length}`,
          code: "bad-request",
        },
        400,
      );
    }

    const derived = computeVerdict({
      requirements,
      evidence,
      outcome: "completed",
      verifierVersion: verifierVersionFor(run.manifest),
    }).report;

    const stored = storedReport(run);
    const matches =
      stored !== null && stored.reportDigest === derived.reportDigest;
    deps.recordVerification(run.runId, {
      at: now(),
      matches,
      derivedDigest: derived.reportDigest,
      derivedStatus: derived.status,
      storedDigest: stored?.reportDigest ?? null,
    });

    return c.json({
      matches,
      derived: { status: derived.status, reportDigest: derived.reportDigest },
      stored: stored ?? { status: null, reportDigest: null },
    });
  });

  /** The attempts recorded so far, oldest first. Read-only, creator-only. */
  app.get("/runs/:runId/verifications", (c) => {
    const session = verifiedSessionFromContext(c);
    if (!session)
      return c.json({ error: "unauthenticated", code: "no-credential" }, 401);
    const run = deps.getRun(c.req.param("runId"));
    if (!run || run.createdBy !== session.payload.address.toLowerCase()) {
      return c.json({ error: "run not found", code: "not-found" }, 404);
    }
    return c.json({ runId: run.runId, verifications: run.verifications });
  });

  return app;
}
