export interface UrlAllowlistConfig {
  readonly protocols?: readonly string[];
  readonly hosts: readonly string[];
  readonly paths: readonly string[];
}

/**
 * Generic allowlist validator for privileged URL actions (e.g., credential autofill, AUD-011).
 */
export function createUrlAllowlist(
  config: UrlAllowlistConfig
): (rawUrl: string) => boolean {
  const protocols = new Set(config.protocols ?? ["http:", "https:"]);
  const hosts = new Set(config.hosts.map((h) => h.toLowerCase()));
  const paths = new Set(config.paths);

  return (rawUrl: string): boolean => {
    try {
      const parsed = new URL(rawUrl);
      if (!protocols.has(parsed.protocol)) {
        return false;
      }
      return hosts.has(parsed.hostname.toLowerCase()) && paths.has(parsed.pathname);
    } catch {
      return false;
    }
  };
}
