# WantPrompt CI Proof Gate

A zero-dependency proof gate for prompt files. It fails your CI when a prompt:

- lints below a score threshold (contradictions, vagueness, no role/format/boundaries/example),
- carries prompt-injection patterns (instruction override, system extraction, role hijack, invisible unicode, base64 blobs),
- contains a secret pattern (API keys, tokens, cards) — values are never printed or written anywhere.

Every run can emit an **attestation JSON**: per-file raw-byte sha256, byte count, lint/injection scores, secret count, verdict and reasons, the thresholds used, and a **digest over the whole attestation** so any later edit is detectable. Commit it or upload it as a build artifact to prove exactly which prompt bytes passed, when, and under which thresholds.

## Verify a committed attestation

Anyone can re-check a committed attestation against the files on disk — no trust in the original run required. Verify recomputes the digest, every raw-byte hash, and every score under the attested thresholds, and fails on any drift or tampering:

```bash
node ci-gate/gate.js --verify attestation.json
echo $?   # 0 verified, 1 mismatch/tampered, 2 unreadable attestation
```

Attestation paths must resolve inside the working directory; absolute paths, `../` escapes, and symlinks pointing outside the repo are rejected, so a crafted attestation cannot make CI hash files outside the checkout. Pre-1.1 attestations (no digest/thresholds) still verify, with warnings.

## Adopting on legacy prompts (baseline ratchet)

A gate that fails CI on day one never gets turned on. Record a baseline once,
commit it, and CI then fails only on **regression** — a lint drop, an
injection rise, new secret patterns, a new failing file, a previously passing
file now failing, structural errors (missing/oversize/invalid UTF-8, never
grandfathered), or loosening the thresholds the baseline was recorded under.
Files already failing are grandfathered and reported as warnings until fixed;
fixed files are reported as improved, so you can re-baseline to lock gains in.

```bash
node ci-gate/gate.js --update-baseline baseline.json prompts/*.md   # exits 0, writes baseline
node ci-gate/gate.js --baseline baseline.json prompts/*.md          # exits 1 only on regression
```

The baseline must carry a valid attestation digest — a hand-edited baseline
(edited scores, duplicate or `../` paths, no digest) is rejected, exit 2.
`--update-baseline` refuses to write if any file has a structural error.
The attestation verdict stays absolute; the ratchet verdict is recorded
separately (`attestation.ratchet`) and covered by the digest.

## GitHub Actions

Gate prompts on every push:

```yaml
- uses: actions/checkout@v4
- uses: jarrenmopar-star/wantprompt/ci-gate@main
  with:
    files: "prompts/system.md prompts/support.md"
    min-score: "60"
    max-injection: "29"
    # baseline: "baseline.json"   # optional: grandfather legacy failures, fail only on regression
```

Or verify the attestation you committed:

```yaml
- uses: actions/checkout@v4
- uses: jarrenmopar-star/wantprompt/ci-gate@main
  with:
    verify: "attestation.json"
```

## Plain CLI (any CI, or local)

```bash
node ci-gate/gate.js --attest attestation.json prompts/*.md
echo $?   # 0 pass, 1 gate failed, 2 usage error
```

Requires Node 18+. No npm install and no other files: the checks are vendored in `checks.js` (extracted verbatim from the same code behind the WantPrompt MCP tools at https://wantprompt.com, parity-tested against the source).

Hardening notes: directories, FIFOs and devices are rejected instead of crashing or hanging CI; invalid UTF-8 fails with the raw-byte hash still recorded; a file that changes mid-read fails rather than attesting bytes that no longer exist; duplicate paths are deduped; symlink entries are flagged in the attestation.

## Tests

```bash
node ci-gate/test-gate.js   # 65 checks: pass/fail paths, secrets, oversize, raw-byte hashing, digest tamper, verify drift/escape/symlink, baseline ratchet regressions/refusals, usage errors
```

Free tier of WantPrompt's proof/CI-gate line. Hosted attestation history and batch regression diffs are the Pro layer — see https://wantprompt.com/proof.html
