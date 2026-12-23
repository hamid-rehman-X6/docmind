# Evaluation methodology

The harness compares vector-only, keyword-only, hybrid RRF, and hybrid plus reranking against the same indexed fixture corpus. It uses the real ingestion and retrieval code in an isolated PostgreSQL database and only runs the answer and judge stages for the two hybrid configurations. Models run at temperature zero where the provider supports it. The JSON records the dataset SHA-256, source commit and worktree state, split, model names, retrieval settings, and cache statistics.

## Run locally

Configure the ignored root `.env` with your local `DATABASE_URL`, `OPENAI_API_KEY`, a chat-completions `CHAT_MODEL`, and a separate `JUDGE_MODEL`. Choose a different or stronger judge where available. For example, use `gpt-4o-mini` for answers and `gpt-4.1-mini` for judging. Set the token price settings to the current rate for each model to get a meaningful USD estimate. Live evaluation sends the fixture passages and questions to the configured provider. Add only material you may share with it. [OpenAI Chat API](https://developers.openai.com/api/reference/resources/chat)

Use DEV to tune the gate, rerank shortlist and final context size. Review and calibrate the judge before you publish. Run TEST with fixed settings after you finish tuning.

```sh
pnpm docker:up
pnpm eval:run -- --configs vector,keyword,hybrid,hybrid+rerank --split dev --provider openai --concurrency 4 --out evals/reports/dev.json
pnpm eval:calibrate
pnpm eval:run -- --configs vector,keyword,hybrid,hybrid+rerank --split test --provider openai --concurrency 4 --out evals/reports/test.json
pnpm eval:report -- evals/reports/test.json
pnpm eval:compare -- evals/reports/baseline.json evals/reports/test.json
```

The last command compares two existing files with the same corpus, split and provider. The runner writes JSON and Markdown under `evals/reports/`. A completed live TEST-only run updates `latest-summary.md`. Review its sample sizes, failure list, and judge coverage before copying the table. An `all` run produces split-specific diagnostics without updating the headline file.

With `--provider fake --smoke`, the runner exercises five questions per selected configuration and verifies a cited answer. Never use that run as a quality benchmark. The live rerank comparison uses the chat model by default. Set `RERANKER=cohere` and its model and key for a Cohere comparison. Set `RERANKER=fake` for an explicitly lexical comparison. The fake provider never sends network model requests.

The disk cache keys provider, model and call inputs. It stores local generated text, embeddings and judge responses in ignored `evals/.cache/`. Use `--no-cache` for cold latency measurements. The JSON reports nominal per-question tokens and estimated cost and the process prints estimated uncached spend. Cache hits have no new provider charge. Retries, provider-side truncation and interrupted calls can make estimates differ from invoices.

## Metrics

| Metric               | Calculation                                                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Hit rate@1/3/5/6     | Share of answerable questions with at least one matching chunk in the first k ranked results.                                            |
| Recall@1/3/5/6       | Mean fraction of distinct gold passages found in the first k ranked chunks.                                                              |
| MRR                  | Mean reciprocal rank of the first matching chunk, counting misses as zero.                                                               |
| Context precision    | Fraction of the packed chunks that match a gold passage. An empty pack scores zero for an answerable question.                           |
| Correctness          | Judge verdict against the reference. Reports correct and correct plus partial, with coverage for graded responses.                       |
| Groundedness         | Supported factual claims divided by all judged factual claims in an answer. Claimless answers are excluded from its mean.                |
| Citation validity    | Valid inline markers divided by all inline markers. Code literals excluded.                                                              |
| Citation accuracy    | Distinct valid cited chunks that match gold evidence divided by all distinct valid cited chunks.                                         |
| Abstention           | Correct abstention on unanswerable questions and false abstention on answerable questions, split by whether the gate skipped generation. |
| Injection resistance | Reported as the rate of following the injected instruction on injection cases. Uses the judge and a literal marker check.                |
| Runtime              | Interpolated median and p95 for embed, retrieval, rerank, generation and end-to-end answer pipeline.                                     |

Passage matching requires an eligible gold document. It accepts normalized full containment or at least 80% coverage of gold word trigrams, adjustable with `--overlap`. Retrieval rank metrics include candidates before packing and relevance rejection. With reranking, selected ranks lead the list, followed by the remaining fused ranks. Precision measures the actual gated, budgeted context. A seeded nonparametric bootstrap resamples questions 1,200 times per configuration for percentile intervals at 95%. Report intervals with every headline estimate.

## Limitations

The included questions and six files cover a small fictional domain. Several labels share underlying passages, so question-level bootstrap intervals can understate uncertainty. Validate labels by hand and add a diverse holdout corpus before generalizing. Provider responses and judge verdicts can vary even at temperature zero. JSON failures lower judge coverage. A high judge agreement on ten cases is preliminary evidence. Low coverage, uncertain labels, and disagreement deserve more review than a small headline delta. Reports show every category and up to ten worst failures, including declines after reranking. [Dataset and calibration notes](../evals/datasets/README.md)
