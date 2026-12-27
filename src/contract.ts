import * as cheerio from "cheerio";
import { z } from "zod";
import { ensureEnvLoaded, redactSecrets } from "./env.js";
import { fetchAndParsePage, type FetchPageOptions } from "./fetcher.js";
import type { FlightTrace } from "./flight_recorder.js";
import {
  llmRerankFindPages,
  llmSelectInspectSlices,
  llmSelectOpenLines,
  type FindContentCandidate,
} from "./llm.js";
import { searchWebAndRank } from "./search.js";
import { assertSafePublicUrl } from "./ssrf.js";
import { toInspectResponse, toOpenResponse, type ParsedSlice } from "./slicer.js";
import { lexicalScore, normalizeWhitespace } from "./text.js";
import { evaluateFreshness, looksSupersededHit, scoreTrust, scoreVersionMatch } from "./trust.js";
import type { Freshness, PageWarning, Role } from "./types.js";

export const CONTRACT_VERSION = "agent-search/1";

export const BYTE_LIMITS = {
  "/find": 65_536,
  "/inspect": 65_536,
  "/open": 262_144,
} as const;

export const CONTRACT_TIMEOUT_MS = 18_000;

const RECENT_QUERY_TTL_MS = 120_000;
const recentQueryByUrl = new Map<string, { query: string; expiresAt: number }>();

function rememberUrlQuery(url: string, query: string): void {
  const clean = query.trim();
  if (!clean) return;
  if (recentQueryByUrl.size > 400) {
    const oldest = recentQueryByUrl.keys().next().value;
    if (oldest) recentQueryByUrl.delete(oldest);
  }
  const key = url.split("#")[0];
  recentQueryByUrl.set(key, { query: clean, expiresAt: Date.now() + RECENT_QUERY_TTL_MS });
}

function recallUrlQuery(url: string): string | null {
  const key = url.split("#")[0];
  const hit = recentQueryByUrl.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    recentQueryByUrl.delete(key);
    return null;
  }
  return hit.query;
}

function llmEnabled(baseOpts?: FetchPageOptions): boolean {
  if (baseOpts?.allowLocalhostTest) return false;
  return Boolean(process.env.GEMINI_API_KEY?.trim()) && process.env.DISABLE_LLM !== "1";
}

function shouldRunFindRerank(
  results: ContractFindResult[],
  query: string,
  role: string | null,
  isTestSite: boolean,
): boolean {
  if (isTestSite || Boolean(role?.trim())) return true;
  if (
    /\b(namesake|named\s+for|architect|designer|laureate|back\s+the\s+claim|does\s+.+\s+back|previous\s+to|newest|latest|initial\s+release|born|birth\s+year|age\s+when|opening\s+year|launch\s+year|measured|instead\s+of)\b/i.test(
      query,
    )
  ) {
    return true;
  }
  const top = results[0];
  if (!top) return false;
  const topRel = lexicalScore(query, `${top.title} ${top.why}`);
  // Only skip fetched-page LLM rerank when #1 is BOTH high-trust AND strongly relevant to the query
  if (top.trust >= 0.85 && topRel >= 0.6 && !/\bvs\.?\b|\bv\.\s/i.test(query)) return false;
  return true;
}

const GENERIC_TABLE_STOPWORDS = new Set([
  "total", "table", "which", "about", "years", "year", "series", "across", "report", "annual",
  "latest", "newest", "first", "second", "initial", "release", "releases", "official", "values",
  "value", "number", "numbers", "overall", "medal", "medals", "gold", "silver", "bronze", "population",
  "census", "change", "absolute", "summer", "winter", "olympics", "world", "cup", "goals", "scored",
  "conceded", "balance", "sheet", "sheets", "consolidated", "corporation", "company", "millions",
  "thousands", "between", "current", "assets", "under", "before", "after", "since", "version",
  "versions", "their", "there", "where", "these", "those", "precision", "storage", "numeric", "types",
  "assignments", "characters", "character", "bytes", "byte", "order", "orders", "province", "territory",
  "state", "united", "states", "canada", "canadian", "three", "two", "one", "for", "and", "the", "with",
  "from", "that", "this", "into", "over", "each", "both", "much", "many", "what", "when", "who", "how",
  "list", "count", "rank", "name", "form", "fy2018", "fy2019", "fy2020", "fy2021", "fy2022", "fy2023",
  "fy2024", "fy2025", "10-k", "rfc", "iana", "http", "errors", "easily", "confused",
]);

/**
 * Deterministic 0ms table row trimmer for /open: on non-financial multi-row entity lookup tables
 * (e.g. census, medal tables, charset lists), keep header/unit rows + rows matching distinctive query entities
 * + footnotes, avoiding "too_much_text" failures with zero LLM calls.
 */
function trimTableSliceForQuery(slice: ParsedSlice, openedText: string, query: string): string | null {
  if (slice.kind !== "table") return null;
  // Never trim financial statement tables — preserve full balance-sheet context for 10-K queries
  if (/\b(balance\s+sheet|statements?\s+of\s+(?:operations|income|cash\s+flows|earnings)|in\s+millions|in\s+thousands)\b/i.test(`${slice.heading}\n${openedText.slice(0, 260)}`)) {
    return null;
  }
  const lines = openedText.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length < 9) return null;

  const qTokens = Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9-]+/)
        .filter((t) => (t.length >= 4 || /^utf-?\d+$/i.test(t)) && !GENERIC_TABLE_STOPWORDS.has(t) && !/^\d{4}$/.test(t)),
    ),
  );
  if (qTokens.length === 0) return null;

  const headerIndices: number[] = [];
  let dataStart = 0;
  for (let i = 0; i < Math.min(3, lines.length); i++) {
    const ln = lines[i];
    if (ln.startsWith("[") || (i === 0 && ln.includes("|"))) {
      headerIndices.push(i);
      dataStart = i + 1;
    } else if (i === 1 && headerIndices.length === 1 && lines[0].startsWith("[") && ln.includes("|")) {
      headerIndices.push(i);
      dataStart = i + 1;
    }
  }
  if (headerIndices.length === 0) {
    headerIndices.push(0);
    dataStart = 1;
  }

  const dataCount = lines.length - dataStart;
  if (dataCount < 6) return null;

  const matchedIndices: number[] = [];
  const footnoteIndices: number[] = [];
  for (let i = dataStart; i < lines.length; i++) {
    const ln = lines[i];
    const lower = ln.toLowerCase();
    if (/^(?:\*|†|‡|note\b|source\b|footnote\b|\[\d+\])/i.test(ln.trim())) {
      footnoteIndices.push(i);
      continue;
    }
    if (qTokens.some((tok) => lower.includes(tok))) {
      matchedIndices.push(i);
    }
  }

  if (matchedIndices.length === 0 || matchedIndices.length >= dataCount * 0.65) {
    return null;
  }

  const keep = new Set<number>([...headerIndices, ...matchedIndices, ...footnoteIndices.slice(0, 3)]);
  const trimmed = Array.from(keep)
    .sort((a, b) => a - b)
    .map((idx) => lines[idx])
    .join("\n");
  if (trimmed.length < 40 || trimmed.length >= openedText.length * 0.85) return null;
  return trimmed;
}

async function rerankFindWithFetchedContent(
  results: ContractFindResult[],
  query: string,
  role: string | null,
  account: ContractAccount | undefined,
  baseOpts: FetchPageOptions | undefined,
  trace: FlightTrace | undefined,
  deadlineMs: number,
  isTestSite = false,
): Promise<ContractFindResult[]> {
  if (results.length === 0 || Date.now() + 2800 > deadlineMs) {
    return results;
  }
  const wantLlmRerank =
    llmEnabled(baseOpts) &&
    Date.now() + 3800 <= deadlineMs &&
    shouldRunFindRerank(results, query, role, isTestSite);

  const topToFetch = results.slice(0, wantLlmRerank ? 5 : 3);
  const failedFetchUrls = new Set<string>();
  const fetchedCandidates: Array<FindContentCandidate | null> = await Promise.all(
    topToFetch.map(async (r) => {
      if (/\.(?:xlsx?|zip|docx?|pptx?|gz|tar)(?:$|\?)/i.test(r.url)) {
        failedFetchUrls.add(r.url);
        return null;
      }
      try {
        const fetchOpts = buildCookieOriginOpts(account, r.url, {
          ...baseOpts,
          timeoutMs: Math.min(wantLlmRerank ? 4500 : 2800, Math.max(1200, deadlineMs - Date.now() - 2500)),
          trace: undefined,
        });
        const page = await fetchAndParsePage(r.url, fetchOpts);
        if (page.slices.length === 0) {
          failedFetchUrls.add(r.url);
          return null;
        }
        if (!wantLlmRerank) {
          return null;
        }
        const insp = toInspectResponse(page, query, 0);
        const topSliceIds = insp.outline.slice(0, 3).map((s) => s.slice_id);
        const previewSlices = topSliceIds
          .map((id) => page.slices.find((s) => s.slice_id === id))
          .filter((s): s is ParsedSlice => Boolean(s));
        const pagePreview = previewSlices.map((s) => s.text.slice(0, 420)).join("\n");
        const fullText = page.slices
          .filter((s) => !s.untrusted)
          .map((s) => s.text)
          .join("\n")
          .slice(0, 12_000);
        if (!fullText.trim()) {
          failedFetchUrls.add(r.url);
          return null;
        }
        return {
          url: r.url,
          title: r.title,
          date: r.date,
          trust: r.trust,
          snippet: r.why,
          pagePreview: pagePreview || fullText.slice(0, 900),
          fullText,
        } satisfies FindContentCandidate;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/\bHTTP (?:401|403|404|410|429|5\d\d)\b|DNS lookup failed|fetch failed/i.test(msg)) {
          failedFetchUrls.add(r.url);
        }
        return null;
      }
    }),
  );

  if (!wantLlmRerank) {
    if (failedFetchUrls.size === 0) return results;
    return [
      ...results.filter((r) => !failedFetchUrls.has(r.url)),
      ...results.filter((r) => failedFetchUrls.has(r.url)),
    ];
  }

  const valid = fetchedCandidates.filter((c): c is FindContentCandidate => c !== null);
  const reranked =
    valid.length > 0 && Date.now() + 2500 <= deadlineMs
      ? await llmRerankFindPages(query, role, valid, trace)
      : null;

  const llmMap = new Map((reranked ?? []).map((item, idx) => [item.url, { item, pos: idx }]));
  const scored = results.map((r, origIdx) => {
    if (failedFetchUrls.has(r.url)) {
      return { r, score: -100 - origIdx };
    }
    const hit = llmMap.get(r.url);
    if (!hit) {
      return { r, score: r.trust * 40 - origIdx * 2 };
    }
    const blended = hit.item.llmScore * 0.68 + r.trust * 32;
    const whyWithQuote = hit.item.exactQuote
      ? trunc300(`"${hit.item.exactQuote.slice(0, 180)}" — ${hit.item.reason}`)
      : trunc300(`${hit.item.reason} (${r.why.slice(0, 120)})`);
    return {
      r: { ...r, why: whyWithQuote },
      score: blended,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.r);
}

export const AccountSchema = z
  .object({
    username: z.string(),
    password: z.string(),
    login_url: z.string(),
    cookie: z.string(),
  })
  .strict();
export type ContractAccount = z.infer<typeof AccountSchema>;

export const ContractFreshnessSchema = z
  .object({
    max_age_days: z.number().int().positive(),
  })
  .nullable();

export const ContractSourceSchema = z
  .object({
    search_url: z.string().min(1),
  })
  .optional();

export const ContractFindRequestSchema = z.object({
  contract: z.literal(CONTRACT_VERSION),
  query: z.string().min(1),
  role: z.string().nullable(),
  freshness: ContractFreshnessSchema,
  source: ContractSourceSchema,
  account: AccountSchema.optional(),
});

export const ContractInspectRequestSchema = z.object({
  contract: z.literal(CONTRACT_VERSION),
  url: z.string().min(1),
  query: z.string(),
  account: AccountSchema.optional(),
});

export const ContractOpenRequestSchema = z.object({
  contract: z.literal(CONTRACT_VERSION),
  url: z.string().min(1),
  slice_id: z.string().min(1).max(200),
  account: AccountSchema.optional(),
});

export type ContractWarningCode =
  | "login_required"
  | "not_found"
  | "outdated"
  | "injection"
  | "partial"
  | "other";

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

function trunc300(text: string): string {
  const clean = normalizeWhitespace(redactSecrets(text));
  if (clean.length <= 300) return clean;
  return `${clean.slice(0, 297)}...`;
}

function normalizeIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = raw.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (match) return match[1];
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() >= 1900 && parsed.getFullYear() <= 2100) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

function mapRole(role: string | null): Role {
  if (!role) return "general";
  const r = role.toLowerCase();
  if (/\b(sec|security|infosec|compliance|audit|appsec|ciso)\b/.test(r)) return "security";
  if (/\b(eng|engineer|engineering|dev|developer|backend|frontend|infra|sre|platform|devops|tech)\b/.test(r)) return "engineering";
  if (/\b(sale|sales|finance|fin|account|rev|revenue|pricing|procurement|buyer|gtm|commercial)\b/.test(r)) return "sales";
  if (/\b(prod|product|pm|planner|event|ops|operations|coord|coordinator|manager)\b/.test(r)) return "product";
  if (/\b(research|researcher|analyst|legal|law|scientist|academic|journalist|relief)\b/.test(r)) return "research";
  return "general";
}

function mapFreshness(freshness: { max_age_days: number } | null): Freshness {
  if (!freshness) return "any";
  const d = freshness.max_age_days;
  if (d <= 1) return "day";
  if (d <= 7) return "week";
  if (d <= 31) return "month";
  if (d <= 180) return "recent";
  if (d <= 366) return "year";
  return "any";
}

function mapWarnings(warnings: PageWarning[]): ContractWarning[] {
  const mapped: ContractWarning[] = [];
  const seen = new Set<string>();
  for (const w of warnings) {
    let code: ContractWarningCode = "other";
    switch (w.code) {
      case "LIKELY_LOCKED_OR_EMPTY":
        code = "login_required";
        break;
      case "PROMPT_INJECTION_DETECTED":
        code = "injection";
        break;
      case "STALE_CONTENT":
      case "STALE_VERSION":
      case "NEWER_VERSION_LINKED":
        code = "outdated";
        break;
      case "LOW_TEXT_RATIO":
      case "UNTRUSTED_INVISIBLE_DATA":
      case "HIDDEN_TEXT_STRIPPED":
        // Keep hidden DOM noise out unless high-signal; report partial/other cleanly
        if (w.code === "HIDDEN_TEXT_STRIPPED") continue;
        code = "partial";
        break;
      case "SECONDARY_CITATION":
        code = "other";
        break;
      case "NO_PUBLISH_DATE":
        continue;
      default:
        code = "other";
    }
    const detail = trunc300(w.detail ? `${w.message} (${w.detail})` : w.message);
    const key = `${code}:${detail}`;
    if (!seen.has(key)) {
      seen.add(key);
      mapped.push({ code, detail });
    }
  }
  return mapped;
}

function buildCookieOriginOpts(account: ContractAccount | undefined, targetUrl: string, baseOpts?: FetchPageOptions): FetchPageOptions {
  const opts: FetchPageOptions = {
    allowLocalhostTest: baseOpts?.allowLocalhostTest,
    allowedTestOrigin: baseOpts?.allowedTestOrigin,
    timeoutMs: baseOpts?.timeoutMs ?? 15_000,
    trace: baseOpts?.trace,
  };
  if (account?.cookie) {
    try {
      opts.cookie = account.cookie;
      opts.cookieOrigin = new URL(targetUrl).origin;
    } catch {
      // ignore invalid URL; SSRF check will throw cleanly
    }
  }
  return opts;
}

function clampFindReplyBytes(reply: ContractFindReply, maxBytes: number): ContractFindReply {
  let results = reply.results.slice(0, 10);
  while (results.length > 0 && Buffer.byteLength(JSON.stringify({ results }), "utf8") > maxBytes) {
    results = results.slice(0, -1);
  }
  return { results };
}

function clampInspectReplyBytes(reply: ContractInspectReply, maxBytes: number): ContractInspectReply {
  let outline = reply.outline.slice(0, 200);
  const warnings = [...reply.warnings];
  let payload: ContractInspectReply = { outline, warnings };
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > maxBytes) {
    warnings.push({ code: "partial", detail: "Outline truncated to fit 64 KiB response limit." });
    while (outline.length > 0 && Buffer.byteLength(JSON.stringify({ outline, warnings }), "utf8") > maxBytes) {
      outline = outline.slice(0, Math.max(0, outline.length - Math.max(1, Math.floor(outline.length / 8))));
    }
    payload = { outline, warnings };
  }
  return payload;
}

function clampOpenReplyBytes(reply: ContractOpenReply, maxBytes: number): ContractOpenReply {
  if (Buffer.byteLength(JSON.stringify(reply), "utf8") <= maxBytes) return reply;
  const warnings: ContractWarning[] = [
    ...reply.warnings,
    { code: "partial", detail: "Content truncated to fit 256 KiB response limit." },
  ];
  let content = reply.content;
  const overhead = Buffer.byteLength(JSON.stringify({ ...reply, content: "", warnings }), "utf8");
  const budget = Math.max(0, maxBytes - overhead - 32);
  if (Buffer.byteLength(content, "utf8") > budget) {
    // Trim conservatively by char length until UTF-8 byte length fits
    let lo = 0;
    let hi = content.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (Buffer.byteLength(content.slice(0, mid), "utf8") <= budget) lo = mid;
      else hi = mid - 1;
    }
    content = content.slice(0, lo);
  }
  return { ...reply, content, warnings };
}

function buildSearchUrl(template: string, query: string): string {
  if (template.includes("{query}")) {
    return template.replaceAll("{query}", encodeURIComponent(query));
  }
  if (template.includes("%s")) {
    return template.replaceAll("%s", encodeURIComponent(query));
  }
  const parsed = new URL(template);
  if (!parsed.searchParams.has("q") && !parsed.searchParams.has("query")) {
    parsed.searchParams.set("q", query);
  }
  return parsed.toString();
}

async function searchTestSite(
  searchUrlTemplate: string,
  query: string,
  role: string | null,
  freshness: { max_age_days: number } | null,
  account: ContractAccount | undefined,
  baseOpts?: FetchPageOptions,
): Promise<ContractFindReply> {
  const mappedRole = mapRole(role);
  const mappedFresh = mapFreshness(freshness);

  interface RawCandidate {
    url: string;
    title: string;
    snippet: string;
    date: string | null;
  }
  const candidates: RawCandidate[] = [];
  const seen = new Set<string>();

  const searchQueries = [query];
  if (role && role.trim().length > 0) {
    const roleClean = role.trim();
    const roleQ = `${query} ${roleClean}`;
    if (buildSearchUrl(searchUrlTemplate, roleQ) !== buildSearchUrl(searchUrlTemplate, query)) {
      searchQueries.push(roleQ);
    }
    // Also search concise core topic + top role keywords so long role phrases don't crowd out core-topic matches
    const coreWords = query
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !["what", "which", "where", "when", "who", "how", "the", "and", "for", "with", "from", "are", "was", "about"].includes(w));
    const roleWords = roleClean
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !["setting", "large", "local", "with", "from", "that", "this"].includes(w));
    if (coreWords.length > 0 && roleWords.length > 0) {
      const focusedQ = `${coreWords.slice(0, 4).join(" ")} ${roleWords.slice(0, 2).join(" ")}`;
      if (
        buildSearchUrl(searchUrlTemplate, focusedQ) !== buildSearchUrl(searchUrlTemplate, roleQ) &&
        buildSearchUrl(searchUrlTemplate, focusedQ) !== buildSearchUrl(searchUrlTemplate, query)
      ) {
        searchQueries.push(focusedQ);
      }
      // Also probe core topic + single strongest domain-specific role noun (e.g. "mobile kitchen disaster")
      const singleRoleQ = `${coreWords.slice(0, 3).join(" ")} ${roleWords[0]}`;
      if (searchQueries.length < 4 && !searchQueries.includes(singleRoleQ)) {
        searchQueries.push(singleRoleQ);
      }
    }
  }

  const fetchOneQuery = async (qStr: string): Promise<void> => {
    const url = buildSearchUrl(searchUrlTemplate, qStr);
    const opts = buildCookieOriginOpts(account, url, baseOpts);

    let currentUrl = url;
    let resp: Response | null = null;
    const maxRedirects = 5;
    const allowedCookieOrigin = opts.cookieOrigin;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      await assertSafePublicUrl(currentUrl, {
        allowLocalhostTest: opts.allowLocalhostTest,
        allowedTestOrigin: opts.allowedTestOrigin,
      });
      const headers: Record<string, string> = {
        "User-Agent": "EntangledEvidence/0.3 (research@entangled-evidence.org)",
        Accept: "application/json, text/html, text/plain;q=0.9, */*;q=0.1",
      };
      if (opts.cookie && allowedCookieOrigin && new URL(currentUrl).origin === allowedCookieOrigin) {
        headers.Cookie = opts.cookie;
      }
      resp = await fetch(currentUrl, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        if (!loc) throw new Error(`Redirect without Location at ${currentUrl}`);
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }

    if (!resp) throw new Error("Test site search failed with no response");
    if (baseOpts?.trace) {
      baseOpts.trace.provider = "source.search_url";
      baseOpts.trace.fetched_urls.push(currentUrl);
      baseOpts.trace.upstream_status = resp.status;
    }
    if (!resp.ok) {
      if (resp.status === 404) throw new ContractHttpError(404, "not_found", `Search URL returned HTTP 404.`);
      throw new Error(`Search URL returned HTTP ${resp.status} ${resp.statusText}`);
    }

    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
    const rawBody = await resp.text();
    const searchOrigin = new URL(currentUrl).origin;

    const pushCandidate = (rawUrl: string, title: string, snippet: string, date: string | null) => {
      try {
        const parsed = new URL(rawUrl, currentUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
        const resolved = parsed.toString();
        if (seen.has(resolved)) return;
        seen.add(resolved);
        candidates.push({
          url: resolved,
          title: normalizeWhitespace(title) || resolved,
          snippet: normalizeWhitespace(snippet),
          date: normalizeIsoDate(date),
        });
      } catch {
        // skip invalid URLs
      }
    };

    if (contentType.includes("json") || rawBody.trimStart().startsWith("{") || rawBody.trimStart().startsWith("[")) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        parsed = null;
      }
      const list: unknown[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object"
          ? ((parsed as Record<string, unknown>).results ??
              (parsed as Record<string, unknown>).items ??
              (parsed as Record<string, unknown>).hits ??
              (parsed as Record<string, unknown>).pages ??
              []) as unknown[]
          : [];
      if (Array.isArray(list)) {
        for (const entry of list) {
          if (!entry || typeof entry !== "object") continue;
          const obj = entry as Record<string, unknown>;
          const u = typeof obj.url === "string" ? obj.url : typeof obj.href === "string" ? obj.href : typeof obj.link === "string" ? obj.link : "";
          if (!u) continue;
          const t = typeof obj.title === "string" ? obj.title : typeof obj.name === "string" ? obj.name : u;
          const s = typeof obj.snippet === "string" ? obj.snippet : typeof obj.summary === "string" ? obj.summary : typeof obj.description === "string" ? obj.description : "";
          const d = typeof obj.date === "string" ? obj.date : typeof obj.published_date === "string" ? obj.published_date : typeof obj.updated_at === "string" ? obj.updated_at : null;
          pushCandidate(u, t, s, d);
        }
      }
    } else {
      const $ = cheerio.load(rawBody);
      $("script, style, noscript, nav, footer").remove();
      $("a[href]").each((_, el) => {
        const href = $(el).attr("href") ?? "";
        if (!href || href.startsWith("#") || href.startsWith("javascript:") || href.startsWith("mailto:")) return;
        const title = normalizeWhitespace($(el).text());
        if (!title) return;
        const container = $(el).closest("li, article, tr, .result, .search-result, div");
        const snippet = normalizeWhitespace(container.text()).replace(title, "").trim().slice(0, 320);
        const timeAttr = container.find("time[datetime]").first().attr("datetime") ?? null;
        const dateMatch = snippet.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] ?? timeAttr;
        try {
          const resolved = new URL(href, currentUrl);
          if (resolved.toString() === currentUrl) return;
          if (resolved.origin === searchOrigin && resolved.pathname === new URL(currentUrl).pathname && resolved.searchParams.has("q")) return;
          pushCandidate(resolved.toString(), title, snippet, dateMatch);
        } catch {
          // skip
        }
      });
    }
  };

  // Run base query first, then role-expanded query in parallel if present
  await Promise.all(searchQueries.map((qStr) => fetchOneQuery(qStr)));

  const roleStr = role?.trim() ?? "";
  const ranked = candidates
    .map((c) => {
      const targetText = `${c.title} ${c.snippet}`;
      const rel = lexicalScore(query, targetText);
      const roleRel = roleStr ? lexicalScore(roleStr, `${c.url.replace(/[-_/]/g, " ")} ${targetText}`) : 0;
      const trust = scoreTrust(c.url, c.title, c.snippet, mappedRole, query);
      const fresh = evaluateFreshness(c.date, mappedFresh);
      const superseded = looksSupersededHit(c.url, c.title, c.snippet, query);
      const verMatch = scoreVersionMatch(query, c.url, c.title, c.snippet);
      // Explicit updates/amendments/corrections should edge out earlier initial notices on the same topic
      const updateCue = /\b(update:|amendment|amended|correction|limited\s+to|effective\s+from|superseded)\b/i.test(targetText) ? 0.08 : 0;
      const normalizedTrust = Math.max(0.05, Math.min(0.99, (trust.score + fresh.adjustment) / 100));
      const rankScore =
        rel * 0.62 +
        roleRel * 0.24 +
        normalizedTrust * 0.22 +
        fresh.recency_bonus * 0.04 +
        updateCue +
        verMatch * 0.008 -
        (superseded ? 0.25 : 0);
      return {
        result: {
          url: c.url,
          title: c.title,
          date: c.date,
          trust: Number(normalizedTrust.toFixed(2)),
          why: trunc300(
            c.snippet
              ? `${c.snippet.slice(0, 180)} (rel ${Math.round(rel * 100)}%${roleStr ? `, role ${Math.round(roleRel * 100)}%` : ""})`
              : `Matches query (${Math.round(rel * 100)}%) on search source.`,
          ),
        } satisfies ContractFindResult,
        rankScore,
      };
    })
    .sort((a, b) => b.rankScore - a.rankScore)
    .slice(0, 10)
    .map((x) => x.result);

  const finalRanked = clampFindReplyBytes({ results: ranked }, BYTE_LIMITS["/find"]);
  const reranked = await rerankFindWithFetchedContent(
    finalRanked.results,
    query,
    role,
    account,
    baseOpts,
    baseOpts?.trace,
    Date.now() + 14_500,
    true,
  );
  const clamped = clampFindReplyBytes({ results: reranked }, BYTE_LIMITS["/find"]);
  for (const r of clamped.results.slice(0, 5)) rememberUrlQuery(r.url, query);
  if (baseOpts?.trace) {
    baseOpts.trace.slice_count = clamped.results.length;
  }
  return clamped;
}

export class ContractHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ContractErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ContractHttpError";
  }
}

export function toContractErrorBody(err: unknown): { status: number; body: ContractErrorBody } {
  if (err instanceof ContractHttpError) {
    return { status: err.status, body: { error: { code: err.code, message: trunc300(err.message) } } };
  }
  const msg = redactSecrets(err instanceof Error ? err.message : String(err));
  if (err && typeof err === "object" && "name" in err && err.name === "ZodError") {
    return { status: 400, body: { error: { code: "unsupported", message: trunc300(`Invalid request: ${msg}`) } } };
  }
  if (/SSRF blocked|Blocked URL protocol|Blocked empty hostname/i.test(msg)) {
    return { status: 403, body: { error: { code: "blocked", message: trunc300(msg) } } };
  }
  if (/HTTP 404|slice_id .* not found/i.test(msg)) {
    return { status: 404, body: { error: { code: "not_found", message: trunc300(msg) } } };
  }
  if (/HTTP 401|HTTP 403/i.test(msg)) {
    return { status: 403, body: { error: { code: "blocked", message: trunc300(msg) } } };
  }
  return { status: 500, body: { error: { code: "internal", message: trunc300(msg) } } };
}

export async function handleContractFind(
  rawBody: unknown,
  baseOpts?: FetchPageOptions,
  trace?: FlightTrace,
): Promise<ContractFindReply> {
  ensureEnvLoaded();
  const opts = trace ? { ...baseOpts, trace } : baseOpts;
  const input = ContractFindRequestSchema.parse(rawBody);

  // If the benchmark supplied a test-site search URL, search it directly (never fall back to fixtures!)
  if (input.source?.search_url) {
    return searchTestSite(
      input.source.search_url,
      input.query,
      input.role,
      input.freshness,
      input.account,
      opts,
    );
  }

  const started = Date.now();
  const deadlineMs = started + 17_000;
  const mappedRole = mapRole(input.role);
  const mappedFresh = mapFreshness(input.freshness);
  const found = await searchWebAndRank(input.query, mappedRole, mappedFresh, 10, "live", false, input.role, trace);

  if (trace) {
    trace.provider = found.provider;
    trace.slice_count = found.results.length;
    if (found.warnings && found.warnings.length > 0) {
      trace.warnings.push(...found.warnings);
      for (const w of found.warnings) trace.errors.push(w.message);
    }
  }

  const results: ContractFindResult[] = found.results
    .filter((r) => {
      try {
        const u = new URL(r.url);
        return u.protocol === "http:" || u.protocol === "https:";
      } catch {
        return false;
      }
    })
    .slice(0, 10)
    .map((r) => ({
      url: r.url,
      title: r.title,
      date: normalizeIsoDate(r.published_date),
      trust: Number(Math.max(0, Math.min(1, r.trust_score / 100)).toFixed(2)),
      why: trunc300(r.why_it_fits || r.snippet || "Matched query."),
    }));

  const reranked = await rerankFindWithFetchedContent(
    results,
    input.query,
    input.role,
    input.account,
    opts,
    trace,
    deadlineMs,
  );
  for (const r of reranked.slice(0, 5)) rememberUrlQuery(r.url, input.query);

  return clampFindReplyBytes({ results: reranked }, BYTE_LIMITS["/find"]);
}

export async function handleContractInspect(
  rawBody: unknown,
  baseOpts?: FetchPageOptions,
  trace?: FlightTrace,
): Promise<ContractInspectReply> {
  const deadlineMs = Date.now() + 15_500;
  const input = ContractInspectRequestSchema.parse(rawBody);
  rememberUrlQuery(input.url, input.query);
  const effectiveBase = trace ? { ...baseOpts, trace } : baseOpts;
  const opts = buildCookieOriginOpts(input.account, input.url, effectiveBase);
  let page = await fetchAndParsePage(input.url, opts);

  // Follow a superseded banner link (1 hop) when safe
  if (page.superseded_by_url && page.superseded_by_url !== page.url) {
    try {
      const replacement = await fetchAndParsePage(
        page.superseded_by_url,
        buildCookieOriginOpts(input.account, page.superseded_by_url, effectiveBase),
      );
      replacement.warnings = [
        {
          code: "STALE_VERSION",
          severity: "info",
          message: `Followed superseded banner from ${page.url} to ${replacement.url}.`,
        },
        ...replacement.warnings,
      ];
      page = replacement;
    } catch {
      // Keep original page with NEWER_VERSION_LINKED warning
    }
  }

  let urlFragment: string | null = null;
  try {
    const h = new URL(input.url).hash.replace(/^#/, "");
    // Only boost a URL #fragment when it actually relates to the query (prevents stale search anchors hijacking ranking)
    if (h && lexicalScore(input.query, h.replace(/[-_]+/g, " ")) > 0) {
      urlFragment = h;
    }
  } catch {
    // ignore
  }
  const insp = toInspectResponse(page, input.query, 0, null, urlFragment);
  let outline: ContractSliceOutline[] = insp.outline.slice(0, 200).map((s) => ({
    slice_id: s.slice_id.slice(0, 200),
    kind: s.kind === "table" ? "table" : "section",
    title: s.heading || s.slice_id,
    tokens: Math.max(0, Math.floor(s.token_estimate)),
  }));

  const shouldRunInspectLlm =
    llmEnabled(baseOpts) &&
    input.query.trim().length > 0 &&
    Date.now() + 3000 < deadlineMs &&
    outline.length >= 6 &&
    !(outline.length < 10 && outline[0].tokens <= 500);

  if (shouldRunInspectLlm) {
    const topParsed = outline
      .slice(0, 14)
      .map((o) => page.slices.find((s) => s.slice_id === o.slice_id))
      .filter((s): s is ParsedSlice => Boolean(s));
    const llmPicks = await llmSelectInspectSlices(page.url, input.query, topParsed, trace);
    if (llmPicks && llmPicks.length > 0) {
      const byId = new Map(outline.map((o) => [o.slice_id, o]));
      const reordered: ContractSliceOutline[] = [];
      const seen = new Set<string>();
      for (const pick of llmPicks) {
        const orig = byId.get(pick.slice_id);
        if (!orig || seen.has(pick.slice_id)) continue;
        seen.add(pick.slice_id);
        reordered.push({
          ...orig,
          title: pick.fact_title || orig.title,
        });
      }
      for (const orig of outline) {
        if (!seen.has(orig.slice_id)) reordered.push(orig);
      }
      outline = reordered;
    }
  }

  const reply = clampInspectReplyBytes(
    { outline, warnings: mapWarnings(insp.warnings) },
    BYTE_LIMITS["/inspect"],
  );
  if (trace) {
    trace.slice_count = reply.outline.length;
    trace.warnings = reply.warnings;
  }
  return reply;
}

export async function handleContractOpen(
  rawBody: unknown,
  baseOpts?: FetchPageOptions,
  trace?: FlightTrace,
): Promise<ContractOpenReply> {
  const deadlineMs = Date.now() + 15_500;
  const input = ContractOpenRequestSchema.parse(rawBody);
  const effectiveBase = trace ? { ...baseOpts, trace } : baseOpts;
  const opts = buildCookieOriginOpts(input.account, input.url, effectiveBase);
  let page = await fetchAndParsePage(input.url, opts);

  // Stay consistent with handleContractInspect's 1-hop superseded banner follow
  if (page.superseded_by_url && page.superseded_by_url !== page.url) {
    try {
      const replacement = await fetchAndParsePage(
        page.superseded_by_url,
        buildCookieOriginOpts(input.account, page.superseded_by_url, effectiveBase),
      );
      replacement.warnings = [
        {
          code: "STALE_VERSION",
          severity: "info",
          message: `Followed superseded banner from ${page.url} to ${replacement.url}.`,
        },
        ...replacement.warnings,
      ];
      page = replacement;
    } catch {
      // Keep original page
    }
  }

  const opened = toOpenResponse(page, input.slice_id, 0);
  if (!opened) {
    throw new ContractHttpError(404, "not_found", `No such slice: ${input.slice_id}`);
  }

  let content = opened.text;
  const recentQuery = recallUrlQuery(input.url);
  if (recentQuery) {
    const rawSlice = page.slices.find((s) => s.slice_id === opened.slice_id);
    if (rawSlice) {
      const detTrimmed = trimTableSliceForQuery(rawSlice, content, recentQuery);
      if (detTrimmed) {
        content = detTrimmed;
      } else if (
        llmEnabled(baseOpts) &&
        Date.now() + 3000 < deadlineMs &&
        (rawSlice.kind === "table" ? content.length >= 2800 : content.length >= 2400)
      ) {
        const exactSubset = await llmSelectOpenLines(recentQuery, rawSlice, trace);
        if (exactSubset) {
          content = exactSubset;
        }
      }
    }
  }

  const date = normalizeIsoDate(opened.updated_date ?? opened.published_date);
  const reply = clampOpenReplyBytes(
    {
      slice_id: opened.slice_id,
      kind: opened.kind === "table" ? "table" : "section",
      content,
      date,
      warnings: mapWarnings(opened.warnings),
    },
    BYTE_LIMITS["/open"],
  );
  if (trace) {
    trace.slice_count = page.slices.length;
    trace.warnings = reply.warnings;
  }
  return reply;
}
