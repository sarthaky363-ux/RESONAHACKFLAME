import type { Freshness, ResearchResponse, Role } from "./types.js";
export declare function research(params: {
    query: string;
    role?: Role;
    freshness?: Freshness;
    source?: "auto" | "live" | "fixtures";
    demo?: boolean;
    draft_claims?: string[];
    auto_hop_primary?: boolean;
    allow_llm?: boolean;
}): Promise<ResearchResponse>;
