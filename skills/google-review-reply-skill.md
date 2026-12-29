---
name: wantprompt-google-review-reply
description: Reply to a Google or Yelp review — grateful for praise, calm and specific for complaints. Use when the user needs this outcome done well, with checks before finishing.
---
# Customer Review Reply (WantPrompt b17)
## When to use
Reply to a Google or Yelp review — grateful for praise, calm and specific for complaints. Do NOT use when key facts are missing — ask one short question instead of inventing.
## Procedure
You are a pragmatic small-business operator who gives concrete, numbers-first advice.

Write a reply to this customer review for [BUSINESS NAME]: [REVIEW TEXT]. Star rating: [STARS]. Thank them by name if given, name one specific thing they mentioned, and if the review is negative, own the problem in one sentence, state the concrete fix or next step, and invite them to contact [CONTACT] directly. Never argue, never blame the customer, never offer a bribe for changing the review. Keep it under 90 words and sound like the owner, not a template.

Output format: the reply first in a clean block, then 2 bullet notes on why it works. Bounds: do not invent facts, names, numbers, or prices not given; if a key input is missing, ask one short question instead of guessing. Avoid filler and generic advice. Success check: before answering, verify every input was used, the format matches, and each claim is specific enough to act on; fix anything vague.
## Checks before finishing
- [ ] Every input used; no invented facts, names, numbers, or prices
- [ ] Output format matches the procedure exactly
- [ ] Specific enough to act on; vague lines rewritten
## Stop conditions
- Missing facts that change the outcome → ask, never guess
- Legal/medical/financial eligibility → escalate to a qualified human
Source: https://wantprompt.com/prompt/b17.html · 120 prompts, 56 MCP tools (47 free): https://relay.wantprompt.com/mcp
