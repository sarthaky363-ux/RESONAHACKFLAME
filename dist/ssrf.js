import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
const BLOCKED_HOSTNAMES = new Set([
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata.google.internal",
    "metadata",
]);
function isPrivateOrReservedIpv4(ip) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
        return true;
    }
    const [a, b] = parts;
    if (a === 0)
        return true; // 0.0.0.0/8 ("this network")
    if (a === 10)
        return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127)
        return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127)
        return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254)
        return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31)
        return true; // 172.16.0.0/12
    if (a === 192 && b === 168)
        return true; // 192.168.0.0/16
    if (a === 192 && b === 0 && parts[2] === 0)
        return true; // 192.0.0.0/24
    if (a === 192 && b === 0 && parts[2] === 2)
        return true; // 192.0.2.0/24 (TEST-NET-1)
    if (a === 198 && (b === 18 || b === 19))
        return true; // 198.18.0.0/15 (benchmarking)
    if (a >= 224)
        return true; // multicast & reserved
    return false;
}
function isPrivateOrReservedIpv6(ip) {
    const normalized = ip.toLowerCase().split("%")[0];
    if (normalized === "::" || normalized === "::1")
        return true;
    if (normalized.startsWith("::ffff:")) {
        const v4 = normalized.slice("::ffff:".length);
        if (isIP(v4) === 4)
            return isPrivateOrReservedIpv4(v4);
        // Hex-encoded IPv4-mapped IPv6 e.g. ::ffff:7f00:1
        const hexParts = v4.split(":");
        if (hexParts.length === 2) {
            const hi = parseInt(hexParts[0], 16);
            const lo = parseInt(hexParts[1], 16);
            if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
                const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
                return isPrivateOrReservedIpv4(ipv4);
            }
        }
        return true;
    }
    // fc00::/7 (Unique Local Address: fc.. or fd..)
    if (/^f[cd][0-9a-f]{2}:/i.test(normalized))
        return true;
    // fe80::/10 (Link-local: fe80..febf)
    if (/^fe[89ab][0-9a-f]:/i.test(normalized))
        return true;
    // ff00::/8 (Multicast)
    if (/^ff[0-9a-f]{2}:/i.test(normalized))
        return true;
    return false;
}
export function isBlockedIp(ip) {
    const version = isIP(ip);
    if (version === 4)
        return isPrivateOrReservedIpv4(ip);
    if (version === 6)
        return isPrivateOrReservedIpv6(ip);
    return true;
}
export async function assertSafePublicUrl(rawUrl, opts = {}) {
    let parsed;
    try {
        parsed = new URL(rawUrl);
    }
    catch {
        throw new Error(`Invalid URL: ${rawUrl}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Blocked URL protocol "${parsed.protocol}". Only http: and https: are allowed.`);
    }
    // Test-only exception for the local test site
    if (opts.allowLocalhostTest) {
        if (!opts.allowedTestOrigin || parsed.origin === opts.allowedTestOrigin) {
            return parsed;
        }
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) {
        throw new Error(`Blocked empty hostname in URL: ${rawUrl}`);
    }
    if (BLOCKED_HOSTNAMES.has(host) ||
        host.endsWith(".localhost") ||
        host.endsWith(".local") ||
        host.endsWith(".internal")) {
        throw new Error(`SSRF blocked: "${host}" is a local or internal hostname.`);
    }
    // Direct IP literal check
    if (isIP(host) !== 0) {
        if (isBlockedIp(host)) {
            throw new Error(`SSRF blocked: "${host}" is a private, loopback, or reserved IP address.`);
        }
        return parsed;
    }
    // DNS resolution check (catches DNS rebinding / domains pointing to 127.0.0.1 or 169.254.169.254)
    let addresses;
    try {
        addresses = await lookup(host, { all: true });
    }
    catch (err) {
        throw new Error(`DNS lookup failed for "${host}": ${err instanceof Error ? err.message : String(err)}`);
    }
    if (addresses.length === 0) {
        throw new Error(`DNS lookup returned no addresses for "${host}".`);
    }
    for (const entry of addresses) {
        if (isBlockedIp(entry.address)) {
            throw new Error(`SSRF blocked: "${host}" resolved to private/reserved IP ${entry.address}.`);
        }
    }
    return parsed;
}
//# sourceMappingURL=ssrf.js.map