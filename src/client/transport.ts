/** Thin transport abstraction over undici (default) or an injected fetch. */

import { request as undiciRequest, type Dispatcher } from "undici";
import { waitForSignal } from "./signal.js";
import type { HttpFetch, HttpFetchInit } from "./types.js";

type IncomingHeaderValue = string | string[] | undefined;

export interface TransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  /** Final URL after redirects, when the adapter exposes it. */
  readonly url?: string;
}

export interface TransportConfig {
  readonly fetch?: HttpFetch;
  readonly dispatcher?: Dispatcher;
  /**
   * Maximum response body size in bytes. Reading stops and the request fails
   * with `ResponseTooLargeError` as soon as the cap is exceeded. Unlimited when
   * omitted (API responses from the configured PSP).
   */
  readonly maxBytes?: number;
}

/** Raised by `sendRequest` when a body exceeds `TransportConfig.maxBytes`. */
export class ResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`response body exceeds the ${String(maxBytes)}-byte limit`);
    this.name = "ResponseTooLargeError";
  }
}

function isAsyncIterable(value: unknown): value is AsyncIterable<Uint8Array> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === "function"
  );
}

/** Reads a byte stream, failing as soon as more than `maxBytes` arrive. */
async function readCapped(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  // Leaving the loop early (throw) calls the iterator's return(), which
  // destroys the underlying socket stream instead of draining it.
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new ResponseTooLargeError(maxBytes);
    chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function declaredLength(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value.trim());
}

/** Headers the SDK inspects on responses. */
const OBSERVED_HEADERS = ["content-type", "retry-after", "www-authenticate"] as const;

function undiciHeaderValue(value: IncomingHeaderValue): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

function normalizeUndiciHeaders(
  source: Record<string, IncomingHeaderValue>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const single = undiciHeaderValue(value);
    if (single !== undefined) result[name.toLowerCase()] = single;
  }
  return result;
}

function normalizeFetchHeaders(source: {
  get(name: string): string | null;
}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of OBSERVED_HEADERS) {
    const value = source.get(name);
    if (value !== null) result[name] = value;
  }
  return result;
}

/** Executes one HTTP request with either the pluggable fetch or undici. */
export async function sendRequest(
  url: string,
  init: HttpFetchInit,
  config: TransportConfig,
): Promise<TransportResponse> {
  init.signal.throwIfAborted();
  const maxBytes = config.maxBytes;
  if (config.fetch !== undefined) {
    // undici.request (below) never follows redirects. An injected WHATWG fetch
    // follows them by default, which would send the request (with its bearer
    // token, client credentials or mTLS dispatcher) to whatever host the
    // `Location` header names. "manual" hands the 3xx back instead.
    const fetch = config.fetch;
    const response = await waitForSignal(init.signal, () =>
      fetch(url, { ...init, method: init.method.toUpperCase(), redirect: "manual" }),
    );
    let text: string;
    if (maxBytes === undefined) {
      text = await waitForSignal(init.signal, () => response.text());
    } else {
      const length = declaredLength(response.headers.get("content-length"));
      if (length !== undefined && length > maxBytes) {
        // Fetch streams must be canceled to release the connection on early rejection.
        if (response.body instanceof ReadableStream) {
          void response.body.cancel().catch(() => undefined);
        }
        throw new ResponseTooLargeError(maxBytes);
      }
      if (isAsyncIterable(response.body)) {
        const body = response.body;
        text = await waitForSignal(init.signal, () => readCapped(body, maxBytes));
      } else {
        // Adapters without a stream only expose text(): enforce the cap after
        // the fact so an oversized document is still never returned.
        text = await waitForSignal(init.signal, () => response.text());
        if (Buffer.byteLength(text, "utf8") > maxBytes) throw new ResponseTooLargeError(maxBytes);
      }
    }
    init.signal.throwIfAborted();
    return {
      status: response.status,
      headers: normalizeFetchHeaders(response.headers),
      text,
      ...(response.url === undefined ? {} : { url: response.url }),
    };
  }

  // Methods originate from the generated OPERATIONS registry (a fixed set of
  // valid HTTP verbs); the cast bridges the public `string` to undici's union.
  const options: {
    method: Dispatcher.HttpMethod;
    headers: Record<string, string>;
    signal: AbortSignal;
    body?: string;
    dispatcher?: Dispatcher;
  } = {
    method: init.method.toUpperCase() as Dispatcher.HttpMethod,
    headers: { ...init.headers },
    signal: init.signal,
  };
  if (init.body !== undefined) options.body = init.body;
  if (config.dispatcher !== undefined) options.dispatcher = config.dispatcher;

  const response = await undiciRequest(url, options);
  const headers = normalizeUndiciHeaders(response.headers);
  let text: string;
  if (maxBytes === undefined) {
    text = await response.body.text();
  } else {
    const length = declaredLength(headers["content-length"]);
    if (length !== undefined && length > maxBytes) {
      response.body.destroy();
      throw new ResponseTooLargeError(maxBytes);
    }
    text = await readCapped(response.body, maxBytes);
  }
  return { status: response.statusCode, headers, text };
}
