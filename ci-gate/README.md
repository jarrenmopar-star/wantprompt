# WantPrompt CI Proof Gate

![dogfood](https://github.com/jarrenmopar-star/wantprompt-ci-gate/actions/workflows/dogfood.yml/badge.svg)

A zero-dependency proof gate for prompt files. It fails your CI when a prompt:

- lints below a score threshold (contradictions, vagueness, no role/format/boundaries/example),
- carries prompt-injection patterns (instruction override, system extraction, role hijack, invisible unicode, base64 blobs),
- contains a secret pattern (API keys, tokens, cards) — values are never printed or written anywhere.

Failures explain themselves (v1.8): under each failing file the gate prints its top findings and concrete fixes — `[bad] Possible contradiction… Fix: Pick one, or scope each…`, injection patterns by type/count, secret patterns by rule/count (values never reported). The same findings land in PR annotations (top finding), the job summary ("Why files failed"), and SARIF messages. Findings are display-only: they are stripped before the attestation is built, so the attested schema/digest are unchanged and older attestations still verify.

Add `--explain` for the machine-readable why (v1.12): with `--json`, stdout becomes `{attestation, explain}` where `explain` is `{attested: false, files: [{path, verdict, findings, lines}]}` — structured findings (lint `kind/level/msg/fix`, injection `kind/type/count/weight`, secret `kind/type/count`; values and matched text never included) for every gated file, passing files included, so an agent or script can act on the fixes without scraping console text. The nested `attestation` is byte-for-byte the plain `--json` output and verifies on its own; the wrapper itself is not an attestation and `--verify` rejects it. Without `--json`, `--explain` prints findings for passing files too (default: failing files only). `--verify --explain` recomputes findings from the files on disk now — only for entries that pass verify's path checks, so a crafted attestation cannot make it read outside the working directory — and `--json` carries them as `explain` inside the verification result. The Action exposes this as the optional `explain` input (`"true"` to enable), passed in both verify and gate branches.

Every run can emit an **attestation JSON**: per-file raw-byte sha256, byte count, lint/injection scores, secret count, verdict and reasons, the thresholds used, and a **digest over the whole attestation** so any later edit is detectable. Commit it or upload it as a build artifact to prove exactly which prompt bytes passed, when, and under which thresholds.

## Verify a committed attestation

Anyone can re-check a committed attestation against the files on disk — no trust in the original run required. Verify recomputes the digest, every raw-byte hash, and every score under the attested thresholds, and fails on any drift or tampering:

```bash
node ci-gate/gate.js --verify attestation.json
echo $?   # 0 verified, 1 mismatch/tampered, 2 unreadable attestation
```

Attestation paths must resolve inside the working directory; absolute paths, `../` escapes, and symlinks pointing outside the repo are rejected, so a crafted attestation cannot make CI hash files outside the checkout. Pre-1.1 attestations (no digest/thresholds) still verify, with warnings.

Add `--max-age-days N` to bound how old that proof may be (v1.13): verification then also fails when the digest-covered `generated_at` is over N days old, so a committed attestation cannot verify forever while nobody re-runs the gate. Exactly N days passes, fractional limits work (`0.5` = 12 hours), and a missing, impossible (e.g. Feb 30), non-ISO, or future-beyond-clock-skew timestamp fails closed instead of warning — editing `generated_at` to look fresh breaks the digest, so the only way back to green is a fresh gate run. `--json` carries a `freshness` block (`max_age_days`, `generated_at`, `age_days`, `fresh`); without the flag the result shape and warning behavior are unchanged. The flag is verify-only (a fresh gate run is fresh by construction); the Action exposes it as the optional `max-age-days` input, which errors if set without `verify`.

```bash
node ci-gate/gate.js --verify attestation.json --max-age-days 30
```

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

## Gate only changed files (--changed-from)

In a large or legacy repo you can adopt the gate incrementally by gating only
the candidate prompt files that changed versus a base ref, complementing the
baseline ratchet:

```bash
node ci-gate/gate.js --attest attestation.json --changed-from origin/main prompts/*.md
echo $?   # 0 pass, 1 gate failed, 2 usage/git error
```

The changed set is the union of, all with `git diff --name-status -z`:
1. `git diff --name-status -z REF...HEAD --` (three-dot: merge-base to HEAD)
2. `git diff --name-status -z --` (unstaged changes)
3. `git diff --cached --name-status -z --` (staged changes)
plus untracked files from `git ls-files --others --exclude-standard -z`.

Semantics:
- Renames/copies enter the changed set under **both** the old and the new path,
  so a workflow still listing the old name is gated on it and fails structural
  checks rather than skipping it.
- A deleted candidate stays in the set, is gated, and fails with a structural
  error (file not found).
- Candidates that did not change are **skipped**: never gated, never reported
  as passed. They appear in the attestation's `changed_from.skipped` list and
  as `SKIP unchanged vs REF: path` lines in non-JSON output.
- When no candidate changed, the run passes with `exit 0`, an empty
  `files: []` attestation (`changed_from.gated === 0`) — this is the only
  empty-files pass — and prints
  `PASS no candidate prompt files changed vs REF (N skipped)`.
- `changed_from` is covered by the attestation digest. `--verify` accepts an
  empty `files` list only when the digest matches and `changed_from` is an
  object with `gated === 0`, a `skipped` array, a non-empty `ref`, and a
  `pass` verdict; every other empty-files attestation fails exactly as before.
- REF is fail-closed validated: leading `-`, whitespace/control characters,
  `..`, `@{`, backslash, `:`, `?`, `*`, `[` are rejected (usage error, exit 2).
  Any git error (not a repository, bad ref, shallow or missing merge-base,
  git missing, timeout, buffer overflow) exits 2 with `error: --changed-from ...`
  naming the cause — the gate never falls back to gating all files or none.

A typical Pull Request workflow checks out with full history and gates the
files changed versus the base ref:

```yaml
permissions:
  contents: read
  pull-requests: read

steps:
  - uses: actions/checkout@v4
    with:
      fetch-depth: 0
  - uses: jarrenmopar-star/wantprompt/ci-gate@main
    id: wp-gate
    with:
      files: "prompts/system.md prompts/support.md"
      changed-from: "${{ github.event.pull_request.base.sha }}"
      min-score: "60"
      max-injection: "29"
      # baseline: "baseline.json"   # optional: fail only on regression
```

`--changed-from` may be combined with `--baseline`, `--attest`, `--sarif`,
`--json`, thresholds and annotations, but not with `--verify` or
`--update-baseline` (a baseline must cover all files). Positional candidate
files remain required.

## Glob candidate expansion

Any positional candidate containing `*`, `?` or `[` is expanded as a glob
pattern by gate.js itself (the Action never relies on shell globbing), unless
a file with that exact literal name exists — back-compat for odd filenames.

- `*` matches any run within one path segment, never `/`; `?` matches one
  character within a segment; `**` as a whole segment matches zero or more
  directories, so `prompts/**/*.md` gates the whole tree including the
  zero-directory level. `**` inside a segment behaves as `*`.
- `[...]` supports ranges and `[!...]`/`[^...]` negation; unterminated or
  empty classes are a usage error (exit 2 naming the pattern).
- Dot rule: `*`/`?`/`[...]` never match a leading dot of a segment unless the
  pattern segment itself starts with a dot, and `**` never descends into
  dot-directories (so `**/*.md` never scans `.git`). An explicit literal dot
  segment works: `.github/**/*.md`. `.*.md` matches dotfiles; `*.md` does not.
- Only regular files match (symlinked files count); symlinked directories are
  never traversed, so there is no cycle risk.
- Zero matches for a pattern is a hard error: exit 2 naming the pattern. A
  typo never silently gates nothing.
- Matches per pattern are sorted bytewise; overall order is argument order
  with each pattern replaced in place by its sorted matches; duplicates across
  patterns/literals dedupe keeping the first occurrence.
- Caps: exit 2 naming the pattern when more than 5000 files match in total,
  or more than 50000 directory entries are scanned for one pattern.
- A `..` segment is rejected (exit 2). Relative patterns resolve against cwd
  and matches are reported relative (`prompts/a.md`, not absolute), so
  attestations stay portable; absolute patterns are anchored at their static
  prefix. A leading `./` is normalized away.

Expansion happens once, before `--changed-from` filtering and `runGate`, so
globs compose with `--changed-from`, `--baseline`, `--update-baseline`,
`--attest` and `--sarif`.

```yaml
with:
  files: "prompts/**/*.md docs/*.md"
  changed-from: "${{ github.event.pull_request.base.sha }}"
```

```bash
node ci-gate/gate.js --attest attestation.json 'prompts/**/*.md'
```

Quote glob patterns on the CLI and in YAML so your shell does not expand them
before gate.js sees them.

## Policy config (wantprompt-gate.json)

Commit one policy file instead of repeating flags in every workflow. `./wantprompt-gate.json` in the working directory is auto-discovered (disable with `--no-config`, or point elsewhere with `--config PATH`):

```json
{
  "version": 1,
  "files": ["prompts/**/*.md", "examples/*.md"],
  "min_score": 70,
  "max_injection": 20,
  "exclude": ["prompts/drafts/**"],
  "overrides": [
    { "pattern": "prompts/system/**", "min_score": 90 },
    { "pattern": "examples/**", "min_score": 50, "max_injection": 40 }
  ]
}
```

With that committed, CI is just the Action with no inputs (or `node ci-gate/gate.js` locally): candidate files, global thresholds, exclusions, and per-path overrides all come from the policy — system prompts strict, examples lenient, drafts out. Semantics:

- Precedence per dimension: explicit CLI flag (`--min-score`/`--max-injection`, or the Action inputs when set) > last matching override > config global > built-in default (60/29). Positional files win over config `files`.
- Override/exclude patterns use the same glob language as candidates (`**` whole-segment, `*`/`?`/`[...]` per segment); a literal pattern also matches everything under it as a directory (`"prompts/drafts"`). Overrides apply to absolute candidates inside the working directory by their relative form too.
- The attestation records the config path, its raw-byte sha256, the excluded candidates, and the **effective thresholds on every file** — all digest-covered. `--verify` therefore needs no config file and recomputes each verdict under the thresholds that actually judged it; `--config` with `--verify` is a usage error.
- The baseline ratchet judges threshold loosening **per file on effective thresholds**: loosening one override regresses even if the global never moved, and loosening the global while overrides hold every gated file is not a regression.
- Strict and fail-closed: unknown keys, out-of-range thresholds, absolute or `..` patterns, duplicate override patterns, an override setting neither threshold, unparseable JSON, or excluding every candidate are all exit 2 naming the problem — a broken or typo'd policy never silently gates less. A present-but-invalid auto-discovered config fails even when positional files are given (`--no-config` is the escape hatch). Output paths (`--attest`, `--update-baseline`, `--sarif`) may not overwrite the config.
- Config composes with `--changed-from`, `--baseline`, `--update-baseline`, `--attest`, `--sarif`, and `--json`. In the Action, the optional `config` input names a non-default path; empty auto-discovers `./wantprompt-gate.json` in the workspace root.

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

Failures land where reviewers already look: each failing file gets a GitHub
**error annotation on the PR diff**, grandfathered legacy failures get
**warnings** (the ratchet passed — no false red), regressions get errors, and
a per-file score table is written to the **job summary**. Step outputs
(`verdict`, `files`, `passed`, and with a baseline `ratchet_verdict`,
`regressions`, `grandfathered`) are available to later steps, including under
`continue-on-error`. Silence annotations with `annotations: "false"` (the
summary still writes). On the plain CLI, annotations turn on automatically
when `GITHUB_ACTIONS=true`, or force them with `--annotations` /
`--no-annotations`; `--json` stdout stays pure JSON. Filenames are escaped
for both workflow commands and markdown, so a hostile filename cannot forge
an annotation or break the summary table, and secret values never appear —
counts only.

Or verify the attestation you committed:

```yaml
- uses: actions/checkout@v4
- uses: jarrenmopar-star/wantprompt/ci-gate@main
  with:
    verify: "attestation.json"
```

## Code scanning (SARIF)

Add `--sarif PATH` to emit a SARIF 2.1.0 log for GitHub code scanning (Security tab, PR check alerts that persist across runs and auto-close when fixed). The file is written in every mode that produces a verdict — gate, ratchet, `--update-baseline` (including structural refusal), and `--verify` — before the exit code is returned, so a failing gate still uploads. SARIF is file output only: `--json` stdout stays pure JSON. Exit codes are unchanged by a successful write; an unwritable `--sarif` path exits 2 after the normal report.

```bash
node ci-gate/gate.js --sarif wantprompt.sarif prompts/*.md
echo $?   # 0 pass, 1 gate failed, 2 usage/write error
```

In a workflow, set `security-events: write` and upload with `if: always()` so failing gates still upload:

```yaml
permissions:
  contents: read
  security-events: write

steps:
  - uses: actions/checkout@v4
  - uses: jarrenmopar-star/wantprompt/ci-gate@main
    id: wp-gate
    with:
      files: "prompts/system.md prompts/support.md"
      sarif: "wantprompt.sarif"
  - uses: github/codeql-action/upload-sarif@v3
    if: always()
    with:
      sarif_file: wantprompt.sarif
      category: wantprompt-ci-gate
```

The log has one result per (file, failing dimension): `lint-below-threshold`, `injection-above-threshold`, and `secret-detected` errors for failing files; a structural file gets one `structural-error` result; ratchet regressions get `regression` errors located on the file they name; grandfathered files get one `grandfathered-failure` warning per file (never also per-dimension errors); and `--update-baseline` records non-structural failing files as `grandfathered-failure` warnings (structural files are `structural-error` results). An all-pass run is valid SARIF with `results: []` — uploading it is what auto-closes alerts fixed since the last run. Warnings (grandfathered failures, legacy verify warnings) do not fail the upload; regressions and verification mismatches are errors. Secret results carry the count only — never the value. Untrusted filenames are percent-encoded per path segment (spaces, `#`, `?`, `%`, newlines, backslashes, non-ASCII), GitHub code scanning requires a location on every result, so results that cannot be located in the repo (paths outside the working directory, threshold-loosening regressions, legacy verify warnings) are omitted from the log and counted in `run.properties.omittedUnlocatedResults` — they still fail CI via the exit code and annotations, and no `../` or absolute URI is ever emitted. Partial fingerprints are `sha256(ruleId + "\n" + uri)`, so score changes do not duplicate alerts. The log carries no `automationDetails.id`, so the upload step's `category` names the analysis (use distinct categories to upload gate and verify results side by side). Results are capped at 1000 in deterministic input order; beyond that the run sets `properties.truncatedResults` to the number omitted. There are no timestamps, so output is deterministic.

The composite Action exposes this as the optional `sarif` input (default empty = skip) and passes it only when set, in both verify and gate branches.

## Test reports (JUnit XML)

Add `--junit PATH` to emit a JUnit XML report — the format GitLab, Jenkins, Azure DevOps, CircleCI and Buildkite render natively in their test-report UIs, where SARIF does nothing. Like `--sarif`, it is written in every verdict mode (gate, ratchet, `--update-baseline` including structural refusal, `--verify`), is file output only (`--json` stdout stays pure), refuses to overwrite any input, and an unwritable path exits 2 after the normal report.

```bash
node ci-gate/gate.js --junit wantprompt-junit.xml prompts/*.md
```

One testcase per gated file (`classname="wantprompt.prompt"`, name = path): a pass is clean, a threshold failure is a `<failure type="gate">` whose body carries the scores, reasons, and the explain findings with fixes, a structural problem (missing/oversize/not-a-file) is an `<error type="structural">`, and grandfathered or unchanged (`--changed-from`) files are `<skipped>` with the reason. Ratchet regressions are failures on the file they name (`type="regression"`); a regression naming no file (threshold loosening on a zero-gated run) lands on a synthetic `(baseline)` testcase, and files in the baseline but not gated render as skipped — nothing silently vanishes from the report. `--verify` emits one testcase per attested file (`classname="wantprompt.attestation"`); problems fail the file they name, warnings are skipped. Counts on `<testsuites>`/`<testsuite>` always match the elements. Hostile filenames are XML-escaped, characters XML 1.0 cannot represent are replaced with U+FFFD, and there is no timestamp or hostname, so identical inputs produce byte-identical reports. Secret findings carry rule and count only — never the value.

GitLab example:

```yaml
prompt-gate:
  script:
    - node ci-gate/gate.js --junit wantprompt-junit.xml "prompts/**/*.md"
  artifacts:
    when: always
    reports:
      junit: wantprompt-junit.xml
```

The composite Action exposes this as the optional `junit` input (default empty = skip), passed only when set, in both verify and gate branches — pair it with a test-report action to see prompt failures in the Checks tab.

## GitLab Code Quality (merge-request widget)

Add `--codequality PATH` to emit a GitLab Code Quality report — the CodeClimate-format JSON array GitLab renders in the merge-request widget, where SARIF does nothing and JUnit only reaches the test report. Like `--sarif`/`--junit`, it is written in every verdict mode (gate, ratchet, `--update-baseline` including structural refusal, `--verify`), is file output only (`--json` stdout stays pure), refuses to overwrite any input or other report, and an unwritable path exits 2 after the normal report.

```yaml
prompt-gate:
  script:
    - node ci-gate/gate.js --codequality gl-code-quality-report.json "prompts/**/*.md"
  artifacts:
    when: always
    reports:
      codequality: gl-code-quality-report.json
```

One issue per (file, failing dimension), derived from the same results as the SARIF log so the reports never disagree: `check_name` is the rule (`wantprompt/lint-below-threshold`, `wantprompt/injection-above-threshold`, `wantprompt/secret-detected`, `wantprompt/structural-error`, `wantprompt/regression`, `wantprompt/grandfathered-failure`, `wantprompt/attestation-mismatch`), severity maps secret=`blocker`, injection/attestation=`critical`, lint/structural/regression=`major`, grandfathered (and any warning) =`minor`, `description` carries the scores/reasons plus the top explain finding, `content.body` carries the plain-English rule help, and `location.path` is the decoded repo-relative path at line 1 so GitLab can match it against the diff. `fingerprint` is the SARIF partial fingerprint (`sha256(rule + "\n" + uri)`), so score changes do not mint duplicate MR issues. An all-pass run writes `[]` — uploading it is what clears fixed issues from the MR. Findings that cannot be located in the repo (paths outside the working directory, threshold-loosening regressions, legacy verify warnings) are omitted, because GitLab rejects a report whose issues lack a repo-relative path; they still fail CI via the exit code. Results inherit the SARIF 1000-issue cap, descriptions are capped at 1000 characters, there are no timestamps, and secret findings carry the count only — never the value.

The composite Action exposes this as the optional `codequality` input (default empty = skip), passed only when set, in both verify and gate branches.

## Checkstyle XML (Jenkins Warnings NG / SonarQube)

Add `--checkstyle PATH` to emit a Checkstyle XML report — the format the Jenkins Warnings Next Generation checkstyle parser and the SonarQube checkstyle plugin consume, where SARIF does nothing, JUnit only reaches the test report, and Code Quality is GitLab-only. Like `--sarif`/`--junit`/`--codequality`, it is written in every verdict mode (gate, ratchet, `--update-baseline` including structural refusal, `--verify`), is file output only (`--json` stdout stays pure), refuses to overwrite any input or other report, and an unwritable path exits 2 after the normal report.

```groovy
// Jenkinsfile
sh 'node ci-gate/gate.js --checkstyle wantprompt-checkstyle.xml "prompts/**/*.md"'
recordIssues tools: [checkStyle(pattern: 'wantprompt-checkstyle.xml')]
```

One `<error>` per (file, failing dimension), grouped under one `<file>` element per prompt in first-seen order, derived from the same results as the SARIF log so the reports never disagree: `source` is the rule (`wantprompt/lint-below-threshold`, `wantprompt/injection-above-threshold`, `wantprompt/secret-detected`, `wantprompt/structural-error`, `wantprompt/regression`, `wantprompt/grandfathered-failure`, `wantprompt/attestation-mismatch`) so Jenkins can group and filter by rule, severity maps SARIF error=`error` (secret and injection included — Checkstyle has no blocker tier), warning=`warning` (grandfathered failures), anything else=`info`, `message` carries the scores/reasons plus the top explain finding, and the file `name` is the decoded repo-relative path at line 1 so it matches the workspace file. An all-pass run writes an empty `<checkstyle>` element — recording it is what clears fixed warnings from the Jenkins trend. Findings that cannot be located in the repo (paths outside the working directory, threshold-loosening regressions, legacy verify warnings) are omitted, matching the SARIF/Code Quality reports; they still fail CI via the exit code. Results inherit the SARIF 1000-issue cap, messages are capped at 1000 characters, hostile filenames are XML-escaped, there are no timestamps, and secret findings carry the count only — never the value.

The composite Action exposes this as the optional `checkstyle` input (default empty = skip), passed only when set, in both verify and gate branches.

## Dogfood

The standalone `wantprompt-ci-gate` repo gates its own `prompts/` via the committed `wantprompt-gate.json` (system prompts at min_score 90, everything else 70) and uploads SARIF category `wantprompt-ci-gate`, so the Security tab shows the gate's own results.

## Plain CLI (any CI, or local)

```bash
node ci-gate/gate.js --attest attestation.json prompts/*.md
echo $?   # 0 pass, 1 gate failed, 2 usage error
```

Requires Node 18+. No npm install and no other files: the checks are vendored in `checks.js` (extracted verbatim from the same code behind the WantPrompt MCP tools at https://wantprompt.com, parity-tested against the source).

Hardening notes: directories, FIFOs and devices are rejected instead of crashing or hanging CI; invalid UTF-8 fails with the raw-byte hash still recorded; a file that changes mid-read fails rather than attesting bytes that no longer exist; duplicate paths are deduped; symlink entries are flagged in the attestation.

## Tests

```bash
node ci-gate/test-gate.js   # 317 checks: pass/fail paths, secrets, oversize, raw-byte hashing, digest tamper, verify drift/escape/symlink, baseline ratchet regressions/refusals, GitHub annotations/summary escaping + hostile filenames, SARIF shape/all 7 rules/all-pass [], per-dimension results + secret counts-only, structural, hostile/nested URI encoding, outside-cwd omission, fingerprint stability, ratchet grandfathered/regression/loosening/improved, update-baseline + structural-refusal SARIF, verify mismatch/ok/unlocated-warnings-omitted, CLI fail/pass/unwritable/duplicate/JSON purity/--attest combination/--baseline ratchet, the 1000-result cap, located-only/ruleIndex/security-severity, --sarif overwrite refusal, untrusted-attestation sanitization, changed-files mode (gated/skipped partition, changed_from attestation + digest, zero-changed pass, verify empty-files exception, ref validation, rename/staged/unstaged/untracked/deleted/outside-repo, flag injection, combine rules), glob expansion (segment/recursive `**`, `?`, classes incl. negation, `a**b`=`*`, dot rule incl. dot-directories, literal magic names, symlinked file/dir, sort/dedupe/relative form, zero-match and syntax/`..` caps exit 2 naming the pattern, injectable caps, `--changed-from` + `--attest` composition), policy config (auto-discovery, strict validation, override precedence CLI>override>global, last-match per dimension, exclude + exclude-all refusal, per-file effective thresholds in attestation/verify/baseline-loosening, config hash + excluded provenance, output-clobber refusal, SARIF loosening located per file), action.yml metadata expression guard, explain findings (strip-before-attestation, secret-safe, capped), JUnit XML (counts/failure-vs-error-vs-skipped per mode, ratchet+verify mapping, hostile-name escaping + invalid-char replacement, caps, determinism, CLI overwrite/unwritable/JSON purity), GitLab Code Quality (per-dimension severity/category/fingerprint stability, all-pass [], secret blocker counts-only, grandfathered minor, ratchet/baseline/structural/verify mapping, outside-cwd omission, hostile-path decoding, description cap, CLI overwrite/unwritable/JSON purity, action input both branches), Checkstyle XML (per-dimension grouping/severity/source, all-pass empty, secret error counts-only, grandfathered warning, ratchet/baseline/structural/verify mapping, outside-cwd omission, hostile-name escaping, message cap, CLI overwrite/unwritable/JSON purity, action input both branches), --explain JSON (wrapper shape, attested:false, digest/attestation untouched, secret+injection safe, passing+structural entries, verify recompute + path-escape no-read, update-baseline wrapper vs clean baseline file, console pass findings, action input both branches), attestation freshness gate (stale/boundary/fractional, missing/impossible/future fail-closed, strict ISO parse, invalid limits, hostile timestamp no-echo, CLI forms/verify-only, digest laundering, annotations/summary/JUnit surfacing, action input + gate-mode guard)
```

Free tier of WantPrompt's proof/CI-gate line. Hosted attestation history and batch regression diffs are the Pro layer — see https://wantprompt.com/proof.html
