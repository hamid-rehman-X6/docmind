# DocMind retrieval evaluation

This workspace compares vector-only, keyword-only, hybrid RRF, and hybrid plus reranking using the real parsers, chunker, retrieval queries, and answer pipeline. The runner creates and drops a throwaway PostgreSQL database. It reads only the fixture directory and never writes to application usage logs.

From the repository root:

```sh
pnpm install
pnpm docker:up
pnpm eval:run -- --provider fake --split test --smoke --no-cache
```

The smoke performs actual indexing and retrieval and requires a generated answer with a citation. Its synthetic providers establish execution only. Use the [methodology and live-run instructions](../docs/evals.md) for publishable measurements. [Fixture and labeling rules](datasets/README.md)
