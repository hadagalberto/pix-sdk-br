/**
 * IMPROVEMENTS-2026-12 item 8: BR Code parser. Expected values come from the
 * BCB manual vectors and from the generator *inputs* in the round-trip test,
 * never from parser output.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PixBrCodeError } from "../src/payload/brcode-errors.js";
import { brCodeLocation, parseBrCode } from "../src/payload/brcode-parse.js";
import { createStaticBrCode, type StaticBrCodeOptions } from "../src/payload/brcode.js";
import { MANUAL_DYNAMIC, MANUAL_STATIC, tlv, withCrc } from "./brcode-oracle.js";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PixBrCodeError ? error.code : `not a PixBrCodeError: ${String(error)}`;
  }
  return undefined;
}

describe("parseBrCode — manual vectors", () => {
  it("parses the §2.6.3 static vector", () => {
    expect(parseBrCode(MANUAL_STATIC)).toEqual({
      kind: "static",
      key: "123e4567-e12b-12d1-a456-426655440000",
      txid: "***",
      merchantName: "Fulano de Tal",
      merchantCity: "BRASILIA",
      merchantCategoryCode: "0000",
      transactionCurrency: "986",
      countryCode: "BR",
    });
  });

  it("parses the §2.7.2 dynamic vector", () => {
    expect(parseBrCode(MANUAL_DYNAMIC)).toEqual({
      kind: "dynamic",
      location: "pix.example.com/8b3da2f39a4140d1a91abd93113bd441",
      pointOfInitiation: "12",
      txid: "***",
      merchantName: "Fulano de Tal",
      merchantCity: "BRASILIA",
      merchantCategoryCode: "0000",
      transactionCurrency: "986",
      countryCode: "BR",
    });
    expect(brCodeLocation(MANUAL_DYNAMIC)).toBe("pix.example.com/8b3da2f39a4140d1a91abd93113bd441");
  });

  it("static codes have no location", () => {
    expect(codeOf(() => brCodeLocation(MANUAL_STATIC))).toBe("NO_LOCATION");
  });
});

describe("parseBrCode — defects", () => {
  it("a single flipped character throws CRC_MISMATCH", () => {
    // Flip "Fulano" to "Gulano": same length, so the TLV stays well formed.
    const flipped = MANUAL_STATIC.replace("Fulano", "Gulano");
    expect(flipped).not.toBe(MANUAL_STATIC);
    expect(codeOf(() => parseBrCode(flipped))).toBe("CRC_MISMATCH");
  });

  it("a wrong CRC throws CRC_MISMATCH", () => {
    expect(codeOf(() => parseBrCode(`${MANUAL_STATIC.slice(0, -4)}0000`))).toBe("CRC_MISMATCH");
  });

  it("accepts a lowercase CRC (hex is case-insensitive)", () => {
    expect(parseBrCode(MANUAL_DYNAMIC.slice(0, -4) + "64e4").kind).toBe("dynamic");
  });

  it.each([10, 50, MANUAL_STATIC.length - 2])(
    "a code truncated to %i characters throws INVALID_TLV",
    (length) => {
      expect(codeOf(() => parseBrCode(MANUAL_STATIC.slice(0, length)))).toBe("INVALID_TLV");
    },
  );

  it("non-numeric lengths and empty input throw INVALID_TLV", () => {
    expect(codeOf(() => parseBrCode("00XX01"))).toBe("INVALID_TLV");
    expect(codeOf(() => parseBrCode(""))).toBe("INVALID_TLV");
  });

  it("a code without the Pix GUI throws NOT_PIX", () => {
    const body =
      tlv("00", "01") +
      tlv("26", tlv("00", "com.example.other") + tlv("01", "abc")) +
      tlv("52", "0000") +
      tlv("53", "986") +
      tlv("58", "BR") +
      tlv("59", "Loja") +
      tlv("60", "Recife") +
      tlv("62", tlv("05", "***"));
    expect(codeOf(() => parseBrCode(withCrc(body)))).toBe("NOT_PIX");
  });

  it("a missing merchant name throws MISSING_FIELD", () => {
    const body =
      tlv("00", "01") +
      tlv("26", tlv("00", "br.gov.bcb.pix") + tlv("01", "+5561912345678")) +
      tlv("52", "0000") +
      tlv("53", "986") +
      tlv("58", "BR") +
      tlv("60", "Recife") +
      tlv("62", tlv("05", "***"));
    expect(codeOf(() => parseBrCode(withCrc(body)))).toBe("MISSING_FIELD");
  });

  it("a txid with a hyphen throws INVALID_FIELD", () => {
    const body =
      tlv("00", "01") +
      tlv("26", tlv("00", "br.gov.bcb.pix") + tlv("01", "+5561912345678")) +
      tlv("52", "0000") +
      tlv("53", "986") +
      tlv("58", "BR") +
      tlv("59", "Loja") +
      tlv("60", "Recife") +
      tlv("62", tlv("05", "pedido-1"));
    expect(codeOf(() => parseBrCode(withCrc(body)))).toBe("INVALID_FIELD");
  });
});

describe("parseBrCode — GUI is case-insensitive (manual §2.5 footnote 10)", () => {
  it("parses BR.GOV.BCB.PIX with a recomputed CRC", () => {
    const body = MANUAL_STATIC.slice(0, -8).replace("br.gov.bcb.pix", "BR.GOV.BCB.PIX");
    const code = withCrc(body);
    expect(code).toContain("BR.GOV.BCB.PIX");
    expect(parseBrCode(code)).toMatchObject({
      kind: "static",
      key: "123e4567-e12b-12d1-a456-426655440000",
    });
  });
});

describe("parseBrCode — round trip with createStaticBrCode", () => {
  const keyArb = fc.oneof(
    fc.stringMatching(/^\d{11}$/),
    fc.stringMatching(/^[0-9A-Z]{12}\d{2}$/),
    fc.stringMatching(/^\+55\d{10,11}$/),
    fc.stringMatching(/^[a-z0-9._]{1,20}@[a-z0-9]{1,15}\.com$/),
    fc.uuid().map((value) => value.toLowerCase()),
  );
  const textArb = (max: number) =>
    fc.stringMatching(new RegExp(`^[A-Za-z0-9][A-Za-z0-9 .-]{0,${String(max - 1)}}$`));
  const inputArb = fc.record({
    key: keyArb,
    merchantName: textArb(25),
    merchantCity: textArb(15),
    amount: fc.option(
      fc
        .tuple(fc.integer({ min: 0, max: 99_999_999 }), fc.integer({ min: 0, max: 99 }))
        .map(([reais, cents]) => `${String(reais)}.${String(cents).padStart(2, "0")}`),
      { nil: undefined },
    ),
    txid: fc.option(fc.stringMatching(/^[A-Za-z0-9]{1,25}$/), { nil: undefined }),
    infoAdicional: fc.option(textArb(20), { nil: undefined }),
  });

  it("parseBrCode(createStaticBrCode(x)) returns x for 200 random inputs", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const options = Object.fromEntries(
          Object.entries(input).filter(([, value]) => value !== undefined),
        ) as unknown as StaticBrCodeOptions;
        const parsed = parseBrCode(createStaticBrCode(options));
        expect(parsed.kind).toBe("static");
        if (parsed.kind !== "static") return;
        expect(parsed.key).toBe(input.key);
        expect(parsed.merchantName).toBe(input.merchantName);
        expect(parsed.merchantCity).toBe(input.merchantCity);
        expect(parsed.amount).toBe(input.amount);
        expect(parsed.txid).toBe(input.txid ?? "***");
        expect(parsed.infoAdicional).toBe(input.infoAdicional);
      }),
      { numRuns: 200, seed: 20261203 },
    );
  });
});
