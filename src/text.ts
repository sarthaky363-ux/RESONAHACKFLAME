const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "your", "are", "was", "were",
  "have", "has", "had", "not", "but", "what", "when", "where", "which", "who", "whom",
  "how", "why", "into", "about", "more", "than", "then", "them", "they", "their", "our",
  "its", "can", "will", "would", "could", "should", "may", "might", "also", "just",
  "does", "did", "doing", "been", "being", "over", "under", "between", "through", "such",
  "each", "very", "much", "many", "most", "some", "any", "all", "one", "two", "per",
  "is", "be", "am", "to", "of", "in", "on", "at", "by", "an", "as", "or", "it", "if",
  "no", "so", "up", "do", "vs",
]);

export function estimateTokens(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return Math.max(1, Math.ceil(cleaned.length / 4));
}

export function normalizeWhitespace(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(text: string): string[] {
  const base = normalizeWhitespace(text)
    .toLowerCase()
    .replace(/[^a-z0-9%.\-_: ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));

  const out: string[] = [];
  for (const tok of base) {
    out.push(tok);
    // Split technical identifiers (e.g. foo.bar, foo_bar, ns::fn) into parts so
    // both "foo.bar" and "bar" match, while keeping decimals like "16.2%" intact.
    if (!/^\d/.test(tok) && /[._:]/.test(tok)) {
      const parts = tok.split(/[._:]+/).filter((p) => p.length > 1 && !STOP_WORDS.has(p));
      for (const p of parts) {
        if (p !== tok) out.push(p);
      }
    }
  }
  return out;
}

export function extractSymbols(text: string): string[] {
  const cleaned = normalizeWhitespace(text);
  if (!cleaned) return [];
  const rawTokens = cleaned.match(/[A-Za-z_][A-Za-z0-9_]*(?:(?:\.|::|->)[A-Za-z_][A-Za-z0-9_]*)*(?:\(\))?/g) ?? [];
  const symbols = new Set<string>();
  for (const raw of rawTokens) {
    const stripped = raw.replace(/\(\)$/, "");
    const hasCall = raw.endsWith("()");
    const hasPunct = /[._:]|->/.test(stripped);
    const hasCamel = /[a-z][A-Z]/.test(stripped) || /^[A-Z][a-z]+[A-Z]/.test(stripped);
    if (hasCall || hasPunct || hasCamel) {
      const norm = stripped.toLowerCase();
      if (norm.length >= 2) symbols.add(norm);
    }
  }
  return Array.from(symbols);
}

export function containsExactSymbol(haystack: string, symbol: string): boolean {
  const h = normalizeWhitespace(haystack).toLowerCase();
  const escaped = symbol.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, "i");
  return regex.test(h);
}

export function lexicalScore(query: string, text: string): number {
  const qRawTokens = tokenize(query);
  const qTokens = Array.from(new Set(qRawTokens));
  if (qTokens.length === 0) return 0.5;
  const tLower = normalizeWhitespace(text).toLowerCase();
  const tTokens = new Set(tokenize(text));

  let hits = 0;
  for (const tok of qTokens) {
    if (tTokens.has(tok)) {
      hits += 1;
    } else if (tok.length >= 4 && tLower.includes(tok.slice(0, Math.max(4, tok.length - 1)))) {
      hits += 0.65;
    }
  }
  const coverage = hits / qTokens.length;

  // Bigram phrase bonus: rewards matching adjacent core query terms (e.g. "mobile kitchen", "current assets")
  let bigramBonus = 0;
  if (qRawTokens.length >= 2) {
    let bigramHits = 0;
    const totalBigrams = qRawTokens.length - 1;
    for (let i = 0; i < totalBigrams; i++) {
      const a = qRawTokens[i];
      const b = qRawTokens[i + 1];
      if (tLower.includes(`${a} ${b}`) || tLower.includes(`${a}-${b}`) || tLower.includes(`${a}s ${b}`)) {
        bigramHits += 1;
      }
    }
    bigramBonus = (bigramHits / totalBigrams) * 0.16;
  }

  const phraseBonus = tLower.includes(normalizeWhitespace(query).toLowerCase()) ? 0.12 : 0;
  return Math.min(1, Number((coverage * 0.76 + bigramBonus + phraseBonus).toFixed(3)));
}

export function splitSentences(text: string): string[] {
  const cleaned = normalizeWhitespace(text);
  if (!cleaned) return [];
  // Keep decimals (14.2%), abbreviations (e.g., i.e., vs., n=1,240), and pipe-separated table rows intact.
  const lines = text.split(/\n+/).map((l) => normalizeWhitespace(l)).filter(Boolean);
  const out: string[] = [];
  for (const line of lines) {
    if (line.includes(" | ")) {
      out.push(line);
      continue;
    }
    const protectedLine = line
      .replace(/\b(e\.g|i\.e|vs|Dr|Mr|Ms|Prof|Fig|No|Eq|St|Inc|Ltd|Co)\./gi, "$1\u0000")
      .replace(/(\d)\.(\d)/g, "$1\u0001$2");
    const parts = protectedLine.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/);
    for (const part of parts) {
      const restored = part.replace(/\u0000/g, ".").replace(/\u0001/g, ".").trim();
      if (restored.length >= 6) out.push(restored);
    }
  }
  return out;
}

export function extractNumbers(text: string): string[] {
  const normalized = normalizeWhitespace(text);
  const matches = normalized.match(/\$?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:\s*(?:%|x|X|ms|s|sec|min|hr|days?|weeks?|months?|years?|k|K|M|B|pp|bps))?/g);
  if (!matches) return [];
  const unique = new Set<string>();
  for (const raw of matches) {
    const clean = raw.replace(/\s+/g, "").toLowerCase();
    // Skip bare calendar years inside date-only tokens only if needed — keep them for date checks!
    if (clean.length > 0) unique.add(clean);
  }
  return Array.from(unique);
}

export function extractNumericCore(numToken: string): string {
  return numToken.replace(/[,$]/g, "").replace(/[a-z%]+$/i, "");
}

const QUALIFIER_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "up to", regex: /\bup\s+to\b/i },
  { label: "at most", regex: /\bat\s+most\b/i },
  { label: "as much as", regex: /\bas\s+much\s+as\b/i },
  { label: "at least", regex: /\bat\s+least\b/i },
  { label: "approximately", regex: /\b(?:approx\.?|approximately|about|around|roughly|nearly|almost)\b/i },
  { label: "estimated", regex: /\b(?:estimated?|est\.?|projected|forecast(?:ed)?)\b/i },
  { label: "may", regex: /\b(?:may|might|could|can potentially|potentially)\b/i },
  { label: "range", regex: /\b\d+(?:\.\d+)?%?\s*(?:to|-)\s*\d+(?:\.\d+)?%/i },
  { label: "reported", regex: /\b(?:reported(?:ly)?|claimed|according to|cited as)\b/i },
  { label: "average", regex: /\b(?:average|median|mean)\b/i },
  { label: "correlated", regex: /\b(?:correlat(?:ed|ion)|associated with)\b/i },
  { label: "self-reported", regex: /\b(?:self-reported|survey(?:ed)?|internal)\b/i },
  { label: "pilot/small sample", regex: /\b(?:pilot|beta|small sample|case study|single customer)\b/i },
];

export function extractQualifiers(text: string): string[] {
  const found: string[] = [];
  for (const { label, regex } of QUALIFIER_PATTERNS) {
    if (regex.test(text)) found.push(label);
  }
  return found;
}

export function isYearToken(tok: string): boolean {
  return /^(19|20)\d{2}$/.test(tok);
}
