import type { Freshness, OutboundCitation, PageWarning, Role, TrustTier } from "./types.js";

const PRIMARY_HOST_PATTERNS = [
  /\.gov$/i,
  /\.edu$/i,
  /\.ac\.[a-z]{2}$/i,
  /(^|\.)arxiv\.org$/i,
  /(^|\.)pubmed\.ncbi\.nlm\.nih\.gov$/i,
  /(^|\.)nature\.com$/i,
  /(^|\.)science\.org$/i,
  /(^|\.)acm\.org$/i,
  /(^|\.)ieee\.org$/i,
  /(^|\.)nist\.gov$/i,
  /(^|\.)rfc-editor\.org$/i,
  /(^|\.)w3\.org$/i,
  /(^|\.)nber\.org$/i,
  /(^|\.)scholar\.google\./i,
  /(^|\.)research\./i,
];

const OFFICIAL_HOST_PATTERNS = [
  /(^|\.)docs\./i,
  /(^|\.)developer\./i,
  /(^|\.)support\./i,
  /(^|\.)github\.com$/i,
  /(^|\.)mdn\.io$/i,
  /developer\.mozilla\.org$/i,
  /nodejs\.org$/i,
  /python\.org$/i,
  /owasp\.org$/i,
  /cve\.mitre\.org$/i,
  /nvd\.nist\.gov$/i,
  /cisa\.gov$/i,
  /stripe\.com$/i,
  /anthropic\.com$/i,
  /openai\.com$/i,
  /cloud\.google\.com$/i,
  /aws\.amazon\.com$/i,
];

const EDITORIAL_HOST_PATTERNS = [
  /reuters\.com$/i,
  /apnews\.com$/i,
  /ft\.com$/i,
  /bloomberg\.com$/i,
  /wsj\.com$/i,
  /hbr\.org$/i,
  /techcrunch\.com$/i,
  /arstechnica\.com$/i,
  /theverge\.com$/i,
  /stackoverflow\.com$/i,
  /wikipedia\.org$/i,
];

const BLOG_OR_UGC_PATTERNS = [
  /medium\.com$/i,
  /substack\.com$/i,
  /dev\.to$/i,
  /hashnode\.dev$/i,
  /blogspot\./i,
  /wordpress\./i,
  /ghost\.io$/i,
  /(^|\.)blog\./i,
  /reddit\.com$/i,
  /quora\.com$/i,
];

const SPAM_PATTERNS = [
  /best-[a-z-]+-20\d{2}/i,
  /top-\d+-[a-z-]+/i,
  /coupon|promo-code|affiliate/i,
  /\btop\s+\d+\s+[a-z]/i,
  /\bthe\s+\d+\s+best\b/i,
  /\b\d+\s+best\s+[a-z]/i,
  /\b(?:compared\s+by\s+experts|ranked\s+for\s+20\d{2}|best\s+[a-z\s]{2,25}\s+ranked|our\s+experts\s+compared)\b/i,
];

const EMPIRICAL_MEASUREMENT_PATTERN = /\b(i\s+ran|we\s+ran|we\s+tested|i\s+tested|replayed|benchmarked|for\s+a\s+month|for\s+\d+\s+days|per\s+day\s+on\s+one\s+server|controlled\s+trial|original\s+study|peer-reviewed|methodology|n\s*=\s*\d)\b/i;

const CLONE_OR_HW_AGGREGATOR_HOSTS = [
  /(^|\.)wikipedia-on-ipfs\./i,
  /(^|\.)grokipedia\.com$/i,
  /(^|\.)nina\.az$/i,
  /(^|\.)handwiki\.org$/i,
  /(^|\.)baike\.baidu\.com$/i,
  /(^|\.)brainly\.com$/i,
  /(^|\.)collegesidekick\.com$/i,
  /(^|\.)cliffsnotes\.com$/i,
  /(^|\.)numerade\.com$/i,
  /(^|\.)study\.com$/i,
  /(^|\.)prepp\.in$/i,
  /(^|\.)vedantu\.com$/i,
  /(^|\.)sporcle\.com$/i,
  /(^|\.)p2hp\.com$/i,
  /(^|\.)golangdev\.cn$/i,
  /(^|\.)before80\.github\.io$/i,
  // Hosts that consistently block non-browser HTTP clients with 403/WAF challenges
  /(^|\.)supreme\.justia\.com$/i,
  /(^|\.)britannica\.com$/i,
  /(^|\.)biography\.com$/i,
  /(^|\.)olympics\.fandom\.com$/i,
  /(^|\.)gcs-web\.com$/i,
];

const SUPERSEDED_HOST_PATTERN = /^(?:legacy|old|archive|archived|deprecated|outdated|v\d+-legacy)\./i;
const SUPERSEDED_PATH_PATTERN = /\/(?:legacy|deprecated|archive|archived|outdated)\b/i;
const SUPERSEDED_TEXT_PATTERN = /\b(these\s+docs\s+are\s+old|this\s+(?:page|doc|documentation|guide|version|api)\s+is\s+(?:old|outdated|deprecated|archived|legacy|no\s+longer\s+(?:maintained|updated|supported))|won['’]t\s+be\s+updated|will\s+not\s+be\s+updated|no\s+longer\s+(?:maintained|updated|supported)|has\s+been\s+deprecated|superseded\s+by|has\s+moved\s+to|moved\s+permanently\s+to|old\s+docs\b|deprecated\s+docs\b)\b/i;
const QUERY_WANTS_LEGACY = /\b(legacy|old|deprecated|archive|archived|historical|v\d+\.\d+)\b/i;

export function looksSupersededHit(url: string, title: string, snippet: string, query?: string): boolean {
  if (query && QUERY_WANTS_LEGACY.test(query)) return false;
  try {
    const parsed = new URL(url);
    if (SUPERSEDED_HOST_PATTERN.test(parsed.hostname) || SUPERSEDED_PATH_PATTERN.test(parsed.pathname)) {
      return true;
    }
  } catch {
    // ignore malformed URL
  }
  return SUPERSEDED_TEXT_PATTERN.test(`${title} ${snippet}`);
}

const NON_ENTITY_QUERY_WORDS = new Set([
  "the", "and", "for", "with", "from", "about", "what", "when", "where", "which", "who",
  "how", "why", "does", "did", "can", "will", "should", "latest", "stable", "release",
  "releases", "version", "versions", "pricing", "price", "prices", "plan", "plans", "cost",
  "costs", "monthly", "annual", "table", "fees", "free", "pro", "team", "enterprise", "tier",
  "tiers", "limits", "quotas", "docs", "doc", "documentation", "api", "reference", "guide",
  "tutorial", "blog", "post", "review", "reviews", "study", "report", "benchmark", "benchmarks",
  "statistic", "statistics", "stats", "rate", "lift", "activation", "onboarding", "email",
  "official", "compare", "comparison", "alternatives", "hidden", "server", "http", "https",
  "page", "rendered", "javascript", "real", "world", "summary", "overview",
]);

const PRODUCT_LOOKUP_HINT = /\b(pricing|price|plans?|cost|fees|docs?|documentation|api|reference|release|releases|version|changelog|security|advisory|limits?|quotas?)\b/i;

const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "com.au", "net.au", "org.au", "edu.au",
  "co.in", "org.in", "gov.in", "co.jp", "co.nz", "com.br",
]);

export function extractRegistrableLabel(hostname: string): string {
  const parts = hostname.toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? "";
  if (parts.length >= 3) {
    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (MULTI_PART_TLDS.has(lastTwo)) return parts[parts.length - 3];
  }
  return parts[parts.length - 2];
}

export function extractQueryEntities(query?: string): string[] {
  if (!query) return [];
  const raw = query.toLowerCase().match(/[a-z0-9][a-z0-9._-]*/g) ?? [];
  const entities = new Set<string>();
  for (const tok of raw) {
    const clean = tok.replace(/[.,;:!?()[\]]+$/g, "");
    if (clean.length < 3) continue;
    // Direct dotted domain token in query (e.g. "react.dev")
    if (clean.includes(".") && /^[a-z0-9-]+\.[a-z]{2,}$/.test(clean)) {
      entities.add(clean);
      const label = extractRegistrableLabel(clean);
      if (label.length >= 3 && !NON_ENTITY_QUERY_WORDS.has(label)) entities.add(label);
      continue;
    }
    const base = clean.split(".")[0];
    if (base.length >= 3 && !NON_ENTITY_QUERY_WORDS.has(base) && !/^\d+$/.test(base)) {
      entities.add(base);
    }
  }
  return Array.from(entities);
}

export function scoreTrust(
  url: string,
  title: string,
  snippet: string,
  role: Role,
  query?: string,
): { score: number; tier: TrustTier; reasons: string[] } {
  let host = "";
  let path = "";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    return { score: 35, tier: "unknown", reasons: ["unrecognized URL format"] };
  }

  let score = 52;
  let tier: TrustTier = "unknown";
  const reasons: string[] = [];

  const hostBare = host.replace(/^www\./, "");
  const regLabel = extractRegistrableLabel(hostBare);
  const queryEntities = extractQueryEntities(query);
  const isProductLookup = Boolean(query && PRODUCT_LOOKUP_HINT.test(query));
  const matchesQueriedEntity = queryEntities.some(
    (ent) => hostBare === ent || regLabel === ent || (ent.length >= 4 && hostBare.startsWith(`${ent}.`)),
  );
  const isGithubOrgMatch =
    hostBare === "github.com" &&
    queryEntities.some((ent) => path.toLowerCase().startsWith(`/${ent}/`) || path.toLowerCase().includes(`/${ent}/`));

  if (PRIMARY_HOST_PATTERNS.some((p) => p.test(host)) || /\/(study|paper|research|benchmark|whitepaper|report|pdf)\b/i.test(path)) {
    score = 86;
    tier = "primary";
    reasons.push("primary research or authoritative domain");
  } else if (OFFICIAL_HOST_PATTERNS.some((p) => p.test(host)) || /\/(docs|documentation|reference|spec|security|advisories)\b/i.test(path)) {
    score = 80;
    tier = "official";
    reasons.push("official documentation or vendor source");
  } else if (EDITORIAL_HOST_PATTERNS.some((p) => p.test(host))) {
    score = 68;
    tier = "editorial";
    reasons.push("established editorial or technical reference");
  } else if (BLOG_OR_UGC_PATTERNS.some((p) => p.test(host)) || /\/blog\b/i.test(path)) {
    score = 44;
    tier = "blog";
    reasons.push("blog or secondary commentary");
  } else {
    score = 54;
    tier = "unknown";
    reasons.push("general web source");
  }

  // General first-party source boost: when a query asks about a product's pricing, docs,
  // API, or releases, that product's own domain (or GitHub repo) outranks third-party summaries.
  if (matchesQueriedEntity && (isProductLookup || tier === "unknown" || tier === "official")) {
    const boost = isProductLookup ? 28 : 14;
    score += boost;
    if (tier === "unknown") tier = "official";
    reasons.push("first-party domain matches queried product");
  } else if (isGithubOrgMatch && isProductLookup) {
    score += 10;
    reasons.push("official repository matches queried product");
  }

  // Gentle demotion for third-party pricing/comparison aggregators on product lookups
  const looksAggregator =
    !matchesQueriedEntity &&
    isProductLookup &&
    (/\/tools\/[^/]+\/(pricing|reviews|alternatives)\b/i.test(path) ||
      /\b(hidden costs|alternatives|compiled by|vs\.?\s+[a-z0-9]+|guide to plans)\b/i.test(`${title} ${snippet}`));
  if (looksAggregator) {
    score -= 10;
    reasons.push("third-party summary/aggregator");
  }

  // Wikipedia/wiki Talk, User, Category, and non-article namespaces are low value for factual queries
  if (/wikipedia\.org$/i.test(hostBare) && /^\/wiki\/(?:talk|user|wikipedia|template|category|help|portal|draft):/i.test(path)) {
    score -= 38;
    reasons.push("wiki discussion/meta namespace");
  }

  // Known scraper mirrors, homework paywalls, and non-primary clone sites
  if (CLONE_OR_HW_AGGREGATOR_HOSTS.some((p) => p.test(hostBare))) {
    score -= 26;
    reasons.push("mirror, clone, or homework aggregator");
  }

  // Non-English localized mirrors when the query is English ASCII (handles both hyphen and underscore locales)
  const queryIsAscii = query ? /^[\x20-\x7e]+$/.test(query) : true;
  if (queryIsAscii && (/^\/(?:zh[-_]cn|zh[-_]tw|ja|ru|uk|de|fr|es|pt|ko|nl[-_]nl|vi|it|pl|tr|id|ar|fa|he)\//i.test(path) || /\.(?:de|ru|cn)$/i.test(hostBare))) {
    score -= 26;
    reasons.push("non-English localized mirror");
  }

  // Raw REST API / JSON summary endpoints rank below full readable articles
  if (/\/api\/rest_v1\//i.test(path)) {
    score -= 18;
    reasons.push("API summary endpoint; full article preferred");
  }

  // Penalize social/video/spam answer hosts for factual/biographical lookups
  if (/(^|\.)facebook\.com$|(^|\.)instagram\.com$|(^|\.)tiktok\.com$|(^|\.)youtube\.com$|(^|\.)pinterest\.com$/i.test(hostBare)) {
    score -= 24;
    reasons.push("social/video platform");
  }

  // Internal search-result pages are poor primary evidence
  if (/\/search(?:\?|$)/i.test(url) && !/search_url/i.test(url)) {
    score -= 30;
    reasons.push("internal search page");
  }

  // Old major-version documentation paths (e.g. /en/1.8/, /docs/8.2/) when query asks for latest/newest
  const asksLatestVersion = Boolean(query && /\b(latest|newest|current|recent)\b/i.test(query));
  const queryHasOldVer = Boolean(query && /\b(1\.[0-9]|2\.[0-9]|8\.[0-9])\b/.test(query));
  if (asksLatestVersion && !queryHasOldVer && /\/(?:en|docs?|releases?)\/(?:1\.\d|2\.\d|0\.\d)\b/i.test(path)) {
    score -= 48;
    reasons.push("old major-version documentation path");
  }

  // Signals in title/snippet
  if (EMPIRICAL_MEASUREMENT_PATTERN.test(`${title} ${snippet}`) || /\b(dataset|benchmark|rfc|advisory|cve-\d{4}-\d+)\b/i.test(`${title} ${snippet}`)) {
    score += 14;
    reasons.push("contains empirical or primary-evidence signals");
  }
  if (/\b(according to|a study found|blog post|roundup|ultimate guide|listicle|up to \d+%)\b/i.test(`${title} ${snippet}`) && tier !== "primary") {
    score -= 8;
    reasons.push("likely secondary summary");
  }
  if (SPAM_PATTERNS.some((p) => p.test(url) || p.test(`${title} ${snippet}`))) {
    score -= 26;
    reasons.push("possible listicle or affiliate page");
  }

  // Role-specific weighting
  if (role === "engineering" && /docs|github|stackoverflow|mozilla|nodejs|rfc|api/i.test(url)) {
    score += 8;
    reasons.push("fits engineering role");
  } else if (role === "security" && /nist|owasp|cisa|cve|nvd|advisories|security/i.test(url)) {
    score += 10;
    reasons.push("fits security role");
  } else if ((role === "sales" || role === "product") && /study|research|report|benchmark|hbr|case-study/i.test(`${url} ${title}`)) {
    score += 7;
    reasons.push(`fits ${role} role`);
  } else if (role === "research" && tier === "primary") {
    score += 8;
    reasons.push("fits research role");
  }

  // US Supreme Court & Federal appellate citation matching: reward exact reporter URLs, penalize wrong cases/dockets
  const usCite = query?.match(/\b(\d{1,3})\s+U\.S\.\s+(\d{1,4})\b/);
  const fedCite = query?.match(/\b(\d{1,3})\s+F\.(?:2d|3d|4th)\s+(\d{1,4})\b/i);
  if (usCite) {
    const [, vol, pg] = usCite;
    const urlPath = path.toLowerCase();
    const isExactReporter =
      urlPath.includes(`/usrep${vol}${pg}`) ||
      urlPath.includes(`/text/${vol}/${pg}`) ||
      urlPath.includes(`/us/${vol}/${pg}`) ||
      urlPath.includes(`${vol}-us-${pg}`);
    const otherUsRep = urlPath.match(/\/usrep\/usrep(\d{3})\/usrep\d{3}(\d+)/);
    const otherCornell = urlPath.match(/\/supremecourt\/text\/(\d{2,3})\/(\d+)/);
    const otherJustia = urlPath.match(/\/cases\/federal\/us\/(\d{2,3})\/(\d+)/);
    const foundOther = otherUsRep || otherCornell || otherJustia;
    if (isExactReporter) {
      score += 30;
      reasons.push(`exact ${vol} U.S. ${pg} reporter URL`);
    } else if (foundOther && (foundOther[1] !== vol || foundOther[2] !== pg)) {
      score -= 35;
      reasons.push(`different case (${foundOther[1]} U.S. ${foundOther[2]})`);
    }
    if (/\/metadata\/|mods\.xml$/i.test(urlPath)) {
      score -= 28;
      reasons.push("metadata record, not full opinion");
    }
    if (/\/docketpdf\/|amicus|cert(?:iorari)?[\s%_-]*petition|petition[\s%_-]*for[\s%_-]*writ/i.test(`${urlPath} ${title}`)) {
      score -= 32;
      reasons.push("party docket/amicus filing, not court opinion");
    }
  } else if (fedCite) {
    const [, vol, pg] = fedCite;
    const lowAll = `${url} ${title}`.toLowerCase();
    if (lowAll.includes(`${vol}`) && lowAll.includes(`${pg}`) && /courtlistener|casemine|openjurist|leagle|casetext|uscourts\.gov|govinfo\.gov/i.test(hostBare)) {
      score += 28;
      reasons.push("openly accessible federal opinion repository");
    }
    if (/lawreview\.|law\s+review/i.test(lowAll)) {
      score -= 32;
      reasons.push("secondary law review commentary, not full opinion");
    }
  }

  // Demote binary spreadsheets (.xlsx/.xls) and raw SEC R*.htm fragments unless specifically requested
  if (/\.(?:xlsx?|csv|zip)(?:$|\?)/i.test(path) && !/\b(excel|xlsx|spreadsheet|csv)\b/i.test(query ?? "")) {
    score -= 34;
    reasons.push("binary spreadsheet file");
  }

  // Prefer official chronology/releases tables over individual patch notes or news on version-series queries
  if (/\b(chronology|downloads\/releases|devel\/release)\b/i.test(path) && /\b(release|releases|series|initial|newest|latest|lts)\b/i.test(query ?? "")) {
    score += 18;
    reasons.push("official release chronology/table");
  }

  // When query asks for an overall multi-country Olympic medal table, demote single-country pages
  if (
    hostBare.endsWith("wikipedia.org") &&
    /^\/wiki\/[a-z_]+_at_the_\d{4}_summer_olympics/i.test(path) &&
    /\boverall\s+medal\s+table\b/i.test(query ?? "")
  ) {
    score -= 22;
    reasons.push("single-country page instead of overall medal table");
  }

  // Annual Form 10-K vs quarterly Form 10-Q & wrong-company SEC filing penalty
  if (query && /\b(?:form\s+)?10-k\b|\bannual\s+report\b/i.test(query)) {
    const lowAll = `${url} ${title} ${snippet}`.toLowerCase();
    const isExplicit10K = /\b10-?k\b|10k|annual\s+report/i.test(lowAll);
    const isExplicit10Q = /\b10-?q\b|quarterly\s+report|\bq[1-3]\s+fy|\bfy\d{2,4}\s+q[1-3]\b|three\s+months\s+ended|nine\s+months\s+ended/i.test(lowAll);
    const hasYearMismatchOnSec = (() => {
      const qYear = query.match(/\b(?:fy\s*)?(20\d{2})\b/i)?.[1];
      if (!qYear || hostBare !== "sec.gov") return false;
      const fnYear = path.match(/\/(?:[a-z]+-)?(20\d{2})(0[1-9]|1[0-2])\d{2}/i);
      if (!fnYear) return false;
      const [, y] = fnYear;
      return y !== qYear || (isExplicit10Q && !isExplicit10K);
    })();
    if (isExplicit10Q && !isExplicit10K) {
      score -= 28;
      reasons.push("quarterly filing instead of Form 10-K");
    } else if (hasYearMismatchOnSec) {
      score -= 24;
      reasons.push("SEC filing period differs from requested FY");
    } else if (isExplicit10K && hostBare === "sec.gov") {
      score += 12;
      reasons.push("SEC EDGAR annual filing");
    }
    // Check if an SEC hit belongs to a completely different company than the queried entity
    if (hostBare === "sec.gov" && queryEntities.length > 0) {
      const secEntityTokens = queryEntities.filter((e) => !/^(?:form|10-k|fy\d{4}|inc|corp|company|consolidated|balance)$/i.test(e));
      if (secEntityTokens.length > 0) {
        const anyMatch = secEntityTokens.some((ent) => lowAll.includes(ent));
        if (!anyMatch && /\b(?:xlsx|r\d+\.htm|10-?q|10-?k)\b/i.test(path)) {
          score -= 26;
          reasons.push("SEC filing does not mention queried company");
        }
      }
    }
  }

  // Prefer official HTML RFCs over PDF duplicates on rfc-editor.org
  if (hostBare === "rfc-editor.org" && /\/rfc\/rfc\d+/i.test(path)) {
    if (/\.pdf$/i.test(path)) {
      score -= 22;
      reasons.push("PDF RFC; HTML version preferred for section anchors");
    } else if (/\.html?$/i.test(path) || /\/rfc\/rfc\d+$/i.test(path)) {
      score += 8;
      reasons.push("official HTML RFC with section anchors");
    }
  }

  // Prefer official HTML registry tables over raw plain-text mirrors when both appear
  if (hostBare === "iana.org" && /\/assignments\//i.test(path)) {
    if (/\.(?:txt|xml)$/i.test(path)) {
      score -= 10;
      reasons.push("raw text/XML registry; HTML table preferred");
    } else {
      score += 14;
      reasons.push("official structured HTML registry");
    }
  }

  // Penalize low-signal translation-status, admin, social profile, and old EOL announcement pages on release/version queries
  if (/\/admin\/translation-status|\/@\w+|support-of-.*-has-ended/i.test(url)) {
    score -= 38;
    reasons.push("status/social/EOL page");
  }

  // Demote superseded/legacy/deprecated pages unless the query explicitly asks for them
  const isSuperseded = looksSupersededHit(url, title, snippet, query);
  if (isSuperseded) {
    score -= 32;
    reasons.push("marked as old/deprecated/moved");
  }

  // Slight HTTPS preference
  if (url.startsWith("https://")) score += 2;

  return {
    score: Math.max(5, Math.min(99, Math.round(score))),
    tier,
    reasons,
  };
}

export function evaluateFreshness(
  publishedDate: string | null,
  requested: Freshness,
  referenceNow: Date = new Date(),
): {
  status: "fresh" | "recent" | "aging" | "stale" | "unknown";
  adjustment: number;
  recency_bonus: number;
  warning?: PageWarning;
} {
  if (!publishedDate) {
    return {
      status: "unknown",
      adjustment: requested === "any" ? -3 : -14,
      recency_bonus: 0,
      warning: {
        code: "NO_PUBLISH_DATE",
        severity: requested === "any" ? "info" : "warn",
        message: "No publication or updated date found on this source.",
      },
    };
  }

  const parsed = new Date(publishedDate);
  if (Number.isNaN(parsed.getTime())) {
    return {
      status: "unknown",
      adjustment: requested === "any" ? -3 : -14,
      recency_bonus: 0,
      warning: {
        code: "NO_PUBLISH_DATE",
        severity: "info",
        message: `Unparseable date string: ${publishedDate}`,
      },
    };
  }

  const ageDays = Math.max(0, (referenceNow.getTime() - parsed.getTime()) / (1000 * 60 * 60 * 24));
  let status: "fresh" | "recent" | "aging" | "stale" = "fresh";
  if (ageDays <= 30) status = "fresh";
  else if (ageDays <= 180) status = "recent";
  else if (ageDays <= 450) status = "aging";
  else status = "stale";

  const maxDaysByFilter: Record<Freshness, number | null> = {
    any: null,
    day: 2,
    week: 10,
    month: 35,
    recent: 180,
    year: 370,
  };

  const limit = maxDaysByFilter[requested];
  let adjustment = 0;
  let warning: PageWarning | undefined;

  if (status === "fresh") adjustment += 8;
  else if (status === "recent") adjustment += 4;
  else if (status === "aging") adjustment -= 6;
  else adjustment -= 18;

  // Smooth continuous recency tie-breaker so newer dates within the same bucket still outrank older ones
  const recencyBonus = Number(Math.max(0, 6 - Math.log10(ageDays + 1) * 1.5).toFixed(3));

  if (limit !== null && ageDays > limit) {
    adjustment -= 16;
    warning = {
      code: "STALE_CONTENT",
      severity: "warn",
      message: `Published ${Math.round(ageDays)} days ago (${publishedDate}), older than requested freshness (${requested}).`,
    };
  } else if (status === "stale") {
    warning = {
      code: "STALE_CONTENT",
      severity: "warn",
      message: `Published ${publishedDate} (${Math.round(ageDays / 365 * 10) / 10} years ago); verify if newer data exists.`,
    };
  }

  return { status, adjustment, recency_bonus: recencyBonus, warning };
}

/**
 * General version-matching score for queries specifying a product/spec version
 * (e.g. "PostgreSQL 18", "Ruby 3.1 initial release", "Node 22") or asking for latest vs initial releases.
 */
export function scoreVersionMatch(query: string, url: string, title: string, snippet = ""): number {
  const qLower = query.toLowerCase();
  const targetText = `${url.replace(/[-_/]/g, " ")} ${title} ${snippet}`.toLowerCase();
  let score = 0;

  // Extract explicit version numbers from query (avoiding 4-digit years 1990..2099 and comma-grouped quantities like "10,000")
  const qVersions: Array<{ raw: string; major: string; minor?: string }> = [];
  const qRegex = /(?:^|[\sv/])v?(\d{1,2})(?:\.(\d{1,2}))?(?:\.(\d{1,2}))?(?=$|[\s/:.)])/g;
  let m: RegExpExecArray | null;
  while ((m = qRegex.exec(qLower)) !== null) {
    const num = Number(m[1]);
    if (Number.isNaN(num)) continue;
    // Skip comma-grouped numbers like "10,000" where ',' immediately follows the digits
    if (qLower[m.index + m[0].length] === ",") continue;
    // Skip tiny standalone integers when not preceded by a known word/v unless major >= 5 or has minor
    const hasMinor = m[2] !== undefined;
    if (!hasMinor && num < 5 && !/\b(?:v|version|http|rfc|tlsv?|pg|iso|es|ecma)\s*$/i.test(qLower.slice(Math.max(0, m.index - 12), m.index + 1))) {
      continue;
    }
    if (!hasMinor && !/\b(?:postgresql|postgres|node|python|ruby|django|sqlite|go|rfc|http|tlsv?|version|v)\b/i.test(qLower)) {
      continue;
    }
    qVersions.push({
      raw: hasMinor ? `${m[1]}.${m[2]}` : m[1],
      major: m[1],
      minor: m[2],
    });
  }

  if (qVersions.length > 0) {
    // Look for explicit version markers in URL path or title (e.g. /docs/18/, /docs/8.2/, "Ruby 3.1.7", "Ruby 3-1-0")
    const docVersionTokens = new Set<string>();
    const pathMatches = url.match(/\/(?:docs?|v|releases?|manual|en|api)\/v?(\d{1,2}(?:\.\d{1,2})?)\b/gi) ?? [];
    for (const pm of pathMatches) {
      const vm = pm.match(/v?(\d{1,2}(?:\.\d{1,2})?)/i);
      if (vm) docVersionTokens.add(vm[1]);
    }
    const titleVerRegex = /\bv?(\d{1,2})(?:[.-](\d{1,2}))(?:[.-](\d{1,2}))?\b|\b(?:v|version|docs?:?|documentation:?|postgresql|postgres|python|node\.?js|ruby|go|rust|php|java|typescript)\s*:?\s*v?(\d{1,2})(?:\.(\d{1,2}))?\b/gi;
    const titleStr = `${title} ${url}`;
    let tv: RegExpExecArray | null;
    while ((tv = titleVerRegex.exec(titleStr)) !== null) {
      if (tv[1] && tv[2]) {
        docVersionTokens.add(`${tv[1]}.${tv[2]}`);
        if (tv[3]) docVersionTokens.add(`${tv[1]}.${tv[2]}.${tv[3]}`);
      } else if (tv[4]) {
        docVersionTokens.add(tv[5] ? `${tv[4]}.${tv[5]}` : tv[4]);
      }
    }

    for (const qv of qVersions) {
      const matchedExact =
        docVersionTokens.has(qv.raw) ||
        new RegExp(`(?:/|\\b)v?${qv.raw.replace(".", "[.-]")}(?:[.-]0)?(?:/|\\b|:)`, "i").test(`${url} ${title}`);
      if (matchedExact) {
        score += 18;
      } else if (docVersionTokens.size > 0) {
        // URL/title explicitly names a DIFFERENT version of the same series/docs
        const hasDifferentVersion = Array.from(docVersionTokens).some(
          (dv) => !dv.startsWith(`${qv.raw}.`) && dv !== qv.raw && dv !== qv.major,
        );
        if (hasDifferentVersion) score -= 24;
      }
    }

    // Initial vs patch release distinction (e.g. "Ruby 3.1 initial release" -> prefer 3.1.0 over 3.1.7)
    const asksInitial = /\b(initial|first|original|series\s+launch|announced|released\s+first|0\s+release)\b/i.test(qLower);
    const asksPatch = /\b(latest|newest|current|security|patch|update)\b/i.test(qLower);
    for (const qv of qVersions) {
      if (qv.minor === undefined) continue;
      const patchRegex = new RegExp(`\\b${qv.major}[.-]${qv.minor}[.-](\\d+)\\b`, "i");
      const pm = targetText.match(patchRegex);
      if (pm) {
        const patchNum = Number(pm[1]);
        if (asksInitial && !asksPatch) {
          score += patchNum === 0 ? 16 : -14 - Math.min(8, patchNum);
        } else if (asksPatch) {
          score += Math.min(10, patchNum);
        }
      }
    }
  }

  return score;
}

export function isPrimaryLinkCandidate(href: string, anchorText: string, sourceHost: string): { isPrimary: boolean; reason?: string } {
  let targetHost = "";
  let targetPath = "";
  try {
    const parsed = new URL(href);
    if (!/^https?:$/i.test(parsed.protocol)) return { isPrimary: false };
    targetHost = parsed.hostname.toLowerCase();
    targetPath = parsed.pathname.toLowerCase();
  } catch {
    return { isPrimary: false };
  }

  if (targetHost === sourceHost) return { isPrimary: false };

  // Evidence / primary-research links only — NOT ordinary docs/API/reference links
  const anchorSignals = /\b(study|paper|research|report|survey|dataset|benchmark|whitepaper|pdf|original\s+(?:study|data|paper|report)|cohort|findings|trial|meta-analysis|poll|census)\b/i;
  const pathSignals = /\.pdf(?:$|\?)|\/(?:study|studies|paper|papers|research|report|reports|benchmark|benchmarks|whitepaper|dataset|datasets|abs|pubs)\b/i;

  if (PRIMARY_HOST_PATTERNS.some((p) => p.test(targetHost))) {
    return { isPrimary: true, reason: `links to authoritative host ${targetHost}` };
  }
  if (pathSignals.test(targetPath) && anchorSignals.test(anchorText)) {
    return { isPrimary: true, reason: "anchor and path indicate a primary study/report" };
  }
  if (anchorSignals.test(anchorText)) {
    return { isPrimary: true, reason: `citation anchor text: "${anchorText.slice(0, 60)}"` };
  }
  if (pathSignals.test(targetPath)) {
    return { isPrimary: true, reason: "URL path indicates a report, paper, or PDF" };
  }
  return { isPrimary: false };
}

const CLAIM_ATTRIBUTION_PATTERNS: RegExp[] = [
  /\baccording\s+to\b/i,
  /\bas\s+(?:reported|cited|found|shown|measured|noted|documented)\s+(?:by|in)\b/i,
  /\breported\s+(?:by|in)\b/i,
  /\bcited\s+(?:by|in)\b/i,
  /\bciting\b/i,
  /\b(?:found|showed|shows|revealed|concluded|estimated|projected|indicated)\s+that\b/i,
  /\b(?:study|survey|report|paper|analysis|benchmark|trial|poll|roundup|meta-analysis)\s+(?:by|from|found|shows?|showed|suggests?|estimates?|indicates?|revealed|reported|published)\b/i,
  /\b(?:research|findings|figures|numbers|statistics|stats|evidence)\s+from\b/i,
  /\bbased\s+on\s+(?:a|an|the|recent|new|\d{4}\s+)?(?:study|survey|report|paper|analysis|benchmark|trial|data|dataset|findings|research)\b/i,
  /\b(?:source|via)\s*:/i,
  /\bpublished\s+in\b/i,
  /\b(?:compiled|conducted|measured)\s+by\b/i,
];

// Matches quantitative factual statistics/claims (percentages, currency, multipliers, sample sizes, units),
// deliberately ignoring bare version strings (v19.5.0) or protocol/RFC numbers.
const FACTUAL_STAT_PATTERNS: RegExp[] = [
  /(?:^|[^\w.])\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*%/,
  /[$€£¥]\s*\d{1,3}(?:,\d{3})*(?:\.\d+)?/,
  /\b\d+(?:\.\d+)?\s*[xX]\s+(?:more|less|faster|slower|higher|lower|lift|increase|decrease|growth|likely|return|roi)\b/i,
  /\bn\s*=\s*\d{1,3}(?:,\d{3})*\b/i,
  /\b\d+(?:\.\d+)?\s*(?:percentage\s+points?|pp|bps)\b/i,
  /\b\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*(?:users?|customers?|companies|teams?|respondents?|developers?|signups?|ms|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b/i,
  /\b(?:lift(?:s|ed)?|increase(?:s|d)?|decrease(?:s|d)?|drop(?:s|ped)?|grew|grow(?:s|th)?|reduce(?:s|d)?|boost(?:s|ed)?|average(?:s|d)?|median|mean|up\s+to|at\s+least|nearly|almost|roughly|approximately)\b.{0,30}\b\d+(?:\.\d+)?\b/i,
];

export function hasAttributionCue(text: string): boolean {
  return CLAIM_ATTRIBUTION_PATTERNS.some((p) => p.test(text));
}

export function hasFactualStatistic(text: string): boolean {
  return FACTUAL_STAT_PATTERNS.some((p) => p.test(text));
}

/**
 * Returns only those external citations in a sentence that are primary-source candidates
 * AND back an attributed factual claim or quantitative statistic.
 * Never falls back to ordinary docs/API/reference links.
 */
export function getAttributedSecondaryCitations(
  sentenceText: string,
  citations: OutboundCitation[],
  sourceHost: string,
): OutboundCitation[] {
  if (citations.length === 0) return [];
  const primaryExternal = citations.filter((c) => {
    if (!c.is_primary_candidate) return false;
    const h = safeHostname(c.url);
    return Boolean(h) && h !== sourceHost;
  });
  if (primaryExternal.length === 0) return [];

  if (!hasAttributionCue(sentenceText) && !hasFactualStatistic(sentenceText)) {
    return [];
  }
  return primaryExternal;
}

export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
