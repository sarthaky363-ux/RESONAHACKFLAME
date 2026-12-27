import { find, inspect, open, verify } from "./engine.js";
export async function research(params) {
    const started = Date.now();
    const role = params.role ?? "general";
    const freshness = params.freshness ?? "any";
    const autoHop = params.auto_hop_primary ?? true;
    const allowLlm = params.allow_llm ?? true;
    const isDemo = Boolean(params.demo || params.source === "fixtures");
    const hops = [];
    const found = await find({
        query: params.query,
        role,
        freshness,
        limit: 5,
        source: isDemo ? "fixtures" : "live",
        demo: isDemo,
    });
    hops.push({
        step: "find",
        detail: `Ranked ${found.results.length} candidate(s) via ${found.provider}`,
    });
    const openedSources = [];
    const primarySourcesUsed = [];
    const skippedSources = [];
    const inspectedUrls = new Set();
    const autoExtractedClaims = [];
    let tokensOpened = 0;
    let tokensFullPages = 0;
    const inspectAndOpen = async (url, hopDepth) => {
        if (inspectedUrls.has(url))
            return;
        inspectedUrls.add(url);
        let insp;
        try {
            insp = await inspect({ url, query: params.query, demo: isDemo });
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            skippedSources.push({ url, reason: `Fetch failed: ${msg}` });
            hops.push({ step: "skip_warning", url, detail: `Skipped (${msg})` });
            return;
        }
        hops.push({
            step: "inspect",
            url,
            detail: `${insp.outline.length} slice(s), ~${insp.token_estimate_full} full tokens, warnings=[${insp.warnings.map((w) => w.code).join(", ") || "none"}]`,
        });
        const locked = insp.warnings.find((w) => w.code === "LIKELY_LOCKED_OR_EMPTY");
        if (locked) {
            skippedSources.push({ url, reason: locked.message });
            hops.push({ step: "skip_warning", url, detail: locked.message });
            return;
        }
        // If secondary citation detected and auto-hop is enabled, hop to primary candidate first!
        const secondary = insp.warnings.find((w) => w.code === "SECONDARY_CITATION");
        if (autoHop && secondary && hopDepth === 0 && insp.outbound_primary_links.length > 0) {
            const primaryUrl = insp.outbound_primary_links[0].url;
            hops.push({
                step: "hop_primary",
                url: primaryUrl,
                detail: `Followed primary citation from ${url} -> ${primaryUrl}`,
            });
            await inspectAndOpen(primaryUrl, 1);
        }
        // Open top 2 most relevant slices with numbers or high relevance
        const topSlices = insp.outline
            .filter((s) => s.relevance_score > 0.1 || s.has_numbers)
            .slice(0, 2);
        for (const sliceMeta of topSlices) {
            const opened = await open({ url, slice_id: sliceMeta.slice_id, demo: isDemo });
            tokensOpened += opened.token_estimate;
            tokensFullPages += opened.token_estimate_full;
            openedSources.push({ url, slice_id: opened.slice_id });
            hops.push({
                step: "open",
                url,
                slice_id: opened.slice_id,
                detail: `Opened "${opened.heading}" (~${opened.token_estimate}/${opened.token_estimate_full} tokens)`,
            });
            // Only collect auto-extracted claims from non-secondary or primary-hopped pages
            if (!secondary || hopDepth > 0) {
                primarySourcesUsed.push({
                    url,
                    title: opened.title,
                    published_date: opened.published_date,
                    slice_id: opened.slice_id,
                    heading: opened.heading,
                });
                for (const sent of opened.sentences) {
                    if (sent.numbers.length > 0 && autoExtractedClaims.length < 4) {
                        autoExtractedClaims.push(sent.text);
                    }
                }
            }
        }
    };
    for (const hit of found.results.slice(0, 3)) {
        // Skip clearly stale pages if freshness is strict and we already have a strong primary source
        if (hit.freshness_status === "stale" && primarySourcesUsed.length > 0) {
            skippedSources.push({ url: hit.url, reason: `Stale (${hit.published_date})` });
            hops.push({ step: "skip_warning", url: hit.url, detail: `Skipped stale source (${hit.published_date})` });
            continue;
        }
        await inspectAndOpen(hit.url, 0);
    }
    const candidateClaims = params.draft_claims && params.draft_claims.length > 0
        ? params.draft_claims
        : autoExtractedClaims.length > 0
            ? autoExtractedClaims
            : [params.query];
    const verifiedClaims = [];
    const droppedClaims = [];
    for (const c of candidateClaims) {
        const v = await verify({
            claim: c,
            sources: openedSources,
            allow_llm: allowLlm,
            demo: isDemo,
        });
        hops.push({
            step: "verify",
            url: v.url ?? undefined,
            slice_id: v.slice_id ?? undefined,
            detail: `${v.status.toUpperCase()} (${v.keep_claim ? "KEEP" : "DROP"}): "${c.slice(0, 60)}${c.length > 60 ? "..." : ""}"`,
        });
        if (v.keep_claim)
            verifiedClaims.push(v);
        else
            droppedClaims.push(v);
    }
    const tokensSaved = Math.max(0, tokensFullPages - tokensOpened);
    const savingsPct = tokensFullPages > 0 ? Math.round((tokensSaved / tokensFullPages) * 100) : 0;
    const slideSummary = verifiedClaims.length > 0
        ? verifiedClaims
            .map((v) => `• ${v.quote ?? v.claim} [${v.status}] — ${v.url} (${v.slice_id ?? "page"}${v.published_date ? `, ${v.published_date}` : ""})`)
            .join("\n")
        : "No claims survived evidence verification; all unverified claims were dropped.";
    return {
        query: params.query,
        role,
        freshness,
        provider: found.provider,
        elapsed_ms: Date.now() - started,
        token_budget: {
            tokens_opened: tokensOpened,
            tokens_full_pages: tokensFullPages,
            tokens_saved: tokensSaved,
            savings_pct: savingsPct,
        },
        hops,
        verified_claims: verifiedClaims,
        dropped_claims: droppedClaims,
        primary_sources_used: dedupePrimarySources(primarySourcesUsed),
        skipped_sources: skippedSources,
        slide_summary: slideSummary,
    };
}
function dedupePrimarySources(list) {
    const seen = new Set();
    return list.filter((item) => {
        const key = `${item.url}#${item.slice_id}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
}
//# sourceMappingURL=research.js.map