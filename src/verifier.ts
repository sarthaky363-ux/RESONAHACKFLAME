import { ensureEnvLoaded, redactSecrets } from "./env.js";
import { fetchAndParsePage, type FetchPageOptions } from "./fetcher.js";
import type { ParsedPage, ParsedSlice } from "./slicer.js";
import {
  extractNumbers,
  extractNumericCore,
  extractQualifiers,
  isYearToken,
  lexicalScore,
  normalizeWhitespace,
} from "./text.js";
import type {
  SentenceRecord,
  VerifyBatchResponse,
  VerifyDistortion,
  VerifyResponse,
  VerifySourceRef,
} from "./types.js";

const STRICT_QUALIFIERS = new Set([
  "up to",
  "at most",
  "as much as",
  "at least",
  "approximately",
  "estimated",
  "may",
  "range",
  "reported",
  "correlated",
  "self-reported",
  "pilot/small sample",
]);

interface CandidateMatch {
  page: ParsedPage;
  slice: ParsedSlice;
  sentence: SentenceRecord;
  score: number;
  lexical: number;
  numberOverlap: number;
  missingNumbers: string[];
  distortions: VerifyDistortion[];
  primaryCandidateUrl: string | null;
}

export async function verifyClaim(
  claim: string,
  sources: VerifySourceRef[],
  allowLlm = true,
  fetchOpts: FetchPageOptions = {},
): Promise<VerifyResponse> {
  const cleanClaim = normalizeWhitespace(claim);
  if (!cleanClaim || sources.length === 0) {
    return {
      status: "dropped",
      keep_claim: false,
      claim: cleanClaim,
      quote: null,
      sentence_id: null,
      url: null,
      slice_id: null,
      published_date: null,
      primary_source_url: null,
      confidence: 0,
      verifier: "deterministic",
      distortions: [],
      missing_numbers: extractNumbers(cleanClaim),
      reason: "No opened source URL was provided to back this claim, so it was dropped.",
    };
  }

  const claimNumbers = extractNumbers(cleanClaim).filter((n) => !isYearToken(n));
  const claimQualifiers = new Set(extractQualifiers(cleanClaim));

  let best: CandidateMatch | null = null;
  const fetchErrors: string[] = [];

  for (const src of sources) {
    let page: ParsedPage;
    try {
      page = await fetchAndParsePage(src.url, fetchOpts);
    } catch (err) {
      fetchErrors.push(`${src.url}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const slices = (
      src.slice_id
        ? page.slices.filter((s) => s.slice_id === src.slice_id)
        : page.slices
    ).filter((s) => !s.untrusted);

    for (const slice of slices) {
      for (const sentence of slice.sentences) {
        const candidate = scoreSentence(cleanClaim, claimNumbers, claimQualifiers, page, slice, sentence);
        if (!best || candidate.score > best.score) {
          best = candidate;
        }
      }
    }
  }

  if (!best || best.lexical < 0.25) {
    const errSuffix = fetchErrors.length ? ` (fetch errors: ${fetchErrors.join("; ")})` : "";
    return {
      status: "dropped",
      keep_claim: false,
      claim: cleanClaim,
      quote: null,
      sentence_id: null,
      url: sources[0]?.url ?? null,
      slice_id: sources[0]?.slice_id ?? null,
      published_date: null,
      primary_source_url: null,
      confidence: best ? Number(best.score.toFixed(2)) : 0,
      verifier: "deterministic",
      distortions: [],
      missing_numbers: claimNumbers,
      reason: `No sentence in the opened source(s) backs this claim${errSuffix}. Claim dropped.`,
    };
  }

  // Build deterministic verdict
  let status: VerifyResponse["status"] = "supported";
  let keepClaim = true;
  let reason = `Verbatim sentence in ${best.page.url} (${best.slice.slice_id}, ${best.sentence.id}) directly supports the claim.`;

  const hasSecondaryDistortion = best.distortions.some((d) => d.kind === "secondary_source");
  const hasQualifierDrop = best.distortions.some((d) => d.kind === "dropped_qualifier" || d.kind === "range_collapsed");

  if (best.missingNumbers.length > 0) {
    status = "dropped";
    keepClaim = false;
    reason = `Claim cites number(s) [${best.missingNumbers.join(", ")}] not backed by the matched sentence. Claim dropped.`;
  } else if (hasSecondaryDistortion && best.primaryCandidateUrl) {
    status = "needs_primary_source";
    keepClaim = false;
    const extra = hasQualifierDrop ? " It also drops qualifier(s) from the source sentence." : "";
    reason = `This page is a secondary citation linking to an unopened primary source (${best.primaryCandidateUrl}).${extra} Open the primary source before citing it.`;
  } else if (hasQualifierDrop) {
    status = "qualified";
    keepClaim = true;
    const qMsgs = best.distortions
      .filter((d) => d.kind === "dropped_qualifier" || d.kind === "range_collapsed")
      .map((d) => d.message)
      .join(" ");
    reason = `The claim exaggerates or drops qualifier(s) present in the source sentence. ${qMsgs}`;
  }

  const baseResult: VerifyResponse = {
    status,
    keep_claim: keepClaim,
    claim: cleanClaim,
    quote: best.sentence.text,
    sentence_id: best.sentence.id,
    url: best.page.url,
    slice_id: best.slice.slice_id,
    published_date: best.page.published_date,
    primary_source_url: best.primaryCandidateUrl,
    confidence: Number(Math.min(0.99, Math.max(0.1, best.score)).toFixed(2)),
    verifier: "deterministic",
    distortions: best.distortions,
    missing_numbers: best.missingNumbers,
    reason,
  };

  // Optional LLM entailment upgrade for subtle paraphrase checks when API key is configured
  if (allowLlm && baseResult.status !== "dropped" && baseResult.status !== "needs_primary_source") {
    const llmCheck = await tryOptionalLlmJudge(baseResult);
    if (llmCheck) return llmCheck;
  }

  return baseResult;
}

export async function verifyClaimBatch(
  claims: string[],
  sources: VerifySourceRef[],
  allowLlm = true,
  fetchOpts: FetchPageOptions = {},
): Promise<VerifyBatchResponse> {
  const started = Date.now();
  const results = await Promise.all(claims.map((c) => verifyClaim(c, sources, allowLlm, fetchOpts)));
  const kept = results.filter((r) => r.keep_claim);
  const needsPrimary = results.filter((r) => r.status === "needs_primary_source");
  const dropped = results.filter((r) => r.status === "dropped");
  return {
    total: results.length,
    kept_count: kept.length,
    dropped_count: dropped.length,
    needs_primary_count: needsPrimary.length,
    elapsed_ms: Date.now() - started,
    kept,
    dropped,
    needs_primary: needsPrimary,
    results,
  };
}

function scoreSentence(
  claim: string,
  claimNumbers: string[],
  claimQualifiers: Set<string>,
  page: ParsedPage,
  slice: ParsedSlice,
  sentence: SentenceRecord,
): CandidateMatch {
  const lexical = lexicalScore(claim, sentence.text);
  const sentenceCores = sentence.numbers.map(extractNumericCore);

  const missingNumbers: string[] = [];
  let matchedCount = 0;
  for (const cNum of claimNumbers) {
    const cCore = extractNumericCore(cNum);
    const exactOrNear = sentenceCores.some((sCore) => {
      if (sCore === cCore) return true;
      const a = Number(sCore);
      const b = Number(cCore);
      if (Number.isFinite(a) && Number.isFinite(b) && b !== 0) {
        return Math.abs(a - b) / Math.abs(b) <= 0.02; // allow minor rounding like 39.6% vs 40% only when matched
      }
      return false;
    });
    if (exactOrNear) matchedCount += 1;
    else missingNumbers.push(cNum);
  }

  const numberOverlap = claimNumbers.length === 0 ? 1 : matchedCount / claimNumbers.length;
  const distortions: VerifyDistortion[] = [];

  for (const m of missingNumbers) {
    distortions.push({
      kind: "missing_number",
      message: `Number "${m}" does not appear in this source sentence.`,
      claim_phrase: m,
    });
  }

  // Detect dropped qualifiers (e.g. "up to 40%" -> "40%")
  for (const q of sentence.qualifiers) {
    if (STRICT_QUALIFIERS.has(q) && !claimQualifiers.has(q)) {
      if (q === "range") {
        distortions.push({
          kind: "range_collapsed",
          message: "Source gives a range or confidence interval, not a single exact figure.",
          source_phrase: q,
        });
      } else {
        distortions.push({
          kind: "dropped_qualifier",
          message: `Source qualifies the claim with "${q}", which the claim omits.`,
          source_phrase: q,
        });
      }
    }
  }

  // Detect secondary citation link right inside this sentence (e.g. blog citing a study)
  const primaryLinks = sentence.outbound_links.filter((l) => l.is_primary_candidate);
  let primaryCandidateUrl: string | null = null;
  if (primaryLinks.length > 0) {
    primaryCandidateUrl = primaryLinks[0].url;
    distortions.push({
      kind: "secondary_source",
      message: `Sentence cites external primary source "${primaryLinks[0].anchor_text}" (${primaryLinks[0].url}).`,
      source_phrase: primaryLinks[0].anchor_text,
    });
  } else if (slice.citations.some((c) => c.is_primary_candidate) && /\b(according to|reported in|study|roundup|citing|survey)\b/i.test(sentence.text)) {
    const firstPrimary = slice.citations.find((c) => c.is_primary_candidate)!;
    primaryCandidateUrl = firstPrimary.url;
    distortions.push({
      kind: "secondary_source",
      message: `Sentence summarizes an external source "${firstPrimary.anchor_text}" (${firstPrimary.url}).`,
      source_phrase: firstPrimary.anchor_text,
    });
  }

  // Weighted score favors high lexical overlap AND matching numbers
  const score = claimNumbers.length > 0
    ? lexical * 0.55 + numberOverlap * 0.45
    : lexical;

  return {
    page,
    slice,
    sentence,
    score,
    lexical,
    numberOverlap,
    missingNumbers,
    distortions,
    primaryCandidateUrl,
  };
}

async function tryOptionalLlmJudge(base: VerifyResponse): Promise<VerifyResponse | null> {
  if (!base.quote) return null;

  const prompt = [
    "You are a strict fact-checking verifier. Compare CLAIM against SOURCE_QUOTE.",
    "Respond ONLY with JSON: {\"verdict\":\"supported\"|\"qualified\"|\"dropped\",\"reason\":\"short explanation\"}.",
    "Rules:",
    "- Use 'supported' ONLY if the claim is strictly entailed with no stronger scope or missing qualifier.",
    "- Use 'qualified' if the core fact is present but the claim drops hedging (e.g. 'up to', 'top-decile', 'median', 'may').",
    "- Use 'dropped' if the quote does not actually support the claim.",
    `CLAIM: ${base.claim}`,
    `SOURCE_QUOTE: ${base.quote}`,
  ].join("\n");

  ensureEnvLoaded();
  if (process.env.GEMINI_API_KEY) {
    try {
      const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent";
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0 },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        const parsed = JSON.parse(text) as { verdict?: string; reason?: string };
        return applyLlmVerdict(base, parsed, "hybrid-gemini");
      }
    } catch {
      return null;
    }
  }

  if (process.env.OPENAI_API_KEY) {
    try {
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content ?? "";
        const parsed = JSON.parse(text) as { verdict?: string; reason?: string };
        return applyLlmVerdict(base, parsed, "hybrid-openai");
      }
    } catch {
      return null;
    }
  }

  return null;
}

function applyLlmVerdict(
  base: VerifyResponse,
  parsed: { verdict?: string; reason?: string },
  verifier: "hybrid-gemini" | "hybrid-openai",
): VerifyResponse {
  if (parsed.verdict === "dropped") {
    return {
      ...base,
      status: "dropped",
      keep_claim: false,
      verifier,
      reason: parsed.reason ? redactSecrets(`${parsed.reason} (LLM entailment check)`) : base.reason,
    };
  }
  if (parsed.verdict === "qualified" && base.status === "supported") {
    return {
      ...base,
      status: "qualified",
      keep_claim: true,
      verifier,
      reason: parsed.reason ? redactSecrets(`${parsed.reason} (LLM entailment check)`) : base.reason,
    };
  }
  return { ...base, verifier };
}
