# firstlight

> The stars existed before the telescope.
> The cells existed before the microscope.
> **What else is already here?**

An instrument for discovering what is hiding in plain sight.

- **Spock** (`specs/*.spock`) formally verifies all 18 golden paths (exhaustive model checks, unbounded inductive proofs, negative bug models, and runtime trace conformance).
- **Alchemy Domain** (`domain/src/`) enforces the scientific invariants with Z3 inductive verification (`Verify.aggregate`) and executable `Story` tests.
- **Spore** provides living, forkable experimental worlds.
- **Assay** dispatches bounded `gemini-4-neon` fleets with hidden evaluators and relay-enforced budgets.
- **First customer:** `cloudterm`. **First independent examination:** `termlab`.

## Commands

```sh
spock test specs/
cd domain && npm run typecheck && npm test
bun run verify:traces
bun run workbench
```
