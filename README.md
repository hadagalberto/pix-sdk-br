# pix-sdk-br

[![npm version](https://img.shields.io/npm/v/pix-sdk-br)](https://www.npmjs.com/package/pix-sdk-br)

PSP-agnostic, fully typed TypeScript SDK for the **standard Pix API published by Banco Central do Brasil**
(the BCB's official OpenAPI "API Pix" `2.11.0-rc1`, repository [`bacen/pix-api`](https://github.com/bacen/pix-api)).

Every Brazilian PSP that implements the standard Pix API — Efí, Inter, Sicoob, Banco do Brasil, Itaú,
Santander, Sicredi, … — exposes this same contract, differing only in base URL, OAuth details and mTLS
configuration. This project is **one SDK for all of them**, generated directly from the official spec.

> **Status:** pinned-spec pipeline, full code generation, the core client, webhook
> parsing/adapters, JWS payload verification, BR Code generation and parsing **and evidence-backed
> PSP presets** are in place. The package is published to npm as `pix-sdk-br`. The client speaks mTLS (PFX or PEM) over undici, caches OAuth2
> client-credentials tokens with single-flight refresh, retries idempotent calls with
> backoff/jitter/`Retry-After`, honours timeouts/`AbortSignal`, parses RFC 7807 errors and validates
> requests before sending. Examples under `examples/` are type-checked in CI.

---

## Installation

Node.js **22 or newer** is required. Install from npm:

```bash
npm install pix-sdk-br
```

You can also install from the repository or from a local clone:

```bash
npm install github:hadagalberto/pix-sdk-br
# or, from a checkout of this repository:
npm install ../pix-sdk-br
```

`dist/` is not committed. On a git install npm runs the package's `prepare` script, which builds
`dist/` from the committed sources (npm installs the build tools for that step only). The build does
not need the OpenAPI spec. Recent npm versions list this `prepare` step under `npm install-scripts`;
if your configuration blocks install scripts, approve it with `npm install-scripts approve pix-sdk-br`
or install from a local clone after running `npm run build` there. The npm package ships a prebuilt
`dist/` and needs no build step.

The SDK is ESM + CJS with bundled type declarations:

```ts
import { PixClient as EsmPixClient, createDynamicBrCode } from "pix-sdk-br";
const { PixClient } = require("pix-sdk-br");
```

`express` and `fastify` are **optional peers** — install one only if you use the matching webhook
adapter (`npm i express` or `npm i fastify`). Runtime dependencies are limited to `undici`.

To build or read BR Codes in a browser, an edge runtime or React Native, import from
`pix-sdk-br/brcode`. That entry has no Node.js imports and does not load the HTTP client (about 6 KB
minified for the two builders). The package is marked `"sideEffects": false` and ships separate
type declarations for `import` and `require`.

---

## What is in the box today

| Piece                 | Location                                    | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pinned spec pipeline  | `spec/spec.lock.json`, `npm run spec:fetch` | Downloads the spec at a pinned upstream commit and verifies its SHA-256. The YAML is intentionally **not committed** (upstream ships no license file); generated code derived from it is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Code generator        | `scripts/generate.ts` (`npm run generate`)  | Fails-loud codegen: types for **every** schema (with the upstream pt-BR descriptions as TSDoc), per-operation request/response types, the `OPERATIONS` runtime registry, runtime validators (constraint IR) for every schema, request body and parameter set, plus the spec's official example payloads as data. Output is committed under `src/generated/` and a test regenerates byte-identical files to catch drift.                                                                                                                                                                                                                                  |
| Validation engine     | `src/validation/engine.ts`                  | Hand-written evaluator for the generated constraint IR: types, enums, patterns, lengths, RFC 3339 `date`/`date-time`, `uri`, numeric bounds, arrays (`minItems`/`maxItems`/`uniqueItems`), `allOf`/`oneOf`/`anyOf`, required properties and nested issue paths.                                                                                                                                                                                                                                                                                                                                                                                          |
| Generated API surface | `src/generated/`                            | `schemas.ts` (types), `validators.ts` (one validator per schema/request body), `operations.ts` (per-operation path/query/body/response types, parameter validators, `OPERATIONS` + `paramValidators` registries), `examples.ts` (official example payloads), `contracts.ts` (OpenAPI → JSON Schema contracts for ajv), `scopes.ts` (OAuth2 scopes), `meta.ts` (provenance + errata).                                                                                                                                                                                                                                                                     |
| Core client           | `src/client/`                               | `PixClient` with typed resource namespaces (`cob`, `cobv`, `lotecobv`, `loc`, `locrec`, `pix.devolucao`, `webhook*`, `rec`, `solicrec`, `cobr` + retentativa, `payload`) and `listAll` async iterators for every paginated list, undici transport with PFX/PEM mTLS, OAuth2 token cache (single-flight + proactive expiry), idempotent retries, timeouts/`AbortSignal`, RFC 7807 error hierarchy, client-side validation, logger hook and a pluggable `fetch` adapter.                                                                                                                                                                                   |
| Webhooks              | `src/webhooks/`, `pix-sdk-br/webhooks/*`    | `parseWebhook(body)` with discriminated, schema-validated results for `pix`, `rec`, `cobr`, `cob` and `cobv` callbacks; Node `http`, Express and Fastify adapters (optional peers) with configurable PSP path-suffix handling.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Signed payload / QR   | `src/payload/`                              | `client.payload.fetch(location)` fetches a location JWS and verifies RS256/ES256/PS256 with `x5u`/`jku`/`x5c` keys using Node `crypto` (chain, validity and hostname checks) before validating the typed payload. `createStaticBrCode`, `createDynamicBrCode` and `createCompositeBrCode` build the copy-paste/QR string and `parseBrCode` validates one (CRC16/CCITT-FALSE, every BCB manual vector covered).                                                                                                                                                                                                                                           |
| Helpers               | `src/money.ts`, `src/txid.ts`               | Safe integer-cent conversions for the API's `"10.00"` decimal strings, and spec-conformant random txid generation (`[a-zA-Z0-9]{26,35}`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Mock Pix API          | `test/mock-server/`                         | HTTPS + mTLS server with locally generated CA/server/client certs (`node-forge`), OAuth2 client-credentials endpoint, in-memory state for every resource family (cob, cobv, lotecobv, loc, locrec, pix, devolucao, rec, solicrec, cobr, retentativa, webhooks, payload tokens), spec-schema-repaired responses, RFC 7807 errors with `violacoes`, and injectable 429/503/token faults with `Retry-After`.                                                                                                                                                                                                                                                |
| PSP presets           | `src/presets.ts`                            | Endpoint presets only for PSPs whose production + sandbox base URLs and token URLs are confirmed in official public developer docs (source URLs and verification date in code). Currently Efí and Inter; the other five PSPs are documented with manual-configuration guidance instead of invented URLs.                                                                                                                                                                                                                                                                                                                                                 |
| Examples              | `examples/`                                 | Runnable create-cob + BR Code and Fastify webhook receiver examples, type-checked in CI (`npm run typecheck:examples`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Test suite            | `test/`                                     | Engine units, spec-vs-generated coverage proofs (every path/operation/schema/request body/parameter/response/scope/example), ajv contract tests validating every request and response of every operation against the OpenAPI schemas (including decoded `application/jose` payloads), constraint-type enforcement with valid + invalid vectors, errata behaviour, generator guard rails (drift fails loudly), pagination/payload/resource units, PSP preset vectors (known-valid and known-invalid), mTLS + OAuth + fault-injection integration against the mock server, and an end-to-end `spec:fetch` integration test. Coverage ≥ 90% lines enforced. |
| CI                    | `.github/workflows/ci.yml`                  | Node 22/24/26 × Ubuntu/Windows plus Node 24 on macOS: fetch pinned spec → format → lint → typecheck → typecheck examples → build → test with coverage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Quick tour

```ts
import {
  validateCobSolicitada,
  validatePutCobTxidPath,
  requestBodyExamples,
  type CobSolicitada,
  type PutCobTxidResponse,
} from "pix-sdk-br";

// Validate a request body before it ever leaves your process.
const result = validateCobSolicitada({
  calendario: { expiracao: 3600 },
  devedor: { cpf: "12345678909", nome: "Francisco da Silva" },
  valor: { original: "37.00" },
  chave: "5f84a4c5-c5cb-4599-9f13-7eb4d419dacc",
});
if (!result.ok) {
  for (const issue of result.issues) console.error(`${issue.path}: ${issue.message}`);
}

// Validate path/query parameters per operation.
const params = validatePutCobTxidPath({ txid: "7978c0c97ea847e78e8849634473c1f1" });

// The spec's official payloads are shipped as data — handy for your own mocks/tests.
const exampleBodies = requestBodyExamples.CobBody;
```

For JSON input, malformed data produces `{ ok: false, issues: [...] }`
with precise paths (`valor.retirada.saque.valor`, `pix[0].devolucoes[1].status`) and up to 100 reported issues.

### Using the client

```ts
import { PixClient, PixApiError, PixValidationError, generateTxid } from "pix-sdk-br";
import { readFileSync } from "node:fs";

const client = new PixClient({
  baseUrl: "https://pix.psp.example.com",
  clientId: process.env.PIX_CLIENT_ID!,
  clientSecret: process.env.PIX_CLIENT_SECRET!,
  certificate: {
    pfx: readFileSync("certificate.pfx"),
    passphrase: process.env.PIX_CERT_PASSPHRASE!,
  },
  scopes: ["cob.read", "cob.write"],
  timeoutMs: 15_000,
  retry: { maxAttempts: 3 }, // idempotent calls only
  logger: {
    warn: (message, context) => console.warn(message, context),
  },
});

// A generated txid makes PUT /cob/{txid} safely idempotent.
const txid = generateTxid();
try {
  await client.cob.createWithTxid(txid, {
    calendario: { expiracao: 3600 },
    valor: { original: "37.00" },
    chave: "5f84a4c5-c5cb-4599-9f13-7eb4d419dacc",
  });
  await client.cob.get(txid);
} catch (error) {
  if (error instanceof PixValidationError) console.error(error.fieldPaths);
  else if (error instanceof PixApiError) console.error(error.status, error.violations);
  throw error;
} finally {
  await client.close();
}
```

`certificate` also accepts `{ cert, key, ca? }` PEM material. Pass `fetch` (and an optional
undici `dispatcher`) to run the client on Bun/Deno or to supply your own transport. The SDK calls
an injected `fetch` with `redirect: "manual"` and never follows a 3xx (API, OAuth and location
calls alike, as the built-in undici transport does); forward that field to the platform `fetch`.
Every resource method accepts `{ signal, timeoutMs }` for per-call cancellation.

### PSP presets

A preset exists **only** for a PSP whose official, public developer documentation states all three
of: production base URL, sandbox base URL, and OAuth token URL (for both environments). Each entry
in `src/presets.ts` carries its source URL(s) and the date it was verified — no URL is inferred from
another SDK or forum post.

| PSP   | Environment | Base URL                                           | Token URL                                                  | Official source                                                                                                                                                                                              | Verified   |
| ----- | ----------- | -------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| Efí   | sandbox     | `https://pix-h.api.efipay.com.br/v2`               | `https://pix-h.api.efipay.com.br/oauth/token`              | [Credenciais](https://dev.efipay.com.br/docs/api-pix/credenciais/) "Rotas base" + `POST /oauth/token`; [Cobranças imediatas](https://dev.efipay.com.br/docs/api-pix/cobrancas-imediatas) `PUT /v2/cob/:txid` | 2026-12-03 |
| Efí   | production  | `https://pix.api.efipay.com.br/v2`                 | `https://pix.api.efipay.com.br/oauth/token`                | [Credenciais](https://dev.efipay.com.br/docs/api-pix/credenciais/) "Rotas base" + `POST /oauth/token`; [Cobranças imediatas](https://dev.efipay.com.br/docs/api-pix/cobrancas-imediatas) `PUT /v2/cob/:txid` | 2026-12-03 |
| Inter | sandbox     | `https://cdpj-sandbox.partners.uatinter.co/pix/v2` | `https://cdpj-sandbox.partners.uatinter.co/oauth/v2/token` | [Pix OpenAPI](https://developers.inter.co/redocusaurus/swagger-api-pix-automatico-yaml.yaml) + [OAuth OpenAPI](https://developers.inter.co/redocusaurus/swagger-token-yaml.yaml) `servers`                   | 2026-11-20 |
| Inter | production  | `https://cdpj.partners.bancointer.com.br/pix/v2`   | `https://cdpj.partners.bancointer.com.br/oauth/v2/token`   | [Pix OpenAPI](https://developers.inter.co/redocusaurus/swagger-api-pix-automatico-yaml.yaml) + [OAuth OpenAPI](https://developers.inter.co/redocusaurus/swagger-token-yaml.yaml) `servers`                   | 2026-11-20 |

```ts
import { readFileSync } from "node:fs";
import { PixClient, isPspId, presetClientOptions, parsePspEnvironment } from "pix-sdk-br";

const psp = process.env["PIX_PSP"] ?? "efi";
if (!isPspId(psp)) throw new Error(`unsupported PSP: ${psp}`);
const environment = parsePspEnvironment(process.env["PIX_ENV"] ?? "sandbox");

const client = new PixClient({
  ...presetClientOptions(psp, environment, {
    clientId: process.env["PIX_CLIENT_ID"]!,
    clientSecret: process.env["PIX_CLIENT_SECRET"]!,
  }),
  certificate: { pfx: readFileSync("certificate.p12"), passphrase: "" },
});
```

`presetClientOptions` fills `baseUrl`, `oauth.tokenUrl` and (where officially documented) the
default scopes. Credentials and certificates are never part of a preset. Note that Inter requires
the `pix/v2` path in `baseUrl` and uses a different OAuth host family (`oauth/v2`) from its Pix host.

The other PSPs from the brief were researched but cannot be preset without publishing invented
endpoints. Configure them manually with the values from your developer portal:

| PSP             | Official portal consulted                                                                  | Why no preset                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Sicoob          | [Portal Developers](https://developers.sicoob.com.br/portal/)                              | Public docs require login for the Pix API hosts/token URL; the sandbox uses a static portal token, not a documented OAuth token endpoint.    |
| Banco do Brasil | [API Pix](https://www.bb.com.br/site/developers/api-pix/)                                  | The public page describes the product but not the concrete production/homologação API and OAuth hostnames (login-gated guides).              |
| Itaú            | [Autenticação mTLS](https://devportal.itau.com.br/autenticacao-documentacao)               | The public auth guide gives the STS token host but says each API's production base URL is in the login-gated catalog; sandbox is non-OAuth.  |
| Santander       | [API Pix reference](https://developer.santander.com.br/api/documentacao/pix)               | The Pix reference is not publicly retrievable without portal authentication, so the production/sandbox hosts cannot be confirmed.            |
| Sicredi         | [Getting started — Pix](https://developers.sicredi.com.br/public/docs/getting-started-pix) | Production URLs are public, but the docs explicitly state that homologação base/token URLs are supplied by the Sicredi team on access grant. |

```ts
import { readFileSync } from "node:fs";
import { PixClient } from "pix-sdk-br";

// Manual configuration for a PSP without a preset.
const client = new PixClient({
  baseUrl: process.env["PIX_BASE_URL"]!,
  clientId: process.env["PIX_CLIENT_ID"]!,
  clientSecret: process.env["PIX_CLIENT_SECRET"]!,
  oauth: { tokenUrl: process.env["PIX_TOKEN_URL"]! },
  certificate: {
    cert: readFileSync("client-cert.pem"),
    key: readFileSync("client-key.pem"),
    ca: readFileSync("psp-ca.pem"),
  },
});
```

### Webhooks

`parseWebhook` validates callback payloads against the generated spec schemas and returns a
discriminated result:

```ts
import { parseWebhook, parseWebhookOrThrow } from "pix-sdk-br";

const result = parseWebhook(requestBody);
if (!result.ok) {
  console.error(result.issues); // { code, path, message }[]
} else if (result.kind === "pix") {
  for (const pix of result.data.pix ?? []) console.log(pix.endToEndId);
}
// parseWebhookOrThrow(body) throws PixWebhookError instead.
```

Adapters live on optional peer subpath exports (`express` and `fastify` are **not** required to
install the SDK):

```ts
// Node https with mTLS — a plain http.createServer() would accept anonymous callbacks.
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { createNodeWebhookHandler, isMtlsAuthorized } from "pix-sdk-br/webhooks/node";

createServer(
  {
    pfx: readFileSync("webhook.p12"),
    passphrase: process.env["WEBHOOK_PASSPHRASE"],
    ca: readFileSync("psp-ca.pem"),
    requestCert: true,
    rejectUnauthorized: true,
  },
  createNodeWebhookHandler({
    authorize: isMtlsAuthorized,
    path: { basePath: "/webhook", pathSuffix: "strip" },
    onWebhook: (event) => console.log(event.kind, event.data),
  }),
).listen(443);

// Express: use express.json() and mount expressWebhook on both /webhook and /webhook/pix.
// Fastify: register the same fastifyWebhook handler on both routes.
```

**Authentication is your responsibility.** The adapters ship with no `authorize`
hook, so they accept any caller that reaches the route. Configure `authorize`
(and terminate mTLS in the server or a proxy that rejects invalid client
certificates) before exposing a webhook endpoint. When `authorize` is set, an
unauthenticated caller gets `401`; without it, `422` responses omit field-level
validation details so they cannot be used to probe unauthenticated endpoints.

**PSP path-suffix quirk.** The BCB callbacks are registered as `{webhookUrl}/pix`, so a PSP often
calls `/webhook/pix` even though you registered `/webhook`. `path.pathSuffix` controls this:
`"strip"` (default) removes a trailing `pix`/`rec`/`cob`/`cobv`/`cobr` before matching, `"reject"`
returns 404/`next()` for suffixed paths, and `"ignore"` keeps them. Use `path.suffixes` for custom
vocabularies and `path.basePath` to restrict which paths are accepted. Node returns 405 for
non-POST, 422 for invalid payloads and 413 for oversized bodies.

#### mTLS-protected webhook endpoints

Pix webhooks are normally called over mutual TLS: the PSP presents its client certificate and your
endpoint validates it against the PSP CA. Verification belongs at the transport layer — the SDK never
touches the TLS handshake, so pass the authenticated request/response through unchanged and the body
arrives intact:

```ts
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { createNodeWebhookHandler, isMtlsAuthorized } from "pix-sdk-br/webhooks/node";

createServer(
  {
    pfx: readFileSync("webhook.p12"),
    passphrase: process.env["WEBHOOK_CERT_PASSPHRASE"],
    ca: readFileSync("psp-ca.pem"),
    requestCert: true,
    rejectUnauthorized: true,
  },
  createNodeWebhookHandler({
    authorize: isMtlsAuthorized, // checks req.socket.authorized
    onWebhook: (event) => console.log(event.kind),
  }),
).listen(443);
```

`isMtlsAuthorized` returns `false` for plain HTTP sockets, absent client
certificates and sockets with a verification error. If you terminate mTLS at
the OS layer without passing the authenticated socket to the adapter, supply
your own `authorize(req)` hook that verifies whatever proof your proxy forwards.

Behind nginx/Envoy/ALB, terminate mTLS there and forward to the plain handler; configure the proxy
to **reject** missing/invalid client certificates (passing an `X-Client-Cert` header without
validating it is not mTLS). Do not accept callback bodies from unauthenticated clients, and keep the
PSP CA bundle updated. `examples/fastify-webhook.ts` shows the same setup using Fastify's `https`
option (set `PIX_WEBHOOK_PFX` and `PIX_WEBHOOK_CA`).

### Signed payloads and BR Code

The API response for a charge usually already contains the copy-paste code in `pixCopiaECola`.
Show that value as-is. Build the code locally only when the PSP does not return it:

```ts
import { createDynamicBrCode } from "pix-sdk-br";

const cob = await client.cob.createWithTxid(txid, body);
const location = cob.loc?.location ?? cob.location; // "pix.psp.example/qr/v2/…" (no scheme)
const copyPaste =
  cob.pixCopiaECola ??
  createDynamicBrCode({
    location: location!,
    merchantName: "Minha Loja",
    merchantCity: "Sao Paulo",
  });
console.log(copyPaste); // ends with the 6304 CRC16 field

// Fetch the location JWS, verify its RS256/ES256/PS256 signature and schema.
// A whole BR Code is accepted too: it is parsed and its location is used.
// Only the API host and the hosts listed here are contacted (see "Payload-location security").
const verified = await client.payload.fetch(location!, {
  allowedLocationHosts: ["pix.psp.example"],
  trustedCa: caPem, // or allowSelfSignedRoot for local test PKI
});
console.log(verified.payloadKind, verified.payload);
```

A dynamic BR Code (manual §2.7) never carries the txid or the amount: the payload behind the
location does. `createDynamicBrCode` therefore rejects `amount`/`txid` with a `TypeError`, writes
`62` = `05 ***`, and defaults field `01` to `12` (single use). The location may be given with or
without `https://` (the BR Code stores it without a scheme); other schemes and locations longer than
77 characters are rejected.

```ts
import { createCompositeBrCode, createStaticBrCode, parseBrCode } from "pix-sdk-br"; // or "pix-sdk-br/brcode": no Node.js imports, browser/edge friendly

// Static code (manual §2.6): key formats of §2.5.1, txid [A-Za-z0-9]{1,25}.
const staticCode = createStaticBrCode({
  key: "+5561912345678",
  amount: "10.00",
  txid: "pedido42",
  infoAdicional: "Pedido 42",
  merchantName: "José Café", // written as "Jose Cafe" (diacritics removed by default)
  merchantCity: "Brasília",
});

// Composite code for Pix Automático (manual §2.8): recurrence URL in field 80.
const compositeCode = createCompositeBrCode({
  recLocation: "pix.psp.example/rec/2353c790eefb11eaadc10242ac120002",
  payment: { location: "pix.psp.example/qr/v2/8b3da2f39a4140d1a91abd93113bd441" }, // optional
  merchantName: "Minha Loja",
  merchantCity: "Sao Paulo",
});

// Parse and validate any BR Code (TLV, CRC, GUI, mandatory fields):
const parsed = parseBrCode(copyPaste);
if (parsed.kind === "dynamic") console.log(parsed.location);
```

`parseBrCode` throws `PixBrCodeError` with a stable `code` (`INVALID_TLV`, `CRC_MISMATCH`,
`MISSING_FIELD`, `INVALID_FIELD`, `NOT_PIX`). `strictKeyCheck: true` also validates CPF/CNPJ check
digits (alphanumeric CNPJ included); it is off by default because the manual's own CPF example has
invalid check digits. `generateBrCode(location, options)` is kept as a deprecated wrapper: it treats
an `https://` URL or a `host.domain/path` value as dynamic and anything else as a Pix key.
To draw the QR image, pass the string to any QR Code library (for example `qrcode`).

`verifyJws(jws, options)` is also exported for standalone verification. It rejects forged
signatures, wrong/unsupported algorithms, RSA keys below 2048 bits, untrusted or expired
certificates, non-CA issuers (missing `cA=true`/`keyCertSign`/invalid `pathLen`), signing leaves
without `digitalSignature`, hostname mismatches and malformed payloads with a `PixJwsError`
carrying a stable `code`. Embedded `x5c` chains have no key URL to bind to a host, so they require
`locationUrl`/`expectedHostname` (or an explicit `skipHostnameCheck`) — otherwise verification
fails closed. The hostname check does not accept wildcard certificates: the signing certificate
must name the expected host itself (or its IP address), or verification fails with
`HOSTNAME_MISMATCH`.

### JWS key-URL security

The `x5u`/`jku` header is attacker-controlled (it travels with the signed payload). Verification
therefore **requires `https:`** and only fetches keys from a host the caller has declared
trustworthy: the host of `locationUrl`, an entry in `expectedHostname`, or an explicit
`allowedKeyHosts` allowlist. With no anchor configured it fails closed (`KEY_URL_HOST_MISMATCH`).
Redirects are refused (`redirect: "error"`, also passed to an injected `keyFetch`, plus a 3xx and
final-URL host check), documents are capped
(`maxKeyBytes`, default 1 MiB) and fetched with a timeout (`timeoutMs`, default 10 s).

`insecureAllowHttpKeyUrlForTesting: true` is the **test-only** escape hatch for plain `http:` key
URLs (local fixtures, never production). Codes: `INSECURE_KEY_URL`, `KEY_URL_HOST_MISMATCH`,
`KEY_URL_REDIRECT`.

### Payload-location security

A payload location (`client.payload.get`, `fetch`, `fetchVerified` with a URL) often comes from a
QR Code, so its host is untrusted input. The SDK therefore:

- contacts only the API base host and the hosts you list in `allowedLocationHosts`. Any other host
  is rejected with `LOCATION_URL_HOST_MISMATCH` before any network I/O;
- fetches locations through a **separate** transport: the merchant's mTLS client certificate is
  never presented, `certificate.ca` and `rejectUnauthorized: false` are not inherited, and
  redirects are never followed: an injected `fetch` is called with `redirect: "manual"`, and any 3xx
  fails with `LOCATION_FETCH_FAILED` before the `Location` target is contacted. Location hosts are
  verified against the system trust store, or against `payloadLocation.ca` if you set it;
- caps the response at `maxPayloadBytes` (default 64 KiB; client default via
  `payloadLocation.maxBytes`) and aborts larger bodies with `LOCATION_FETCH_FAILED`.

```ts
import { PixClient } from "pix-sdk-br";

const client = new PixClient({
  ...options,
  payloadLocation: { maxBytes: 32 * 1024 }, // optional
});
await client.payload.fetch("qrcodes.psp.example/v2/cobv/abc", {
  allowedLocationHosts: ["qrcodes.psp.example"],
  trustedCa: caPem,
});
```

`payload.fetch` returns the verified payload and signing metadata. Use `payload.get` to read the
raw compact JWS. For `jku`, Pix verification requires a certificate chain, a matching thumbprint
and a matching verification key. `fetchVerified` remains available for generic JWS verification.

If you inject a custom `fetch`, it is also used for locations, but without the API dispatcher. Make
sure your adapter does not attach a client certificate by itself, or pass a separate
`payloadLocation.fetch`. Your adapter must also honour `init.redirect` (the global `fetch` and
`undici.fetch` do when you pass `init` through): an adapter that follows redirects on its own sends
the request to the redirect target before the SDK can refuse it.

## Error handling

Every SDK error extends `PixError`, so `catch (error) { if (error instanceof PixError) ... }` is a
reliable first split:

| Class                | When                                                                   | Useful fields                                                                                                               |
| -------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `PixValidationError` | A request body or parameter fails local, spec-derived validation       | `operation`, `issues` (`{ code, path, message }[]`), `fieldPaths`                                                           |
| `PixApiError`        | Non-2xx from the PSP, parsed as RFC 7807 `problem+json`                | `status`, `type`, `title`, `detail`, `correlationId`, `violations` / `violationPaths`, `problem`, `context`, `retryAfterMs` |
| `PixAuthError`       | Token acquisition/refresh failed (bad credentials, scope, TLS, status) | `tokenUrl`, `status`, `cause`                                                                                               |
| `PixNetworkError`    | Connection/TLS/DNS/timeout failure after retries                       | `code`, `timeout`, `context`, `cause`                                                                                       |
| `PixAbortError`      | Caller aborted via `AbortSignal` (distinct from an SDK timeout)        | `cause`                                                                                                                     |
| `PixWebhookError`    | `parseWebhookOrThrow` rejected a callback payload                      | `issues`                                                                                                                    |
| `PixJwsError`        | Location JWS fetch/verify failed (bad signature, alg, chain, hostname) | `code`                                                                                                                      |

```ts
import {
  PixApiError,
  PixAuthError,
  PixNetworkError,
  PixValidationError,
  PixError,
} from "pix-sdk-br";

try {
  await client.cob.createWithTxid(txid, body);
} catch (error) {
  if (error instanceof PixValidationError) {
    // Nothing was sent. Map these to your form fields.
    console.error(error.operation, error.fieldPaths, error.issues);
  } else if (error instanceof PixApiError) {
    // PSP rejected the request. `violations` uses the spec's razao/propriedade/valor names.
    console.error(error.status, error.detail, error.correlationId, error.violations);
  } else if (error instanceof PixAuthError || error instanceof PixNetworkError) {
    console.error(error.message, error instanceof PixAuthError ? error.tokenUrl : error.code);
  } else if (error instanceof PixError) {
    console.error(error.name, error.message);
  } else {
    throw error;
  }
}
```

Retries happen automatically **only for idempotent requests** (GET, PUT with a txid, DELETE) on
429/5xx/network failures, honour `Retry-After` and use exponential backoff with jitter. Turn them
off with `retry: false`. Timeouts default to 15 s and can be set globally (`timeoutMs`) or per call
(`{ timeoutMs, signal }`).

## Which spec version is pinned

`spec/spec.lock.json` pins upstream commit `3ebbd6a` ("release 2.11.0-rc1") of `bacen/pix-api`.
**`2.11.0-rc1` is a release candidate.** The latest stable upstream tag is `2.10.0` (2026-08-19).
The committed `src/generated/` code and the whole test suite target `2.11.0-rc1`.

To generate against the stable `2.10.0` instead, set these values in `spec/spec.lock.json`, then run
`npm run spec:fetch && npm run generate`:

```json
{
  "source": "https://raw.githubusercontent.com/bacen/pix-api/3d1b6997a397c745a5bc4c0e53c6abc835fe89db/openapi.yaml",
  "pinnedCommit": "3d1b6997a397c745a5bc4c0e53c6abc835fe89db",
  "specVersion": "2.10.0",
  "sha256": "5c39d711674551c2ce2ced9263724d58237ea84cf9594950a5c479a96e354310"
}
```

Generation from `2.10.0` was checked once (all errata preconditions hold), but the test suite is not
run against it, and some tests pin `2.11.0-rc1` facts. Treat it as your own fork.

## The spec, the errata, and the known-invalid official examples

The pinned upstream file contains a handful of **objectively broken constructs** — required keys that no
schema declares anywhere, a stray quote inside a YAML flow sequence, numeric keywords applied to arrays,
slash-delimited regexes, and `oneOf`/`anyOf` unions whose branches cannot discriminate (making the
constraint unsatisfiable or vacuous). Left as-is they would produce validators that reject every payload.

The generator therefore applies a **documented errata list** — each entry evidence-backed, assert-guarded
(failing generation loudly if the upstream file drifts), and re-exported at runtime in
`SPEC_ERRATA` (`src/generated/meta.ts`). The entries are, in brief:

| Erratum                                                                                                                  | Upstream defect                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slash-delimited-pattern`                                                                                                | `pattern: "/^\d{11}$/"` (slash-delimited regexes) unwrapped to JSON-Schema form.                                                                                                                                                                                                       |
| `recnotification-required-quote`                                                                                         | `required: ["idRec","status",atualizacao"]` — stray quote; corrected to `atualizacao`.                                                                                                                                                                                                 |
| `pixconsultados-required-cobs`                                                                                           | Requires `cobs` where the schema declares `pix`; renamed.                                                                                                                                                                                                                              |
| `cobbase-infoadicionais-maximum`                                                                                         | `maximum: 50` (numeric keyword) on an array → `maxItems: 50`.                                                                                                                                                                                                                          |
| `recbase-required-retentativa` / `recbase-required-idrec`                                                                | `RecBase` requires `retentativa`/`idRec` — keys no schema declares; dropped (the real constraints live in `RecConfiguracao` and the response schemas).                                                                                                                                 |
| `solicrecbase-required-pagador` / `solicrerec-completa-required-rec`                                                     | Undeclared required keys; `pagador` dropped, `rec` renamed to the declared `recPayload`.                                                                                                                                                                                               |
| `payloadlocationcob-required-tipocob` / `payloadlocationrecgerada-required-tipo`                                         | Required keys undeclared by those schemas; dropped.                                                                                                                                                                                                                                    |
| `cobgerada-loc-required-txid` / `cobvgerada-loc-required-txid` / `cobvgerada-required-location`                          | `loc.txid`/top-level `location` required but undeclared in the composition; dropped.                                                                                                                                                                                                   |
| `dadosrecebedor-top-level-required`                                                                                      | Address fields required at the top level of every composing schema; the intended constraint (inside `recebedor`) is already expressed there. Dropped the spurious top-level list.                                                                                                      |
| `cobsconsultadas-items-required-idcob`                                                                                   | Per-item `idCob` — no schema in the file declares it; dropped.                                                                                                                                                                                                                         |
| `dadospagadorrec-required-ispb`                                                                                          | `ispbParticipante` required at the top level instead of inside `pagador`; moved to where the property lives.                                                                                                                                                                           |
| `retirada-oneof-required-branches` / `encerramento-oneof-required-branches` / `componentesvalor-anyof-required-branches` | Union branches without `required` — unsatisfiable `oneOf` (nothing can ever pass) / vacuous `anyOf` (nothing can ever fail). Branches gained their distinguishing `required`.                                                                                                          |
| `recrevisada-devedor-identical-oneof`                                                                                    | Two character-identical `oneOf` branches (unsatisfiable); collapsed.                                                                                                                                                                                                                   |
| `location-path-id-int64`                                                                                                 | The four `loc`/`locrec` `{id}` path parameters are bare strings; typed as decimal int64 (from `PayloadLocationId`) so `client.loc.get('1/../x')` is rejected before any request.                                                                                                       |
| `pix-txid-allof-static-qr`                                                                                               | `Pix.txid` (and `PixAutomatico`, `ParametrosConsultaPix`, `GET /pix?txid`) is `allOf [TxId, {1,35}]`, which still demands 26-35 characters and so rejects payments made with a static QR Code (manual §2.6.2: up to 25 alphanumerics). Replaced by the intended `^[a-zA-Z0-9]{1,35}$`. |

Separately, the spec ships **official examples that contradict its own schemas** — missing required
fields (`loc.criacao`, `cnpj`, `atualizacao.status`), string values for integer fields, `"POUPANÇA"`
(cedilla) against the ASCII enum, 34-character `endToEndId`s against the fixed 32. The validators
implement the schema faithfully, and the test suite pins every one of those examples as a
**documented known-invalid fixture** with the exact failing path (`test/examples.test.ts`) — proving the
constraints are enforced on the spec's own data, not weakened to make examples pass.

Two BCB-specific validation conventions apply.

- Validators match patterns against the entire value. For example, a charge txid must be 26–35 alphanumeric characters.
- `format: uri` accepts absolute URLs and relative references without control characters — the spec
  itself uses relative `location` values like `pix.example.com/qr/v2/9d36…`.

## Project layout

```
spec/spec.lock.json        # pinned upstream URL + commit + sha256 (committed)
scripts/fetch-spec.mjs     # npm run spec:fetch — download + checksum-verify
scripts/generate.ts        # npm run generate — the generator entry point
scripts/generator/         #   openapi types, errata, IR compiler, type emitter, operations walk, example resolution, file emitter
src/validation/            # hand-written validation engine (unit-tested to ~99%)
src/generated/             # committed generator output (drift-checked in CI)
src/client/                # HTTP/OAuth/retry/error/validation/logger layers + PixClient resources
src/webhooks/              # discriminated parser + node/express/fastify adapters
src/payload/               # JWS verification + BR Code generation
src/money.ts, src/txid.ts  # money + txid helpers
src/presets.ts             # evidence-backed PSP presets + manual-config guidance
examples/                  # create-cob + BR Code and Fastify webhook receiver (type-checked in CI)
test/mock-server/          # local mTLS mock Pix API (CA/server/client certs, OAuth, faults)
test/                      # vitest suites; coverage ≥ 90% lines enforced
```

## Development

Requirements: Node.js ≥ 22 and npm.

```bash
npm install
npm run spec:fetch     # download the pinned spec (checksum-verified)
npm run generate       # regenerate src/generated (fails loudly on spec drift)
npm test               # run the suite (fetches the pinned spec first if it is missing)
npm run test:coverage  # ...with coverage thresholds
npm run lint           # eslint (strict, type-checked) — zero warnings policy
npm run format         # prettier
npm run typecheck      # tsc --noEmit (strict; src, scripts, tests and examples)
npm run typecheck:examples # examples only (also enforced by CI)
npm run build          # tsup → dist/ (ESM + CJS + d.ts)
```

## FAQ

**Which PSPs have a preset, and why not all seven?** Only Efí and Inter publish all three required
endpoints in official public docs. Sicoob, Banco do Brasil, Itaú, Santander and Sicredi are listed
with their official portal and the exact reason above; use manual configuration for them. A preset
is never added from a forum post or another SDK's constants.

**Does the test suite call real banks?** No. It runs against a local HTTPS + mTLS mock Pix API with
locally generated certificates and injectable faults. Network access is limited to fetching the
pinned spec and PSP documentation during development.

**Why are monetary values strings like `"10.00"`?** Because that is what the BCB spec requires.
Use `fromReais`/`fromCents`/`toCents` to convert safely via integer cents.

**The PSP calls `/webhook/pix` although I registered `/webhook`. Is that a bug?** No — BCB callbacks
are registered as `{webhookUrl}/pix`. The adapters default to `path.pathSuffix: "strip"`; switch to
`"reject"` or `"ignore"` if needed. See the webhook section.

**Do I need mTLS for receiving webhooks?** Usually yes for Pix. Terminate it in your TLS server or
reverse proxy and validate the PSP client certificate against its CA. The SDK's adapters only
process already-authenticated HTTP requests.

**Can I run this on Bun/Deno?** The core HTTP layer is pluggable: pass a `fetch` adapter (and your own
dispatcher). JWS verification uses Node `crypto`, so that specific feature remains Node-oriented.

**Is this published to npm?** No. Install from the repository or a local build. License: MIT —
Hadagalberto Junior.
