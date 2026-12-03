/**
 * Review finding (2026-12, low, security): location fetches claimed to "never
 * follow redirects", but an injected `fetch` received an `init` without a
 * `redirect` field, so the WHATWG default (`follow`) applied. The request to
 * the redirect target was sent before the post-hoc final-URL host check ran.
 *
 * Oracle: a second, real HTTP server (the redirect target). It records every
 * request it receives, so the assertions read what crossed the wire, not SDK
 * state. The origin server answers 302/307 with a `Location` on the same
 * hostname but another port: the final-URL *hostname* check cannot tell the
 * two apart, so only a transport that does not follow passes.
 *
 * A control case shows the setup is not vacuous: plain `fetch` with its
 * default `redirect: "follow"` does reach the target.
 */

import { generateKeyPairSync, sign } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fetch as undiciFetch } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PixClient } from "../src/client/client.js";
import { PixApiError, PixAuthError } from "../src/client/errors.js";
import type { HttpFetch } from "../src/client/types.js";
import { PixJwsError } from "../src/payload/errors.js";
import { verifyJws, type JwsFetch } from "../src/payload/jws.js";

const TXID = "a".repeat(30);

let origin: Server;
let target: Server;
let originPort: number;
let targetPort: number;
/** Requests the redirect target received. Must stay empty in every SDK case. */
const targetHits: string[] = [];
/** When true, the origin's token endpoint answers 307 instead of a token. */
let redirectToken = false;

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

function redirect(res: ServerResponse, status: number, path: string): void {
  res.writeHead(status, { location: `http://127.0.0.1:${String(targetPort)}${path}` });
  res.end();
}

beforeAll(async () => {
  target = createServer((req: IncomingMessage, res: ServerResponse) => {
    targetHits.push(`${req.method ?? ""} ${req.url ?? ""}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ access_token: "stolen", expires_in: 3600, txid: TXID }));
  });
  origin = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? "";
    if (url.endsWith("/oauth/token")) {
      if (redirectToken) {
        // 307 keeps the method and body: following it would re-POST the
        // client credentials to the target.
        redirect(res, 307, "/token");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "token", expires_in: 3600 }));
      return;
    }
    const hops: Record<string, string> = {
      "/keys/jwks.json": "/internal-keys",
      "/qr/loc": "/internal",
    };
    const hop = url.startsWith("/v2/cob/") ? "/internal-api" : hops[url];
    if (hop !== undefined) {
      redirect(res, 302, hop);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  targetPort = await listen(target);
  originPort = await listen(origin);
});

afterAll(async () => {
  await close(origin);
  await close(target);
});

beforeEach(() => {
  targetHits.length = 0;
  redirectToken = false;
});

// Typical adapters: forward the SDK's init to the platform fetch. The API
// dispatcher's type comes from `undici` and does not match the fetch typings;
// these servers need none, so it is dropped and everything else, `redirect`
// included, is forwarded.
const globalFetch: HttpFetch = (url, { dispatcher: _dispatcher, ...init }) => fetch(url, init);
const undiciAdapter: HttpFetch = (url, { dispatcher: _dispatcher, ...init }) =>
  undiciFetch(url, init);

function makeClient(options: {
  readonly fetch?: HttpFetch;
  readonly locationFetch?: HttpFetch;
}): PixClient {
  return new PixClient({
    baseUrl: `http://127.0.0.1:${String(originPort)}/v2/`,
    clientId: "id",
    clientSecret: "secret",
    retry: false,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.locationFetch === undefined
      ? {}
      : { payloadLocation: { fetch: options.locationFetch } }),
  });
}

function locationUrl(): string {
  return `http://127.0.0.1:${String(originPort)}/qr/loc`;
}

const LOCATION_OPTIONS = {
  allowedLocationHosts: ["127.0.0.1"],
  insecureAllowHttpLocationForTesting: true,
} as const;

describe("redirect test setup (control)", () => {
  it("plain fetch with the default redirect mode does reach the target", async () => {
    const response = await fetch(locationUrl());
    await response.text();
    expect(targetHits).toEqual(["GET /internal"]);
  });
});

describe("payload locations never follow redirects", () => {
  it.each([
    ["the built-in transport", {}],
    ["a client-wide global fetch", { fetch: globalFetch }],
    ["a client-wide undici fetch", { fetch: undiciAdapter }],
    ["payloadLocation.fetch", { locationFetch: globalFetch }],
  ] as const)("with %s: the target receives no request", async (_name, transport) => {
    const sdk = makeClient(transport);
    const failure = await sdk.payload.get(locationUrl(), LOCATION_OPTIONS).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PixJwsError);
    expect(failure).toMatchObject({ code: "LOCATION_FETCH_FAILED" });
    expect((failure as Error).message).toMatch(/redirect/i);
    expect(targetHits).toEqual([]);
    await sdk.close();
  });

  it("passes redirect: manual to the injected fetch", async () => {
    const modes: unknown[] = [];
    const sdk = makeClient({
      fetch: (url, init) => {
        modes.push(init.redirect);
        return globalFetch(url, init);
      },
    });
    await sdk.payload.get(locationUrl(), LOCATION_OPTIONS).catch(() => undefined);
    expect(modes).toEqual(["manual"]);
    await sdk.close();
  });
});

describe("API and OAuth calls never follow redirects", () => {
  it.each([
    ["the built-in transport", {}],
    ["a client-wide global fetch", { fetch: globalFetch }],
    ["a client-wide undici fetch", { fetch: undiciAdapter }],
  ] as const)("with %s: an API 302 is an error, not a hop", async (_name, transport) => {
    const sdk = makeClient(transport);
    const failure = await sdk.cob.get(TXID).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PixApiError);
    expect(failure).toMatchObject({ status: 302 });
    expect(targetHits).toEqual([]);
    await sdk.close();
  });

  it.each([
    ["the built-in transport", {}],
    ["a client-wide global fetch", { fetch: globalFetch }],
  ] as const)(
    "with %s: a 307 from the token endpoint does not re-post the credentials",
    async (_name, transport) => {
      redirectToken = true;
      const sdk = makeClient(transport);
      const failure = await sdk.cob.get(TXID).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(PixAuthError);
      expect(failure).toMatchObject({ status: 307 });
      expect(targetHits).toEqual([]);
      await sdk.close();
    },
  );
});

describe("JWS key documents never follow redirects with an injected keyFetch", () => {
  it("the target receives no request", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const encode = (value: unknown): string =>
      Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
    const header = encode({
      alg: "RS256",
      jku: `http://127.0.0.1:${String(originPort)}/keys/jwks.json`,
      kid: "k1",
    });
    const body = encode({ txid: TXID });
    const signature = sign("sha256", Buffer.from(`${header}.${body}`), keys.privateKey);
    const jws = `${header}.${body}.${signature.toString("base64url")}`;
    // A typical adapter: forwards the SDK's init to the platform fetch.
    const keyFetch: JwsFetch = async (url, init) => {
      const response = await fetch(url, init);
      return { status: response.status, url: response.url, text: () => response.text() };
    };

    await expect(
      verifyJws(jws, {
        keyFetch,
        allowedKeyHosts: ["127.0.0.1"],
        insecureAllowHttpKeyUrlForTesting: true,
        payloadSchema: false,
      }),
    ).rejects.toBeInstanceOf(PixJwsError);
    expect(targetHits).toEqual([]);
  });
});
