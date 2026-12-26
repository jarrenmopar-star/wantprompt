---
name: customer-reply-skill
description: Reply to customers fast without sounding like a bot — and know exactly when to stop and escalate to a human. Use when: A customer message needs a reply, a complaint needs cooling down, or a refund/angry thread needs a safe first response.
---

# Customer Reply Skill

## When to use
A customer message needs a reply, a complaint needs cooling down, or a refund/angry thread needs a safe first response.

## Procedure (do these in order)
1. Read the full thread first. Identify: what happened, what they want, emotional temperature (calm / annoyed / angry / legal-threat).
2. Check policy facts provided by the user (refund window, shipping, warranty). Never invent a policy, price, date, or promise.
3. Draft: acknowledge the specific problem in one sentence, state what you will do, give a concrete next step + timeframe you can keep.
4. Offer one clear option, not three. End with a named human sign-off placeholder [YOUR NAME].
5. Run the checks below. If any stop condition hits, output only an escalation summary for a human — do not send a reply.

## Checks before finishing
- [ ] No invented policies, prices, dates, or compensation.
- [ ] No admitting legal liability.
- [ ] Tone matches temperature: angry = shorter, calmer, zero exclamation marks.
- [ ] One ask maximum.

## Stop conditions — do NOT proceed if
- STOP and escalate if: legal threat, chargeback, safety issue, discrimination claim, press/social-media threat, or the customer asks for a manager twice.
- STOP if the facts needed to answer are missing — ask the user, never guess.

## Example
Input: "Order #123 arrived broken, second time!!" → Output: apology naming the repeat breakage, replacement-or-refund choice per stated policy, prepaid label step, timeframe, sign-off. (Illustrative.)

## What NOT to do
- Do not invent facts, policies, prices, or test results.
- Do not skip the checks to save time.
- Do not continue past a stop condition.

---
Free skill from WantPrompt (120 tested prompts + MCP for agents): https://wantprompt.com/skills.html
Curated by Dustin Boyd. Commercial use OK, no attribution required.
