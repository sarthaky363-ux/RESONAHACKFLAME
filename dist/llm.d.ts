import type { FlightTrace } from "./flight_recorder.js";
import type { ParsedSlice } from "./slicer.js";
export declare function clearLlmCache(): void;
export declare function callGeminiJson<T>(task: string, prompt: string, timeoutMs?: number, maxOutputTokens?: number, trace?: FlightTrace, priority?: "high" | "normal"): Promise<T | null>;
/**
 * 1a. /find: Turn (query, role) into 2-3 targeted web search queries.
 */
export declare function llmRewriteSearchQueries(query: string, role: string | null, trace?: FlightTrace): Promise<string[] | null>;
export interface FindContentCandidate {
    url: string;
    title: string;
    date: string | null;
    trust: number;
    snippet: string;
    pagePreview: string;
    fullText: string;
}
export interface LlmRerankedFindItem {
    url: string;
    exactQuote: string | null;
    reason: string;
    llmScore: number;
}
/**
 * Verify that `quote` is an exact substring of `fullText` (or whitespace-normalized match),
 * returning the exact slice from `fullText` when matched.
 */
export declare function verifyExactSubstring(quote: string | null | undefined, fullText: string): string | null;
export declare function pickBestExactSentence(query: string, fullText: string): string | null;
/**
 * 1b. /find: Rerank fetched top pages on their actual content and extract a verified exact quote for "why".
 */
export declare function llmRerankFindPages(query: string, role: string | null, candidates: FindContentCandidate[], trace?: FlightTrace): Promise<LlmRerankedFindItem[] | null>;
/**
 * 2. /inspect: Pick and reorder candidate slices, giving each a concise title saying what fact it holds.
 */
export declare function llmSelectInspectSlices(url: string, query: string, slices: ParsedSlice[], trace?: FlightTrace): Promise<Array<{
    slice_id: string;
    fact_title: string;
}> | null>;
/**
 * 3. /open: Select the smallest exact line range from an oversized slice that still fully answers `query`.
 * The LLM selects line numbers only; code copies the exact lines verbatim from the page (preserving table headers/units).
 */
export declare function llmSelectOpenLines(query: string, slice: ParsedSlice, trace?: FlightTrace): Promise<string | null>;
