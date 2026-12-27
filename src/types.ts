import { z } from "zod";

export const FreshnessSchema = z.enum(["any", "day", "week", "month", "year", "recent"]).default("any");
export type Freshness = z.infer<typeof FreshnessSchema>;

export const RoleSchema = z.enum(["general", "engineering", "sales", "security", "product", "research"]).default("general");
export type Role = z.infer<typeof RoleSchema>;

export type TrustTier = "primary" | "official" | "editorial" | "blog" | "unknown";

export type WarningCode =
  | "SECONDARY_CITATION"
  | "NO_PUBLISH_DATE"
  | "STALE_CONTENT"
  | "STALE_VERSION"
  | "NEWER_VERSION_LINKED"
  | "HIDDEN_TEXT_STRIPPED"
  | "UNTRUSTED_INVISIBLE_DATA"
  | "PROMPT_INJECTION_DETECTED"
  | "LIKELY_LOCKED_OR_EMPTY"
  | "LOW_TEXT_RATIO"
  | "UNSUPPORTED_CLAIM";

export interface PageWarning {
  code: WarningCode;
  severity: "info" | "warn" | "high";
  message: string;
  detail?: string;
}

export interface FindResult {
  url: string;
  title: string;
  snippet: string;
  published_date: string | null;
  freshness_status: "fresh" | "recent" | "aging" | "stale" | "unknown";
  trust_score: number; // 0..100
  trust_tier: TrustTier;
  why_it_fits: string;
  warnings: PageWarning[];
}

export interface FindResponse {
  query: string;
  role: Role;
  freshness: Freshness;
  provider: string;
  elapsed_ms: number;
  warnings?: PageWarning[];
  results: FindResult[];
}

export interface OutboundCitation {
  anchor_text: string;
  url: string;
  is_primary_candidate: boolean;
  reason?: string;
}

export interface SliceOutlineItem {
  slice_id: string;
  heading: string;
  level: number;
  kind: "section" | "table" | "list" | "intro";
  token_estimate: number;
  relevance_score: number; // 0..1
  preview: string;
  has_citations: boolean;
  has_numbers: boolean;
  untrusted?: boolean;
}

export interface InspectResponse {
  url: string;
  title: string;
  published_date: string | null;
  updated_date: string | null;
  superseded_from?: string | null;
  superseded_by_url?: string | null;
  content_type: string;
  token_estimate_full: number;
  elapsed_ms: number;
  warnings: PageWarning[];
  outbound_primary_links: OutboundCitation[];
  outline: SliceOutlineItem[];
}

export interface SentenceRecord {
  id: string;
  text: string;
  numbers: string[];
  qualifiers: string[];
  outbound_links: OutboundCitation[];
}

export interface OpenResponse {
  url: string;
  title: string;
  published_date: string | null;
  updated_date: string | null;
  superseded_from?: string | null;
  slice_id: string;
  heading: string;
  parent_heading: string | null;
  related_slice_ids: string[];
  kind: "section" | "table" | "list" | "intro";
  token_estimate: number;
  token_estimate_full: number;
  tokens_saved: number;
  text: string;
  table_headers?: string[];
  table_rows?: string[][];
  sentences: SentenceRecord[];
  citations: OutboundCitation[];
  warnings: PageWarning[];
  untrusted?: boolean;
  elapsed_ms: number;
}

export type VerifyStatus = "supported" | "qualified" | "needs_primary_source" | "dropped";

export interface VerifyDistortion {
  kind: "dropped_qualifier" | "missing_number" | "range_collapsed" | "secondary_source" | "wrong_scope" | "unit_mismatch";
  message: string;
  source_phrase?: string;
  claim_phrase?: string;
}

export interface VerifySourceRef {
  url: string;
  slice_id?: string;
}

export interface VerifyResponse {
  status: VerifyStatus;
  keep_claim: boolean;
  claim: string;
  quote: string | null;
  sentence_id: string | null;
  url: string | null;
  slice_id: string | null;
  published_date: string | null;
  primary_source_url: string | null;
  confidence: number; // 0..1
  verifier: "deterministic" | "hybrid-gemini" | "hybrid-openai";
  distortions: VerifyDistortion[];
  missing_numbers: string[];
  reason: string;
}

export interface VerifyBatchResponse {
  total: number;
  kept_count: number;
  dropped_count: number;
  needs_primary_count: number;
  elapsed_ms: number;
  kept: VerifyResponse[];
  dropped: VerifyResponse[];
  needs_primary: VerifyResponse[];
  results: VerifyResponse[];
}

export interface ResearchHop {
  step: "find" | "inspect" | "open" | "hop_primary" | "skip_warning" | "verify";
  url?: string;
  slice_id?: string;
  detail: string;
}

export interface ResearchResponse {
  query: string;
  role: Role;
  freshness: Freshness;
  provider: string;
  elapsed_ms: number;
  token_budget: {
    tokens_opened: number;
    tokens_full_pages: number;
    tokens_saved: number;
    savings_pct: number;
  };
  hops: ResearchHop[];
  verified_claims: VerifyResponse[];
  dropped_claims: VerifyResponse[];
  primary_sources_used: Array<{
    url: string;
    title: string;
    published_date: string | null;
    slice_id: string;
    heading: string;
  }>;
  skipped_sources: Array<{
    url: string;
    reason: string;
  }>;
  slide_summary: string;
}

export interface BenchmarkCaseResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  elapsed_ms: number;
}

export interface BenchmarkResponse {
  passed: number;
  total: number;
  elapsed_ms: number;
  cases: BenchmarkCaseResult[];
}

export const FindInputSchema = z.object({
  query: z.string().min(1),
  role: RoleSchema.optional(),
  freshness: FreshnessSchema.optional(),
  limit: z.number().int().min(1).max(15).optional(),
  source: z.enum(["auto", "live", "fixtures"]).optional(),
  demo: z.boolean().optional(),
});

export const InspectInputSchema = z.object({
  url: z.string().min(1),
  query: z.string().optional(),
  demo: z.boolean().optional(),
  allowLocalhostTest: z.boolean().optional(),
  follow_superseded: z.boolean().optional(),
});

export const OpenInputSchema = z.object({
  url: z.string().min(1),
  slice_id: z.string().min(1),
  demo: z.boolean().optional(),
  allowLocalhostTest: z.boolean().optional(),
});

export const VerifyInputSchema = z.object({
  claim: z.string().min(1),
  url: z.string().min(1).optional(),
  slice_id: z.string().min(1).optional(),
  sources: z
    .array(
      z.object({
        url: z.string().min(1),
        slice_id: z.string().min(1).optional(),
      }),
    )
    .optional(),
  allow_llm: z.boolean().optional(),
  demo: z.boolean().optional(),
});

export const VerifyBatchInputSchema = z.object({
  claims: z.array(z.string().min(1)).min(1).max(20),
  url: z.string().min(1).optional(),
  slice_id: z.string().min(1).optional(),
  sources: z
    .array(
      z.object({
        url: z.string().min(1),
        slice_id: z.string().min(1).optional(),
      }),
    )
    .optional(),
  allow_llm: z.boolean().optional(),
  demo: z.boolean().optional(),
});

export const ResearchInputSchema = z.object({
  query: z.string().min(1),
  role: RoleSchema.optional(),
  freshness: FreshnessSchema.optional(),
  source: z.enum(["auto", "live", "fixtures"]).optional(),
  demo: z.boolean().optional(),
  draft_claims: z.array(z.string().min(1)).max(10).optional(),
  auto_hop_primary: z.boolean().optional(),
  allow_llm: z.boolean().optional(),
});
