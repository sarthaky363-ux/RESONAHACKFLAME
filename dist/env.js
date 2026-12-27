import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const SECRET_ENV_KEYS = [
    "TAVILY_API_KEY",
    "BRAVE_API_KEY",
    "EXA_API_KEY",
    "SERPER_API_KEY",
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
];
let loaded = false;
/**
 * Loads variables from project-root .env into process.env without overwriting
 * existing environment variables and without ever printing or logging values.
 */
export function loadDotEnv(explicitPath) {
    const __dirname = dirname(fileURLToPath(import.meta.url));
    const envPath = explicitPath ?? join(__dirname, "..", ".env");
    if (!existsSync(envPath)) {
        loaded = true;
        return { loadedKeys: [], fileFound: false };
    }
    const content = readFileSync(envPath, "utf8");
    const loadedKeys = [];
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#"))
            continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0)
            continue;
        const key = line.slice(0, eqIdx).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
            continue;
        let value = line.slice(eqIdx + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
            (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) {
            value = value.slice(1, -1);
        }
        if (value && process.env[key] === undefined) {
            process.env[key] = value;
            loadedKeys.push(key);
        }
    }
    loaded = true;
    return { loadedKeys, fileFound: true };
}
export function ensureEnvLoaded() {
    if (!loaded)
        loadDotEnv();
}
export function configuredSearchProviderNames() {
    ensureEnvLoaded();
    const active = [];
    if (process.env.TAVILY_API_KEY)
        active.push("tavily");
    if (process.env.BRAVE_API_KEY)
        active.push("brave");
    if (process.env.EXA_API_KEY)
        active.push("exa");
    if (process.env.SERPER_API_KEY)
        active.push("serper");
    active.push("duckduckgo-html");
    return active;
}
export function redactSecrets(input) {
    let out = input;
    for (const key of SECRET_ENV_KEYS) {
        const secret = process.env[key];
        if (secret && secret.length >= 6) {
            out = out.split(secret).join("[REDACTED]");
        }
    }
    // Also redact common key query-param patterns
    out = out.replace(/([?&](?:api[_-]?key|key|token)=)[^&\s]+/gi, "$1[REDACTED]");
    return out;
}
// Auto-load once on import
loadDotEnv();
//# sourceMappingURL=env.js.map