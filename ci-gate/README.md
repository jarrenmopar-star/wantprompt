# WantPrompt CI Proof Gate

A zero-dependency proof gate for prompt files. It fails your CI when a prompt:

- lints below a score threshold (contradictions, vagueness, no role/format/boundaries/example),
- carries prompt-injection patterns (instruction override, system extraction, role hijack, invisible unicode, base64 blobs),
- contains a secret pattern (API keys, tokens, cards) — values are never printed or written anywhere.

Every run can emit an **attestation JSON**: per-file sha256, lint/injection scores, secret count, verdict and reasons. Commit it or upload it as a build artifact to prove exactly which prompt bytes passed, when.

## GitHub Actions

```yaml
- uses: actions/checkout@v4
- uses: jarrenmopar-star/wantprompt/ci-gate@main
  with:
    files: "prompts/system.md prompts/support.md"
    min-score: "60"
    max-injection: "29"
```

## Plain CLI (any CI, or local)

```bash
node ci-gate/gate.js --attest attestation.json prompts/*.md
echo $?   # 0 pass, 1 gate failed, 2 usage error
```

Requires Node 18+. No npm install: `gate.js` uses only the standard library plus the shared checks in `../mcp/tools-lib.js` (the same code behind the WantPrompt MCP tools at https://wantprompt.com).

## Tests

```bash
node ci-gate/test-gate.js   # 14 checks: pass/fail paths, secrets, oversize, usage errors
```

Free tier of WantPrompt's proof/CI-gate line. Hosted attestation history and batch regression diffs are the Pro layer — see https://wantprompt.com/proof.html
