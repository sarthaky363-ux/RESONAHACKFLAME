import { fetchAndParsePage, type FetchPageOptions } from "./fetcher.js";
import { searchWebAndRank } from "./search.js";
import { toInspectResponse, toOpenResponse } from "./slicer.js";
import type {
  FindResponse,
  Freshness,
  InspectResponse,
  OpenResponse,
  Role,
  VerifyBatchResponse,
  VerifyResponse,
  VerifySourceRef,
} from "./types.js";
import { verifyClaim, verifyClaimBatch } from "./verifier.js";

export async function find(params: {
  query: string;
  role?: Role;
  freshness?: Freshness;
  limit?: number;
  source?: "auto" | "live" | "fixtures";
  demo?: boolean;
}): Promise<FindResponse> {
  return searchWebAndRank(
    params.query,
    params.role ?? "general",
    params.freshness ?? "any",
    params.limit ?? 6,
    params.source === "fixtures" ? "fixtures" : "live",
    Boolean(params.demo || params.source === "fixtures"),
  );
}

export async function inspect(
  params: {
    url: string;
    query?: string;
    demo?: boolean;
    allowLocalhostTest?: boolean;
    follow_superseded?: boolean;
  },
  fetchOpts?: FetchPageOptions,
): Promise<InspectResponse> {
  const started = Date.now();
  const opts: FetchPageOptions = {
    demo: params.demo ?? fetchOpts?.demo,
    allowLocalhostTest: params.allowLocalhostTest ?? fetchOpts?.allowLocalhostTest,
    allowedTestOrigin: fetchOpts?.allowedTestOrigin,
  };
  let page = await fetchAndParsePage(params.url, opts);
  let supersededFrom: string | null = null;

  // Automatically follow a superseded/moved banner link (1 hop) to the current page.
  const shouldFollow = params.follow_superseded !== false;
  if (shouldFollow && page.superseded_by_url && page.superseded_by_url !== page.url) {
    try {
      const replacement = await fetchAndParsePage(page.superseded_by_url, opts);
      supersededFrom = page.url;
      replacement.warnings = [
        {
          code: "STALE_VERSION",
          severity: "info",
          message: `Followed superseded banner from ${page.url} to current page ${replacement.url}.`,
          detail: replacement.url,
        },
        ...replacement.warnings,
      ];
      page = replacement;
    } catch (err) {
      page = {
        ...page,
        warnings: [
          ...page.warnings,
          {
            code: "NEWER_VERSION_LINKED",
            severity: "warn",
            message: `Could not follow newer version link (${page.superseded_by_url}): ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      };
    }
  }

  return toInspectResponse(page, params.query, Date.now() - started, supersededFrom);
}

export async function open(
  params: { url: string; slice_id: string; demo?: boolean; allowLocalhostTest?: boolean },
  fetchOpts?: FetchPageOptions,
): Promise<OpenResponse> {
  const started = Date.now();
  const page = await fetchAndParsePage(params.url, {
    demo: params.demo ?? fetchOpts?.demo,
    allowLocalhostTest: params.allowLocalhostTest ?? fetchOpts?.allowLocalhostTest,
    allowedTestOrigin: fetchOpts?.allowedTestOrigin,
  });
  const res = toOpenResponse(page, params.slice_id, Date.now() - started);
  if (!res) {
    const validIds = page.slices.map((s) => s.slice_id).join(", ");
    throw new Error(`slice_id "${params.slice_id}" not found for ${params.url}. Available: ${validIds}`);
  }
  return res;
}

export async function verify(params: {
  claim: string;
  url?: string;
  slice_id?: string;
  sources?: VerifySourceRef[];
  allow_llm?: boolean;
  demo?: boolean;
}): Promise<VerifyResponse> {
  const sources: VerifySourceRef[] = [];
  if (params.sources && params.sources.length > 0) {
    sources.push(...params.sources);
  } else if (params.url) {
    sources.push({ url: params.url, slice_id: params.slice_id });
  }
  return verifyClaim(params.claim, sources, params.allow_llm ?? true, { demo: params.demo });
}

export async function verifyBatch(params: {
  claims: string[];
  url?: string;
  slice_id?: string;
  sources?: VerifySourceRef[];
  allow_llm?: boolean;
  demo?: boolean;
}): Promise<VerifyBatchResponse> {
  const sources: VerifySourceRef[] = [];
  if (params.sources && params.sources.length > 0) {
    sources.push(...params.sources);
  } else if (params.url) {
    sources.push({ url: params.url, slice_id: params.slice_id });
  }
  return verifyClaimBatch(params.claims, sources, params.allow_llm ?? true, { demo: params.demo });
}
