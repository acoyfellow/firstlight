# Native width calibration

Use Node 22.23.4 with `--experimental-strip-types`. From the Firstlight root:

```sh
node --experimental-strip-types --test examples/native-width/verify.test.mjs
subject=$(mktemp -d)
git clone https://github.com/acoyfellow/cloudterm.git "$subject"
sha=91bf3bca8ee8ac871493cb25bea193a1f524699b
git -C "$subject" checkout --detach "$sha"
node --experimental-strip-types scripts/cloudterm-native.mjs "$subject" "$sha" examples/native-width/native.json examples/native-width/receipt.json
```

The second command reconstructs the harness from committed bytes and compares its hash against the signed claim. Omit the final receipt argument to emit the request without sending it. The native report comes from acoyfellow/mutant `11d8adade8fa0688461db5145800f974aa894d2c` running all eight operators on `src/wcwidth.ts` with `bun test src/wcwidth.test.ts`. Regenerate the report independently to verify its provenance; the signature alone cannot prove how it was produced.

[Ledger](https://firstlight.customer0.dev/api/ledger?ledger=cloudterm-native-91bf3bca). The Ed25519 verification key was pinned from the HTTPS public-key endpoint before submission. This is calibration, not a comparison between two releases. Control and candidate are the same clean implementation. The harness replays 14 synchronous `toBe` assertions with a minimal adapter, not the Bun runtime. Each native edit must produce an assertion mismatch, not merely an isolate exception. This example is specific to this source, assertion shape, transpiler and commit.
