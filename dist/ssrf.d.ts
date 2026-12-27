export interface SsrfCheckOptions {
    allowLocalhostTest?: boolean;
    allowedTestOrigin?: string;
}
export declare function isBlockedIp(ip: string): boolean;
export declare function assertSafePublicUrl(rawUrl: string, opts?: SsrfCheckOptions): Promise<URL>;
