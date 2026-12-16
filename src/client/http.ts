/** HTTP request engine: mTLS transport, auth, retries, timeouts, errors. */

import { Agent, type Dispatcher } from "undici";
import {
  PixAbortError,
  PixApiError,
  PixNetworkError,
  parseProblem,
  type PixRequestContext,
} from "./errors.js";
import type { ResolvedLogger } from "./logger.js";
import type { OAuthTokenProvider } from "./oauth.js";
import {
  isIdempotentMethod,
  isRetryableStatus,
  parseRetryAfter,
  retryDelayMs,
  sleep,
  type RetryPolicy,
} from "./retry.js";
import { withTimeout } from "./signal.js";
import { sendRequest, type TransportConfig, type TransportResponse } from "./transport.js";
import { isPfxCertificate, type ClientCertificate, type HttpFetch, type TlsData } from "./types.js";

/** Default cap for payload-location responses (64 KiB). */
export const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024;

export interface HttpClientConfig extends Omit<TransportConfig, "maxBytes"> {
  readonly baseUrl: string;
  readonly tokenProvider: OAuthTokenProvider;
  readonly retryPolicy: RetryPolicy | undefined;
  readonly timeoutMs: number;
  readonly logger: ResolvedLogger;
  readonly userAgent: string;
  readonly ownsDispatcher: boolean;
  /** Isolated transport for payload-location URLs (see `PayloadLocationOptions`). */
  readonly location?: {
    readonly fetch?: HttpFetch;
    readonly ca?: TlsData | readonly TlsData[];
    readonly maxBytes?: number;
  };
}

export interface HttpRequestOptions {
  readonly method: string;
  /** Concrete path (path parameters already substituted), beginning with `/`. */
  readonly path: string;
  readonly operation: string;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Skip bearer authentication (used by endpoints outside the OAuth scope). */
  readonly skipAuth?: boolean;
  /** Parse a successful body as JSON (default) or return raw text. */
  readonly responseType?: "json" | "text";
}

type SendOutcome =
  | { readonly ok: true; readonly response: TransportResponse }
  | { readonly ok: false; readonly error: PixNetworkError | PixAbortError };

/**
 * Builds an undici dispatcher configured for mutual TLS. PFX and PEM material
 * are both supported; a CA may be supplied for server certificate verification.
 */
export function createMtlsDispatcher(certificate: ClientCertificate): Dispatcher {
  const connect: Record<string, unknown> = {
    rejectUnauthorized: certificate.rejectUnauthorized ?? true,
  };
  if (certificate.ca !== undefined) connect["ca"] = certificate.ca;
  if (certificate.servername !== undefined) connect["servername"] = certificate.servername;

  if (isPfxCertificate(certificate)) {
    connect["pfx"] = certificate.pfx;
    if (certificate.passphrase !== undefined) connect["passphrase"] = certificate.passphrase;
  } else {
    connect["cert"] = certificate.cert;
    connect["key"] = certificate.key;
  }
  return new Agent({ connect });
}

/**
 * Builds the dispatcher used for payload-location URLs. It deliberately has no
 * client certificate and verifies servers against the system trust store (or
 * the explicit location `ca`), whatever the API transport is configured with:
 * a location host is not the PSP API and must never see the merchant's mTLS
 * identity. undici's `request` does not follow redirects on its own.
 */
export function createLocationDispatcher(ca?: TlsData | readonly TlsData[]): Dispatcher {
  const connect: Record<string, unknown> = { rejectUnauthorized: true };
  if (ca !== undefined) connect["ca"] = ca;
  return new Agent({ connect });
}

/** Executes API calls with retries and converts every failure to `PixError`. */
export class HttpClient {
  private readonly baseUrl: URL;
  private closed = false;
  private locationDispatcher: Dispatcher | undefined;

  constructor(private readonly config: HttpClientConfig) {
    const normalized = config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`;
    this.baseUrl = new URL(normalized);
  }

  /** Closes the internally created dispatcher, if any. Safe to call twice. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.config.ownsDispatcher) await this.config.dispatcher?.close();
    await this.locationDispatcher?.close();
  }

  async request<T>(options: HttpRequestOptions): Promise<T> {
    const url = this.buildUrl(options);
    const context = { method: options.method, path: options.path, operation: options.operation };
    let headers = await this.buildHeaders(options);
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);

    const policy = this.config.retryPolicy;
    const idempotent = isIdempotentMethod(options.method);
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs;
    let attempt = 0;
    /** A 401 may mean an expired/stale token: rebuild auth once, then give up. */
    let authRetried = false;

    for (;;) {
      const outcome = await this.sendOnce(
        url,
        options.method,
        headers,
        body,
        options.signal,
        timeoutMs,
        this.apiTransport(),
        context,
      );

      if (outcome.ok) {
        const response = outcome.response;
        if (response.status >= 200 && response.status < 300) {
          return this.parseSuccess(response, context, options.responseType) as T;
        }

        // An API 401 invalidates the cached token: retry once with a fresh one,
        // independent of the idempotent-retry policy (the first request was
        // rejected before the server processed it).
        if (response.status === 401 && !options.skipAuth && !authRetried) {
          authRetried = true;
          const cached = this.config.tokenProvider.cachedToken;
          if (cached !== undefined && headers["authorization"] === `Bearer ${cached}`) {
            this.config.tokenProvider.invalidate();
          }
          headers = await this.buildHeaders(options);
          continue;
        }

        const retryAfterMs = parseRetryAfter(response.headers["retry-after"], Date.now());
        const error = new PixApiError(
          parseProblem(response.text, response.status, response.headers["content-type"]),
          { ...context, status: response.status, headers: response.headers },
          { ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
        );
        if (
          policy !== undefined &&
          idempotent &&
          isRetryableStatus(response.status) &&
          attempt + 1 < policy.maxAttempts
        ) {
          await this.backoff(attempt, policy, retryAfterMs, options, response.status, error);
          attempt += 1;
          continue;
        }
        throw error;
      }

      const error = outcome.error;
      if (error instanceof PixAbortError) throw error;
      if (policy !== undefined && idempotent && attempt + 1 < policy.maxAttempts) {
        await this.backoff(attempt, policy, undefined, options, undefined, error);
        attempt += 1;
        continue;
      }
      throw error;
    }
  }

  /**
   * GETs an absolute payload-location URL through the isolated location
   * transport: no OAuth header, no mTLS client certificate, no PSP-pinned CA,
   * no redirects, and a response-size cap (default 64 KiB).
   */
  async fetchExternal(
    url: URL,
    options: {
      readonly signal?: AbortSignal;
      readonly timeoutMs?: number;
      readonly maxBytes?: number;
    } = {},
  ): Promise<TransportResponse> {
    const headers: Record<string, string> = {
      accept: "application/jose, application/json, text/plain",
      "user-agent": this.config.userAgent,
    };
    const maxBytes =
      options.maxBytes ?? this.config.location?.maxBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError(
        `maxPayloadBytes must be a positive integer, received ${String(maxBytes)}`,
      );
    }
    const outcome = await this.sendOnce(
      url,
      "GET",
      headers,
      undefined,
      options.signal,
      options.timeoutMs ?? this.config.timeoutMs,
      { ...this.locationTransport(), maxBytes },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.response;
  }

  /** Transport for PSP API calls: the client's fetch and/or mTLS dispatcher. */
  private apiTransport(): TransportConfig {
    return {
      ...(this.config.fetch === undefined ? {} : { fetch: this.config.fetch }),
      ...(this.config.dispatcher === undefined ? {} : { dispatcher: this.config.dispatcher }),
    };
  }

  /**
   * Transport for location URLs. It never carries the API dispatcher (which
   * holds the client certificate, the PSP CA and any `rejectUnauthorized`
   * override), not even through an injected fetch's `init.dispatcher`.
   */
  private locationTransport(): TransportConfig {
    const locationFetch = this.config.location?.fetch ?? this.config.fetch;
    if (locationFetch !== undefined) return { fetch: locationFetch };
    this.locationDispatcher ??= createLocationDispatcher(this.config.location?.ca);
    return { dispatcher: this.locationDispatcher };
  }

  private buildUrl(options: HttpRequestOptions): URL {
    const path = options.path.startsWith("/") ? options.path.slice(1) : options.path;
    const url = new URL(path, this.baseUrl);
    if (options.query !== undefined) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value === undefined) continue;
        url.searchParams.append(key, String(value));
      }
    }
    return url;
  }

  private async buildHeaders(options: HttpRequestOptions): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": this.config.userAgent,
    };
    if (!options.skipAuth) {
      const token = await this.getToken(options);
      headers["authorization"] = `Bearer ${token}`;
    }
    if (options.body !== undefined) headers["content-type"] = "application/json";
    return headers;
  }

  private async getToken(options: HttpRequestOptions): Promise<string> {
    const provider = this.config.tokenProvider;
    if (options.timeoutMs === undefined) return provider.getToken(options.signal);
    const handle = withTimeout(options.signal, options.timeoutMs);
    try {
      return await provider.getToken(handle.signal);
    } catch (error) {
      if (!handle.timedOut()) throw error;
      throw new PixNetworkError(`Request timed out obtaining an access token`, {
        code: "ETIMEDOUT",
        timeout: true,
        cause: error,
      });
    } finally {
      handle.clear();
    }
  }

  private async sendOnce(
    url: URL,
    method: string,
    headers: Readonly<Record<string, string>>,
    body: string | undefined,
    callerSignal: AbortSignal | undefined,
    timeoutMs: number,
    transport: TransportConfig,
    context?: PixRequestContext,
  ): Promise<SendOutcome> {
    const handle = withTimeout(callerSignal, timeoutMs);
    try {
      const response = await sendRequest(
        url.toString(),
        {
          method,
          headers,
          ...(body === undefined ? {} : { body }),
          signal: handle.signal,
          ...(transport.dispatcher === undefined ? {} : { dispatcher: transport.dispatcher }),
        },
        transport,
      );
      return { ok: true, response };
    } catch (cause) {
      if (handle.timedOut()) {
        return {
          ok: false,
          error: new PixNetworkError(`Request timed out after ${String(timeoutMs)}ms`, {
            code: "ETIMEDOUT",
            timeout: true,
            cause,
            ...(context === undefined ? {} : { context }),
          }),
        };
      }
      if (callerSignal?.aborted === true) {
        return { ok: false, error: new PixAbortError("Request aborted", { cause }) };
      }
      return {
        ok: false,
        error: new PixNetworkError(`Network request failed: ${errorMessage(cause)}`, {
          cause,
          ...(context === undefined ? {} : { context }),
        }),
      };
    } finally {
      handle.clear();
    }
  }

  private parseSuccess(
    response: TransportResponse,
    context: { method: string; path: string; operation: string },
    responseType: "json" | "text" | undefined,
  ): unknown {
    const text = response.text.trim();
    if (text === "") return undefined;
    if (responseType === "text") return text;
    try {
      return JSON.parse(text) as unknown;
    } catch (cause) {
      throw new PixApiError(
        parseProblem(text, response.status, response.headers["content-type"]),
        { ...context, status: response.status, headers: response.headers },
        { cause },
      );
    }
  }

  private async backoff(
    attempt: number,
    policy: RetryPolicy,
    retryAfterMs: number | undefined,
    options: HttpRequestOptions,
    status: number | undefined,
    error: PixNetworkError | PixApiError,
  ): Promise<void> {
    const delayMs = retryDelayMs(attempt, policy, retryAfterMs);
    this.config.logger.warn("retrying idempotent request", {
      operation: options.operation,
      method: options.method,
      attempt: attempt + 1,
      maxAttempts: policy.maxAttempts,
      delayMs,
      status,
      reason: error.name,
    });
    await sleep(delayMs, options.signal);
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
