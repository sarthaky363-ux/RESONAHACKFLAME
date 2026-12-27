import type { FlightTrace } from "./flight_recorder.js";
import type { FindResponse, Freshness, Role } from "./types.js";
export declare function searchWebAndRank(query: string, role?: Role, freshness?: Freshness, limit?: number, source?: "auto" | "live" | "fixtures", demo?: boolean, rawRole?: string | null, trace?: FlightTrace): Promise<FindResponse>;
