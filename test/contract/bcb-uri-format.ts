/**
 * `format: uri` for the ajv test oracles.
 *
 * ajv-formats implements RFC 3986 `uri`, which requires a scheme. The BCB
 * normative text says payload locations carry NO scheme: "As URLs presentes
 * nos QR Codes, também chamadas de 'locations', não devem incluir prefixo de
 * protocolo" (Manual de Padrões para Iniciação do Pix v2.10.0, §2.5.2), and
 * every `location` example in the pinned spec is schemeless
 * (`pix.example.com/qr/9d36b84fc70b478fb95c12729b90ca25`).
 *
 * The oracle therefore accepts (a) any RFC 3986 URI, per ajv-formats, or
 * (b) a scheme-less value that becomes a valid URI once `https://` is
 * prefixed, which is how the manual says readers access it. Both checks use
 * ajv-formats' own `uri` validator, never `src/validation`.
 * (IMPROVEMENTS-2026-12 item 1: fixtures now use the schemeless form.)
 */

import type { Ajv } from "ajv";
import { fullFormats } from "ajv-formats/dist/formats.js";

const rfc3986Uri = fullFormats.uri as (value: string) => boolean;
const HAS_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

export function bcbUri(value: string): boolean {
  if (rfc3986Uri(value)) return true;
  return !HAS_SCHEME.test(value) && rfc3986Uri(`https://${value}`);
}

export function addBcbUriFormat(ajv: Ajv): void {
  ajv.addFormat("uri", { type: "string", validate: bcbUri });
}
