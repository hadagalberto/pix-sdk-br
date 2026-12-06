/**
 * BR Code parsing and validation.
 *
 * The parser is strict: EMV TLV lengths are counted in characters (UTF-16
 * code units, the unit the generator writes), the `6304` CRC must match, the
 * Pix GUI is compared case-insensitively (manual §2.5, footnote 10: "O GUI -
 * DNS reverso - é case insensitive") and every field the BCB "Manual de
 * Padrões para Iniciação do Pix" marks as mandatory must be present. Like the
 * generator, it imports nothing from Node.js.
 */

import { PixBrCodeError } from "./brcode-errors.js";
import {
  PIX_GUI,
  crc16CcittFalse,
  detectPixKeyType,
  locationAuthority,
  normalizeLocation,
  type PointOfInitiation,
} from "./brcode.js";

/** Fields common to every parsed BR Code. */
export interface ParsedBrCodeBase {
  /** Merchant name (field 59). */
  readonly merchantName: string;
  /** Merchant city (field 60). */
  readonly merchantCity: string;
  /** Point of Initiation Method (field 01), when present. */
  readonly pointOfInitiation?: PointOfInitiation;
  /** Merchant category code (field 52). */
  readonly merchantCategoryCode: string;
  /** ISO 4217 numeric currency (field 53). `986` for BRL. */
  readonly transactionCurrency: string;
  /** Country code (field 58). */
  readonly countryCode: string;
  /** Reference label (62-05): a txid or `***`. */
  readonly txid: string;
  /** Postal code (field 61), when present. */
  readonly postalCode?: string;
}

/** A static BR Code (manual §2.6). */
export interface ParsedStaticBrCode extends ParsedBrCodeBase {
  readonly kind: "static";
  readonly key: string;
  readonly amount?: string;
  readonly infoAdicional?: string;
  /** ISPB of the withdrawal service facilitator (26-03), Pix Saque. */
  readonly fss?: string;
}

/** A dynamic BR Code (manual §2.7). */
export interface ParsedDynamicBrCode extends ParsedBrCodeBase {
  readonly kind: "dynamic";
  /** Payload location without scheme (26-25). */
  readonly location: string;
}

/** A composite BR Code with Pix Automático recurrence (manual §2.8). */
export interface ParsedCompositeBrCode extends ParsedBrCodeBase {
  readonly kind: "composite";
  /** Recurrence payload location without scheme (80..99-25). */
  readonly recLocation: string;
  /** Dynamic payment location (26-25), when present. */
  readonly location?: string;
  /** Static payment key (26-01), when present. */
  readonly key?: string;
  readonly amount?: string;
  readonly infoAdicional?: string;
}

export type ParsedBrCode = ParsedStaticBrCode | ParsedDynamicBrCode | ParsedCompositeBrCode;

interface Tlv {
  readonly id: string;
  readonly value: string;
}

const TWO_DIGITS = /^\d{2}$/;

function fail(code: ConstructorParameters<typeof PixBrCodeError>[0], message: string): never {
  throw new PixBrCodeError(code, message);
}

/** Walks one TLV level. Lengths are 01..99 characters; IDs must not repeat. */
function walk(data: string, context: string): Map<string, string> {
  const fields = new Map<string, string>();
  let offset = 0;
  while (offset < data.length) {
    if (offset + 4 > data.length) {
      fail("INVALID_TLV", `${context}: truncated field header at offset ${String(offset)}`);
    }
    const id = data.slice(offset, offset + 2);
    const lengthText = data.slice(offset + 2, offset + 4);
    if (!TWO_DIGITS.test(id) || !TWO_DIGITS.test(lengthText)) {
      fail("INVALID_TLV", `${context}: invalid field header at offset ${String(offset)}`);
    }
    const length = Number(lengthText);
    if (length === 0) fail("INVALID_TLV", `${context}: field ${id} has length 00`);
    const end = offset + 4 + length;
    if (end > data.length) {
      fail(
        "INVALID_TLV",
        `${context}: field ${id} declares ${String(length)} characters but only ${String(data.length - offset - 4)} remain`,
      );
    }
    if (fields.has(id)) fail("INVALID_TLV", `${context}: field ${id} appears twice`);
    fields.set(id, data.slice(offset + 4, end));
    offset = end;
  }
  return fields;
}

function walkList(data: string, context: string): Tlv[] {
  return [...walk(data, context)].map(([id, value]) => ({ id, value }));
}

function required(fields: Map<string, string>, id: string, name: string): string {
  const value = fields.get(id);
  if (value === undefined) fail("MISSING_FIELD", `mandatory field ${id} (${name}) is missing`);
  return value;
}

function validateLocation(value: string): void {
  try {
    if (normalizeLocation(value) === value) return;
  } catch {
    // Present a parser error for malformed locations instead of a builder error.
  }
  fail("INVALID_FIELD", "Pix location must be a valid scheme-less URL");
}

function inRange(id: string, low: number, high: number): boolean {
  const numeric = Number(id);
  return numeric >= low && numeric <= high;
}

/** Finds the Pix template (GUI `br.gov.bcb.pix`, case-insensitive) in an ID range. */
function pixTemplate(
  top: readonly Tlv[],
  low: number,
  high: number,
): Map<string, string> | undefined {
  for (const entry of top) {
    if (!inRange(entry.id, low, high)) continue;
    const sub = walk(entry.value, `template ${entry.id}`);
    if (sub.get("00")?.toLowerCase() === PIX_GUI) return sub;
  }
  return undefined;
}

/**
 * Parses and validates a BR Code ("copia e cola" string).
 *
 * Throws `PixBrCodeError` with a stable `code` (`INVALID_TLV`,
 * `CRC_MISMATCH`, `MISSING_FIELD`, `INVALID_FIELD`, `NOT_PIX`) on any defect.
 */
export function parseBrCode(code: string): ParsedBrCode {
  if (typeof code !== "string" || code.length === 0) {
    fail("INVALID_TLV", "BR Code must be a non-empty string");
  }
  const top = walkList(code, "BR Code");
  const fields = new Map(top.map((entry) => [entry.id, entry.value]));

  // Field 00 comes first and is "01"; field 63 (CRC) comes last with 4 characters.
  const first = top[0];
  if (first?.id !== "00" || first.value !== "01") {
    fail("INVALID_FIELD", 'BR Code must start with the payload format indicator "000201"');
  }
  const last = top[top.length - 1];
  if (last?.id !== "63") fail("INVALID_TLV", "the CRC field 63 must be the last field");
  if (!/^[0-9A-Fa-f]{4}$/.test(last.value)) {
    fail("INVALID_TLV", "the CRC field 63 must hold 4 hexadecimal digits");
  }
  const expectedCrc = crc16CcittFalse(code.slice(0, -4));
  if (last.value.toUpperCase() !== expectedCrc) {
    fail("CRC_MISMATCH", `CRC ${last.value} does not match the computed ${expectedCrc}`);
  }

  const pointOfInitiation = fields.get("01");
  if (pointOfInitiation !== undefined && pointOfInitiation !== "11" && pointOfInitiation !== "12") {
    fail(
      "INVALID_FIELD",
      `field 01 (point of initiation) must be 11 or 12, got ${pointOfInitiation}`,
    );
  }

  const account = pixTemplate(top, 26, 51);
  const recurrence = pixTemplate(top, 80, 99);
  if (account === undefined) {
    fail("NOT_PIX", `no merchant account template (26..51) carries the GUI ${PIX_GUI}`);
  }

  const merchantCategoryCode = required(fields, "52", "merchant category code");
  const transactionCurrency = required(fields, "53", "transaction currency");
  const countryCode = required(fields, "58", "country code");
  const merchantName = required(fields, "59", "merchant name");
  const merchantCity = required(fields, "60", "merchant city");
  if (!/^\d{4}$/.test(merchantCategoryCode)) {
    fail("INVALID_FIELD", "field 52 (merchant category code) must be 4 digits");
  }
  if (transactionCurrency !== "986") {
    fail("INVALID_FIELD", `field 53 (currency) must be 986 (BRL), got ${transactionCurrency}`);
  }
  if (merchantName.length > 25) fail("INVALID_FIELD", "field 59 exceeds 25 characters");
  if (merchantCity.length > 15) fail("INVALID_FIELD", "field 60 exceeds 15 characters");

  const amount = fields.get("54");
  if (amount !== undefined && !/^\d{1,10}(\.\d{1,2})?$/.test(amount)) {
    fail("INVALID_FIELD", `field 54 (amount) is not a decimal amount: ${amount}`);
  }

  // Manual §2.6 footnote 21: the 62-05 reference label is always present.
  const additional = walk(required(fields, "62", "additional data"), "field 62");
  const txid = required(additional, "05", "reference label (txid)");
  if (txid !== "***" && !/^[A-Za-z0-9]{1,25}$/.test(txid)) {
    fail("INVALID_FIELD", `field 62-05 (txid) must be *** or 1..25 of [A-Za-z0-9], got ${txid}`);
  }

  const postalCode = fields.get("61");
  const base: ParsedBrCodeBase = {
    merchantName,
    merchantCity,
    merchantCategoryCode,
    transactionCurrency,
    countryCode,
    txid,
    ...(pointOfInitiation === undefined ? {} : { pointOfInitiation }),
    ...(postalCode === undefined ? {} : { postalCode }),
  };

  const key = account.get("01");
  const location = account.get("25");
  const infoAdicional = account.get("02");
  const fss = account.get("03");
  if (key !== undefined && location !== undefined) {
    fail("INVALID_FIELD", "template 26 carries both a key (01) and a location (25)");
  }
  if (key !== undefined && detectPixKeyType(key) === undefined) {
    fail("INVALID_FIELD", "template 26 has an invalid Pix key");
  }
  if (location !== undefined) {
    validateLocation(location);
    if (txid !== "***" || amount !== undefined || infoAdicional !== undefined) {
      fail(
        "INVALID_FIELD",
        "dynamic BR Code must take its txid and amount from the signed payload",
      );
    }
  }

  if (recurrence !== undefined) {
    const recLocation = recurrence.get("25");
    if (recLocation === undefined) {
      fail("MISSING_FIELD", "recurrence template (80..99) has no URL sub-field 25");
    }
    validateLocation(recLocation);
    if (location !== undefined && locationAuthority(location) !== locationAuthority(recLocation)) {
      fail("INVALID_FIELD", "payment and recurrence locations must use the same authority");
    }
    return {
      kind: "composite",
      ...base,
      recLocation,
      ...(location === undefined ? {} : { location }),
      ...(key === undefined ? {} : { key }),
      ...(amount === undefined ? {} : { amount }),
      ...(infoAdicional === undefined ? {} : { infoAdicional }),
    };
  }
  if (location !== undefined) {
    return { kind: "dynamic", ...base, location };
  }
  if (key === undefined) {
    fail("MISSING_FIELD", "template 26 has neither a key (01) nor a location (25)");
  }
  return {
    kind: "static",
    ...base,
    key,
    ...(amount === undefined ? {} : { amount }),
    ...(infoAdicional === undefined ? {} : { infoAdicional }),
    ...(fss === undefined ? {} : { fss }),
  };
}

/**
 * Returns the payload location a BR Code points to: the dynamic location, or
 * for a composite code the payment location when present, else the
 * recurrence location. Throws `PixBrCodeError` `NO_LOCATION` for a static code.
 */
export function brCodeLocation(code: string): string {
  const parsed = parseBrCode(code);
  if (parsed.kind === "dynamic") return parsed.location;
  if (parsed.kind === "composite") return parsed.location ?? parsed.recLocation;
  return fail("NO_LOCATION", "a static BR Code has no payload location");
}
