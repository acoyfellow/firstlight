# Firstlight — AGENTS.md

1. Read `golden-paths.json` before changing any owner file.
2. Run `spock skill` before writing or editing any `.spock` file.
3. Never weaken a Spock invariant, an Alchemy Domain invariant, a negative `expect =` model, or a `--require-all-actions` / `--require-all-fields` trace check to make a test pass. Fix the code or update and re-prove the spec first.
4. No claim without evidence. No evidence without provenance. No trusted instrument without calibration. No verified discovery without independent challenge and reproduction. No optimization victory obtained by moving the measurement boundary.
5. Never represent a Blocked or unavailable measurement as 0.
6. Commands:
   - `spock test specs/`
   - `cd domain && npm run typecheck && npm test`
   - `bun run verify:traces`
