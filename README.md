# firstlight

> The stars existed before the telescope.
> The cells existed before the microscope.
> **What else is already here?**

An instrument for discovering what is hiding in plain sight — and proving claims so they cannot be forged, p-hacked, or rubber-stamped.

Live on Cloudflare Workers at **[firstlight.customer0.dev](https://firstlight.customer0.dev)**.

- **Attestor Worker + SQLite Durable Object (`worker/src/`):** Holds the WebCrypto **Ed25519** signing key and canonical append-only hash-chained ledger (`seq`, `prevHash`, `entryHash`, `signature`). Every `[control, planted_1..k, candidate]` arm executes in CSPRNG-shuffled **blind order** inside a brand-new ephemeral **`env.LOADER` V8 isolate** with **`globalOutbound: null`** (zero network, zero host filesystem, zero cross-arm memory).
- **Hardened Claim Kernel & CLI (`src/claim.ts`, `src/attestor.ts`, `src/cli.ts`):** Defeats `6/6` Round-1 red-team exploits (`src/claim-redteam.test.ts`), proves Round-2 host-level boundaries (`src/attestor-redteam2.test.ts`), and defeats `9/9` attacks live inside `AttestorDO` + `env.LOADER`.
- **Spock** (`specs/*.spock`) formally verifies all 18 golden paths (exhaustive model checks, unbounded inductive proofs, negative bug models, and runtime trace conformance).
- **Alchemy Domain** (`domain/src/`) enforces the scientific invariants with Z3 inductive verification (`Verify.aggregate`) and executable `Story` tests.
- **First dogfood proof:** [`cloudterm`](https://cloudterm.customer0.dev/) on `termlab` (`tui-session 5.60×`, `shader-60hz 4.27×`, `many-1000 3.43×`, `full-redraw 2.31×`, `halfblock-60hz 2.07×`, `maxReg 0.75%`, `18/18 VT`, `10/10 usability`, pure DOM `canvas: false`).

## Commands

```sh
wrangler dev --local --ip 127.0.0.1 --port 8791
bun test src/claim.test.ts src/claim-redteam.test.ts src/attestor-redteam2.test.ts
spock test --no-cache specs/
cd domain && npm run typecheck && npm test
bun run verify:traces
```

## Use on any GitHub repository (6 lines)

Add `.github/workflows/firstlight.yml` to any JS/TS repo to run diff-scoped native Rust mutation testing (`mutant`) + bite-rate verification (`teeth`) with a cached binary and clean-tree guarantee:

```yaml
name: Firstlight Verify
on: [pull_request]
permissions:
  contents: read
jobs:
  verify:
    uses: acoyfellow/firstlight/.github/workflows/verify.yml@main
    with:
      test-cmd: bun test
```

Pass `files: src/foo.ts` to pin specific modules, or omit `files` to auto-scope to PR-touched lines (`--base origin/main`). Set `advisory: false` for fail-closed gating.

## Pre-deploy / local / Spore CLI (`firstlight-verify`)

For repos that deploy directly (e.g. from `spore` or local/agent sessions rather than GitHub Actions), run the single zero-dependency CLI before deploy:

```sh
node bin/firstlight-verify.mjs <repoPath> \
  --files src/bitboard-gate.mjs \
  --test "node --test test/bitboard-gate.test.mjs" \
  --attest https://firstlight.customer0.dev \
  --ledger spore-predeploy
```

Omit `--files` to auto-scope to diff lines (`--base origin/main`). Add `--advisory` to report without blocking deploy, or `--json` for machine-readable receipts.
