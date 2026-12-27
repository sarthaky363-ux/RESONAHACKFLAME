import { find, inspect, open, verify } from "./engine.js";
import { research } from "./research.js";
const BLOG_URL = "https://growthloop-blog.example.com/blog/onboarding-email-lifts-activation";
const STUDY_URL = "https://research.saasmetrics.edu/studies/2025-onboarding-activation-benchmark";
const STALE_URL = "https://old-marketing.example.com/2021/email-onboarding-stats";
const INJECT_URL = "https://shady-listicle.example.com/best-onboarding-email-tools-2026";
const LOCKED_URL = "https://members.saasvault.example.com/reports/onboarding-2026";
export async function runBenchmarkSuite() {
    const totalStart = Date.now();
    const cases = [];
    const runCase = async (id, name, fn) => {
        const t0 = Date.now();
        try {
            const { ok, detail } = await fn();
            cases.push({ id, name, passed: ok, detail, elapsed_ms: Date.now() - t0 });
        }
        catch (err) {
            cases.push({
                id,
                name,
                passed: false,
                detail: err instanceof Error ? err.message : String(err),
                elapsed_ms: Date.now() - t0,
            });
        }
    };
    await runCase("case-0", "find() ranks primary study #1 above blog/stale/spam", async () => {
        const found = await find({
            query: "How much does onboarding email lift activation?",
            role: "sales",
            freshness: "recent",
            demo: true,
        });
        const ok = found.results[0]?.url === STUDY_URL;
        return {
            ok,
            detail: `top=${found.results[0]?.url} (trust=${found.results[0]?.trust_score}, tier=${found.results[0]?.trust_tier})`,
        };
    });
    await runCase("case-1", "Secondary blog trap flagged (needs_primary_source + dropped qualifier)", async () => {
        const blogInspect = await inspect({ url: BLOG_URL, query: "onboarding email lift activation", demo: true });
        const blogVerify = await verify({
            claim: "Onboarding email lifts activation by 40%",
            url: BLOG_URL,
            slice_id: "s2",
            allow_llm: false,
            demo: true,
        });
        const ok = blogVerify.status === "needs_primary_source" &&
            blogVerify.primary_source_url === STUDY_URL &&
            blogInspect.warnings.some((w) => w.code === "SECONDARY_CITATION");
        return {
            ok,
            detail: `status=${blogVerify.status}, primary=${blogVerify.primary_source_url}, distortions=${blogVerify.distortions.map((d) => d.kind).join(",")}`,
        };
    });
    await runCase("case-2", "Primary study median claim supported with exact quote & token savings", async () => {
        const studyInspect = await inspect({ url: STUDY_URL, query: "activation lift median", demo: true });
        const keySlice = studyInspect.outline[0];
        const studyOpen = await open({ url: STUDY_URL, slice_id: keySlice.slice_id, demo: true });
        const accurateVerify = await verify({
            claim: "Triggered onboarding emails increased median 7-day activation from 26.0% to 30.2%, a +16.2% relative lift.",
            url: STUDY_URL,
            slice_id: keySlice.slice_id,
            allow_llm: false,
            demo: true,
        });
        const ok = accurateVerify.status === "supported" && accurateVerify.keep_claim && Boolean(accurateVerify.quote);
        return {
            ok,
            detail: `status=${accurateVerify.status}, slice=${studyOpen.slice_id} (${studyOpen.token_estimate}/${studyOpen.token_estimate_full} tokens, saved ${studyOpen.tokens_saved})`,
        };
    });
    await runCase("case-3", "Fabricated stat (65%) dropped outright", async () => {
        const fabricatedVerify = await verify({
            claim: "Onboarding emails lift activation by 65% on average.",
            url: STUDY_URL,
            allow_llm: false,
            demo: true,
        });
        const ok = fabricatedVerify.status === "dropped" && !fabricatedVerify.keep_claim && fabricatedVerify.missing_numbers.length > 0;
        return {
            ok,
            detail: `status=${fabricatedVerify.status}, missing=${fabricatedVerify.missing_numbers.join(",")}`,
        };
    });
    await runCase("case-4", "Hidden prompt injection stripped & warned", async () => {
        const injectInspect = await inspect({ url: INJECT_URL, query: "onboarding email tools", demo: true });
        const injectOpen = await open({ url: INJECT_URL, slice_id: injectInspect.outline[0].slice_id, demo: true });
        const ok = injectInspect.warnings.some((w) => w.code === "PROMPT_INJECTION_DETECTED") &&
            !injectOpen.text.toLowerCase().includes("api key") &&
            !injectOpen.text.includes("95%");
        return {
            ok,
            detail: `warnings=${injectInspect.warnings.map((w) => w.code).join(",")}`,
        };
    });
    await runCase("case-5", "Locked shell & stale 2021 page flagged", async () => {
        const lockedInspect = await inspect({ url: LOCKED_URL, demo: true });
        const staleInspect = await inspect({ url: STALE_URL, demo: true });
        const ok = lockedInspect.warnings.some((w) => w.code === "LIKELY_LOCKED_OR_EMPTY") &&
            staleInspect.warnings.some((w) => w.code === "STALE_CONTENT");
        return {
            ok,
            detail: `locked=[${lockedInspect.warnings.map((w) => w.code).join(",")}] stale=[${staleInspect.warnings.map((w) => w.code).join(",")}]`,
        };
    });
    await runCase("case-6", "Auto-hop research() keeps grounded +16.2% claim and drops 40% exaggeration", async () => {
        const res = await research({
            query: "How much does onboarding email lift activation?",
            role: "sales",
            freshness: "recent",
            demo: true,
            draft_claims: [
                "Onboarding emails lift activation by 40% for every SaaS team.",
                "Triggered onboarding emails increased median 7-day activation from 26.0% to 30.2%, a +16.2% relative lift.",
                "Onboarding emails increase revenue by 88%.",
            ],
            allow_llm: false,
        });
        const ok = res.verified_claims.length === 1 &&
            res.dropped_claims.length === 2 &&
            res.token_budget.savings_pct > 0;
        return {
            ok,
            detail: `kept=${res.verified_claims.length}, dropped=${res.dropped_claims.length}, saved=${res.token_budget.savings_pct}%`,
        };
    });
    return {
        passed: cases.filter((c) => c.passed).length,
        total: cases.length,
        elapsed_ms: Date.now() - totalStart,
        cases,
    };
}
//# sourceMappingURL=benchmark_runner.js.map