/** Glue between the payload HTTP resource and the JWS verifier. */

import type { CallOptions } from "../client/client.js";
import { PixJwsError } from "./errors.js";
import { verifyJws, verifyPixJws } from "./jws.js";
import type { JwsVerifyOptions, PayloadSchema, VerifiedJws } from "./jws.js";

/** Options for fetching a payload from a location (token or absolute URL). */
export interface PayloadFetchOptions extends CallOptions {
  /**
   * Extra hosts trusted for absolute `location` URLs. The API base host is
   * always trusted; every other host must be listed here explicitly. A URL
   * whose host is not trusted is rejected with `LOCATION_URL_HOST_MISMATCH`
   * before any network I/O.
   */
  readonly allowedLocationHosts?: string | readonly string[];
  /**
   * Maximum size of the location response in bytes. Defaults to the client's
   * `payloadLocation.maxBytes`, or 65_536 (64 KiB). Larger bodies are aborted
   * with `LOCATION_FETCH_FAILED`.
   */
  readonly maxPayloadBytes?: number;
  /** TEST ONLY — allow plain `http:` absolute location URLs. */
  readonly insecureAllowHttpLocationForTesting?: boolean;
}

/** Options for `client.payload.fetchVerified(location)`. */
export interface PayloadFetchVerifiedOptions extends JwsVerifyOptions, PayloadFetchOptions {}

/** Normalizes a host name for comparison (IDN to punycode, lowercase, no trailing dot). */
export function normalizeHostname(host: string): string | undefined {
  const trimmed = host.trim();
  if (trimmed === "" || /[/?#@\s]/.test(trimmed)) return undefined;
  try {
    const hostname = new URL(`https://${trimmed}`).hostname.toLowerCase();
    return hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  } catch {
    return undefined;
  }
}

/**
 * Throws `LOCATION_URL_HOST_MISMATCH` unless `url`'s host is the API base host
 * or one of `allowedHosts`.
 */
export function assertLocationHostAllowed(
  url: URL,
  baseUrl: URL,
  allowedHosts: string | readonly string[] | undefined,
): void {
  const trusted = new Set<string>();
  const baseHost = normalizeHostname(baseUrl.hostname);
  if (baseHost !== undefined) trusted.add(baseHost);
  const extra = typeof allowedHosts === "string" ? [allowedHosts] : (allowedHosts ?? []);
  for (const entry of extra) {
    const normalized = normalizeHostname(entry);
    if (normalized === undefined) {
      throw new PixJwsError(
        "LOCATION_URL_HOST_MISMATCH",
        `invalid allowedLocationHosts entry ${JSON.stringify(entry)} (expected a bare host name)`,
      );
    }
    trusted.add(normalized);
  }
  const host = normalizeHostname(url.hostname);
  if (host === undefined || !trusted.has(host)) {
    throw new PixJwsError(
      "LOCATION_URL_HOST_MISMATCH",
      `payload location host ${url.hostname} is not trusted (allowed: ${[...trusted].join(", ")}); add it to allowedLocationHosts`,
    );
  }
}

/** Selects the expected payload schema from the location URL shape. */
export function inferPayloadSchema(location: string): PayloadSchema {
  const path = location.split(/[?#]/, 1)[0] ?? location;
  const segments = path.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment.toLowerCase() === "cobv")) return "cobv";
  if (segments.some((segment) => segment.toLowerCase() === "rec")) return "rec";
  return "cob";
}

/** Resolves a location (absolute URL, scheme-less host, relative URL or bare token) for host checks. */
export function resolveLocationUrl(location: string, baseUrl: URL | undefined): string | undefined {
  const trimmed = location.trim();
  if (trimmed === "") return undefined;
  try {
    // BR Codes embed the location without its scheme ("pix.psp.example/qr/...").
    // That is an absolute host, not a path on the client's baseUrl.
    if (/^[^/?#]+\.[^/?#]+\//.test(trimmed) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
      return new URL(`https://${trimmed}`).toString();
    }
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return undefined;
  }
}

/**
 * Whether a location string identifies a URL (as opposed to a bare Pix
 * payload token that must be sent to a spec operation on `baseUrl`).
 */
export function isLocationUrl(location: string): boolean {
  const trimmed = location.trim();
  return (
    /^https?:\/\//i.test(trimmed) || trimmed.startsWith("/") || /^[^/?#]+\.[^/?#]+\//.test(trimmed)
  );
}

/** Verifies a JWS fetched from a Pix location. */
export function verifyLocationJws<T = unknown>(
  jws: string,
  location: string,
  baseUrl: URL | undefined,
  options: PayloadFetchVerifiedOptions = {},
): Promise<VerifiedJws<T>> {
  return verifyLocation(jws, location, baseUrl, options, false);
}

export function verifyPixLocationJws<T>(
  jws: string,
  location: string,
  baseUrl: URL | undefined,
  options: PayloadFetchVerifiedOptions,
): Promise<VerifiedJws<T>> {
  return verifyLocation(jws, location, baseUrl, options, true);
}

function verifyLocation<T>(
  jws: string,
  location: string,
  baseUrl: URL | undefined,
  options: PayloadFetchVerifiedOptions,
  strictPix: boolean,
): Promise<VerifiedJws<T>> {
  const locationUrl = options.locationUrl ?? resolveLocationUrl(location, baseUrl);
  const locationPath =
    locationUrl === undefined ? location : (URL.parse(locationUrl)?.pathname ?? location);
  const inferred = inferPayloadSchema(locationPath);
  const payloadSchema =
    options.payloadSchema ?? (strictPix && inferred === "cob" ? "auto" : inferred);
  const verify = strictPix ? verifyPixJws : verifyJws;
  return verify<T>(jws, {
    ...options,
    payloadSchema,
    ...(locationUrl === undefined ? {} : { locationUrl }),
  });
}
