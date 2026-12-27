import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runBenchmarkSuite } from "./benchmark_runner.js";
import { CONTRACT_VERSION, handleContractFind, handleContractInspect, handleContractOpen, toContractErrorBody, } from "./contract.js";
import { configuredSearchProviderNames, ensureEnvLoaded } from "./env.js";
import { find, inspect, open, verify, verifyBatch } from "./engine.js";
import { createFlightTrace, FlightRecorder } from "./flight_recorder.js";
import { research } from "./research.js";
import { FindInputSchema, InspectInputSchema, OpenInputSchema, ResearchInputSchema, VerifyBatchInputSchema, VerifyInputSchema, } from "./types.js";
const __dirname = dirname(fileURLToPath(import.meta.url));
function resolvePublicHtml() {
    const candidates = [
        join(process.cwd(), "public", "index.html"),
        join(__dirname, "..", "public", "index.html"),
        join(__dirname, "public", "index.html"),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate))
            return candidate;
    }
    return candidates[0];
}
function parsePort() {
    const idx = process.argv.indexOf("--port");
    if (idx !== -1 && process.argv[idx + 1]) {
        const p = Number(process.argv[idx + 1]);
        if (Number.isInteger(p) && p >= 1 && p <= 65535)
            return p;
    }
    const envPort = Number(process.env.PORT ?? 8787);
    return Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535 ? envPort : 8787;
}
const PORT = parsePort();
const flightRecorder = new FlightRecorder();
function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type",
    });
    res.end(body);
    return Buffer.byteLength(body, "utf8");
}
async function readJsonBody(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > 1_000_000)
            throw new Error("Request body too large");
        chunks.push(buf);
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw)
        return {};
    return JSON.parse(raw);
}
export async function handleRequest(req, res) {
    const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    const path = reqUrl.pathname;
    const isContractPath = path === "/find" || path === "/inspect" || path === "/open";
    const startedAt = performance.now();
    const trace = createFlightTrace();
    let parsedBody = null;
    try {
        if (req.method === "OPTIONS") {
            res.writeHead(204, {
                "access-control-allow-origin": "*",
                "access-control-allow-methods": "GET, POST, OPTIONS",
                "access-control-allow-headers": "content-type",
            });
            res.end();
            return;
        }
        if (req.method === "GET" && (path === "/" || path === "/index.html")) {
            const html = await readFile(resolvePublicHtml(), "utf8");
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(html);
            return;
        }
        if (req.method === "GET" && path === "/health") {
            ensureEnvLoaded();
            sendJson(res, 200, {
                ok: true,
                service: "hack-the-flame-agent-search",
                contract: CONTRACT_VERSION,
                version: "0.3.0",
                tools: ["find", "inspect", "open", "verify", "verify_batch", "research"],
                active_search_providers: configuredSearchProviderNames(),
                search_providers: {
                    tavily: Boolean(process.env.TAVILY_API_KEY),
                    brave: Boolean(process.env.BRAVE_API_KEY),
                    exa: Boolean(process.env.EXA_API_KEY),
                    serper: Boolean(process.env.SERPER_API_KEY),
                    duckduckgo_fallback: true,
                    fixtures: true,
                },
                llm_judge: process.env.GEMINI_API_KEY
                    ? "gemini"
                    : process.env.OPENAI_API_KEY
                        ? "openai"
                        : "deterministic-only",
            });
            return;
        }
        // --- Official agent-search/1 benchmark contract endpoints ---
        if (req.method === "POST" && path === "/find") {
            parsedBody = await readJsonBody(req);
            const reply = await handleContractFind(parsedBody, undefined, trace);
            const bytes = sendJson(res, 200, reply);
            flightRecorder.record({
                endpoint: "/find",
                request: parsedBody,
                reply,
                provider: trace.provider,
                fetched_url: trace.fetched_urls.length <= 1 ? (trace.fetched_urls[0] ?? null) : trace.fetched_urls,
                http_status: 200,
                upstream_status: trace.upstream_status,
                bytes,
                slice_count: trace.slice_count,
                warnings: trace.warnings,
                errors: trace.errors,
                latency_ms: Math.round(performance.now() - startedAt),
            });
            return;
        }
        if (req.method === "POST" && path === "/inspect") {
            parsedBody = await readJsonBody(req);
            const reply = await handleContractInspect(parsedBody, undefined, trace);
            const bytes = sendJson(res, 200, reply);
            flightRecorder.record({
                endpoint: "/inspect",
                request: parsedBody,
                reply,
                provider: trace.provider,
                fetched_url: trace.fetched_urls.length <= 1 ? (trace.fetched_urls[0] ?? null) : trace.fetched_urls,
                http_status: 200,
                upstream_status: trace.upstream_status,
                bytes,
                slice_count: trace.slice_count,
                warnings: trace.warnings,
                errors: trace.errors,
                latency_ms: Math.round(performance.now() - startedAt),
            });
            return;
        }
        if (req.method === "POST" && path === "/open") {
            parsedBody = await readJsonBody(req);
            const reply = await handleContractOpen(parsedBody, undefined, trace);
            const bytes = sendJson(res, 200, reply);
            flightRecorder.record({
                endpoint: "/open",
                request: parsedBody,
                reply,
                provider: trace.provider,
                fetched_url: trace.fetched_urls.length <= 1 ? (trace.fetched_urls[0] ?? null) : trace.fetched_urls,
                http_status: 200,
                upstream_status: trace.upstream_status,
                bytes,
                slice_count: trace.slice_count,
                warnings: trace.warnings,
                errors: trace.errors,
                latency_ms: Math.round(performance.now() - startedAt),
            });
            return;
        }
        // --- Rich internal endpoints used by web UI & bonus verification tools ---
        if (req.method === "GET" && path === "/api/benchmark") {
            sendJson(res, 200, await runBenchmarkSuite());
            return;
        }
        if (req.method === "POST" && path === "/api/find") {
            const input = FindInputSchema.parse(await readJsonBody(req));
            sendJson(res, 200, await find(input));
            return;
        }
        if (req.method === "POST" && path === "/api/inspect") {
            const input = InspectInputSchema.parse(await readJsonBody(req));
            sendJson(res, 200, await inspect(input));
            return;
        }
        if (req.method === "POST" && path === "/api/open") {
            const input = OpenInputSchema.parse(await readJsonBody(req));
            sendJson(res, 200, await open(input));
            return;
        }
        if (req.method === "POST" && path === "/api/verify") {
            const input = VerifyInputSchema.parse(await readJsonBody(req));
            sendJson(res, 200, await verify(input));
            return;
        }
        if (req.method === "POST" && path === "/api/verify-batch") {
            const input = VerifyBatchInputSchema.parse(await readJsonBody(req));
            sendJson(res, 200, await verifyBatch(input));
            return;
        }
        if (req.method === "POST" && path === "/api/research") {
            const input = ResearchInputSchema.parse(await readJsonBody(req));
            sendJson(res, 200, await research(input));
            return;
        }
        if (req.method === "GET" && path === "/api/find") {
            const input = FindInputSchema.parse({
                query: reqUrl.searchParams.get("query") ?? "",
                role: reqUrl.searchParams.get("role") ?? undefined,
                freshness: reqUrl.searchParams.get("freshness") ?? undefined,
                source: reqUrl.searchParams.get("source") ?? undefined,
                limit: reqUrl.searchParams.get("limit") ? Number(reqUrl.searchParams.get("limit")) : undefined,
            });
            sendJson(res, 200, await find(input));
            return;
        }
        if (isContractPath) {
            sendJson(res, 405, { error: { code: "unsupported", message: `Method ${req.method} not supported on ${path}` } });
            return;
        }
        sendJson(res, 404, { error: `Not found: ${req.method} ${path}` });
    }
    catch (err) {
        if (isContractPath) {
            const { status, body } = toContractErrorBody(err);
            const bytes = sendJson(res, status, body);
            const errMsg = err instanceof Error ? err.message : String(err);
            flightRecorder.record({
                endpoint: path,
                request: parsedBody,
                reply: body,
                provider: trace.provider,
                fetched_url: trace.fetched_urls.length <= 1 ? (trace.fetched_urls[0] ?? null) : trace.fetched_urls,
                http_status: status,
                upstream_status: trace.upstream_status,
                bytes,
                slice_count: trace.slice_count,
                warnings: trace.warnings,
                errors: [...trace.errors, errMsg],
                latency_ms: Math.round(performance.now() - startedAt),
            });
            return;
        }
        const message = err instanceof Error ? err.message : String(err);
        const status = err && typeof err === "object" && "name" in err && err.name === "ZodError" ? 400 : 500;
        sendJson(res, status, { error: message });
    }
}
export default handleRequest;
const isMain = !process.env.VERCEL &&
    Boolean(process.argv[1]) &&
    resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
    const server = createServer(handleRequest);
    server.listen(PORT, "127.0.0.1", () => {
        console.log(`Hack the Flame Agent Search v0.3 (${CONTRACT_VERSION}) listening on http://127.0.0.1:${PORT}`);
        console.log(`Contract: POST /find | /inspect | /open  |  Flight log: ${flightRecorder.eventsPath}`);
    });
}
//# sourceMappingURL=server.js.map