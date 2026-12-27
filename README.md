# Hack the Flame 2.0 — Evidence-Backed Agent Search Engine

An agent-first search engine built to solve **"The link doesn't back the claim"** (plus slicing, prompt-injection defense, stale-page warnings, and locked-shell detection).

It implements the 3 benchmark calls plus a strict evidence gate:

- **`find(query, role, freshness)`** — Ranked links with `published_date`, `trust_score`, `trust_tier`, `warnings`, and `why_it_fits`.
- **`inspect(url, query)`** — Heading/table slice outline and page warnings (no full page dump).
- **`open(url, slice_id)`** — Only the requested section or pipe-serialized table, with sentence IDs and outbound citation links.
- **`verify(claim, url, slice_id)`** — Verifies that the opened slice contains a verbatim backing sentence, catches dropped qualifiers (e.g. `"up to 40%"` → `"40%"`), detects secondary citations pointing to an unopened primary study, and drops unsupported/fabricated numbers.

## Quick Start

```bash
npm install
npm run build
npm test      # unit tests (node --test)
npm run bench # 6-check Hack the Flame demo benchmark
npm start     # HTTP API + interactive web UI on http://127.0.0.1:8787
```

## HTTP API

- `GET  /health`
- `POST /api/find` — `{ query, role?, freshness?, limit?, source?: "auto"|"live"|"fixtures" }`
- `POST /api/inspect` — `{ url, query? }`
- `POST /api/open` — `{ url, slice_id }`
- `POST /api/verify` — `{ claim, url?, slice_id?, sources?, allow_llm? }`

## MCP Server (stdio)

Run `npm run mcp` after `npm run build`. Exposes tools: `find`, `inspect`, `open`, `verify`.

## Search & Verification Modes

Auto-selects the best available provider (see `.env.example`):

- **Search:** `TAVILY_API_KEY` → `BRAVE_API_KEY` → `EXA_API_KEY` → `SERPER_API_KEY` → DuckDuckGo HTML fallback → built-in deterministic fixture corpus.
- **Verify:** Deterministic verbatim quote + number + qualifier + secondary-citation checker **always** runs first. If `GEMINI_API_KEY` or `OPENAI_API_KEY` is set, an optional LLM entailment pass runs on surviving claims.
