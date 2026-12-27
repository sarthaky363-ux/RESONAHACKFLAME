import { type FetchPageOptions } from "./fetcher.js";
import type { FindResponse, Freshness, InspectResponse, OpenResponse, Role, VerifyBatchResponse, VerifyResponse, VerifySourceRef } from "./types.js";
export declare function find(params: {
    query: string;
    role?: Role;
    freshness?: Freshness;
    limit?: number;
    source?: "auto" | "live" | "fixtures";
    demo?: boolean;
}): Promise<FindResponse>;
export declare function inspect(params: {
    url: string;
    query?: string;
    demo?: boolean;
    allowLocalhostTest?: boolean;
    follow_superseded?: boolean;
}, fetchOpts?: FetchPageOptions): Promise<InspectResponse>;
export declare function open(params: {
    url: string;
    slice_id: string;
    demo?: boolean;
    allowLocalhostTest?: boolean;
}, fetchOpts?: FetchPageOptions): Promise<OpenResponse>;
export declare function verify(params: {
    claim: string;
    url?: string;
    slice_id?: string;
    sources?: VerifySourceRef[];
    allow_llm?: boolean;
    demo?: boolean;
}): Promise<VerifyResponse>;
export declare function verifyBatch(params: {
    claims: string[];
    url?: string;
    slice_id?: string;
    sources?: VerifySourceRef[];
    allow_llm?: boolean;
    demo?: boolean;
}): Promise<VerifyBatchResponse>;
