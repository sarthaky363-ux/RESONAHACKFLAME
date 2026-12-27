export interface FlightTrace {
    provider: string | null;
    fetched_urls: string[];
    upstream_status: number | null;
    slice_count: number | null;
    warnings: unknown[];
    errors: string[];
}
export declare function createFlightTrace(): FlightTrace;
export interface FlightRecord {
    ts: string;
    endpoint: string;
    request: unknown;
    reply: unknown;
    provider: string | null;
    fetched_url: string | string[] | null;
    http_status: number;
    upstream_status: number | null;
    bytes: number;
    slice_count: number | null;
    warnings: unknown[];
    errors: string[];
    latency_ms: number;
}
export declare function redactForLog(value: unknown, depth?: number): unknown;
export declare class FlightRecorder {
    readonly runId: string;
    readonly runDir: string;
    readonly eventsPath: string;
    private dirReady;
    constructor(baseLogsDir?: string, runId?: string);
    private ensureDir;
    record(entry: Omit<FlightRecord, "ts">): void;
}
