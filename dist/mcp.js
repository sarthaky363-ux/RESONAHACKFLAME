import { createInterface } from "node:readline";
import { find, inspect, open, verify, verifyBatch } from "./engine.js";
import { research } from "./research.js";
import { FindInputSchema, InspectInputSchema, OpenInputSchema, ResearchInputSchema, VerifyBatchInputSchema, VerifyInputSchema, } from "./types.js";
const TOOLS = [
    {
        name: "find",
        description: "Search and rank candidate links with date, trust score, trust tier, warnings, and why each fits the role.",
        inputSchema: {
            type: "object",
            properties: {
                query: { type: "string", description: "Search query" },
                role: { type: "string", enum: ["general", "engineering", "sales", "security", "product", "research"] },
                freshness: { type: "string", enum: ["any", "day", "week", "month", "year", "recent"] },
                limit: { type: "integer", minimum: 1, maximum: 15 },
                source: { type: "string", enum: ["auto", "live", "fixtures"] },
            },
            required: ["query"],
        },
    },
    {
        name: "inspect",
        description: "Return an outline of sections/tables and warnings (secondary citations, prompt injection, login wall, stale date) without returning the full page.",
        inputSchema: {
            type: "object",
            properties: {
                url: { type: "string" },
                query: { type: "string" },
            },
            required: ["url"],
        },
    },
    {
        name: "open",
        description: "Open only the requested slice_id (section or structured table) with sentence IDs and outbound citation links.",
        inputSchema: {
            type: "object",
            properties: {
                url: { type: "string" },
                slice_id: { type: "string" },
            },
            required: ["url", "slice_id"],
        },
    },
    {
        name: "verify",
        description: "Verify a claim against opened source(s). Returns verbatim quote, detects dropped qualifiers, flags secondary citations, and drops unsupported claims.",
        inputSchema: {
            type: "object",
            properties: {
                claim: { type: "string" },
                url: { type: "string" },
                slice_id: { type: "string" },
                sources: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: { url: { type: "string" }, slice_id: { type: "string" } },
                        required: ["url"],
                    },
                },
                allow_llm: { type: "boolean" },
            },
            required: ["claim"],
        },
    },
    {
        name: "verify_batch",
        description: "Verify an array of claims against opened source(s) and separate kept vs dropped claims.",
        inputSchema: {
            type: "object",
            properties: {
                claims: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20 },
                url: { type: "string" },
                slice_id: { type: "string" },
                sources: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: { url: { type: "string" }, slice_id: { type: "string" } },
                        required: ["url"],
                    },
                },
                allow_llm: { type: "boolean" },
            },
            required: ["claims"],
        },
    },
    {
        name: "research",
        description: "End-to-end agent research: finds ranked links, skips locked/stale pages, auto-hops secondary citations to primary sources, opens relevant slices, and returns only verified claims with exact quotes.",
        inputSchema: {
            type: "object",
            properties: {
                query: { type: "string" },
                role: { type: "string", enum: ["general", "engineering", "sales", "security", "product", "research"] },
                freshness: { type: "string", enum: ["any", "day", "week", "month", "year", "recent"] },
                source: { type: "string", enum: ["auto", "live", "fixtures"] },
                draft_claims: { type: "array", items: { type: "string" } },
                auto_hop_primary: { type: "boolean" },
                allow_llm: { type: "boolean" },
            },
            required: ["query"],
        },
    },
];
function send(msg) {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed)
        return;
    let msg;
    try {
        msg = JSON.parse(trimmed);
    }
    catch {
        return;
    }
    const { id, method, params } = msg;
    if (method === "notifications/initialized" || id === undefined)
        return;
    try {
        if (method === "initialize") {
            send({
                jsonrpc: "2.0",
                id,
                result: {
                    protocolVersion: "2024-11-05",
                    capabilities: { tools: {} },
                    serverInfo: { name: "hack-the-flame-agent-search", version: "0.2.0" },
                },
            });
            return;
        }
        if (method === "tools/list") {
            send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
            return;
        }
        if (method === "tools/call") {
            const name = String(params?.name ?? "");
            const args = (params?.arguments ?? {});
            let output;
            if (name === "find")
                output = await find(FindInputSchema.parse(args));
            else if (name === "inspect")
                output = await inspect(InspectInputSchema.parse(args));
            else if (name === "open")
                output = await open(OpenInputSchema.parse(args));
            else if (name === "verify")
                output = await verify(VerifyInputSchema.parse(args));
            else if (name === "verify_batch")
                output = await verifyBatch(VerifyBatchInputSchema.parse(args));
            else if (name === "research")
                output = await research(ResearchInputSchema.parse(args));
            else
                throw new Error(`Unknown tool: ${name}`);
            send({
                jsonrpc: "2.0",
                id,
                result: {
                    content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
                },
            });
            return;
        }
        send({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
        });
    }
    catch (err) {
        send({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
        });
    }
});
//# sourceMappingURL=mcp.js.map