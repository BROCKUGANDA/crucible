import { describe, expect, it } from "vitest";
import { resolveProfile, validateProfile } from "../src/profile.js";

/**
 * The profile gate.
 *
 * Preview and production refuse at boot on purpose — the runbook's gates are the price
 * of admission, and a profile that starts before its gates exist is a profile nobody can
 * trust. These tests pin the refusals, because a gate that cannot say no is decoration.
 */

describe("resolveProfile", () => {
  it("treats unset as no profile (the previous behaviour), not as demo", () => {
    // A host whose .env predates the variable must not crash — measured: the VPS .env
    // had no such line, and the swapped api container went unhealthy on its first probe.
    expect(resolveProfile(undefined)).toBeNull();
    expect(resolveProfile("")).toBeNull();
    expect(resolveProfile("  ")).toBeNull();
  });

  it("accepts the three names case-insensitively when set", () => {
    expect(resolveProfile(" Demo ")).toBe("demo");
    expect(resolveProfile("preview")).toBe("preview");
    expect(resolveProfile("production")).toBe("production");
  });

  it("refuses anything else instead of guessing", () => {
    expect(() => resolveProfile("staging")).toThrow(/unknown CRUCIBLE_PROFILE/);
  });
});

describe("validateProfile", () => {
  const demo = { chainId: 31337, env: { REAL_VALUE_OPERATIONS: "0" } as NodeJS.ProcessEnv };

  it("allows demo on the local chain with real-value operations off", () => {
    expect(() => validateProfile("demo", demo)).not.toThrow();
    // Unset means 0: the demo's honest default.
    expect(() =>
      validateProfile("demo", { chainId: 31337, env: {} as NodeJS.ProcessEnv }),
    ).not.toThrow();
  });

  it("refuses demo on any other chain", () => {
    expect(() =>
      validateProfile("demo", { chainId: 1, env: { REAL_VALUE_OPERATIONS: "0" } as NodeJS.ProcessEnv }),
    ).toThrow(/requires CHAIN_ID=31337/);
  });

  it("refuses real-value operations on a valueless demo chain", () => {
    expect(() =>
      validateProfile("demo", {
        chainId: 31337,
        env: { REAL_VALUE_OPERATIONS: "1" } as NodeJS.ProcessEnv,
      }),
    ).toThrow(/requires REAL_VALUE_OPERATIONS=0/);
  });

  it("allows preview on Sepolia with a testnet RPC and real-value operations off", () => {
    const preview = {
      chainId: 11155111,
      env: { RPC_URL: "https://sepolia.example", REAL_VALUE_OPERATIONS: "0" } as NodeJS.ProcessEnv,
    };
    expect(() => validateProfile("preview", preview)).not.toThrow();
  });

  it("refuses preview off Sepolia, without an RPC, or with real-value operations on", () => {
    const ok = { RPC_URL: "https://sepolia.example", REAL_VALUE_OPERATIONS: "0" } as NodeJS.ProcessEnv;
    expect(() => validateProfile("preview", { chainId: 31337, env: ok })).toThrow(/requires CHAIN_ID=11155111/);
    expect(() => validateProfile("preview", { chainId: 11155111, env: { REAL_VALUE_OPERATIONS: "0" } as NodeJS.ProcessEnv })).toThrow(/requires RPC_URL/);
    expect(() => validateProfile("preview", { chainId: 11155111, env: { ...ok, REAL_VALUE_OPERATIONS: "1" } })).toThrow(/requires REAL_VALUE_OPERATIONS=0/);
  });

  it("still refuses production, naming the gates", () => {
    expect(() => validateProfile("production", demo)).toThrow(
      /production is not implemented in this build/,
    );
  });
});

describe("production startup policy", () => {
  it("does not treat an unset profile as an implicit production opt-in", () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(() => validateProfile(resolveProfile(process.env.CRUCIBLE_PROFILE) ?? "production", { chainId: 31337, env: process.env })).toThrow();
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});
