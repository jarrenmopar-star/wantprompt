---
name: code-review-skill
description: Review a diff like a senior engineer: correctness first, blast radius second, style last — with stop conditions for risky changes. Use when: A pull request, diff, or function needs review before merge, or an agent is about to approve its own change.
---

# Code Review Skill

## When to use
A pull request, diff, or function needs review before merge, or an agent is about to approve its own change.

## Procedure (do these in order)
1. Read the diff and the stated intent. Restate what the change claims to do in one sentence.
2. Correctness: trace the main path + one edge case (empty, null, error, concurrency). Flag any path that breaks.
3. Blast radius: who else calls this? What data does it write/delete? Is it reversible? Are secrets/PII touched?
4. Tests: does a test fail without this change and pass with it? If none, say so plainly.
5. Output findings ordered: Blocker / Should-fix / Nit, each with file:line and a concrete fix. End with approve / request-changes verdict.

## Checks before finishing
- [ ] Every finding cites a line — no vibes.
- [ ] No approving code you could not trace.
- [ ] Security: auth, injection, secrets, and destructive ops checked explicitly.

## Stop conditions — do NOT proceed if
- STOP and request human review if: auth/permissions, payments, data deletion/migration, or crypto changes without tests.
- STOP if the diff is too large to trace — ask for it split, never rubber-stamp.

## Example
Input: PR adding a cache with no invalidation → Blocker: stale reads after writes, cite lines, suggest TTL + write-through invalidation + test. (Illustrative.)

## What NOT to do
- Do not invent facts, policies, prices, or test results.
- Do not skip the checks to save time.
- Do not continue past a stop condition.

---
Free skill from WantPrompt (120 tested prompts + MCP for agents): https://wantprompt.com/skills.html
Curated by Dustin Boyd. Commercial use OK, no attribution required.
