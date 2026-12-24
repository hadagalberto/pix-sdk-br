# Changelog

All notable changes to this project are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Releases are published to npm as
[`pix-sdk-br`](https://www.npmjs.com/package/pix-sdk-br) from version 0.2.0.

## [Unreleased]

## [0.2.0] - 2026-12-24

First release published to npm. Earlier versions were only installable from git.

### Independent audit

- `client.payload.fetch(location)` now verifies the signature and payload schema as specified.
  Use `client.payload.get(location)` to retrieve the raw JWS. Pix JWK Set verification binds the
  selected key and thumbprint to a validated certificate chain.
- **Breaking:** the signing certificate must name the expected host exactly. Wildcard certificates
  (`*.example.com`) no longer match a location or `expectedHostname` and fail with
  `HOSTNAME_MISMATCH`.
- Fixed OAuth credential encoding, token reuse and cancellation, uppercase methods for fetch
  adapters, pagination starting pages, integer bounds, and decimal rounding.
- Hardened malformed input handling for JWS, BR Codes, validators, and problem responses. Both
  README variants now have executable examples, including the Fastify webhook suffix.

Improvement round of 2026-12-03. Item numbers refer to `docs/IMPROVEMENTS-2026-12.md`.

### Security

- **Breaking:** payload locations (`client.payload.get`, `fetch`, `fetchVerified`) are fetched
  through a separate transport that never presents the merchant's mTLS client certificate and does
  not inherit `certificate.ca` or `rejectUnauthorized: false`. Only the API base host and the hosts
  in `allowedLocationHosts` are contacted; others fail with `LOCATION_URL_HOST_MISMATCH` before any
  I/O. Responses are capped at 64 KiB by default (`maxPayloadBytes`, `payloadLocation.maxBytes`).
  New client option `payloadLocation: { ca?, fetch?, maxBytes? }`. (item 4)
- An injected `fetch` (client-wide or `payloadLocation.fetch`) is now called with
  `redirect: "manual"`, and an injected JWS `keyFetch` with `redirect: "error"`. Before, the WHATWG
  default (`follow`) applied, so a location host could 302 the SDK to another host (or another port
  on the same host) and the request was sent before the final-URL host check ran; the README claim
  "never follows redirects" held only for the built-in transport. A 3xx from a location now fails
  with `LOCATION_FETCH_FAILED` and from a key URL with `KEY_URL_REDIRECT`. API and OAuth calls
  through an injected `fetch` no longer follow redirects either (a 3xx is a `PixApiError` /
  `PixAuthError`), which matches the built-in undici transport and keeps the bearer token, client
  credentials and mTLS dispatcher away from redirect targets. (follow-up review, finding R1)
- Dev-dependency advisories fixed: `cross-spawn` 7.1.2 (critical) and `node-forge` 1.4.4 (low). CI
  runs `npm audit --audit-level=high`. (item 11)

### Added

- `createStaticBrCode`, `createDynamicBrCode` and `createCompositeBrCode` (Pix Automático, field
  80). Static codes validate the key formats of manual §2.5.1 (alphanumeric CNPJ included, optional
  `strictKeyCheck`), the txid charset and length of §2.6.2, remove diacritics from merchant name and
  city by default, and support `infoAdicional`. (items 1, 2, 7, 10)
- `parseBrCode`, `brCodeLocation` and `PixBrCodeError` (stable codes `INVALID_TLV`,
  `CRC_MISMATCH`, `MISSING_FIELD`, `INVALID_FIELD`, `NOT_PIX`, `NO_LOCATION`).
  `client.payload.fetchVerified`/`get` accept a whole BR Code. (item 8)
- Subpath `pix-sdk-br/brcode` with no Node.js imports (about 6 KB minified for the two builders in
  a browser bundle). `"sideEffects": false`. (item 9)
- `prepare` script, so a git install builds `dist/`. (item 6)
- `pretest` hook `scripts/ensure-spec.mjs`: a fresh clone fetches the pinned spec before `npm test`.
  (item 12)
- CI jobs `install-from-git`, `package-checks` (attw + publint `--strict`) and `fresh-clone`.

### Changed

- **Breaking:** Node.js 22 or newer is required (`engines`, tsup target `node22`). CI covers Node
  22/24/26 on Ubuntu and Windows, plus Node 24 on macOS. (item 11)
- `generateBrCode` is deprecated. It now treats a schemeless `host/path` location as dynamic, which
  is the form the BCB API returns. Dynamic codes reject `amount` and `transactionId`. (items 1, 2)
- The Efí preset base URLs now end in `/v2`, so calls reach `/v2/cob`. (item 3)
- `package.json` exports use split `import`/`require` conditions with `.d.ts`/`.d.cts` types, plus
  `typesVersions` for node10 resolution. (item 9)
- Repository URLs now point at `github.com/hadagalberto/pix-sdk-br`. (item 6)
- The READMEs no longer claim a milestone or a test count, state that the pinned `2.11.0-rc1` is a
  release candidate, and explain how to pin the stable `2.10.0`. (item 11)

### Fixed

- Webhooks and `parseWebhook` accept received Pix with the txid of a static QR Code (1 to 35
  alphanumerics). New erratum `pix-txid-allof-static-qr`. (item 5)
- `examples/create-cob-brcode.ts` and the README flow no longer throw on every run. (item 2)

- Re-verification findings: every path parameter is now checked to be a single safe URL segment before
  interpolation, so traversal values such as `1/../../x` are rejected locally instead of being sent to
  the PSP. The `/loc/{id}` and `/locrec/{id}` path params are validated as decimal int64 (erratum
  `location-path-id-int64`, backed by `PayloadLocationId`/`PayloadLocationRecId`).
- `generateBrCode` now defaults dynamic (URL) locations to Point of Initiation Method `01 = 12`
  (single use) per the BCB "Manual de Padrões para Iniciação do Pix", with an explicit caller override
  still honoured; static Pix keys remain unchanged.

## [0.1.0] - 2026-11-20

### Added

- **Milestone 1 — spec pipeline and code generation.** Checksum-verified fetch of the pinned BCB
  `bacen/pix-api` OpenAPI, fail-loud generator (types, validators, operations, examples, ajv
  contracts, scopes, provenance) with documented errata and drift detection.
- **Milestone 2 — core client.** `PixClient` with all spec resource namespaces and `listAll`
  iterators, undici transport with PFX/PEM mTLS, OAuth2 client-credentials token cache with
  single-flight refresh, idempotent retries with backoff/jitter/`Retry-After`, timeouts and
  `AbortSignal`, RFC 7807 error hierarchy, client-side validation and pluggable `fetch`.
- **Milestone 3 — stateful mock and contract tests.** Local HTTPS + mTLS mock Pix API with generated
  certificates, OAuth endpoint, in-memory state for every resource family and injectable faults;
  ajv contract tests covering every operation's requests and responses.
- **Milestone 4 — webhooks, signed payloads and BR Code.** Discriminated webhook parser, Node/Express/
  Fastify adapters with PSP path-suffix handling, JWS verification (RS256/ES256/PS256, `x5u`/`jku`/
  `x5c`, chain/validity/hostname) and BR Code generation with CRC16/CCITT-FALSE.
- **Milestone 5 — PSP presets, examples and documentation.** Evidence-backed presets for Efí and
  Inter (official documentation URLs and verification date in code), manual-configuration guidance
  for Sicoob, Banco do Brasil, Itaú, Santander and Sicredi, runnable examples under `examples/`
  type-checked in CI, complete `README.md` / `README.pt-BR.md`, this changelog and `CONTRIBUTING.md`.

### Notes

- Not published to npm; installable from the repository or a local build.
- 665 tests pass locally with ≥ 90% line coverage enforced in CI.
