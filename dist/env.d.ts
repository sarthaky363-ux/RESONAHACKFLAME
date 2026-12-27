/**
 * Loads variables from project-root .env into process.env without overwriting
 * existing environment variables and without ever printing or logging values.
 */
export declare function loadDotEnv(explicitPath?: string): {
    loadedKeys: string[];
    fileFound: boolean;
};
export declare function ensureEnvLoaded(): void;
export declare function configuredSearchProviderNames(): string[];
export declare function redactSecrets(input: string): string;
