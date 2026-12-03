/**
 * IMPROVEMENTS-2026-12 item 7: static BR Code input validation and
 * normalization. Sources: BCB "Manual de Padrões para Iniciação do Pix"
 * v2.10.0 §2.5.1 (key formats and examples), §2.6.1 (99-character template
 * budget), §2.6.2 (txid charset a-z, A-Z, 0-9 and 25-character limit). The
 * decoder checks use pix-utils, an independent implementation.
 */

import { describe, expect, it } from "vitest";
import { createStaticBrCode } from "../src/payload/brcode.js";
import { tlv, walkTlv } from "./brcode-oracle.js";
import { decodeWithPixUtils } from "./pix-utils-oracle.js";

const BASE = { merchantName: "Loja", merchantCity: "Recife" } as const;
const KEY = "123e4567-e12b-12d1-a456-426655440000";

/**
 * Independent CPF check-digit routine (Receita Federal rule): digit 10 uses
 * weights 10..2, digit 11 uses weights 11..2; dv = (sum * 10) mod 11, with 10
 * mapped to 0.
 */
function cpfWithCheckDigits(base9: string): string {
  const digits = base9.split("").map((char) => Number(char));
  for (const firstWeight of [10, 11]) {
    const sum = digits.reduce((acc, digit, index) => acc + digit * (firstWeight - index), 0);
    const dv = (sum * 10) % 11;
    digits.push(dv === 10 ? 0 : dv);
  }
  return digits.join("");
}

/**
 * Independent CNPJ check-digit routine, alphanumeric-aware (Receita Federal,
 * IN RFB 2.229/2024): value = ASCII code - 48; weights 2..9 from the right,
 * cycling; dv = 0 if sum mod 11 < 2, else 11 - (sum mod 11).
 */
function cnpjWithCheckDigits(base12: string): string {
  const values = base12.split("").map((char) => char.charCodeAt(0) - 48);
  for (let round = 0; round < 2; round += 1) {
    let sum = 0;
    for (let i = values.length - 1, weight = 2; i >= 0; i -= 1) {
      sum += (values[i] ?? 0) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }
    const remainder = sum % 11;
    values.push(remainder < 2 ? 0 : 11 - remainder);
  }
  return base12 + values.slice(12).join("");
}

describe("txid (manual §2.6.2)", () => {
  it.each([
    ["pedido-123", TypeError],
    ["pedido 1", TypeError],
    ["ação", TypeError],
    ["a".repeat(26), RangeError],
    ["", RangeError],
  ] as const)("rejects %j", (txid, errorType) => {
    expect(() => createStaticBrCode({ ...BASE, key: KEY, txid })).toThrow(errorType);
  });

  it("accepts abc123XYZ and writes it to 62-05", () => {
    const code = createStaticBrCode({ ...BASE, key: KEY, txid: "abc123XYZ" });
    const additional = walkTlv(code).find(([id]) => id === "62")?.[1] ?? "";
    expect(walkTlv(additional)).toEqual([["05", "abc123XYZ"]]);
    expect(decodeWithPixUtils(code)).toMatchObject({ type: "STATIC", txid: "abc123XYZ" });
  });

  it("accepts the 25-character maximum and ***", () => {
    expect(() => createStaticBrCode({ ...BASE, key: KEY, txid: "A".repeat(25) })).not.toThrow();
    expect(() => createStaticBrCode({ ...BASE, key: KEY, txid: "***" })).not.toThrow();
  });
});

describe("Pix key formats (manual §2.5.1)", () => {
  it.each([
    "12345678900",
    "00038166000105",
    "12ABC34501DE35",
    "+5561912345678",
    "fulano_da_silva.recebedor@example.com",
    "123e4567-e12b-12d1-a456-426655440000",
  ])("accepts the manual example key %s", (key) => {
    const code = createStaticBrCode({ ...BASE, key });
    const decoded = decodeWithPixUtils(code);
    expect(decoded.type).toBe("STATIC");
    expect("pixKey" in decoded ? decoded.pixKey : undefined).toBe(key);
  });

  it.each([
    ["not a key at all", TypeError],
    ["5561912345678", TypeError], // phone without "+"
    ["123E4567-E12B-12D1-A456-426655440000", TypeError], // random keys are lowercase
    ["1234567890", TypeError], // 10 digits: neither CPF nor CNPJ
    ["x".repeat(78), RangeError],
  ] as const)("rejects %j", (key, errorType) => {
    expect(() => createStaticBrCode({ ...BASE, key })).toThrow(errorType);
  });

  it("does not check CPF/CNPJ digits by default (the manual's own CPF example is invalid)", () => {
    expect(cpfWithCheckDigits("123456789")).not.toBe("12345678900");
    expect(() => createStaticBrCode({ ...BASE, key: "12345678900" })).not.toThrow();
  });

  it("strictKeyCheck validates CPF check digits", () => {
    const valid = cpfWithCheckDigits("123456789");
    expect(valid).toBe("12345678909");
    expect(() => createStaticBrCode({ ...BASE, key: "12345678900", strictKeyCheck: true })).toThrow(
      TypeError,
    );
    expect(() => createStaticBrCode({ ...BASE, key: valid, strictKeyCheck: true })).not.toThrow();
  });

  it("strictKeyCheck validates numeric and alphanumeric CNPJ check digits", () => {
    const numeric = cnpjWithCheckDigits("000381660001");
    expect(numeric).toBe("00038166000105"); // the manual's CNPJ example is valid
    const alphanumeric = cnpjWithCheckDigits("12ABC34501DE");
    expect(alphanumeric).toBe("12ABC34501DE35"); // so is its alphanumeric example
    for (const key of [numeric, alphanumeric]) {
      expect(() => createStaticBrCode({ ...BASE, key, strictKeyCheck: true })).not.toThrow();
    }
    expect(() =>
      createStaticBrCode({ ...BASE, key: "12ABC34501DE36", strictKeyCheck: true }),
    ).toThrow(TypeError);
  });
});

describe("merchant text normalization", () => {
  it("removes diacritics so pix-utils decodes the code; case is preserved", () => {
    const code = createStaticBrCode({ ...BASE, key: KEY, merchantName: "José Café" });
    const decoded = decodeWithPixUtils(code);
    expect(decoded.merchantName).toBe("Jose Cafe");
    expect(walkTlv(code).find(([id]) => id === "59")?.[1]).toBe("Jose Cafe");
  });

  it("uppercase: true upper-cases name and city", () => {
    const code = createStaticBrCode({
      key: KEY,
      merchantName: "José Café",
      merchantCity: "São Paulo",
      uppercase: true,
    });
    const top = walkTlv(code);
    expect(top.find(([id]) => id === "59")?.[1]).toBe("JOSE CAFE");
    expect(top.find(([id]) => id === "60")?.[1]).toBe("SAO PAULO");
  });

  it("rejects characters with no ASCII form", () => {
    expect(() => createStaticBrCode({ ...BASE, key: KEY, merchantName: "Loja 😀" })).toThrow(
      TypeError,
    );
    expect(() => createStaticBrCode({ ...BASE, key: KEY, merchantName: "Straße" })).toThrow(
      TypeError,
    );
  });

  it("normalize: false keeps the text and counts characters, not bytes", () => {
    const code = createStaticBrCode({ ...BASE, key: KEY, merchantName: "José", normalize: false });
    expect(code).toContain(tlv("59", "José"));
    expect(code).toContain("5904José");
  });

  it("length limits apply after normalization (25 name, 15 city)", () => {
    expect(() =>
      createStaticBrCode({ ...BASE, key: KEY, merchantName: "é".repeat(25) }),
    ).not.toThrow();
    expect(() => createStaticBrCode({ ...BASE, key: KEY, merchantName: "x".repeat(26) })).toThrow(
      RangeError,
    );
    expect(() => createStaticBrCode({ ...BASE, key: KEY, merchantCity: "x".repeat(16) })).toThrow(
      RangeError,
    );
  });
});

describe("infoAdicional (26-02)", () => {
  it("writes 0209Pedido 42 inside field 26 and decodes with pix-utils", () => {
    const code = createStaticBrCode({ ...BASE, key: KEY, infoAdicional: "Pedido 42" });
    const account = walkTlv(code).find(([id]) => id === "26")?.[1] ?? "";
    expect(account).toBe(tlv("00", "br.gov.bcb.pix") + tlv("01", KEY) + "0209Pedido 42");
    const decoded = decodeWithPixUtils(code);
    expect("infoAdicional" in decoded ? decoded.infoAdicional : undefined).toBe("Pedido 42");
  });

  it("keeps field 26 within 99 characters (manual §2.6.1)", () => {
    // GUI 18 + key 4+36 = 58; 99 - 58 - 4 = 37 characters left for the text.
    expect(() =>
      createStaticBrCode({ ...BASE, key: KEY, infoAdicional: "x".repeat(37) }),
    ).not.toThrow();
    expect(() => createStaticBrCode({ ...BASE, key: KEY, infoAdicional: "x".repeat(38) })).toThrow(
      RangeError,
    );
  });
});
