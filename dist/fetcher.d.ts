import type { FlightTrace } from "./flight_recorder.js";
import { type ParsedPage } from "./slicer.js";
export interface FetchPageOptions {
    demo?: boolean;
    allowLocalhostTest?: boolean;
    allowedTestOrigin?: string;
    cookie?: string;
    cookieOrigin?: string;
    timeoutMs?: number;
    trace?: FlightTrace;
}
export declare function clearPageCache(): void;
export declare function fetchAndParsePage(url: string, opts?: FetchPageOptions): Promise<ParsedPage>;
