/**
 * IMPROVEMENTS-2026-12 item 4 (security): payload-location fetches must never
 * present the merchant's mTLS client certificate, must honour
 * `allowedLocationHosts`, and must cap the response size.
 *
 * Oracle: the TLS server itself. `req.socket.getPeerCertificate()` returns an
 * empty object when the peer sent no certificate (Node.js `tls` docs), so the
 * assertions read what actually crossed the wire, not SDK state.
 */

import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PixClient } from "../src/client/client.js";
import type { HttpFetch } from "../src/client/types.js";
import { PixJwsError } from "../src/payload/errors.js";
import { testCertificates } from "./mock-server/certs.js";

interface Seen {
  readonly path: string;
  /** Subject CN of the client certificate, or undefined when none was sent. */
  readonly clientCn: string | undefined;
}

const ONE_MIB = 1024 * 1024;

let server: Server;
let port: number;
const seen: Seen[] = [];

beforeAll(async () => {
  const pki = testCertificates();
  server = createServer(
    {
      cert: pki.serverCertPem,
      key: pki.serverKeyPem,
      ca: pki.caCertPem,
      // Ask every client for a certificate but accept connections without one,
      // like a hostile host fishing for the merchant's identity would.
      requestCert: true,
      rejectUnauthorized: false,
    },
    (req, res) => {
      const socket = req.socket;
      if (!(socket instanceof TLSSocket)) throw new Error("expected a TLS socket");
      const peer = socket.getPeerCertificate();
      const cn = Object.keys(peer).length === 0 ? undefined : String(peer.subject.CN);
      seen.push({ path: req.url ?? "", clientCn: cn });
      if (req.url === "/big") {
        // Stream 1 MiB in 16 KiB chunks without a content-length header so
        // the cap must be enforced while reading, not from a declared size.
        res.writeHead(200, { "content-type": "application/jose" });
        const chunk = Buffer.alloc(16 * 1024, 0x61);
        let sent = 0;
        const pump = (): void => {
          while (sent < ONE_MIB) {
            sent += chunk.length;
            if (!res.write(chunk)) {
              res.once("drain", pump);
              return;
            }
          }
          res.end();
        };
        res.on("error", () => undefined);
        pump();
        return;
      }
      res.writeHead(200, { "content-type": "application/jose" });
      res.end("header.payload.signature");
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function mtlsClient(): PixClient {
  const pki = testCertificates();
  return new PixClient({
    // The PSP API host. One server observes both the API path and the
    // location path (IP literal: no DNS, the test certificate has its SAN).
    baseUrl: `https://127.0.0.1:${String(port)}/`,
    clientId: "id",
    clientSecret: "secret",
    retry: false,
    certificate: { cert: pki.clientCertPem, key: pki.clientKeyPem, ca: pki.caCertPem },
    // Location hosts are trusted through their own CA option only.
    payloadLocation: { ca: pki.caCertPem },
  });
}

describe("payload location transport isolation (item 4)", () => {
  it("presents the client certificate on the PSP API path", async () => {
    const client = mtlsClient();
    seen.length = 0;
    // GET /{pixUrlAccessToken} is a spec operation sent through the API
    // transport (skipAuth, so no OAuth round-trip is needed).
    await client.payload.cob("apitoken123");
    expect(seen).toEqual([{ path: "/apitoken123", clientCn: "pix-sdk-br test client" }]);
    await client.close();
  });

  it("does NOT present the client certificate to a location URL, even on the API host", async () => {
    const client = mtlsClient();
    seen.length = 0;
    const text = await client.payload.get(`https://127.0.0.1:${String(port)}/qr/abc`);
    expect(text).toBe("header.payload.signature");
    // Same TLS server that saw the certificate on the API path above.
    expect(seen).toEqual([{ path: "/qr/abc", clientCn: undefined }]);
    await client.close();
  });

  it("does not inherit certificate.ca for location hosts", async () => {
    const pki = testCertificates();
    const client = new PixClient({
      baseUrl: `https://127.0.0.1:${String(port)}/`,
      clientId: "id",
      clientSecret: "secret",
      retry: false,
      certificate: { cert: pki.clientCertPem, key: pki.clientKeyPem, ca: pki.caCertPem },
    });
    seen.length = 0;
    // The test CA is trusted for the API, but not for locations (no
    // payloadLocation.ca): the system trust store rejects the server.
    await expect(
      client.payload.get(`https://127.0.0.1:${String(port)}/qr/untrusted`),
    ).rejects.toMatchObject({ code: "LOCATION_FETCH_FAILED" });
    expect(seen).toEqual([]);
    await client.close();
  });

  it("aborts a 1 MiB location body with LOCATION_FETCH_FAILED (default 64 KiB cap)", async () => {
    const client = mtlsClient();
    const error: unknown = await client.payload
      .get(`https://127.0.0.1:${String(port)}/big`)
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PixJwsError);
    expect(error).toMatchObject({ code: "LOCATION_FETCH_FAILED" });
    expect(String((error as PixJwsError).cause)).toMatch(/65536-byte limit/);
    await client.close();
  });

  it("honours a per-call maxPayloadBytes", async () => {
    const client = mtlsClient();
    await expect(
      client.payload.get(`https://127.0.0.1:${String(port)}/qr/small`, { maxPayloadBytes: 10 }),
    ).rejects.toMatchObject({ code: "LOCATION_FETCH_FAILED" });
    // "header.payload.signature" is 24 bytes, under a 24-byte cap.
    await expect(
      client.payload.get(`https://127.0.0.1:${String(port)}/qr/small`, { maxPayloadBytes: 24 }),
    ).resolves.toBe("header.payload.signature");
    await client.close();
  });
});

describe("allowedLocationHosts enforcement (item 4)", () => {
  function fetchSpy(): { fetch: HttpFetch; urls: string[]; dispatchers: unknown[] } {
    const urls: string[] = [];
    const dispatchers: unknown[] = [];
    const fetch: HttpFetch = (url, init) => {
      urls.push(url);
      dispatchers.push(init.dispatcher);
      return Promise.resolve({
        status: 200,
        headers: { get: () => null },
        text: () => Promise.resolve("jws"),
      });
    };
    return { fetch, urls, dispatchers };
  }

  function client(fetch: HttpFetch): PixClient {
    return new PixClient({
      baseUrl: "https://api.psp.example/v2/",
      clientId: "id",
      clientSecret: "secret",
      retry: false,
      fetch,
    });
  }

  it.each([
    "https://evil.example/qr/abc",
    "evil.example/qr/abc",
    "https://api.psp.example.evil.example/qr/abc",
  ])("rejects non-listed host %s before any network I/O", async (location) => {
    const spy = fetchSpy();
    const sdk = client(spy.fetch);
    await expect(sdk.payload.get(location)).rejects.toMatchObject({
      code: "LOCATION_URL_HOST_MISMATCH",
    });
    await expect(
      sdk.payload.get(location, { allowedLocationHosts: ["pay.psp.example"] }),
    ).rejects.toMatchObject({ code: "LOCATION_URL_HOST_MISMATCH" });
    expect(spy.urls).toEqual([]);
    await sdk.close();
  });

  it("implicitly allows the API base host and listed hosts (case-insensitive)", async () => {
    const spy = fetchSpy();
    const sdk = client(spy.fetch);
    await sdk.payload.get("api.psp.example/qr/1");
    await sdk.payload.get("https://PAY.psp.example/qr/2", {
      allowedLocationHosts: "pay.PSP.example",
    });
    expect(spy.urls).toEqual(["https://api.psp.example/qr/1", "https://pay.psp.example/qr/2"]);
    await sdk.close();
  });

  it("never hands the API dispatcher to an injected fetch for location URLs", async () => {
    const spy = fetchSpy();
    const sentinel = { close: () => Promise.resolve() };
    const sdk = new PixClient({
      baseUrl: "https://api.psp.example/v2/",
      clientId: "id",
      clientSecret: "secret",
      retry: false,
      fetch: spy.fetch,
      // A user-supplied (e.g. mTLS) dispatcher used for API calls.
      dispatcher: sentinel as never,
    });
    await sdk.payload.cob("tok");
    await sdk.payload.get("api.psp.example/qr/1");
    expect(spy.dispatchers).toEqual([sentinel, undefined]);
    await sdk.close();
  });

  it("rejects a malformed allowedLocationHosts entry", async () => {
    const spy = fetchSpy();
    const sdk = client(spy.fetch);
    await expect(
      sdk.payload.get("https://pay.psp.example/qr/1", {
        allowedLocationHosts: ["https://pay.psp.example/"],
      }),
    ).rejects.toMatchObject({ code: "LOCATION_URL_HOST_MISMATCH" });
    expect(spy.urls).toEqual([]);
    await sdk.close();
  });
});
