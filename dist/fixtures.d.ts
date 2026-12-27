export interface FixtureDocument {
    url: string;
    title: string;
    snippet: string;
    published_date: string | null;
    html: string;
}
/**
 * Deterministic demo & benchmark fixtures for Hack the Flame 2.0.
 * Mirrors the exact "onboarding email lifts activation" secondary-blog -> primary-study trap
 * plus prompt injection, stale data, locked shell, and clean primary-table cases.
 */
export declare const FIXTURE_DOCUMENTS: FixtureDocument[];
export declare function getFixtureByUrl(url: string): FixtureDocument | undefined;
