# Entangled Evidence — Progress

- **Latest score:** 13 / 55 on Practice #12 (`best` tag remains `627600c` = 14 / 55)
- **Practice runs used:** 12 / 30 (new cap: 30 total runs; never run `MODE=final`)
- **Done:**
  - Branched `llm-layer` from `best` (`627600c`)
  - Checked Gemini models & speeds (`gemini-3.5-flash-lite` ~800ms, `gemini-flash-lite-latest` ~1220ms, `gemini-3.1-flash-lite-preview` ~1221ms)
  - Built `src/llm.ts` with 3-model round-robin pool, 429 cooldown failover, 5-min SHA-256 cache, prompt-injection `<page_data>` isolation, exact-substring quote verification, and fallback logging
  - Wired LLM into `/find` (query rewrite + fetched-page content rerank + verified exact quote in `why`), `/inspect` (slice selection + factual titles), and `/open` (exact line-range selection on large slices)
  - Verified `npm test` 38/38 pass, `MODE=check` pass, committed (`61bdaf4`, `3fd6646`)
  - Ran Practice Run #12 (`practice-12`): 13 / 55 (`B1:4/15, B2:2/9, B3:2/2, B4:1/1, B5:1/6, B6:0/1, B7:3/8, B9:0/4, B10:0/9`), 0 timeouts, 243/594 LLM fallbacks due to concurrent 429 rate limits
- **Next step:** Autopsy `logs/practice-12/events.jsonl`, add LLM concurrency/RPM discipline + gating + fixes for lost/failed tasks, replay failed tasks, verify `npm test` + `MODE=check`, then run Practice Run #13.
