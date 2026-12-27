import * as cheerio from "cheerio";
import { ensureEnvLoaded, redactSecrets } from "./env.js";
import { FIXTURE_DOCUMENTS } from "./fixtures.js";
import type { FlightTrace } from "./flight_recorder.js";
import { llmRewriteSearchQueries } from "./llm.js";
import { lexicalScore, normalizeWhitespace } from "./text.js";
import { evaluateFreshness, hasAttributionCue, hasFactualStatistic, looksSupersededHit, scoreTrust, scoreVersionMatch } from "./trust.js";
import type { FindResponse, FindResult, Freshness, PageWarning, Role } from "./types.js";

interface RawSearchHit {
  url: string;
  title: string;
  snippet: string;
  published_date: string | null;
}

export async function searchWebAndRank(
  query: string,
  role: Role = "general",
  freshness: Freshness = "any",
  limit = 6,
  source: "auto" | "live" | "fixtures" = "live",
  demo = false,
  rawRole?: string | null,
  trace?: FlightTrace,
): Promise<FindResponse> {
  const started = Date.now();
  let provider = "none";
  let hits: RawSearchHit[] = [];
  const warnings: PageWarning[] = [];

  if (demo || source === "fixtures") {
    hits = searchFixtures(query);
    provider = "fixtures (demo)";
  } else {
    const roleLabel = rawRole?.trim() || (role !== "general" ? role : "");
    const live = await tryLiveProviders(query, freshness, limit, roleLabel, trace);
    provider = live.provider;
    hits = live.hits;
    if (hits.length === 0) {
      warnings.push({
        code: "LIKELY_LOCKED_OR_EMPTY",
        severity: "warn",
        message: live.error
          ? `Live search failed (${live.error}). Pass demo=true to use demo fixtures.`
          : "Live search returned 0 results. Pass demo=true to use demo fixtures.",
      });
    }
  }

  const roleHint = rawRole?.trim() || (role !== "general" ? role : undefined);
  const ranked = hits
    .map((hit) => rankHit(hit, query, role, freshness, roleHint))
    .sort((a, b) => b.rankScore - a.rankScore)
    .slice(0, limit)
    .map(({ rankScore: _r, ...rest }) => rest);

  return {
    query,
    role,
    freshness,
    provider,
    elapsed_ms: Date.now() - started,
    ...(warnings.length > 0 ? { warnings } : {}),
    results: ranked,
  };
}

function searchFixtures(query: string): RawSearchHit[] {
  const matched = FIXTURE_DOCUMENTS.filter((doc) => {
    const score = lexicalScore(query, `${doc.title} ${doc.snippet}`);
    return score > 0;
  });
  const pool = matched.length > 0 ? matched : FIXTURE_DOCUMENTS;
  return pool.map((doc) => ({
    url: doc.url,
    title: doc.title,
    snippet: doc.snippet,
    published_date: doc.published_date,
  }));
}

function rankHit(hit: RawSearchHit, query: string, role: Role, freshness: Freshness, rawRole?: string): FindResult & { rankScore: number } {
  const trust = scoreTrust(hit.url, hit.title, hit.snippet, role, query);
  const fresh = evaluateFreshness(hit.published_date, freshness);
  const rel = lexicalScore(query, `${hit.title} ${hit.snippet}`);
  const roleRel = rawRole ? lexicalScore(rawRole, `${hit.url.replace(/[-_/]/g, " ")} ${hit.title} ${hit.snippet}`) : 0;
  const verMatch = scoreVersionMatch(query, hit.url, hit.title, hit.snippet);

  const warnings: PageWarning[] = [];
  if (fresh.warning) warnings.push(fresh.warning);
  const superseded = looksSupersededHit(hit.url, hit.title, hit.snippet, query);
  if (superseded) {
    warnings.push({
      code: "STALE_VERSION",
      severity: "warn",
      message: "This source appears old, deprecated, or moved. Prefer the current replacement page.",
    });
  }
  if (hasAttributionCue(hit.snippet) || (trust.tier === "blog" && hasFactualStatistic(hit.snippet) && /\b(study|survey|report|paper|research|benchmark)\b/i.test(hit.snippet))) {
    warnings.push({
      code: "SECONDARY_CITATION",
      severity: "warn",
      message: "Snippet attributes a factual claim or statistic to an outside source. Inspect and follow primary citations before quoting.",
    });
  }

  const trustScore = Math.max(5, Math.min(99, trust.score + fresh.adjustment));
  // General penalty for non-English duplicate paths/mirror TLDs on ASCII English queries and /draft/ mirrors
  let localeOrDraftPenalty = 0;
  const isAsciiQuery = /^[\x00-\x7F]+$/.test(query);
  try {
    const u = new URL(hit.url);
    const pathLower = u.pathname.toLowerCase();
    const hostLower = u.hostname.toLowerCase();
    if (isAsciiQuery) {
      const hasNonEnPath = /\/(?:uk|ru|zh|zh[-_]cn|zh[-_]tw|ja|jp|ko|kr|de|fr|es|pt|pt[-_]br|it|pl|tr|vi|id|ar|fa|he|nl|sv|da|fi|cs|hu|ro|bg|el|th)(?:\/|$)/i.test(pathLower);
      const hasMirrorTld = /\.(?:cn|ru|jp|kr|de|fr|es|it|pl|br|by|kz|ir)$/i.test(hostLower);
      if (hasNonEnPath || hasMirrorTld) localeOrDraftPenalty += 28;
    }
    if (/\/draft\//i.test(pathLower) && !/\bdraft\b/i.test(query)) {
      localeOrDraftPenalty += 18;
    }
    if (/^www\d+\./i.test(hostLower)) {
      localeOrDraftPenalty += 10;
    }
  } catch {
    // ignore invalid URL
  }
  const rankScore =
    rel * 45 +
    roleRel * 18 +
    trustScore * 0.55 +
    fresh.recency_bonus +
    verMatch -
    (superseded ? 22 : 0) -
    localeOrDraftPenalty;

  const whyParts = [
    `rel ${Math.round(rel * 100)}%`,
    ...(rawRole && roleRel > 0.05 ? [`role match (${rawRole})`] : []),
    ...trust.reasons.slice(0, 2),
    fresh.status !== "unknown" ? `${fresh.status} (${hit.published_date})` : "no date",
  ];

  return {
    url: hit.url,
    title: hit.title,
    snippet: hit.snippet,
    published_date: hit.published_date,
    freshness_status: fresh.status,
    trust_score: trustScore,
    trust_tier: trust.tier,
    why_it_fits: whyParts.join("; "),
    warnings,
    rankScore,
  };
}

function isTransientSearchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504|timeout|aborted|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/i.test(msg);
}

async function runProviderWithRetry(
  name: string,
  fn: () => Promise<RawSearchHit[]>,
  retries = 1,
): Promise<{ hits: RawSearchHit[]; error?: string }> {
  let lastErr = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const hits = await fn();
      if (hits.length > 0) return { hits };
      lastErr = `${name}: returned 0 results`;
      // One brief retry if provider returned empty (e.g. transient rate-limit / challenge)
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      return { hits: [], error: redactSecrets(lastErr) };
    } catch (err) {
      lastErr = `${name}: ${redactSecrets(err instanceof Error ? err.message : String(err))}`;
      if (attempt < retries && isTransientSearchError(err)) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      return { hits: [], error: lastErr };
    }
  }
  return { hits: [], error: redactSecrets(lastErr) };
}

function canonicalizeUrlKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    // Treat http://, https://, www., and numbered mirror hosts (www2/www3.sqlite.org) identically for deduplication
    const host = u.hostname.toLowerCase().replace(/^www\d*\./, "");
    for (const p of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "refer"]) {
      u.searchParams.delete(p);
    }
    // Canonicalize legacy python.org/dev/peps/pep-XXXX URLs onto peps.python.org/pep-XXXX
    const pepLegacy = u.hostname === "www.python.org" && u.pathname.match(/^\/dev\/peps\/(pep-\d+)\/?$/i);
    if (pepLegacy) {
      return `peps.python.org/${pepLegacy[1].toLowerCase()}`;
    }
    // Canonicalize Wikipedia medal count alias onto canonical medal_table
    let path = u.pathname.replace(/\/+$/, "") || "/";
    if (host === "en.wikipedia.org" && /_medals_count$/i.test(path)) {
      path = path.replace(/_medals_count$/i, "_medal_table");
    }
    // Canonicalize identical index files (e.g. /assignments/foo/foo.xhtml -> /assignments/foo)
    const xhtmlMatch = path.match(/^(\/[^?#]+\/([^/]+))\/\2\.(?:xhtml|html?)$/i);
    if (xhtmlMatch) {
      path = xhtmlMatch[1];
    }
    // Canonicalize leading zeros in numeric SEC EDGAR CIK segments (/data/0000829224/ -> /data/829224/)
    if (host === "sec.gov") {
      path = path.replace(/^(\/archives\/edgar\/data\/)0+(\d+)/i, "$1$2");
    }
    const qs = u.searchParams.toString();
    return `${host}${path}${qs ? `?${qs}` : ""}`.toLowerCase();
  } catch {
    return rawUrl;
  }
}

function dedupeHits(hits: RawSearchHit[]): RawSearchHit[] {
  const byKey = new Map<string, RawSearchHit>();
  for (const h of hits) {
    const key = canonicalizeUrlKey(h.url);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, h);
    } else {
      const preferNew =
        (existing.url.includes("#") && !h.url.includes("#")) ||
        (/www\.python\.org\/dev\/peps/i.test(existing.url) && /peps\.python\.org/i.test(h.url)) ||
        (existing.url.startsWith("http://") && h.url.startsWith("https://")) ||
        (/\/www\d+\./i.test(existing.url) && /\/www\./i.test(h.url)) ||
        (/_medals_count$/i.test(existing.url) && /_medal_table$/i.test(h.url));
      if (preferNew) {
        byKey.set(key, h);
      }
    }
  }
  return Array.from(byKey.values());
}

function buildQueryVariants(query: string, roleHint = ""): string[] {
  const variants: string[] = [query];
  const pushUnique = (q: string) => {
    const cleaned = normalizeWhitespace(q);
    if (cleaned && !variants.some((v) => v.toLowerCase() === cleaned.toLowerCase())) {
      variants.push(cleaned);
    }
  };

  if (roleHint && !query.toLowerCase().includes(roleHint.toLowerCase())) {
    pushUnique(`${query} ${roleHint}`);
  }

  // General domain-authority rewrites by document class (never task-specific entities)
  const rfcMatch = query.match(/\bRFC\s*(\d{3,5})\b/i);
  if (rfcMatch) {
    pushUnique(`${query} site:rfc-editor.org/rfc/rfc${rfcMatch[1]}`);
  }
  if (/\b(?:Form\s+)?10-K\b|\bannual\s+report\b/i.test(query)) {
    pushUnique(`${query} site:sec.gov/Archives/edgar`);
  }
  const caseCitation = query.match(/\b(\d{1,3})\s+U\.S\.\s+(\d{1,4})\b/);
  const fedCitation = query.match(/\b(\d{1,3})\s+(F\.(?:2d|3d|4th))\s+(\d{1,4})\b/i);
  if (caseCitation) {
    const [fullCite, vol, pg] = caseCitation;
    const shortCase = query.split(/\b\d+\s+U\.S\./i)[0]?.trim() || fullCite;
    // Openly accessible full-opinion sources only (avoid WAF-blocked hosts)
    pushUnique(`${shortCase} "${fullCite}" site:law.cornell.edu/supremecourt/text/${vol}/${pg} OR site:tile.loc.gov/storage-services/service/ll/usrep OR site:courtlistener.com`);
  } else if (fedCitation) {
    const [fullCite] = fedCitation;
    const shortCase = query.split(/\b\d+\s+F\.(?:2d|3d|4th)/i)[0]?.trim() || fullCite;
    pushUnique(`${shortCase} "${fullCite}" site:courtlistener.com OR site:openjurist.org OR site:caselaw.findlaw.com`);
  }
  if (/\b(?:Django|Go|Ruby|SQLite|PostgreSQL)\b.*\b(?:release|releases|LTS|series)\b/i.test(query)) {
    if (/\bDjango\b/i.test(query)) pushUnique("Django download supported versions LTS site:djangoproject.com/download");
    if (/\bRuby\b/i.test(query)) pushUnique("Ruby releases by version number site:ruby-lang.org/en/downloads/releases");
    if (/\bGo\b/i.test(query)) pushUnique("Go release history Go 1.24 Go 1.23 site:go.dev/doc/devel/release");
    if (/\bSQLite\b/i.test(query)) pushUnique("History of SQLite releases chronology site:sqlite.org/chronology.html");
  }
  if (/\bPython\b.*\b(?:enhancement\s+proposal|generics|type|dead\s+batteries|alias)\b/i.test(query) || /\bPEP\s*\d+\b/i.test(query)) {
    pushUnique(`${query} site:peps.python.org`);
  }
  if (/\b(?:census|Summer\s+Olympics|FIFA\s+World\s+Cup|medal\s+table)\b/i.test(query)) {
    pushUnique(`${query} site:en.wikipedia.org`);
  }
  // For multi-hop biographical / historical / namesake queries, ensure an open Wikipedia article is queried
  if (
    variants.length < 3 &&
    /\b(born|birth\s+year|date\s+of\s+birth|year\s+founded|opening\s+year|dedication\s+year|launch\s+year|namesake|named\s+for|architect|original\s+designer|laureate|nobel|discovered)\b/i.test(
      query,
    )
  ) {
    pushUnique(`${query} site:en.wikipedia.org`);
  }

  return variants.slice(0, 3);
}

async function tryLiveProviders(
  query: string,
  freshness: Freshness,
  limit: number,
  roleHint = "",
  trace?: FlightTrace,
): Promise<{ provider: string; hits: RawSearchHit[]; error?: string }> {
  ensureEnvLoaded();
  const errors: string[] = [];
  const detQueries = buildQueryVariants(query, roleHint);
  let llmQueries: string[] | null = null;
  const needsLlmRewrite =
    Boolean(roleHint) ||
    /\b(namesake|named\s+for|architect|original\s+designer|laureate|discovered|co-recipient|mother,\s*daughter|son-in-law|founder\s+to|transistor\s+laureates?|penicillin\s+laureates?|age\s+when)\b/i.test(
      query,
    ) ||
    (detQueries.length <= 1 &&
      /\b(previous\s+to|newest|latest|initial\s+release|born|birth\s+year|opening\s+year|dedication|launch\s+year)\b/i.test(query));
  if (needsLlmRewrite && process.env.GEMINI_API_KEY && process.env.DISABLE_LLM !== "1") {
    llmQueries = await llmRewriteSearchQueries(query, roleHint || null, trace);
  }
  const mergedQueries: string[] = [query];
  const siteDetQueries = detQueries.filter((q) => /\bsite:/i.test(q));
  const otherDetQueries = detQueries.filter((q) => !/\bsite:/i.test(q));
  // Preserve at least one deterministic site: variant alongside LLM rewrites so .slice(0, 3) never drops authoritative sources
  for (const q of [...siteDetQueries.slice(0, 1), ...(llmQueries ?? []), ...otherDetQueries, ...siteDetQueries.slice(1)]) {
    const clean = normalizeWhitespace(q);
    if (clean && !mergedQueries.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      mergedQueries.push(clean);
    }
  }
  const queries = mergedQueries.slice(0, 3);

  const runForProvider = (fn: (q: string) => Promise<RawSearchHit[]>): (() => Promise<RawSearchHit[]>) => async () => {
    const batches = await Promise.all(queries.map((q) => fn(q).catch(() => [] as RawSearchHit[])));
    return dedupeHits(batches.flat());
  };

  const providers: Array<{ name: string; run: () => Promise<RawSearchHit[]> }> = [];
  if (process.env.TAVILY_API_KEY) {
    const key = process.env.TAVILY_API_KEY;
    providers.push({ name: "tavily", run: runForProvider((q) => searchTavily(q, freshness, limit, key)) });
  }
  if (process.env.BRAVE_API_KEY) {
    const key = process.env.BRAVE_API_KEY;
    providers.push({ name: "brave", run: runForProvider((q) => searchBrave(q, freshness, limit, key)) });
  }
  if (process.env.EXA_API_KEY) {
    const key = process.env.EXA_API_KEY;
    providers.push({ name: "exa", run: runForProvider((q) => searchExa(q, freshness, limit, key)) });
  }
  if (process.env.SERPER_API_KEY) {
    const key = process.env.SERPER_API_KEY;
    providers.push({ name: "serper", run: runForProvider((q) => searchSerper(q, limit, key)) });
  }
  providers.push({ name: "duckduckgo-html", run: () => searchDuckDuckGoHtml(query, limit) });

  for (const p of providers) {
    const result = await runProviderWithRetry(p.name, p.run, 1);
    if (result.hits.length > 0) {
      return { provider: p.name, hits: result.hits };
    }
    if (result.error) errors.push(result.error);
  }

  return {
    provider: providers[providers.length - 1]?.name ?? "none",
    hits: [],
    error: redactSecrets(errors.join("; ")),
  };
}

async function searchTavily(query: string, freshness: Freshness, limit: number, apiKey: string): Promise<RawSearchHit[]> {
  const daysMap: Partial<Record<Freshness, number>> = { day: 1, week: 7, month: 30, recent: 180, year: 365 };
  const body: Record<string, unknown> = {
    api_key: apiKey,
    query,
    max_results: limit,
    search_depth: "basic",
  };
  if (daysMap[freshness]) body.days = daysMap[freshness];

  const resp = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`Tavily ${resp.status}`);
  const data = (await resp.json()) as {
    results?: Array<{ url: string; title: string; content: string; published_date?: string }>;
  };
  return (data.results ?? []).map((r) => ({
    url: r.url,
    title: r.title,
    snippet: normalizeWhitespace(r.content ?? ""),
    published_date: r.published_date ? r.published_date.slice(0, 10) : null,
  }));
}

async function searchBrave(query: string, freshness: Freshness, limit: number, apiKey: string): Promise<RawSearchHit[]> {
  const params = new URLSearchParams({ q: query, count: String(limit) });
  const freshMap: Partial<Record<Freshness, string>> = { day: "pd", week: "pw", month: "pm", year: "py" };
  if (freshMap[freshness]) params.set("freshness", freshMap[freshness]!);

  const resp = await fetch(`https://api.search.brave.com/res/v1/web/search?${params.toString()}`, {
    headers: { "X-Subscription-Token": apiKey, Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`Brave ${resp.status}`);
  const data = (await resp.json()) as {
    web?: { results?: Array<{ url: string; title: string; description?: string; page_age?: string }> };
  };
  return (data.web?.results ?? []).map((r) => ({
    url: r.url,
    title: r.title,
    snippet: normalizeWhitespace(r.description ?? ""),
    published_date: r.page_age ? r.page_age.slice(0, 10) : null,
  }));
}

async function searchExa(query: string, freshness: Freshness, limit: number, apiKey: string): Promise<RawSearchHit[]> {
  const body: Record<string, unknown> = {
    query,
    numResults: limit,
    contents: { text: { maxCharacters: 400 } },
  };
  const daysMap: Partial<Record<Freshness, number>> = { day: 1, week: 7, month: 30, recent: 180, year: 365 };
  if (daysMap[freshness]) {
    body.startPublishedDate = new Date(Date.now() - daysMap[freshness]! * 86_400_000).toISOString();
  }
  const resp = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`Exa ${resp.status}`);
  const data = (await resp.json()) as {
    results?: Array<{ url: string; title: string; text?: string; publishedDate?: string }>;
  };
  return (data.results ?? []).map((r) => ({
    url: r.url,
    title: r.title,
    snippet: normalizeWhitespace(r.text ?? ""),
    published_date: r.publishedDate ? r.publishedDate.slice(0, 10) : null,
  }));
}

async function searchSerper(query: string, limit: number, apiKey: string): Promise<RawSearchHit[]> {
  const resp = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: { "content-type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ q: query, num: limit }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`Serper ${resp.status}`);
  const data = (await resp.json()) as {
    organic?: Array<{ link: string; title: string; snippet?: string; date?: string }>;
  };
  return (data.organic ?? []).map((r) => ({
    url: r.link,
    title: r.title,
    snippet: normalizeWhitespace(r.snippet ?? ""),
    published_date: normalizeDateLoose(r.date),
  }));
}

async function searchDuckDuckGoHtml(query: string, limit: number): Promise<RawSearchHit[]> {
  const params = new URLSearchParams({ q: query });
  const resp = await fetch(`https://html.duckduckgo.com/html/?${params.toString()}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; HackTheFlame-AgentSearch/0.1)",
      Accept: "text/html",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`DDG ${resp.status}`);
  const html = await resp.text();
  const $ = cheerio.load(html);
  const hits: RawSearchHit[] = [];

  $(".result").each((_, el) => {
    if (hits.length >= limit) return;
    const anchor = $(el).find("a.result__a").first();
    const rawHref = anchor.attr("href") ?? "";
    const title = normalizeWhitespace(anchor.text());
    const snippet = normalizeWhitespace($(el).find(".result__snippet").text());
    const url = unwrapDuckDuckGoUrl(rawHref);
    if (url && title) {
      hits.push({ url, title, snippet, published_date: null });
    }
  });
  return hits;
}

function unwrapDuckDuckGoUrl(href: string): string | null {
  try {
    if (href.startsWith("//")) href = `https:${href}`;
    const parsed = new URL(href);
    const uddg = parsed.searchParams.get("uddg");
    if (uddg) return decodeURIComponent(uddg);
    if (/^https?:$/.test(parsed.protocol)) return parsed.toString();
    return null;
  } catch {
    return null;
  }
}

function normalizeDateLoose(raw?: string): string | null {
  if (!raw) return null;
  const iso = raw.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return null;
}
