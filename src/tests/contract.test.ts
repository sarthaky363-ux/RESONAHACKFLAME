import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  BYTE_LIMITS,
  CONTRACT_VERSION,
  handleContractFind,
  handleContractInspect,
  handleContractOpen,
  toContractErrorBody,
} from "../contract.js";
import { createFlightTrace, FlightRecorder } from "../flight_recorder.js";

describe("agent-search/1 official HTTP contract", () => {
  it("handles /find via source.search_url (JSON & HTML), /inspect, /open, account cookie, errors, and byte limits", async () => {
    let seenCookie = "";
    const hugeText = "A".repeat(300_000);

    const srv = createServer((req, res) => {
      seenCookie = req.headers.cookie ?? "";
      const u = new URL(req.url ?? "/", "http://127.0.0.1");

      if (u.pathname === "/search-json") {
        const q = u.searchParams.get("q") ?? "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            results: [
              {
                url: `${origin}/page`,
                title: `Result for ${q}`,
                snippet: "Weekend departures every hour from 09:00.",
                date: "2026-12-01",
              },
            ],
          }),
        );
        return;
      }

      if (u.pathname === "/search-html") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body><ul>
          <li><a href="/page">Pine Harbor Ferry Timetable</a><p>Updated 2026-12-10. Weekend departures at 09:00 and 14:00.</p></li>
        </ul></body></html>`);
        return;
      }

      if (u.pathname === "/page") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html>
          <head><title>Pine Harbor Ferry</title><meta property="article:published_time" content="2026-12-10"></head>
          <body><main>
            <h1>Pine Harbor Ferry</h1>
            <h2>Weekend Departures</h2>
            <table>
              <tr><th>Day</th><th>Times</th></tr>
              <tr><td>Sat/Sun</td><td>09:00, 14:00</td></tr>
            </table>
          </main></body></html>`);
        return;
      }

      if (u.pathname === "/huge") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><head><title>Huge</title></head><body><main><h1>Huge</h1><p>${hugeText}</p></main></body></html>`);
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const addr = srv.address();
    assert.ok(addr && typeof addr === "object");
    const origin = `http://127.0.0.1:${addr.port}`;
    const testOpts = { allowLocalhostTest: true, allowedTestOrigin: origin };

    try {
      // 1. /find with JSON search_url + account cookie
      const findJson = await handleContractFind(
        {
          contract: CONTRACT_VERSION,
          query: "Pine Harbor ferry weekend schedule",
          role: "planner",
          freshness: { max_age_days: 30 },
          source: { search_url: `${origin}/search-json` },
          account: {
            username: "u",
            password: "p",
            login_url: `${origin}/login`,
            cookie: "sid=test123",
          },
        },
        testOpts,
      );
      assert.equal(seenCookie, "sid=test123");
      assert.equal(findJson.results.length, 1);
      const r0 = findJson.results[0];
      assert.equal(r0.url, `${origin}/page`);
      assert.equal(r0.date, "2026-12-01");
      assert.ok(r0.trust >= 0 && r0.trust <= 1);
      assert.ok(r0.why.length <= 300);
      assert.ok(Buffer.byteLength(JSON.stringify(findJson), "utf8") <= BYTE_LIMITS["/find"]);

      // 2. /find with HTML search_url
      const findHtml = await handleContractFind(
        {
          contract: CONTRACT_VERSION,
          query: "Pine Harbor ferry",
          role: null,
          freshness: null,
          source: { search_url: `${origin}/search-html` },
        },
        testOpts,
      );
      assert.equal(findHtml.results.length, 1);
      assert.equal(findHtml.results[0].url, `${origin}/page`);
      assert.equal(findHtml.results[0].date, "2026-12-10");

      // 3. /inspect
      const insp = await handleContractInspect(
        { contract: CONTRACT_VERSION, url: `${origin}/page`, query: "weekend departures" },
        testOpts,
      );
      assert.ok(Array.isArray(insp.outline) && insp.outline.length >= 1);
      assert.ok(Array.isArray(insp.warnings));
      const slice = insp.outline[0];
      assert.equal(slice.kind, "table");
      assert.ok(Number.isInteger(slice.tokens) && slice.tokens >= 0);
      assert.ok(Buffer.byteLength(JSON.stringify(insp), "utf8") <= BYTE_LIMITS["/inspect"]);

      // 4. /open exact shape
      const opened = await handleContractOpen(
        { contract: CONTRACT_VERSION, url: `${origin}/page`, slice_id: slice.slice_id },
        testOpts,
      );
      assert.equal(opened.slice_id, slice.slice_id);
      assert.equal(opened.kind, "table");
      assert.ok(opened.content.includes("09:00, 14:00"));
      assert.equal(opened.date, "2026-12-10");
      assert.ok(Array.isArray(opened.warnings));
      assert.ok(Buffer.byteLength(JSON.stringify(opened), "utf8") <= BYTE_LIMITS["/open"]);

      // 5. /open unknown slice_id -> not_found contract error
      await assert.rejects(
        () => handleContractOpen({ contract: CONTRACT_VERSION, url: `${origin}/page`, slice_id: "nope" }, testOpts),
        (err) => {
          const mapped = toContractErrorBody(err);
          assert.equal(mapped.status, 404);
          assert.equal(mapped.body.error.code, "not_found");
          return true;
        },
      );

      // 6. /open huge page -> truncated under 256 KiB with "partial" warning
      const hugeInsp = await handleContractInspect(
        { contract: CONTRACT_VERSION, url: `${origin}/huge`, query: "huge" },
        testOpts,
      );
      const hugeOpen = await handleContractOpen(
        { contract: CONTRACT_VERSION, url: `${origin}/huge`, slice_id: hugeInsp.outline[0].slice_id },
        testOpts,
      );
      assert.ok(Buffer.byteLength(JSON.stringify(hugeOpen), "utf8") <= BYTE_LIMITS["/open"]);
      assert.ok(hugeOpen.warnings.some((w) => w.code === "partial"));

      // 7. Wrong contract version -> unsupported error
      await assert.rejects(
        () => handleContractFind({ contract: "wrong/0", query: "x", role: null, freshness: null }, testOpts),
        (err) => {
          const mapped = toContractErrorBody(err);
          assert.equal(mapped.status, 400);
          assert.equal(mapped.body.error.code, "unsupported");
          return true;
        },
      );

      // 8. Flight recorder JSONL writes expected fields and redacts account secrets
      const tmpLogs = mkdtempSync(join(tmpdir(), "htf-flight-"));
      try {
        const recorder = new FlightRecorder(tmpLogs, "test-run");
        const trace = createFlightTrace();
        const inspRes = await handleContractInspect(
          {
            contract: CONTRACT_VERSION,
            url: `${origin}/page`,
            query: "ferry",
            account: {
              username: "secret-user",
              password: "secret-password-xyz",
              login_url: `${origin}/login`,
              cookie: "session=super-secret-cookie",
            },
          },
          testOpts,
          trace,
        );
        recorder.record({
          endpoint: "/inspect",
          request: {
            contract: CONTRACT_VERSION,
            url: `${origin}/page`,
            query: "ferry",
            account: {
              username: "secret-user",
              password: "secret-password-xyz",
              login_url: `${origin}/login`,
              cookie: "session=super-secret-cookie",
            },
          },
          reply: inspRes,
          provider: trace.provider,
          fetched_url: trace.fetched_urls[0] ?? null,
          http_status: 200,
          upstream_status: trace.upstream_status,
          bytes: Buffer.byteLength(JSON.stringify(inspRes), "utf8"),
          slice_count: trace.slice_count,
          warnings: trace.warnings,
          errors: trace.errors,
          latency_ms: 5,
        });
        const rawLog = readFileSync(recorder.eventsPath, "utf8").trim();
        const parsed = JSON.parse(rawLog);
        assert.equal(parsed.endpoint, "/inspect");
        assert.equal(parsed.http_status, 200);
        assert.equal(parsed.upstream_status, 200);
        assert.ok(parsed.slice_count >= 1);
        assert.equal(rawLog.includes("secret-password-xyz"), false);
        assert.equal(rawLog.includes("super-secret-cookie"), false);
        assert.equal(rawLog.includes("secret-user"), false);
        assert.equal(parsed.request.account.password, "[REDACTED]");
        assert.equal(parsed.request.account.cookie, "[REDACTED]");
      } finally {
        rmSync(tmpLogs, { recursive: true, force: true });
      }

      // 9. /find with source.search_url differentiates results by role
      const roleSrv = createServer((req, res) => {
        const u = new URL(req.url ?? "/", "http://127.0.0.1");
        const q = (u.searchParams.get("q") ?? "").toLowerCase();
        const roleOrigin = `http://127.0.0.1:${(roleSrv.address() as { port: number }).port}`;
        const hits = [
          {
            url: `${roleOrigin}/handbook`,
            title: "Q4 Operational Readiness Overview",
            snippet: "General quarterly operational summary across teams.",
            date: "2026-12-01",
          },
          ...(q.includes("cfo") || !q.includes("security")
            ? [
                {
                  url: `${roleOrigin}/cfo-guidance`,
                  title: "CFO Capital & Margin Guidance Q4",
                  snippet: "Financial controls, EBITDA targets, and capital allocation for CFO review.",
                  date: "2026-12-01",
                },
              ]
            : []),
          ...(q.includes("security") || !q.includes("cfo")
            ? [
                {
                  url: `${roleOrigin}/sec-guidance`,
                  title: "Security Engineer Threat & Access Guidance Q4",
                  snippet: "Key rotation, zero-trust boundaries, and vulnerability SLAs for security engineer.",
                  date: "2026-12-01",
                },
              ]
            : []),
        ];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ results: hits }));
      });
      await new Promise<void>((resolve) => roleSrv.listen(0, "127.0.0.1", () => resolve()));
      const roleAddr = roleSrv.address() as { port: number };
      const roleOrigin = `http://127.0.0.1:${roleAddr.port}`;
      try {
        const cfoRes = await handleContractFind(
          {
            contract: CONTRACT_VERSION,
            query: "Q4 operational readiness guidance",
            role: "CFO",
            freshness: null,
            source: { search_url: `${roleOrigin}/search` },
          },
          { allowLocalhostTest: true, allowedTestOrigin: roleOrigin },
        );
        const secRes = await handleContractFind(
          {
            contract: CONTRACT_VERSION,
            query: "Q4 operational readiness guidance",
            role: "Security Engineer",
            freshness: null,
            source: { search_url: `${roleOrigin}/search` },
          },
          { allowLocalhostTest: true, allowedTestOrigin: roleOrigin },
        );
        assert.equal(cfoRes.results[0].url, `${roleOrigin}/cfo-guidance`);
        assert.equal(secRes.results[0].url, `${roleOrigin}/sec-guidance`);

        // 10. Core topic noun beats role-keyword distractor without the topic noun
        const topicSrv = createServer((req, res) => {
          const tOrigin = `http://127.0.0.1:${(topicSrv.address() as { port: number }).port}`;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              results: [
                {
                  url: `${tOrigin}/sound-system`,
                  title: "Passage 7886772",
                  snippet: "A mobile musical sound system at an open-air festival powered by bicycles.",
                  date: "2024-02-22",
                },
                {
                  url: `${tOrigin}/festival-kitchen`,
                  title: "Passage 7158428_4",
                  snippet: "Mobile kitchens are customizable culinary hubs designed for open-air festivals.",
                  date: "2024-02-22",
                },
              ],
            }),
          );
        });
        await new Promise<void>((r) => topicSrv.listen(0, "127.0.0.1", () => r()));
        const tOrigin = `http://127.0.0.1:${(topicSrv.address() as { port: number }).port}`;
        try {
          const topicRes = await handleContractFind(
            {
              contract: CONTRACT_VERSION,
              query: "what is a mobile kitchen",
              role: "planner of a large open-air festival",
              freshness: null,
              source: { search_url: `${tOrigin}/search` },
            },
            { allowLocalhostTest: true, allowedTestOrigin: tOrigin },
          );
          assert.equal(topicRes.results[0].url, `${tOrigin}/festival-kitchen`);
        } finally {
          await new Promise<void>((r) => topicSrv.close(() => r()));
        }
      } finally {
        await new Promise<void>((resolve) => roleSrv.close(() => resolve()));
      }
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
