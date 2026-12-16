/** OAuth2 client-credentials token provider with cache and single-flight. */

import { PixAbortError, PixAuthError } from "./errors.js";
import type { ResolvedLogger } from "./logger.js";
import { withTimeout } from "./signal.js";
import { sendRequest, type TransportConfig } from "./transport.js";

export interface OAuthProviderConfig extends TransportConfig {
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scopes: readonly string[];
  readonly refreshSkewMs: number;
  readonly timeoutMs: number;
  readonly logger: ResolvedLogger;
  /** Injectable clock for deterministic expiry tests. Defaults to `Date.now`. */
  readonly clock?: () => number;
}

interface CachedToken {
  readonly token: string;
  /** Absolute time (ms) at which the token becomes stale. */
  readonly expiresAt: number;
}

/**
 * One shared refresh. Its network request is bound to `controller`, which is
 * NOT any individual caller's signal: a caller that aborts only stops waiting
 * itself. The shared request is cancelled only when every waiter has left.
 */
interface SharedRefresh {
  promise: Promise<string>;
  readonly controller: AbortController;
  readonly waiters: Set<AbortSignal>;
}

/**
 * Acquires access tokens through the client-credentials grant. Tokens are
 * cached and proactively refreshed before expiry; concurrent callers share a
 * single in-flight refresh ("single-flight") so a token endpoint is never
 * stampeded.
 */
export class OAuthTokenProvider {
  private cached: CachedToken | undefined;
  private inFlight: SharedRefresh | undefined;
  private readonly now: () => number;

  constructor(private readonly config: OAuthProviderConfig) {
    this.now = config.clock ?? Date.now;
  }

  /** Current cached token, if present (telemetry/testing aid). */
  get cachedToken(): string | undefined {
    return this.cached?.token;
  }

  /** Drops the cached token. The next `getToken` performs a refresh. */
  invalidate(): void {
    this.cached = undefined;
  }

  /** Returns a valid access token, refreshing it when needed. */
  async getToken(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted === true) throw callerAbort(signal);
    const cached = this.cached;
    if (cached !== undefined && this.now() < cached.expiresAt) return cached.token;

    let flight = this.inFlight;
    // A fully abandoned refresh must not poison later callers.
    if (flight?.controller.signal.aborted === true) flight = undefined;
    if (flight === undefined) {
      const shared: SharedRefresh = {
        promise: undefined as unknown as Promise<string>,
        controller: new AbortController(),
        waiters: new Set<AbortSignal>(),
      };
      shared.promise = this.refresh(shared.controller.signal).finally(() => {
        if (this.inFlight === shared) this.inFlight = undefined;
      });
      this.inFlight = shared;
      flight = shared;
    }
    return this.awaitFlight(flight, signal);
  }

  /**
   * Waits for the shared refresh with a per-caller abort. Aborting removes only
   * this waiter; the underlying token request stays alive for the others.
   */
  private awaitFlight(flight: SharedRefresh, signal: AbortSignal | undefined): Promise<string> {
    // Callers without a signal are still waiters: they keep the shared refresh
    // alive until it settles. Their private sentinel signal never aborts.
    const effective = signal ?? new AbortController().signal;
    if (effective.aborted) return Promise.reject(callerAbort(effective));
    return new Promise<string>((resolve, reject) => {
      const cleanup = (): void => {
        effective.removeEventListener("abort", onAbort);
        flight.waiters.delete(effective);
      };
      const onAbort = (): void => {
        cleanup();
        if (flight.waiters.size === 0) flight.controller.abort(effective.reason);
        reject(callerAbort(effective));
      };
      effective.addEventListener("abort", onAbort, { once: true });
      flight.waiters.add(effective);
      flight.promise.then(
        (token) => {
          cleanup();
          resolve(token);
        },
        (error: unknown) => {
          cleanup();
          reject(
            error instanceof Error
              ? error
              : new PixAuthError(`Token refresh failed: ${String(error)}`, this.config.tokenUrl),
          );
        },
      );
    });
  }

  private async refresh(signal: AbortSignal | undefined): Promise<string> {
    const { tokenUrl, clientId, clientSecret, scopes, timeoutMs, logger } = this.config;
    const body = new URLSearchParams({ grant_type: "client_credentials" });
    if (scopes.length > 0) body.set("scope", scopes.join(" "));

    // RFC 6749 §2.3.1: form-encode each credential before joining them with ":".
    const basic = Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString(
      "base64",
    );
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${basic}`,
    };

    const target = URL.parse(tokenUrl);
    const logUrl = target === null ? undefined : target.origin + target.pathname;
    logger.debug("oauth token refresh started", { tokenUrl: logUrl, scopeCount: scopes.length });
    const handle = withTimeout(signal, timeoutMs);
    let response;
    try {
      response = await sendRequest(
        tokenUrl,
        { method: "POST", headers, body: body.toString(), signal: handle.signal },
        {
          maxBytes: 1024 * 1024,
          ...(this.config.fetch === undefined ? {} : { fetch: this.config.fetch }),
          ...(this.config.dispatcher === undefined ? {} : { dispatcher: this.config.dispatcher }),
        },
      );
      handle.signal.throwIfAborted();
    } catch (cause) {
      if (handle.timedOut()) {
        throw new PixAuthError(`Token endpoint timed out after ${String(timeoutMs)}ms`, tokenUrl, {
          cause,
        });
      }
      if (signal?.aborted === true) throw cause;
      throw new PixAuthError(`Token request failed: ${errorMessage(cause)}`, tokenUrl, { cause });
    } finally {
      handle.clear();
    }

    if (response.status < 200 || response.status >= 300) {
      throw new PixAuthError(
        `Token endpoint returned HTTP ${String(response.status)}: ${response.text.slice(0, 256)}`,
        tokenUrl,
        { status: response.status },
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(response.text);
    } catch (cause) {
      throw new PixAuthError("Token endpoint returned invalid JSON", tokenUrl, { cause });
    }
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new PixAuthError("Token endpoint returned a non-object payload", tokenUrl);
    }

    const record = payload as Record<string, unknown>;
    const token = record["access_token"];
    const expiresIn = record["expires_in"];
    if (typeof token !== "string" || token === "") {
      throw new PixAuthError("Token response is missing a non-empty access_token", tokenUrl);
    }
    const lifetimeMs = typeof expiresIn === "number" ? expiresIn * 1000 : NaN;
    if (
      expiresIn !== undefined &&
      (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > Number.MAX_SAFE_INTEGER)
    ) {
      throw new PixAuthError("Token response has an invalid expires_in", tokenUrl);
    }

    // RFC 6749 §5.1 only recommends expires_in. Without a known lifetime,
    // share the current refresh but do not reuse the token on a later request.
    if (expiresIn !== undefined) {
      const skew = Math.min(this.config.refreshSkewMs, lifetimeMs / 2);
      this.cached = { token, expiresAt: this.now() + lifetimeMs - skew };
    }
    logger.info("oauth token acquired", {
      tokenUrl: logUrl,
      expiresIn,
      proactiveRefreshMs: this.config.refreshSkewMs,
    });
    return token;
  }
}

function callerAbort(signal: AbortSignal): PixAbortError {
  return new PixAbortError("Token refresh aborted by caller", { cause: signal.reason });
}

function formEncode(value: string): string {
  return new URLSearchParams({ value }).toString().slice("value=".length);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
