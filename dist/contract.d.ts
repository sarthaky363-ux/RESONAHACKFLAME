import { z } from "zod";
import { type FetchPageOptions } from "./fetcher.js";
import type { FlightTrace } from "./flight_recorder.js";
export declare const CONTRACT_VERSION = "agent-search/1";
export declare const BYTE_LIMITS: {
    readonly "/find": 65536;
    readonly "/inspect": 65536;
    readonly "/open": 262144;
};
export declare const CONTRACT_TIMEOUT_MS = 18000;
export declare const AccountSchema: z.ZodObject<{
    username: z.ZodString;
    password: z.ZodString;
    login_url: z.ZodString;
    cookie: z.ZodString;
}, "strict", z.ZodTypeAny, {
    username: string;
    password: string;
    login_url: string;
    cookie: string;
}, {
    username: string;
    password: string;
    login_url: string;
    cookie: string;
}>;
export type ContractAccount = z.infer<typeof AccountSchema>;
export declare const ContractFreshnessSchema: z.ZodNullable<z.ZodObject<{
    max_age_days: z.ZodNumber;
}, "strip", z.ZodTypeAny, {
    max_age_days: number;
}, {
    max_age_days: number;
}>>;
export declare const ContractSourceSchema: z.ZodOptional<z.ZodObject<{
    search_url: z.ZodString;
}, "strip", z.ZodTypeAny, {
    search_url: string;
}, {
    search_url: string;
}>>;
export declare const ContractFindRequestSchema: z.ZodObject<{
    contract: z.ZodLiteral<"agent-search/1">;
    query: z.ZodString;
    role: z.ZodNullable<z.ZodString>;
    freshness: z.ZodNullable<z.ZodObject<{
        max_age_days: z.ZodNumber;
    }, "strip", z.ZodTypeAny, {
        max_age_days: number;
    }, {
        max_age_days: number;
    }>>;
    source: z.ZodOptional<z.ZodObject<{
        search_url: z.ZodString;
    }, "strip", z.ZodTypeAny, {
        search_url: string;
    }, {
        search_url: string;
    }>>;
    account: z.ZodOptional<z.ZodObject<{
        username: z.ZodString;
        password: z.ZodString;
        login_url: z.ZodString;
        cookie: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    }, {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    }>>;
}, "strip", z.ZodTypeAny, {
    query: string;
    role: string | null;
    freshness: {
        max_age_days: number;
    } | null;
    contract: "agent-search/1";
    source?: {
        search_url: string;
    } | undefined;
    account?: {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    } | undefined;
}, {
    query: string;
    role: string | null;
    freshness: {
        max_age_days: number;
    } | null;
    contract: "agent-search/1";
    source?: {
        search_url: string;
    } | undefined;
    account?: {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    } | undefined;
}>;
export declare const ContractInspectRequestSchema: z.ZodObject<{
    contract: z.ZodLiteral<"agent-search/1">;
    url: z.ZodString;
    query: z.ZodString;
    account: z.ZodOptional<z.ZodObject<{
        username: z.ZodString;
        password: z.ZodString;
        login_url: z.ZodString;
        cookie: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    }, {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    }>>;
}, "strip", z.ZodTypeAny, {
    query: string;
    url: string;
    contract: "agent-search/1";
    account?: {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    } | undefined;
}, {
    query: string;
    url: string;
    contract: "agent-search/1";
    account?: {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    } | undefined;
}>;
export declare const ContractOpenRequestSchema: z.ZodObject<{
    contract: z.ZodLiteral<"agent-search/1">;
    url: z.ZodString;
    slice_id: z.ZodString;
    account: z.ZodOptional<z.ZodObject<{
        username: z.ZodString;
        password: z.ZodString;
        login_url: z.ZodString;
        cookie: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    }, {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    }>>;
}, "strip", z.ZodTypeAny, {
    url: string;
    slice_id: string;
    contract: "agent-search/1";
    account?: {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    } | undefined;
}, {
    url: string;
    slice_id: string;
    contract: "agent-search/1";
    account?: {
        username: string;
        password: string;
        login_url: string;
        cookie: string;
    } | undefined;
}>;
export type ContractWarningCode = "login_required" | "not_found" | "outdated" | "injection" | "partial" | "other";
export interface ContractWarning {
    code: ContractWarningCode;
    detail: string;
}
export type ContractErrorCode = "unsupported" | "blocked" | "not_found" | "internal";
export interface ContractErrorBody {
    error: {
        code: ContractErrorCode;
        message: string;
    };
}
export interface ContractFindResult {
    url: string;
    title: string;
    date: string | null;
    trust: number;
    why: string;
}
export interface ContractFindReply {
    results: ContractFindResult[];
}
export interface ContractSliceOutline {
    slice_id: string;
    kind: "section" | "table" | "chart";
    title: string;
    tokens: number;
}
export interface ContractInspectReply {
    outline: ContractSliceOutline[];
    warnings: ContractWarning[];
}
export interface ContractOpenReply {
    slice_id: string;
    kind: "section" | "table" | "chart";
    content: string;
    date: string | null;
    warnings: ContractWarning[];
}
export declare class ContractHttpError extends Error {
    readonly status: number;
    readonly code: ContractErrorCode;
    constructor(status: number, code: ContractErrorCode, message: string);
}
export declare function toContractErrorBody(err: unknown): {
    status: number;
    body: ContractErrorBody;
};
export declare function handleContractFind(rawBody: unknown, baseOpts?: FetchPageOptions, trace?: FlightTrace): Promise<ContractFindReply>;
export declare function handleContractInspect(rawBody: unknown, baseOpts?: FetchPageOptions, trace?: FlightTrace): Promise<ContractInspectReply>;
export declare function handleContractOpen(rawBody: unknown, baseOpts?: FetchPageOptions, trace?: FlightTrace): Promise<ContractOpenReply>;
