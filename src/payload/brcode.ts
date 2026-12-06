/**
 * BR Code (Pix "copia e cola" / QR payload) generation.
 *
 * The format is a sequence of `ID` + 2-digit `length` + `value` fields (EMV
 * QRCPS-MPM, lengths in characters), closed by a CRC16/CCITT-FALSE field
 * (`6304`). Every rule below cites the BCB "Manual de Padrões para Iniciação
 * do Pix" (v2.10.0, the version whose vectors the tests reproduce):
 *
 * - §2.5.1  Pix key formats inside the BR Code.
 * - §2.5.2  Locations carry no scheme and are at most 77 characters.
 * - §2.6    Static QR: key, amount, `infoAdicional`, txid (62-05).
 * - §2.7    Dynamic QR: amount and txid "não devem ser preenchidos"; 01 = 12.
 * - §2.8    Composite QR: recurrence URL in a template 80..99.
 *
 * This module imports nothing from Node.js (no `Buffer`, no `node:*`), so it
 * can be bundled for browsers, edge runtimes and React Native through the
 * `pix-sdk-br/brcode` entry point.
 */

import { fromReais } from "../money.js";

/** The Pix GUI (manual §2.5). Case-insensitive on read; emitted in lowercase. */
export const PIX_GUI = "br.gov.bcb.pix";
const CRC_FIELD = "6304";
/** Manual §2.5.2: "O tamanho máximo da URL completa (sem o prefixo de protocolo) é de 77 caracteres." */
export const MAX_LOCATION_LENGTH = 77;
/** Manual §2.6: the key sub-field 26-01 is 01..77 characters. */
const MAX_KEY_LENGTH = 77;
/** Manual §2.6.2: txid (62-05) is limited to 25 characters. */
const MAX_TXID_LENGTH = 25;
/** EMV: a template (26..51, 80..99) and every field value hold at most 99 characters. */
const MAX_FIELD_LENGTH = 99;

/** Point of Initiation Method (ID 01): `11` reusable, `12` single use. */
export type PointOfInitiation = "11" | "12";

/** Pix key kinds accepted in a BR Code (manual §2.5.1). */
export type PixKeyType = "cpf" | "cnpj" | "phone" | "email" | "evp";

/** Merchant fields shared by every BR Code builder. */
export interface MerchantOptions {
  /** Merchant name (field 59), 1..25 characters after normalization. */
  readonly merchantName: string;
  /** Merchant city (field 60), 1..15 characters after normalization. */
  readonly merchantCity: string;
  /**
   * Remove diacritics (Unicode NFD, combining marks stripped) from
   * `merchantName`, `merchantCity` and `infoAdicional`, then reject anything
   * outside printable ASCII. Default `true`: "José Café" becomes "Jose Cafe".
   * With `false` the text is kept as-is; TLV lengths count UTF-16 code units
   * and the CRC covers the UTF-8 bytes. Many payer apps reject non-ASCII.
   */
  readonly normalize?: boolean;
  /** Upper-case `merchantName` and `merchantCity`. Default `false`. */
  readonly uppercase?: boolean;
}

/** Options for a static BR Code (manual §2.6). */
export interface StaticBrCodeOptions extends MerchantOptions {
  /** Pix key formatted as in manual §2.5.1 (CPF, CNPJ, +55 phone, e-mail or random key). */
  readonly key: string;
  /** Transaction amount (field 54), "0.00" format or a number of reais. */
  readonly amount?: string | number;
  /** Reference label (62-05): 1..25 of `[A-Za-z0-9]`, or `***` (default). */
  readonly txid?: string;
  /** Free text shown to the payer (26-02). The whole field 26 must fit in 99 characters. */
  readonly infoAdicional?: string;
  /** Point of Initiation Method. Omitted (reusable) unless set. */
  readonly pointOfInitiation?: PointOfInitiation;
  /** Also validate CPF/CNPJ check digits (alphanumeric CNPJ included). Default `false`. */
  readonly strictKeyCheck?: boolean;
}

/** Options for a dynamic BR Code (manual §2.7). */
export interface DynamicBrCodeOptions extends MerchantOptions {
  /** Payload location as returned by the API (`loc.location`), with or without `https://`. */
  readonly location: string;
  /** Point of Initiation Method. Default `12` (single use), as in the manual's §2.7.2 vector. */
  readonly pointOfInitiation?: PointOfInitiation;
  /** Not allowed: manual §2.7 says amount and txid must not be filled in a dynamic QR. */
  readonly amount?: never;
  /** Not allowed: manual §2.7. */
  readonly txid?: never;
  /** Not allowed: manual §2.7. */
  readonly transactionId?: never;
  /** Not allowed: sub-field 26-02 belongs to static QR Codes (manual §2.6). */
  readonly infoAdicional?: never;
}

/** Payment part of a composite QR: a dynamic location or static key data. */
export type CompositePayment =
  | { readonly location: string }
  | {
      readonly key: string;
      readonly amount?: string | number;
      readonly txid?: string;
      readonly infoAdicional?: string;
      readonly strictKeyCheck?: boolean;
    };

/** Options for a composite BR Code with Pix Automático recurrence (manual §2.8). */
export interface CompositeBrCodeOptions extends MerchantOptions {
  /** Recurrence payload location (`locrec` `location`), with or without `https://`. */
  readonly recLocation: string;
  /** Optional immediate/due-date payment: a dynamic `location` or a static `key`. */
  readonly payment?: CompositePayment;
  /**
   * Point of Initiation Method. Defaults to `12` when `payment.location` is
   * set (manual §2.8.5.3 vector) and is omitted otherwise (§2.8.5.1, §2.8.5.2).
   */
  readonly pointOfInitiation?: PointOfInitiation;
}

const encoder = new TextEncoder();

/**
 * CRC16/CCITT-FALSE (poly 0x1021, init 0xFFFF, no reflection, xorout 0) as the
 * uppercase 4-hex string used by the BR Code `6304` field. Strings are hashed
 * as UTF-8.
 */
export function crc16CcittFalse(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function field(id: string, value: string): string {
  if (value.length < 1 || value.length > MAX_FIELD_LENGTH) {
    throw new RangeError(
      `BR Code field ${id} must be 1..${String(MAX_FIELD_LENGTH)} characters (received ${String(value.length)})`,
    );
  }
  return `${id}${String(value.length).padStart(2, "0")}${value}`;
}

// ---------------------------------------------------------------------------
// Text, key, txid, amount and location rules
// ---------------------------------------------------------------------------

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const COMBINING_MARKS = /[̀-ͯ]/g;

function hasControlOrSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || (code >= 0xd800 && code <= 0xdfff)) return true;
  }
  return false;
}

function normalizeText(
  value: unknown,
  label: string,
  maxLength: number,
  options: { readonly normalize?: boolean; readonly uppercase?: boolean },
): string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
  let text = value;
  if (options.normalize !== false) {
    text = text.normalize("NFD").replace(COMBINING_MARKS, "");
    if (!PRINTABLE_ASCII.test(text)) {
      throw new TypeError(
        `${label} contains characters outside printable ASCII after removing diacritics: ${JSON.stringify(value)}`,
      );
    }
  } else if (hasControlOrSurrogate(text)) {
    throw new TypeError(`${label} contains control characters or characters outside the BMP`);
  }
  if (options.uppercase === true) text = text.toUpperCase();
  if (text.length < 1 || text.length > maxLength) {
    throw new RangeError(
      `${label} must be 1..${String(maxLength)} characters (received ${String(text.length)})`,
    );
  }
  return text;
}

const KEY_PATTERNS: readonly (readonly [PixKeyType, RegExp])[] = [
  // Manual §2.5.1 examples: CPF 12345678900, CNPJ 00038166000105 and the
  // alphanumeric CNPJ 12ABC34501DE35 (12 alphanumeric + 2 numeric check digits).
  ["cpf", /^\d{11}$/],
  ["cnpj", /^[0-9A-Z]{12}\d{2}$/],
  // +5561912345678: "+55" country code, 2-digit area code, 8-9 digit number.
  ["phone", /^\+55\d{10,11}$/],
  // fulano_da_silva.recebedor@example.com (max 77, enforced separately).
  ["email", /^[^\s@]+@[^\s@]+\.[^\s@]+$/],
  // 123e4567-e12b-12d1-a456-426655440000: lowercase, with hyphens.
  ["evp", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/],
];

/** Returns the Pix key kind of `key` (manual §2.5.1 formats), or `undefined`. */
export function detectPixKeyType(key: string): PixKeyType | undefined {
  if (key.length < 1 || key.length > MAX_KEY_LENGTH || !PRINTABLE_ASCII.test(key)) {
    return undefined;
  }
  for (const [type, pattern] of KEY_PATTERNS) {
    if (pattern.test(key)) return type;
  }
  return undefined;
}

/** CPF check digits (mod 11, weights 10..2 and 11..2). */
export function isValidCpf(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digits = Array.from({ length: cpf.length }, (_, index) => cpf.charCodeAt(index) - 48);
  for (const length of [9, 10]) {
    let sum = 0;
    for (let index = 0; index < length; index += 1) {
      sum += (digits[index] ?? 0) * (length + 1 - index);
    }
    const remainder = (sum * 10) % 11;
    if ((remainder === 10 ? 0 : remainder) !== digits[length]) return false;
  }
  return true;
}

/**
 * CNPJ check digits, numeric or alphanumeric (Receita Federal: each character
 * is valued as its ASCII code minus 48, weights 2..9 cycling from the right,
 * mod 11, remainder < 2 gives 0).
 */
export function isValidCnpj(cnpj: string): boolean {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const values = Array.from({ length: cnpj.length }, (_, index) => cnpj.charCodeAt(index) - 48);
  for (const length of [12, 13]) {
    let sum = 0;
    let weight = 2;
    for (let index = length - 1; index >= 0; index -= 1) {
      sum += (values[index] ?? 0) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }
    const remainder = sum % 11;
    if ((remainder < 2 ? 0 : 11 - remainder) !== values[length]) return false;
  }
  return true;
}

function validateKey(key: unknown, strict: boolean | undefined): string {
  if (typeof key !== "string") throw new TypeError("key must be a string");
  if (key.length < 1 || key.length > MAX_KEY_LENGTH) {
    throw new RangeError(
      `Pix key must be 1..${String(MAX_KEY_LENGTH)} characters (received ${String(key.length)})`,
    );
  }
  const type = detectPixKeyType(key);
  if (type === undefined) {
    throw new TypeError(
      `${JSON.stringify(key)} is not a Pix key in BR Code format (CPF, CNPJ, +55 phone, e-mail or random key; manual §2.5.1)`,
    );
  }
  if (strict === true) {
    if (type === "cpf" && !isValidCpf(key)) throw new TypeError("CPF key has invalid check digits");
    if (type === "cnpj" && !isValidCnpj(key)) {
      throw new TypeError("CNPJ key has invalid check digits");
    }
  }
  return key;
}

function validateTxid(txid: unknown): string {
  if (txid === undefined) return "***";
  if (typeof txid !== "string") throw new TypeError("txid must be a string");
  if (txid === "***") return txid;
  if (txid.length < 1 || txid.length > MAX_TXID_LENGTH) {
    throw new RangeError(
      `txid must be 1..${String(MAX_TXID_LENGTH)} characters (received ${String(txid.length)})`,
    );
  }
  // Manual §2.6.2: only a-z, A-Z and 0-9 are allowed in 62-05.
  if (!/^[A-Za-z0-9]+$/.test(txid)) {
    throw new TypeError(
      `txid ${JSON.stringify(txid)} may contain only the characters a-z, A-Z and 0-9`,
    );
  }
  return txid;
}

function validateAmount(amount: string | number | undefined): string | undefined {
  if (amount === undefined) return undefined;
  const text: unknown = typeof amount === "number" ? fromReais(amount) : amount;
  // EMV field 54 holds at most 13 characters; the Pix format is "0.00".
  if (typeof text !== "string" || !/^\d{1,10}\.\d{2}$/.test(text)) {
    throw new TypeError(`invalid BR Code amount ${JSON.stringify(text)} (expected "0.00")`);
  }
  return text;
}

/** Any `scheme:` prefix except a `host:port/` authority. */
const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:(?!\d+\/)/;
const HTTPS_PREFIX = /^https:\/\//i;
const LOCATION_FORMAT =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?::\d{1,5})?\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*$/;

/**
 * Normalizes a payload location for a BR Code: strips an optional `https://`,
 * rejects any other scheme (`TypeError`), rejects more than 77 characters
 * (`RangeError`), and requires the manual §2.5.2 `{fqdn}/{path}` shape.
 */
export function normalizeLocation(location: unknown, label = "location"): string {
  if (typeof location !== "string" || location.trim() === "") {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  let value = location.trim();
  if (HTTPS_PREFIX.test(value)) {
    value = value.replace(HTTPS_PREFIX, "");
  } else if (SCHEME_PREFIX.test(value)) {
    throw new TypeError(
      `${label} must have no scheme or https:// (manual §2.5.2), received ${JSON.stringify(location)}`,
    );
  }
  if (value.length > MAX_LOCATION_LENGTH) {
    throw new RangeError(
      `${label} must be at most ${String(MAX_LOCATION_LENGTH)} characters without the scheme (received ${String(value.length)})`,
    );
  }
  if (
    !LOCATION_FORMAT.test(value) ||
    /%(?![0-9A-Fa-f]{2})/.test(value) ||
    !URL.canParse(`https://${value}`)
  ) {
    throw new TypeError(
      `${label} must look like "host.example/path", received ${JSON.stringify(location)}`,
    );
  }
  return value;
}

/** Lower-cased `host[:port]` part of a normalized location. */
export function locationAuthority(location: string): string {
  return (location.split("/", 1)[0] ?? location).toLowerCase();
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

interface Assembly {
  readonly pointOfInitiation: PointOfInitiation | undefined;
  readonly merchantAccount: string;
  readonly amount: string | undefined;
  readonly txid: string;
  readonly recurrence?: string;
}

function assemble(merchant: MerchantOptions, parts: Assembly): string {
  const merchantName = normalizeText(merchant.merchantName, "merchantName", 25, merchant);
  const merchantCity = normalizeText(merchant.merchantCity, "merchantCity", 15, merchant);
  const poi: unknown = parts.pointOfInitiation;
  if (poi !== undefined && poi !== "11" && poi !== "12") {
    throw new TypeError('pointOfInitiation must be "11" or "12"');
  }
  let payload = field("00", "01");
  if (parts.pointOfInitiation !== undefined) payload += field("01", parts.pointOfInitiation);
  payload += field("26", parts.merchantAccount);
  payload += field("52", "0000");
  payload += field("53", "986");
  if (parts.amount !== undefined) payload += field("54", parts.amount);
  payload += field("58", "BR");
  payload += field("59", merchantName);
  payload += field("60", merchantCity);
  payload += field("62", field("05", parts.txid));
  if (parts.recurrence !== undefined) payload += field("80", parts.recurrence);
  payload += CRC_FIELD;
  return payload + crc16CcittFalse(payload);
}

function staticAccount(
  key: unknown,
  infoAdicional: unknown,
  strict: boolean | undefined,
  merchant: MerchantOptions,
): string {
  const validKey = validateKey(key, strict);
  let account = field("00", PIX_GUI) + field("01", validKey);
  if (infoAdicional !== undefined) {
    const info = normalizeText(infoAdicional, "infoAdicional", 72, {
      ...(merchant.normalize === undefined ? {} : { normalize: merchant.normalize }),
    });
    account += field("02", info);
  }
  // Manual §2.6.1: key, infoAdicional and fss share the 99 characters of the
  // merchant account template.
  if (account.length > MAX_FIELD_LENGTH) {
    throw new RangeError(
      `key + infoAdicional exceed the 99-character merchant account template (${String(account.length)})`,
    );
  }
  return account;
}

function rejectDynamicOnlyFields(options: object, label: string): void {
  for (const name of ["amount", "txid", "transactionId", "infoAdicional"]) {
    if ((options as Record<string, unknown>)[name] !== undefined) {
      throw new TypeError(
        `${label} must not carry ${name}: manual §2.7 says amount and txid are not filled in a dynamic QR Code (the payload behind the location carries them)`,
      );
    }
  }
}

/** Builds a static BR Code (manual §2.6). */
export function createStaticBrCode(options: StaticBrCodeOptions): string {
  return assemble(options, {
    pointOfInitiation: options.pointOfInitiation,
    merchantAccount: staticAccount(
      options.key,
      options.infoAdicional,
      options.strictKeyCheck,
      options,
    ),
    amount: validateAmount(options.amount),
    txid: validateTxid(options.txid),
  });
}

/**
 * Builds a dynamic BR Code (manual §2.7) from the `location` returned by the
 * API. Field 26-25 carries the location without scheme, 01 defaults to `12`,
 * field 54 is absent and 62-05 is always `***`.
 *
 * Prefer the `pixCopiaECola` value the API already returns for a charge; use
 * this builder only when that value is not available.
 */
export function createDynamicBrCode(options: DynamicBrCodeOptions): string {
  rejectDynamicOnlyFields(options, "a dynamic BR Code");
  const location = normalizeLocation(options.location);
  return assemble(options, {
    pointOfInitiation: options.pointOfInitiation ?? "12",
    merchantAccount: field("00", PIX_GUI) + field("25", location),
    amount: undefined,
    txid: "***",
  });
}

/**
 * Builds a composite BR Code (manual §2.8): the recurrence location goes in
 * template 80 (`00` GUI + `25` URL), optionally combined with a dynamic
 * payment location or static key data in template 26. When both URLs are
 * present their FQDN must be identical (manual §2.8.3), otherwise `RangeError`.
 */
export function createCompositeBrCode(options: CompositeBrCodeOptions): string {
  const recLocation = normalizeLocation(options.recLocation, "recLocation");
  const recurrence = field("00", PIX_GUI) + field("25", recLocation);
  const payment = options.payment;

  if (payment === undefined) {
    return assemble(options, {
      pointOfInitiation: options.pointOfInitiation,
      merchantAccount: field("00", PIX_GUI),
      amount: undefined,
      txid: "***",
      recurrence,
    });
  }
  if ("location" in payment) {
    rejectDynamicOnlyFields(payment, "a composite BR Code with a payment location");
    const location = normalizeLocation(payment.location, "payment.location");
    if (locationAuthority(location) !== locationAuthority(recLocation)) {
      throw new RangeError(
        `payment.location and recLocation must share the same FQDN (manual §2.8.3): ${locationAuthority(location)} != ${locationAuthority(recLocation)}`,
      );
    }
    return assemble(options, {
      pointOfInitiation: options.pointOfInitiation ?? "12",
      merchantAccount: field("00", PIX_GUI) + field("25", location),
      amount: undefined,
      txid: "***",
      recurrence,
    });
  }
  return assemble(options, {
    pointOfInitiation: options.pointOfInitiation,
    merchantAccount: staticAccount(
      payment.key,
      payment.infoAdicional,
      payment.strictKeyCheck,
      options,
    ),
    amount: validateAmount(payment.amount),
    txid: validateTxid(payment.txid),
    recurrence,
  });
}

// ---------------------------------------------------------------------------
// Legacy entry point
// ---------------------------------------------------------------------------

/** Options of the legacy `generateBrCode` (prefer the explicit builders). */
export interface BrCodeOptions extends MerchantOptions {
  /** Static codes only: reference label (62-05). Dynamic codes reject it (manual §2.7). */
  readonly transactionId?: string;
  /** Static codes only: amount (field 54). Dynamic codes reject it (manual §2.7). */
  readonly amount?: string | number;
  readonly pointOfInitiation?: PointOfInitiation;
  /** Static codes only. */
  readonly infoAdicional?: string;
  /** Static codes only. */
  readonly strictKeyCheck?: boolean;
}

/** Host + path (`pix.example.com/...`): a Pix key never contains `/`. */
const HOST_AND_PATH = /^[^\s/]+\.[^\s/]+\//;

/**
 * Builds a BR Code from a charge `location` or a Pix key.
 *
 * A value that is an `https://` URL or looks like `host.domain/path` (the form
 * the API returns in `loc.location`) produces a dynamic code; anything else is
 * treated as a Pix key and produces a static code. `transactionId` and
 * `amount` are rejected (`TypeError`) for a dynamic code.
 *
 * @deprecated Use `createDynamicBrCode({ location, ... })` or
 * `createStaticBrCode({ key, ... })`, which do not guess from the string.
 */
export function generateBrCode(location: string, options: BrCodeOptions): string {
  if (typeof location !== "string" || location.trim() === "") {
    throw new TypeError("location must be a non-empty string");
  }
  const value = location.trim();
  const merchant: MerchantOptions = {
    merchantName: options.merchantName,
    merchantCity: options.merchantCity,
    ...(options.normalize === undefined ? {} : { normalize: options.normalize }),
    ...(options.uppercase === undefined ? {} : { uppercase: options.uppercase }),
  };
  const isDynamic =
    HTTPS_PREFIX.test(value) || (HOST_AND_PATH.test(value) && !SCHEME_PREFIX.test(value));
  if (isDynamic) {
    if (options.transactionId !== undefined || options.amount !== undefined) {
      throw new TypeError(
        "transactionId and amount are not allowed for a dynamic BR Code (manual §2.7): the payload behind the location carries them",
      );
    }
    if (options.infoAdicional !== undefined) {
      throw new TypeError("infoAdicional is not allowed for a dynamic BR Code");
    }
    return createDynamicBrCode({
      ...merchant,
      location: value,
      ...(options.pointOfInitiation === undefined
        ? {}
        : { pointOfInitiation: options.pointOfInitiation }),
    });
  }
  if (SCHEME_PREFIX.test(value)) {
    throw new TypeError(
      `location must be an https:// URL, a scheme-less location or a Pix key, received ${JSON.stringify(location)}`,
    );
  }
  return createStaticBrCode({
    ...merchant,
    key: value,
    ...(options.transactionId === undefined ? {} : { txid: options.transactionId }),
    ...(options.amount === undefined ? {} : { amount: options.amount }),
    ...(options.pointOfInitiation === undefined
      ? {}
      : { pointOfInitiation: options.pointOfInitiation }),
    ...(options.infoAdicional === undefined ? {} : { infoAdicional: options.infoAdicional }),
    ...(options.strictKeyCheck === undefined ? {} : { strictKeyCheck: options.strictKeyCheck }),
  });
}
