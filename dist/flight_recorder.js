import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { redactSecrets } from "./env.js";
const SENSITIVE_KEY_PATTERN = /^(?:username|password|cookie|pass|secret|token|api[_-]?key|authorization|auth|email|resume)$/i;
export function createFlightTrace() {
    return {
        provider: null,
        fetched_urls: [],
        upstream_status: null,
        slice_count: null,
        warnings: [],
        errors: [],
    };
}
export function redactForLog(value, depth = 0) {
    if (depth > 8)
        return "[MAX_DEPTH]";
    if (value === null || value === undefined)
        return value;
    if (typeof value === "string")
        return redactSecrets(value);
    if (typeof value === "number" || typeof value === "boolean")
        return value;
    if (Array.isArray(value))
        return value.map((item) => redactForLog(item, depth + 1));
    if (typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (SENSITIVE_KEY_PATTERN.test(k)) {
                out[k] = v ? "[REDACTED]" : "";
            }
            else {
                out[k] = redactForLog(v, depth + 1);
            }
        }
        return out;
    }
    return String(value);
}
export class FlightRecorder {
    runId;
    runDir;
    eventsPath;
    dirReady = false;
    constructor(baseLogsDir, runId) {
        const __dirname = dirname(fileURLToPath(import.meta.url));
        const logsRoot = baseLogsDir ?? join(__dirname, "..", "logs");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        this.runId = runId ?? process.env.FLIGHT_RUN_ID ?? `${stamp}-${process.pid}`;
        this.runDir = join(logsRoot, this.runId);
        this.eventsPath = join(this.runDir, "events.jsonl");
    }
    ensureDir() {
        if (this.dirReady)
            return;
        mkdirSync(this.runDir, { recursive: true });
        this.dirReady = true;
    }
    record(entry) {
        try {
            this.ensureDir();
            const safe = {
                ts: new Date().toISOString(),
                endpoint: entry.endpoint,
                request: redactForLog(entry.request),
                reply: redactForLog(entry.reply),
                provider: entry.provider,
                fetched_url: entry.fetched_url,
                http_status: entry.http_status,
                upstream_status: entry.upstream_status,
                bytes: entry.bytes,
                slice_count: entry.slice_count,
                warnings: redactForLog(entry.warnings),
                errors: entry.errors.map((e) => redactSecrets(e)),
                latency_ms: entry.latency_ms,
            };
            appendFileSync(this.eventsPath, `${JSON.stringify(safe)}\n`, "utf8");
        }
        catch {
            // Never crash a request due to logging
        }
    }
}
//# sourceMappingURL=flight_recorder.js.map