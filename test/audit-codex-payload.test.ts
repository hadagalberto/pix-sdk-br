import { createHash, createPrivateKey, sign, X509Certificate } from "node:crypto";
import { expect, it, vi } from "vitest";
import { PixClient } from "../src/client/client.js";
import { createDynamicBrCode } from "../src/payload/brcode.js";
import { parseBrCode } from "../src/payload/brcode-parse.js";
import { verifyJws, type JwsFetch } from "../src/payload/jws.js";
import { testCertificates } from "./mock-server/certs.js";
import { MANUAL_DYNAMIC, withCrc } from "./brcode-oracle.js";

const location = "https://localhost/qr/opaque-token";
const jku = "https://localhost/keys";
const expectedPayload = {
  calendario: {
    criacao: "2026-12-01T12:30:00Z",
    apresentacao: "2026-12-01T12:40:00Z",
    expiracao: 3600,
  },
  txid: "0123456789ABCDEFGHIJKLMNOP",
  revisao: 0,
  status: "ATIVA",
  chave: "7d9f0335-8dcc-4054-9bf9-0dbd61d36906",
  valor: { original: "9.99" },
};

function profile() {
  const certificates = testCertificates();
  const leaf = new X509Certificate(certificates.serverCertPem);
  const authority = new X509Certificate(certificates.caCertPem);
  const thumbprint = createHash("sha256").update(leaf.raw).digest("base64url");
  const parameters = { alg: "RS256", jku, kid: "cert-one", "x5t#S256": thumbprint };
  const jwk = {
    ...leaf.publicKey.export({ format: "jwk" }),
    kid: "cert-one",
    key_ops: ["verify"],
    "x5t#S256": thumbprint,
    x5c: [leaf.raw.toString("base64"), authority.raw.toString("base64")],
  };
  const privateKey = createPrivateKey(certificates.serverKeyPem);
  const compact = (header: unknown, payload = Buffer.from(JSON.stringify(expectedPayload))) => {
    const protectedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
    const input = protectedHeader + "." + payload.toString("base64url");
    return input + "." + sign("sha256", Buffer.from(input), privateKey).toString("base64url");
  };
  return { parameters, jwk, compact, certificates, authority, leaf };
}

function client(jws: string) {
  return new PixClient({
    baseUrl: "https://localhost/api",
    clientId: "example",
    clientSecret: "local",
    fetch: () => Promise.resolve(new Response(jws)),
  });
}

const keys =
  (jwk: unknown): JwsFetch =>
  () =>
    Promise.resolve({ status: 200, text: () => Promise.resolve(JSON.stringify({ keys: [jwk] })) });

it("fetch returns a verified Pix payload with a certificate-bound JWK", async () => {
  const { parameters, jwk, compact, certificates } = profile();
  // BCB Manual de Seguran?a do SFN v6.00, volume II, ??4.2?4.3: select by kid,
  // match the thumbprint and JWK public key to the leaf, then validate the chain and signature.
  const sdk = client(compact(parameters));
  const verified = await sdk.payload.fetch(location, {
    keyFetch: keys(jwk),
    trustedCa: certificates.caCertPem,
  });
  expect(verified.payloadKind).toBe("cob");
  expect(verified.payload).toEqual(expectedPayload);
  expect(verified.keySource.certificate?.subject).toBe("CN=localhost");
  expect(await sdk.payload.get(location)).toBe(compact(parameters));
});

it("requires both the JWK thumbprint and its signing certificate", async () => {
  const { parameters, jwk, compact, certificates } = profile();
  const sdk = client(compact(parameters));
  const verify = (document: unknown) =>
    sdk.payload.fetch(location, {
      keyFetch: keys(document),
      trustedCa: certificates.caCertPem,
    });
  // SFN ??4.2?4.3. A missing chain or a different thumbprint cannot identify the leaf.
  await expect(verify({ ...jwk, x5c: undefined })).rejects.toMatchObject({ code: "INVALID_KEY" });
  await expect(verify({ ...jwk, "x5t#S256": "different-thumbprint" })).rejects.toMatchObject({
    code: "INVALID_KEY",
  });
  await expect(
    verify({ ...jwk, ...profile().authority.publicKey.export({ format: "jwk" }) }),
  ).rejects.toMatchObject({ code: "INVALID_KEY" });
});

it("rejects unsupported critical JOSE parameters, invalid UTF-8 and noncanonical base64url", async () => {
  const { parameters, jwk, compact, certificates } = profile();
  const keyFetch = vi.fn(keys(jwk));
  // RFC 7515 ??4.1.11 and 5.2, RFC 4648 ?3.5, RFC 8259 ?8.1.
  await expect(
    verifyJws(compact({ ...parameters, crit: ["example"], example: true }), {
      locationUrl: location,
      keyFetch,
    }),
  ).rejects.toMatchObject({ code: "INVALID_HEADER" });
  await expect(verifyJws("e30.e30.A", { locationUrl: location, keyFetch })).rejects.toMatchObject({
    code: "UNSUPPORTED_ALG",
  });
  const header = Buffer.from(JSON.stringify(parameters)).toString("base64url");
  await expect(
    verifyJws(header + ".e30.A", { locationUrl: location, keyFetch }),
  ).rejects.toMatchObject({
    code: "INVALID_BASE64URL",
  });
  expect(keyFetch).not.toHaveBeenCalled();
  const invalidUtf8 = Buffer.concat([
    Buffer.from('{"note":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]);
  await expect(
    verifyJws(compact(parameters, invalidUtf8), {
      locationUrl: location,
      keyFetch,
      trustedCa: certificates.caCertPem,
      payloadSchema: false,
    }),
  ).rejects.toMatchObject({ code: "INVALID_PAYLOAD" });
});

it("rejects a mismatch between the requested location and the adapter's final URL", async () => {
  const sdk = new PixClient({
    baseUrl: "https://psp.example.test",
    clientId: "example",
    clientSecret: "local",
    fetch: () =>
      Promise.resolve({
        status: 200,
        url: "https://psp.example.test:444/qr/document",
        headers: new Headers(),
        text: () => Promise.resolve("document"),
      }),
  });
  // Different HTTPS ports are different origins (RFC 9110 ?4.3.1).
  await expect(sdk.payload.get("https://psp.example.test/qr/document")).rejects.toMatchObject({
    code: "LOCATION_URL_HOST_MISMATCH",
  });
});

it("resolves a scheme-less QR location with an explicit HTTPS port", async () => {
  const requested = vi.fn((url: string) =>
    Promise.resolve({
      status: 200,
      url,
      headers: new Headers(),
      text: () => Promise.resolve("document"),
    }),
  );
  const sdk = new PixClient({
    baseUrl: "https://psp.example.test",
    clientId: "example",
    clientSecret: "local",
    fetch: requested,
  });
  // BCB Iniciação do Pix §2.5.2: prepend HTTPS to the location. RFC 3986 §3.2.3 defines the port.
  await expect(sdk.payload.get("psp.example.test:8443/qr/document")).resolves.toBe("document");
  expect(requested).toHaveBeenCalledExactlyOnceWith(
    "https://psp.example.test:8443/qr/document",
    expect.anything(),
  );
});

it("rejects malformed dynamic BR Code fields even when the CRC is correct", () => {
  // Manual de Padr?es para Inicia??o do Pix, ??2.5.2 and 2.7.2, using its dynamic
  // vector and the independent table-driven CRC routine.
  const body = MANUAL_DYNAMIC.slice(0, -8);
  expect(parseBrCode(MANUAL_DYNAMIC)).toMatchObject({ kind: "dynamic", txid: "***" });
  expect(() => parseBrCode(withCrc(body.replace("0503***", "0503ABC")))).toThrow(/dynamic BR Code/);
  expect(() => parseBrCode(withCrc(body.replace("5802BR", "54049.995802BR")))).toThrow(
    /dynamic BR Code/,
  );
  expect(() =>
    createDynamicBrCode({
      location: "pix.example.test:99999/abc",
      merchantName: "Loja",
      merchantCity: "Brasilia",
    }),
  ).toThrow(TypeError);
});
