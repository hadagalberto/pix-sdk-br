# Improvements of 2026-12-03

This round implements the review plan of 2026-12-03 (score 4/10 before). Each item was re-checked
against the code and its source before it was changed. Expected test values come from the BCB
"Manual de Padrões para Iniciação do Pix" v2.10.0 vectors, the spec's own examples, the PSPs' public
documentation, and the independent decoder `pix-utils` 2.8.2 (devDependency, tests only). No
expected value was produced by this library.

## Items

| #   | Priority      | Item                                                              | Status | Tests                                                                                                                                                                                                                         |
| --- | ------------- | ----------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4   | P1 (security) | Location fetches presented the mTLS client cert to any host       | DONE   | `test/payload-location-isolation.test.ts` (TLS server with `requestCert`, 1 MiB stream cap, allowlist before I/O, injected fetch never gets the API dispatcher)                                                               |
| 1   | P1            | Dynamic BR Code wrong for the schemeless location the API returns | DONE   | `test/brcode-official-vectors.test.ts` (manual §2.7.2 vector, legacy wrapper with and without `https://`, 77-char limit, other schemes, `pix-utils` decodes as DYNAMIC)                                                       |
| 2   | P1            | README/example threw on every run; dynamic codes took txid/amount | DONE   | `test/brcode-official-vectors.test.ts` (TypeError for txid/amount, TLV walk: `62` = `05***`, no `54`), `test/examples-run.test.ts` (runs `run()` against the spec's example)                                                  |
| 3   | P1            | Efí preset called `/cob` instead of `/v2/cob`                     | DONE   | `test/presets-urls.test.ts` (recorded URLs for both environments of every preset, each value cites the PSP doc page)                                                                                                          |
| 5   | P1            | Webhooks rejected Pix paid with a static QR txid (422)            | DONE   | `test/webhook-static-txid.test.ts` (lengths 1/9/25/35 accepted, `""`/36/`pedido-123` rejected, shared HTTP pipeline and Node adapter over a real POST both answer 200), `test/generator-guards.test.ts` (erratum drift guard) |
| 6   | P1            | Install instructions did not work                                 | DONE   | `test/metadata.test.ts` (no file names the wrong owner, `prepare` script), CI job `install-from-git` (ESM `import()` and CJS `require()` in an empty project)                                                                 |
| 7   | P2            | Static BR Code input validation and normalization                 | DONE   | `test/brcode-static-validation.test.ts` (txid charset/length, the six §2.5.1 keys, independent CPF/CNPJ mod-11 routines, diacritics, `infoAdicional` and the 99-char budget)                                                  |
| 8   | P2            | BR Code parser                                                    | DONE   | `test/brcode-parse.test.ts` (manual vectors, CRC/TLV/GUI defects, 200-run fast-check round trip with seed 20261203)                                                                                                           |
| 9   | P2            | Packaging: CJS types, tree-shaking, browser-safe entry            | DONE   | `test/bundle-size.test.ts` (esbuild browser bundle < 8 KB, no undici, no `node:`), CI job `package-checks` (`attw --pack`, `publint --strict`, browser bundle of the built `dist/` through the package's own exports)         |
| 10  | P2            | Pix Automático composite QR (fields 80-99)                        | DONE   | `test/brcode-composite.test.ts` (manual §2.8.5.1-3 vectors, the spec's `pixCopiaECola` examples, same-FQDN rule, 77-char limit, parse as composite, `pix-utils` decode)                                                       |
| 11  | P3            | Stale docs, metadata, CI matrix, audit                            | DONE   | `test/metadata.test.ts` (engines `>=22`, CI matrix 22/24/26 parsed from YAML, audit step, no milestone wording, RC note), CI `npm audit --audit-level=high`                                                                   |
| 12  | P3            | Fresh-clone `npm test` failed with ENOENT                         | DONE   | `test/ensure-spec.test.ts` (present, missing, tampered and offline cases, no network), CI job `fresh-clone`                                                                                                                   |

Security came first (item 4), then the P1 items, then P2 and P3 in plan order.

## Notes per item

- **Item 4.** `allowedLocationHosts` was kept and is now enforced by `client.payload.get` before any
  I/O. The API base host is always trusted. This is a breaking change for callers whose location
  host differs from the API host: they must list it.
- **Item 9.** The `pix-sdk-br/brcode` bundle test aliases the specifier to `src/brcode.ts` (the
  file tsup builds as `dist/brcode.*`). In CI, `package-checks` also bundles the built `dist/`
  through the real `pix-sdk-br/brcode` specifier (5960 bytes, inputs only from `dist/`).
- **Item 10.** For field 26 of the §2.8.5.2 vector, the manual's table gives lengths `70` and `48`,
  but its own string has `58` and `36`. The string is the one whose CRC checks out, so the test
  uses the string.
- **Item 11.** Generation from the stable `2.10.0` spec was run once: all 22 errata preconditions
  hold. The test suite is not run against `2.10.0`, and the README says so.
- **Item 12.** The `pretest` hook was chosen over `describe.skipIf`, so no suite is skipped when the
  spec is present. Calling `npx vitest` directly bypasses the hook (documented in
  `CONTRIBUTING.md`).

## Existing tests that were corrected

Each correction carries a comment that names the item.

| File                                                           | Item | Change                                                                                                                                                                                     |
| -------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test/review-payload.test.ts`                                  | 4    | The redirect test now lists the host in `allowedLocationHosts`, which the old code ignored.                                                                                                |
| `test/payload-location.test.ts`                                | 4    | The redirect test lists the host and expects `LOCATION_FETCH_FAILED`: redirects are refused on the location transport.                                                                     |
| `test/brcode.test.ts` (CRC test)                               | 2    | Dropped `transactionId` from a dynamic code: manual §2.7 forbids a txid there.                                                                                                             |
| `test/brcode.test.ts` (byte-length test)                       | 7    | Replaced, as the plan allowed: it pinned byte lengths for accents that `pix-utils` rejects. Now checked with that decoder.                                                                 |
| `test/presets.test.ts` (Efí `EXPECTED`)                        | 3    | Base URLs end in `/v2`, per the Efí docs.                                                                                                                                                  |
| `test/presets.test.ts` (`verifiedOn`)                          | 3    | Efí re-verified on 2026-12-03.                                                                                                                                                             |
| `test/audit.test.ts`                                           | 11   | The CI matrix assertion moved from `[20, 22, 24]` to `[22, 24, 26]`.                                                                                                                       |
| `test/contract/ajv.ts`, `test/mock-server/independent-spec.ts` | 1    | Mock fixtures now use the schemeless locations the API returns. The ajv `uri` format oracle (`test/contract/bcb-uri-format.ts`) accepts that form by checking it with `https://` prefixed. |

No existing test was deleted, skipped or loosened beyond these corrections.
