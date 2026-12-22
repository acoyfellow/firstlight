import { describe, expect, it } from "bun:test";
import { mcnemarExactP, runThreeArmTrial } from "./three-arm.ts";

describe("firstlight 3-arm placebo + truncation-cap gate", () => {
  it("flags PLACEBO_UNSEPARATED when treatment beats base but not shuffled placebo (NemoSand pattern)", async () => {
    const items = Array.from({ length: 64 }, (_, i) => i);
    const receipt = await runThreeArmTrial({
      trialId: "nemosand-placebo-check",
      items,
      evaluate: (arm, i) => {
        // Base gets 30/64, Placebo gets 39/64, Treatment gets 43/64 (p vs base < 0.01, p vs placebo > 0.05)
        if (arm === "base") return { correct: i < 30, truncated: false, tokensUsed: 1500 };
        if (arm === "placebo") return { correct: i < 39, truncated: false, tokensUsed: 1350 };
        return { correct: i < 43, truncated: false, tokensUsed: 1300 };
      },
    });

    expect(receipt.stats.pVsBase).toBeLessThan(0.05);
    expect(receipt.stats.pVsPlacebo).toBeGreaterThan(0.05);
    expect(receipt.verdict).toBe("PLACEBO_UNSEPARATED");
  });

  it("flags TRUNCATION_CONFOUNDED when gain comes solely from avoiding thinking-cap cutoffs", async () => {
    const items = Array.from({ length: 60 }, (_, i) => i);
    const receipt = await runThreeArmTrial({
      trialId: "cap-truncation-confound",
      items,
      evaluate: (arm, i) => {
        // On non-truncated items, all arms have identical 75% accuracy.
        // Base & placebo truncate on 20/60 items (scoring 0); treatment never truncates.
        const isCapVictim = i >= 40;
        if (arm === "base" || arm === "placebo") {
          if (isCapVictim) return { correct: false, truncated: true, tokensUsed: 2048 };
          return { correct: i < 30, truncated: false, tokensUsed: 1200 }; // 30/40 = 75%
        }
        // Treatment avoids truncation and still gets 75% (45/60) overall
        return { correct: i < 45, truncated: false, tokensUsed: 1100 };
      },
    });

    expect(receipt.stats.truncationConfounded).toBe(true);
    expect(receipt.verdict).toBe("TRUNCATION_CONFOUNDED");
  });

  it("emits VERIFIED when treatment beats both base and placebo on non-truncated reasoning", async () => {
    const items = Array.from({ length: 64 }, (_, i) => i);
    const receipt = await runThreeArmTrial({
      trialId: "genuine-lift",
      items,
      evaluate: (arm, i) => {
        if (arm === "base") return { correct: i < 28, truncated: false, tokensUsed: 1400 };
        if (arm === "placebo") return { correct: i < 30, truncated: false, tokensUsed: 1380 };
        return { correct: i < 48, truncated: false, tokensUsed: 1200 };
      },
    });

    expect(receipt.verdict).toBe("VERIFIED");
    expect(receipt.stats.pVsBase).toBeLessThan(0.01);
    expect(receipt.stats.pVsPlacebo).toBeLessThan(0.01);
    expect(receipt.receiptHash).toHaveLength(64);
  });

  it("produces deterministic blind interleaving order for the same seed", async () => {
    const items = [1, 2, 3, 4, 5, 6];
    const a = await runThreeArmTrial({
      trialId: "det-check",
      seed: "seed-42",
      items,
      evaluate: () => ({ correct: true }),
    });
    const b = await runThreeArmTrial({
      trialId: "det-check",
      seed: "seed-42",
      items,
      evaluate: () => ({ correct: true }),
    });
    expect(a.blindOrderHash).toBe(b.blindOrderHash);
    expect(mcnemarExactP(0, 0)).toBe(1);
  });
});
