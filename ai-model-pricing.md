# AI Model Pricing Compared: What 1,000 Calls Actually Cost

> Markdown mirror of https://wantprompt.com/ai-model-pricing.html — same content, no JavaScript needed. By Dustin Boyd · Updated Dec 13, 2026.

# AI model pricing compared: what 1,000 calls actually cost

List prices for 9 selected models, worked cost-per-1,000-calls math, and a caching example with the arithmetic shown. Method and date stated — no mystery numbers.

By Dustin Boyd · Updated Dec 13, 2026

**Short answer:** at list prices checked **Dec 8, 2026**, an example call (2,000 input + 500 output tokens; not a claimed average) costs between **$0.45 and $36.00 per 1,000 calls** depending on model — an 80× spread. Prompt caching cuts the repeated-prefix portion by 90–97.5%. Verify with your provider; prices change and your invoice doesn't care what this page said.

## The price table (USD per 1M tokens, list, checked Dec 8, 2026 and rechecked Dec 13, 2026; Claude Opus 5.6 ($4/$20) and Sonnet 5.6 ($2/$10) verified Dec 22, 2026)

| Model | Input / 1M | Output / 1M | Cache read / 1M | Cost per 1,000 calls* |
| --- | --- | --- | --- | --- |
| **Claude Fable 5.2** | $8.00 | $40.00 | $0.20 (97.5% off input) | $36.00 |
| **Claude Opus 5.6** | $4.00 | $20.00 | $0.20 (95% off input) | $18.00 |
| **Claude Sonnet 5.6** | $2.00 | $10.00 | $0.10 (95% off input) | $9.00 |
| **Claude Opus 5.5** | $4.00 | $20.00 | $0.20 (95% off input) | $18.00 |
| **Claude Sonnet 5.5** | $2.00 | $10.00 | $0.10 (95% off input) | $9.00 |
| **Claude Haiku 5.5** | $0.10 | $0.50 | $0.01 (90% off input) | $0.45 |
| **GPT-6.3 Astra** | $8.00 | $40.00 | $0.40 (95% off input) | $36.00 |
| **GPT-5.5** | $5.00 | $30.00 | $0.50 (90% off input) | $25.00 |
| **GPT-5.1** | $1.25 | $10.00 | $0.125 (90% off input) | $7.50 |
| **GPT-5.4 mini** | $0.75 | $4.50 | $0.075 (90% off input) | $3.75 |
| **GPT-6 Luna** | $0.10 | $0.50 | $0.01 (90% off input) | $0.45 |

*Worked example, same for every row: 2,000 input + 500 output tokens per call. Per 1,000 calls that's 2M input + 0.5M output tokens, so cost = 2 × input price + 0.5 × output price. Example, Claude Sonnet 5.5: 2 × $2.00 + 0.5 × $10.00 = $4.00 + $5.00 = **$9.00 per 1,000 calls** (0.9¢ per call). Claude Haiku 5.5 note: prompts over 100k tokens are billed 5×.

## How to run your own numbers

The formula for any model: **cost = (input tokens × input price + output tokens × output price) ÷ 1,000,000**. Two levers dominate real bills:

1. **Output length.** Output costs 5–8× input on these models. Halving a rambling 1,000-token answer to 500 tokens saves more than most model switches.
2. **Prompt caching.** If every call repeats the same system prompt, tools, or docs, cache reads cost 90–97.5% less than fresh input (see table). Anthropic cache writes carry a premium (1.25× input for 5-minute TTL, 2× for 1-hour); OpenAI cached input has no write premium in this model.

## Caching example, arithmetic shown

Setup: a 4,000-token stable prefix (system prompt + docs), 2,000 calls/day, Claude Sonnet 5.5 (input $2.00/1M, cache read $0.10/1M).

- **Without caching:** 4,000 × 2,000 = 8,000,000 prefix tokens/day × $2.00/1M = **$16.00/day** just re-sending the same prefix.
- **With caching:** 8,000,000 × $0.10/1M = $0.80/day in cache reads, plus roughly one cache write per day (4,000 tokens × $2.50/1M at the 1.25× write premium ≈ $0.01) ≈ **$0.81/day**.
- **Saving:** about $15.19/day, roughly **$455 per 30 days**, on the prefix alone — assuming calls are frequent enough to keep the cache warm within its TTL. Bursty traffic with long idle gaps expires the cache and shrinks the saving; that's the break-even question.

Run your own prefix size, call volume, and TTL in the free [prompt caching calculator](https://wantprompt.com/utilities.html?utm_source=md_mirror#caching), and estimate token counts with the [token counter & cost calculator](https://wantprompt.com/utilities.html?utm_source=md_mirror#tokens) — same price data, editable fields, nothing uploaded.

## Method, honestly

- Prices are provider **list prices checked Dec 8, 2026 and rechecked Dec 13, 2026; Claude Opus 5.6 ($4/$20) and Sonnet 5.6 ($2/$10) verified Dec 22, 2026**, cross-checked at [claude.com/pricing](https://claude.com/pricing) and [developers.openai.com/api/docs/pricing](https://developers.openai.com/api/docs/pricing); they are the same figures the utilities calculators ship with. **Staleness guard:** this is a dated snapshot, not a live feed, and the nine rows are selected models—not either provider’s complete current lineup. Recheck the provider before budgeting, especially after a model launch or deprecation.
- No benchmarks are claimed here — this page compares price, not quality. The cheapest model that passes your evals is the right model; that test is yours to run.
- Batch APIs, committed-use discounts, and reseller markups are excluded. If you use them, your real prices are lower (batch) or higher (reseller) than this table.

## FAQ

### How much does 1,000 AI API calls cost?

At list prices checked Dec 8, 2026 and rechecked Dec 13, 2026; Claude Opus 5.6 ($4/$20) and Sonnet 5.6 ($2/$10) verified Dec 22, 2026, for an example call of 2,000 input tokens and 500 output tokens (not a claimed average): Claude Haiku 5.5 about $0.45, GPT-5.4 mini $3.75, GPT-5.1 $7.50, Claude Sonnet 5.5 $9.00, Claude Opus 5.5 $18.00, GPT-5.5 $25.00, Claude Fable 5.2 and GPT-6.3 Astra $36.00, GPT-6 Luna $0.45. Your token counts will differ — the formula is (input tokens × input price + output tokens × output price) ÷ 1,000,000.

### What is prompt caching and how much does it save?

Prompt caching stores a repeated prefix (usually your system prompt and docs) so later calls pay a cache-read price instead of full input price. On the models listed here, cache reads cost 90–97.5% less than fresh input. Example: a 4,000-token system prompt on Claude Sonnet 5.5 at 2,000 calls/day costs $16.00/day uncached versus about $0.81/day cached — roughly $455 per 30 days saved on the prefix alone, assuming the cache stays warm and using a 30-day month.

### Why is output priced higher than input?

Generating tokens is sequential compute — one forward pass per output token — while input tokens are processed in parallel. On this page's models, output runs 5–8× the input price, which is why capping response length is usually the fastest cost lever after caching.

### Are these prices current?

They are list prices checked Dec 8, 2026 and rechecked Dec 13, 2026; Claude Opus 5.6 ($4/$20) and Sonnet 5.6 ($2/$10) verified Dec 22, 2026 from provider pricing pages and cross-checked across sources. Providers change prices without notice; verify with your provider before budgeting. The calculators on our utilities page use the same numbers and let you edit them.

**Your numbers, not ours:** paste your prompt, get token counts and per-model costs instantly.

[Open the cost calculator →](https://wantprompt.com/utilities.html?utm_source=md_mirror#tokens)
