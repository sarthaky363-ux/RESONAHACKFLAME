import * as cheerio from "cheerio";
import { extractText } from "unpdf";
import { getFixtureByUrl } from "./fixtures.js";
import { parseHtmlToPage } from "./slicer.js";
import { assertSafePublicUrl } from "./ssrf.js";
const CACHE_TTL_MS = 1000 * 60 * 5;
const MAX_HTML_BYTES = 16_000_000;
const MAX_PDF_BYTES = 20_000_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
function getUserAgent() {
    const contact = process.env.SEC_CONTACT_EMAIL?.trim() || "research@entangled-evidence.org";
    return `EntangledEvidence/0.3 (${contact})`;
}
const pageCache = new Map();
export function clearPageCache() {
    pageCache.clear();
}
export async function fetchAndParsePage(url, opts = {}) {
    const hasCookie = Boolean(opts.cookie);
    const fetchUrl = url.split("#")[0] || url;
    const cacheKey = `${opts.demo ? "demo:" : "live:"}${opts.allowLocalhostTest ? "test:" : ""}${fetchUrl}`;
    if (!hasCookie) {
        const cached = pageCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
            if (opts.trace) {
                opts.trace.provider = opts.trace.provider ?? "cache";
                opts.trace.fetched_urls.push(cached.page.url);
                opts.trace.upstream_status = opts.trace.upstream_status ?? 200;
            }
            return url.includes("#") && cached.page.url !== url ? { ...cached.page, url } : cached.page;
        }
    }
    // Fixtures only resolve when explicit demo=true is passed
    if (opts.demo) {
        const fixture = getFixtureByUrl(url);
        if (fixture) {
            const parsed = parseHtmlToPage(fixture.html, fixture.url, "text/html");
            pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
            return parsed;
        }
    }
    // Live HTTP fetch with SSRF validation on initial URL AND every redirect hop
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? FETCH_TIMEOUT_MS);
    try {
        let currentUrl = fetchUrl;
        let resp = null;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            await assertSafePublicUrl(currentUrl, {
                allowLocalhostTest: opts.allowLocalhostTest,
                allowedTestOrigin: opts.allowedTestOrigin,
            });
            const headers = {
                "User-Agent": getUserAgent(),
                Accept: "text/html,application/xhtml+xml,application/pdf,text/markdown,text/plain;q=0.9,*/*;q=0.5",
            };
            // Only send supplied cookie to the exact origin it was scoped for (never leak across redirects)
            if (opts.cookie && opts.cookieOrigin && new URL(currentUrl).origin === opts.cookieOrigin) {
                headers.Cookie = opts.cookie;
            }
            resp = await fetch(currentUrl, {
                signal: controller.signal,
                redirect: "manual",
                headers,
            });
            if (resp.status >= 300 && resp.status < 400) {
                const location = resp.headers.get("location");
                if (!location) {
                    throw new Error(`HTTP ${resp.status} redirect without Location header at ${currentUrl}`);
                }
                currentUrl = new URL(location, currentUrl).toString();
                continue;
            }
            break;
        }
        if (!resp) {
            throw new Error(`Failed to fetch ${url}`);
        }
        if (opts.trace) {
            opts.trace.provider = "fetch";
            opts.trace.fetched_urls.push(currentUrl);
            opts.trace.upstream_status = resp.status;
        }
        if (resp.status >= 300 && resp.status < 400) {
            throw new Error(`Too many redirects (>${MAX_REDIRECTS}) while fetching ${url}`);
        }
        if (!resp.ok) {
            throw new Error(`HTTP ${resp.status} ${resp.statusText} while fetching ${currentUrl}`);
        }
        const contentType = (resp.headers.get("content-type") ?? "text/html").toLowerCase();
        const finalUrl = url.includes("#") ? `${currentUrl}#${url.split("#").slice(1).join("#")}` : currentUrl;
        const rawBuf = Buffer.from(await resp.arrayBuffer());
        const looksLikePdf = contentType.includes("application/pdf") ||
            (rawBuf.length >= 5 && rawBuf.subarray(0, 5).toString("ascii") === "%PDF-") ||
            /\.pdf(?:$|\?)/i.test(currentUrl);
        if (looksLikePdf) {
            const htmlFromPdf = await pdfBufferToHtml(rawBuf.subarray(0, MAX_PDF_BYTES), currentUrl);
            const parsed = parseHtmlToPage(htmlFromPdf, finalUrl, "application/pdf");
            pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
            return parsed;
        }
        // Reject binary spreadsheet/archive payloads (e.g. Financial_Report.xlsx / ZIP magic PK\x03\x04) cleanly instead of parsing zip bytes as HTML
        const looksBinaryOfficeOrZip = /\.(?:xlsx?|zip|docx?|pptx?|gz|tar)(?:$|\?)/i.test(currentUrl) ||
            contentType.includes("spreadsheetml") ||
            contentType.includes("application/zip") ||
            (rawBuf.length >= 4 && rawBuf[0] === 0x50 && rawBuf[1] === 0x4b && rawBuf[2] === 0x03 && rawBuf[3] === 0x04);
        if (looksBinaryOfficeOrZip) {
            const wrapped = `<html><head><title>${escapeHtml(finalUrl)}</title></head><body><main><p>Binary spreadsheet/archive format (${escapeHtml(contentType)}) is not directly extractable; open the HTML/PDF filing instead.</p></main></body></html>`;
            const parsed = parseHtmlToPage(wrapped, finalUrl, contentType);
            pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
            return parsed;
        }
        if (contentType.includes("application/json")) {
            const text = rawBuf.subarray(0, MAX_HTML_BYTES).toString("utf8");
            const wrapped = `<html><head><title>${escapeHtml(finalUrl)}</title></head><body><main><pre>${escapeHtml(text)}</pre></main></body></html>`;
            const parsed = parseHtmlToPage(wrapped, finalUrl, contentType);
            pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
            return parsed;
        }
        const rawText = rawBuf.subarray(0, MAX_HTML_BYTES).toString("utf8");
        if (contentType.includes("text/markdown") ||
            (/\.mdx?(?:$|\?)/i.test(currentUrl) && !/<!doctype|<html/i.test(rawText.slice(0, 300)))) {
            const wrapped = markdownToHtml(rawText, finalUrl);
            const parsed = parseHtmlToPage(wrapped, finalUrl, contentType);
            pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
            return parsed;
        }
        if (contentType.includes("text/plain")) {
            const wrapped = plainTextToHtml(rawText, finalUrl);
            const parsed = parseHtmlToPage(wrapped, finalUrl, contentType);
            pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
            return parsed;
        }
        if ((contentType.includes("application/xml") || contentType.includes("text/xml")) && !contentType.includes("xhtml")) {
            const wrapped = xmlToHtml(rawText, finalUrl);
            const parsed = parseHtmlToPage(wrapped, finalUrl, contentType);
            pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
            return parsed;
        }
        const parsed = parseHtmlToPage(rawText, finalUrl, contentType);
        pageCache.set(cacheKey, { page: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
        return parsed;
    }
    finally {
        clearTimeout(timer);
    }
}
async function pdfBufferToHtml(buf, url) {
    try {
        const res = await extractText(new Uint8Array(buf), { mergePages: false });
        const pages = Array.isArray(res.text) ? res.text : [String(res.text ?? "")];
        const sections = [];
        for (let i = 0; i < pages.length; i++) {
            const pageText = (pages[i] ?? "").replace(/\r\n/g, "\n").trim();
            if (!pageText)
                continue;
            const lines = pageText.split("\n").map((l) => l.trim()).filter(Boolean);
            // Detect prominent section titles within the page or emit crisp Page N section
            const blocks = [`<h2>Page ${i + 1}</h2>`];
            let paraBuf = [];
            const flushPara = () => {
                if (paraBuf.length > 0) {
                    blocks.push(`<p>${escapeHtml(paraBuf.join(" "))}</p>`);
                    paraBuf = [];
                }
            };
            for (const line of lines) {
                const looksHeading = line.length >= 6 &&
                    line.length <= 85 &&
                    !/[.;,]$/.test(line) &&
                    (/^(?:ITEM|Item|PART|Part|SECTION|Section|Article|ARTICLE)\s+\d+[A-Za-z]?\b/.test(line) ||
                        /^(?:\d+\.)+\d*\s+[A-Z][A-Za-z0-9\s,&/-]{3,65}$/.test(line) ||
                        /^[A-Z][A-Z0-9\s,&/-]{5,65}$/.test(line));
                if (looksHeading) {
                    flushPara();
                    blocks.push(`<h3>${escapeHtml(line)}</h3>`);
                }
                else {
                    paraBuf.push(line);
                    if (paraBuf.join(" ").length >= 420) {
                        flushPara();
                    }
                }
            }
            flushPara();
            sections.push(blocks.join("\n"));
        }
        const body = sections.length > 0 ? sections.join("\n") : "<p>PDF contained no extractable text.</p>";
        const fallbackTitle = url.split("/").filter(Boolean).pop() || url;
        return `<!doctype html><html><head><title>${escapeHtml(fallbackTitle)}</title></head><body><main><h1>${escapeHtml(fallbackTitle)}</h1>\n${body}</main></body></html>`;
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return `<!doctype html><html><head><title>${escapeHtml(url)}</title></head><body><main><p>Failed to extract PDF text: ${escapeHtml(msg)}</p></main></body></html>`;
    }
}
function markdownToHtml(md, url) {
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inCode = false;
    let codeLines = [];
    let tableLines = [];
    let paraLines = [];
    let firstTitle = "";
    const flushPara = () => {
        if (paraLines.length > 0) {
            out.push(`<p>${escapeHtml(paraLines.join(" "))}</p>`);
            paraLines = [];
        }
    };
    const flushTable = () => {
        if (tableLines.length === 0)
            return;
        const rows = tableLines
            .map((l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()))
            .filter((cells) => cells.some((c) => !/^:?-{2,}:?$/.test(c)));
        if (rows.length > 0) {
            const htmlRows = rows
                .map((cells, idx) => {
                const tag = idx === 0 ? "th" : "td";
                return `<tr>${cells.map((c) => `<${tag}>${escapeHtml(c)}</${tag}>`).join("")}</tr>`;
            })
                .join("");
            out.push(`<table>${htmlRows}</table>`);
        }
        tableLines = [];
    };
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith("```")) {
            flushPara();
            flushTable();
            if (inCode) {
                out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
                codeLines = [];
                inCode = false;
            }
            else {
                inCode = true;
            }
            continue;
        }
        if (inCode) {
            codeLines.push(line);
            continue;
        }
        const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
        if (headingMatch) {
            flushPara();
            flushTable();
            const level = headingMatch[1].length;
            const text = headingMatch[2];
            if (!firstTitle && level === 1)
                firstTitle = text;
            out.push(`<h${level}>${escapeHtml(text)}</h${level}>`);
            continue;
        }
        if (trimmed.startsWith("|") && trimmed.includes("|", 1)) {
            flushPara();
            tableLines.push(trimmed);
            continue;
        }
        flushTable();
        if (!trimmed) {
            flushPara();
            continue;
        }
        paraLines.push(trimmed);
    }
    if (inCode && codeLines.length > 0)
        out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
    flushPara();
    flushTable();
    const title = firstTitle || url.split("/").filter(Boolean).pop() || url;
    return `<!doctype html><html><head><title>${escapeHtml(title)}</title></head><body><main>${out.join("\n")}</main></body></html>`;
}
function plainTextToHtml(txt, url) {
    const blocks = txt.replace(/\r\n/g, "\n").split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
    const out = [];
    let currentGroupChars = 0;
    let sectionNum = 0;
    let hasAnyHeading = false;
    for (const block of blocks) {
        const firstLine = block.split("\n")[0]?.trim() ?? "";
        const isNumberedOrCapsHeading = block.split("\n").length <= 2 &&
            firstLine.length >= 4 &&
            firstLine.length <= 90 &&
            (/^(?:\d+\.)+\d*\s+[A-Za-z0-9].+$/.test(firstLine) ||
                /^(?:SECTION|Section|CHAPTER|Chapter|APPENDIX|Appendix|PART|Part)\s+[A-Z0-9]+/.test(firstLine) ||
                /^[A-Z][A-Z0-9\s,&/:_-]{4,75}$/.test(firstLine));
        const isUnderlineHeading = /^.+\n[=-]{3,}$/m.test(block);
        if (isUnderlineHeading) {
            const heading = firstLine;
            hasAnyHeading = true;
            out.push(`<h2>${escapeHtml(heading)}</h2>`);
            currentGroupChars = 0;
            continue;
        }
        if (isNumberedOrCapsHeading && block.length <= 100) {
            hasAnyHeading = true;
            out.push(`<h2>${escapeHtml(block.replace(/\n/g, " "))}</h2>`);
            currentGroupChars = 0;
            continue;
        }
        if (isNumberedOrCapsHeading) {
            const rest = block.slice(firstLine.length).trim();
            hasAnyHeading = true;
            out.push(`<h2>${escapeHtml(firstLine)}</h2>`);
            if (rest)
                out.push(`<p>${escapeHtml(rest)}</p>`);
            currentGroupChars = rest.length;
            continue;
        }
        // Split oversized single-newline blocks (e.g. 150 KB registries) into compact slices (~1400 chars)
        const subBlocks = [];
        if (block.length > 1800) {
            const lines = block.split("\n");
            let chunkLines = [];
            let chunkLen = 0;
            for (const ln of lines) {
                if (chunkLen + ln.length > 1400 && chunkLines.length > 0) {
                    subBlocks.push(chunkLines.join("\n"));
                    chunkLines = [];
                    chunkLen = 0;
                }
                chunkLines.push(ln);
                chunkLen += ln.length + 1;
            }
            if (chunkLines.length > 0)
                subBlocks.push(chunkLines.join("\n"));
        }
        else {
            subBlocks.push(block);
        }
        for (const sub of subBlocks) {
            // Group unheaded plain-text blocks into ~1400-char sections (~350 tokens) so huge files get addressable slices
            if (!hasAnyHeading || currentGroupChars >= 1400 || subBlocks.length > 1) {
                if (subBlocks.length > 1 || currentGroupChars >= 1400 || out.length === 0) {
                    sectionNum += 1;
                    const firstTokenMatch = sub.match(/(?:^|\n)\s*(?:Name:\s*)?([A-Za-z0-9._-]{3,40})/);
                    const label = firstTokenMatch ? `Section ${sectionNum}: ${firstTokenMatch[1]}` : `Section ${sectionNum}`;
                    out.push(`<h2>${escapeHtml(label)}</h2>`);
                    currentGroupChars = 0;
                }
            }
            out.push(`<p>${escapeHtml(sub)}</p>`);
            currentGroupChars += sub.length;
        }
    }
    const fallbackTitle = url.split("/").filter(Boolean).pop() || url;
    return `<!doctype html><html><head><title>${escapeHtml(fallbackTitle)}</title></head><body><main>${out.join("\n")}</main></body></html>`;
}
function xmlToHtml(xml, url) {
    const $ = cheerio.load(xml, { xmlMode: true });
    const title = $("title").first().text().trim() || url.split("/").filter(Boolean).pop() || url;
    const blocks = [];
    let idx = 0;
    $("entry, item, record, section, name, article, character_set, description").each((_, el) => {
        const txt = $(el).text().replace(/\s+/g, " ").trim();
        if (txt.length < 20)
            return;
        idx += 1;
        const h = $(el).find("title, name, id").first().text().trim() || `Entry ${idx}`;
        blocks.push(`<h2>${escapeHtml(h.slice(0, 100))}</h2><p>${escapeHtml(txt)}</p>`);
    });
    if (blocks.length === 0) {
        return plainTextToHtml($.text(), url);
    }
    return `<!doctype html><html><head><title>${escapeHtml(title)}</title></head><body><main>${blocks.join("\n")}</main></body></html>`;
}
function escapeHtml(s) {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}
//# sourceMappingURL=fetcher.js.map