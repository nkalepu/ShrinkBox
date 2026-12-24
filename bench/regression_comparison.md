# Regression check: existing benchmark, before and after Ask ShrinkBox

Before = bench/results_baseline.md (taken in Phase 0, before any change). After = bench/results_after.md (this run, on the feature branch). Same command both times: node bench/run.mjs ollama:qwen2.5:3b ollama:llama3.2:3b. bench/results.md was not touched.

| Model | Metric | Before | After | Same? |
|---|---|---|---|---|
| ollama:qwen2.5:3b | Success | 31% | 31% | yes |
| ollama:qwen2.5:3b | Valid JSON 1st try | 100% | 100% | yes |
| ollama:qwen2.5:3b | Valid JSON after retry | 100% | 100% | yes |
| ollama:qwen2.5:3b | Retries used | 0 | 0 | yes |
| ollama:qwen2.5:3b | Tokens in/out | 3292/808 | 3292/808 | yes |
| ollama:qwen2.5:3b | Cost for run | $0 (local) | $0 (local) | yes |
| ollama:qwen2.5:3b | Cost per 1k tasks | - | - | yes |
| ollama:qwen2.5:3b | Median latency (ms) (machine noise, not compared) | 9566 | 9611 | n/a |
| ollama:qwen2.5:3b | Median TTFT (ms) (machine noise, not compared) | 1562 | 1486 | n/a |
| ollama:llama3.2:3b | Success | 69% | 69% | yes |
| ollama:llama3.2:3b | Valid JSON 1st try | 100% | 100% | yes |
| ollama:llama3.2:3b | Valid JSON after retry | 100% | 100% | yes |
| ollama:llama3.2:3b | Retries used | 0 | 0 | yes |
| ollama:llama3.2:3b | Tokens in/out | 3457/598 | 3457/598 | yes |
| ollama:llama3.2:3b | Cost for run | $0 (local) | $0 (local) | yes |
| ollama:llama3.2:3b | Cost per 1k tasks | - | - | yes |
| ollama:llama3.2:3b | Median latency (ms) (machine noise, not compared) | 6792 | 6498 | n/a |
| ollama:llama3.2:3b | Median TTFT (ms) (machine noise, not compared) | 1614 | 1440 | n/a |

Misses list (the exact tasks each model got wrong): identical, 16 entries in both.

**Verdict: no regression. Every score, validity rate, retry count and token count matches the baseline.**
