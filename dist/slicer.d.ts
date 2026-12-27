import type { InspectResponse, OpenResponse, OutboundCitation, PageWarning, SentenceRecord } from "./types.js";
export interface ParsedSlice {
    slice_id: string;
    heading: string;
    anchor_id?: string | null;
    anchor_ids?: string[];
    heading_group_id: string | null;
    parent_group_id: string | null;
    parent_heading: string | null;
    level: number;
    kind: "section" | "table" | "list" | "intro";
    is_infobox?: boolean;
    text: string;
    prose_text: string;
    code_text: string;
    table_headers?: string[];
    table_rows?: string[][];
    token_estimate: number;
    sentences: SentenceRecord[];
    citations: OutboundCitation[];
    attributed_citations: OutboundCitation[];
    has_numbers: boolean;
    untrusted: boolean;
}
export interface ParsedPage {
    url: string;
    title: string;
    published_date: string | null;
    updated_date: string | null;
    superseded_by_url: string | null;
    content_type: string;
    token_estimate_full: number;
    raw_html_length: number;
    warnings: PageWarning[];
    outbound_primary_links: OutboundCitation[];
    slices: ParsedSlice[];
}
export declare function parseHtmlToPage(html: string, url: string, contentType?: string): ParsedPage;
export declare function toInspectResponse(page: ParsedPage, query: string | undefined, elapsedMs: number, supersededFrom?: string | null, urlFragment?: string | null): InspectResponse;
export declare function toOpenResponse(page: ParsedPage, sliceId: string, elapsedMs: number, supersededFrom?: string | null): OpenResponse | null;
