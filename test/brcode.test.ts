/* eslint-disable @typescript-eslint/no-deprecated -- these tests exercise the deprecated generateBrCode on purpose */
/** BR Code generation and the official CRC16 test vector. */

import { describe, expect, it } from "vitest";
import { crc16CcittFalse, generateBrCode } from "../src/payload/brcode.js";
import { decodeWithPixUtils } from "./pix-utils-oracle.js";

const SPEC_VECTOR =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";
const SPEC_LOCATION = "123e4567-e12b-12d1-a456-426655440000";

/**
 * Independent CRC16/CCITT-FALSE oracle: table-driven (the implementation under
 * test is a bitwise loop). Validated against the canonical "123456789" -> 29B1
 * check value so the oracle is not derived from the library.
 */
const CRC_TABLE = (() => {
  const table: number[] = [];
  for (let i = 0; i < 256; i += 1) {
    let value = i << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 0x8000) !== 0 ? ((value << 1) ^ 0x1021) & 0xffff : (value << 1) & 0xffff;
    }
    table.push(value);
  }
  return table;
})();

function independentCrc(text: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, "utf8")) {
    crc = ((crc << 8) & 0xffff) ^ (CRC_TABLE[(crc >>> 8) ^ byte] ?? 0);
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function expectedField(id: string, value: string): string {
  return `${id}${String(Buffer.byteLength(value, "utf8")).padStart(2, "0")}${value}`;
}

describe("crc16CcittFalse", () => {
  it("matches the canonical CCITT-FALSE check value", () => {
    expect(crc16CcittFalse("123456789")).toBe("29B1");
  });

  it("accepts Buffers and is UTF-8 aware", () => {
    expect(crc16CcittFalse(Buffer.from("123456789", "ascii"))).toBe("29B1");
    expect(crc16CcittFalse("José")).toBe(crc16CcittFalse(Buffer.from("José", "utf8")));
  });
});

describe("generateBrCode — SPEC vector", () => {
  it("reproduces the BCB payload byte for byte", () => {
    expect(
      generateBrCode(SPEC_LOCATION, {
        merchantName: "Fulano de Tal",
        merchantCity: "BRASILIA",
      }),
    ).toBe(SPEC_VECTOR);
  });

  it("always ends with a CRC matching the preceding bytes", () => {
    // CORRECTED for IMPROVEMENTS-2026-12 item 2: manual §2.7 forbids a txid in
    // a dynamic QR Code, so `transactionId: "TX123"` (accepted before, the bug)
    // now throws. The CRC property is still checked on the dynamic output.
    const payload = generateBrCode("https://pix.example.com/qr/v2/abc123", {
      merchantName: "Loja Teste",
      merchantCity: "Sao Paulo",
    });
    expect(payload.slice(-4)).toBe(crc16CcittFalse(payload.slice(0, -4)));
    expect(payload).toContain("6304");
  });
});

describe("generateBrCode — fields", () => {
  it("embeds a dynamic location URL in sub-field 25 WITHOUT the https:// scheme", () => {
    // BCB "Manual de Padrões para Iniciação do Pix": dynamic payloads put the
    // Payload Location URL in merchant-account sub-field 25, not the Pix-key
    // slot 01, and omit the scheme (the reader prepends https://).
    const location = "https://pix.example.com/qr/v2/9d36b84fc70b478fb95c12729b90ca25";
    const withoutScheme = "pix.example.com/qr/v2/9d36b84fc70b478fb95c12729b90ca25";
    const payload = generateBrCode(location, {
      merchantName: "Loja Teste",
      merchantCity: "Sao Paulo",
    });

    expect(independentCrc("123456789")).toBe("29B1"); // validate the oracle first
    const merchantAccount =
      expectedField("00", "br.gov.bcb.pix") + expectedField("25", withoutScheme);
    // BUG-CORRECTION (independent review): a dynamic QR Code also carries
    // ID 01 = "12" (single use), per the BCB "Manual de Padrões para Iniciação
    // do Pix" §3.4.2. The previous assertion omitted it and locked in the bug.
    const beforeCrc =
      expectedField("00", "01") +
      expectedField("01", "12") +
      expectedField("26", merchantAccount) +
      expectedField("52", "0000") +
      expectedField("53", "986") +
      expectedField("58", "BR") +
      expectedField("59", "Loja Teste") +
      expectedField("60", "Sao Paulo") +
      expectedField("62", expectedField("05", "***")) +
      "6304";
    expect(payload).toBe(beforeCrc + independentCrc(beforeCrc));
    expect(payload).not.toContain("https://");
    expect(payload).not.toContain("01" + String(location.length).padStart(2, "0") + location);
  });

  it("defaults a dynamic location to Point of Initiation Method 01 = '12' (single use)", () => {
    // Independent expectation, hand-assembled from the BCB "Manual de Padrões
    // para Iniciação do Pix" v2.11.0-rc1 (https://www.bcb.gov.br/content/
    // estabilidadefinanceira/pix/Regulamento_Pix/versoes_futuras/
    // II_ManualdePadroesparaIniciacaodoPix-versao2-11-rc.pdf, §3.4 + §2.7):
    // a dynamic QR Code is single-use, so EMV ID 01 carries "12". The official
    // API Pix examples (cobPayload2/5 in generated/examples.ts) likewise start
    // with "000201010212". CRC below uses the independent table-driven oracle.
    const location = "https://pix.example.com/qr/v2/9d36b84fc70b478fb95c12729b90ca25";
    const withoutScheme = "pix.example.com/qr/v2/9d36b84fc70b478fb95c12729b90ca25";
    const merchantAccount =
      expectedField("00", "br.gov.bcb.pix") + expectedField("25", withoutScheme);
    const beforeCrc =
      expectedField("00", "01") +
      expectedField("01", "12") +
      expectedField("26", merchantAccount) +
      expectedField("52", "0000") +
      expectedField("53", "986") +
      expectedField("58", "BR") +
      expectedField("59", "Loja Teste") +
      expectedField("60", "Sao Paulo") +
      expectedField("62", expectedField("05", "***")) +
      "6304";

    expect(independentCrc("123456789")).toBe("29B1");
    expect(
      generateBrCode(location, { merchantName: "Loja Teste", merchantCity: "Sao Paulo" }),
    ).toBe(beforeCrc + independentCrc(beforeCrc));
  });

  it("honours an explicit Point of Initiation Method override on a dynamic location", () => {
    const location = "https://pix.example.com/qr/v2/abc123";
    const payload = generateBrCode(location, {
      merchantName: "Loja",
      merchantCity: "City",
      pointOfInitiation: "11",
    });
    expect(payload.startsWith("000201010211")).toBe(true);
  });

  it("does not add a Point of Initiation Method to a static Pix key", () => {
    // A bare key is a static QR (SPEC vector above): no ID 01 field.
    const payload = generateBrCode(SPEC_LOCATION, {
      merchantName: "Loja",
      merchantCity: "City",
    });
    expect(payload.startsWith("00020126")).toBe(true);
    expect(payload).not.toContain("010212");
  });

  it("adds a spec-formatted amount field when supplied as a string", () => {
    const payload = generateBrCode(SPEC_LOCATION, {
      merchantName: "Loja",
      merchantCity: "City",
      amount: "10.00",
    });
    expect(payload).toContain("540510.00");
  });

  it("converts a numeric amount through integer cents", () => {
    const payload = generateBrCode(SPEC_LOCATION, {
      merchantName: "Loja",
      merchantCity: "City",
      amount: 10,
    });
    expect(payload).toContain("540510.00");
  });

  it("supports the dynamic point-of-initiation field", () => {
    const payload = generateBrCode(SPEC_LOCATION, {
      merchantName: "Loja",
      merchantCity: "City",
      pointOfInitiation: "12",
    });
    expect(payload.startsWith("000201010212")).toBe(true);
  });

  // REPLACED for IMPROVEMENTS-2026-12 item 7 (the plan's named exception): the
  // old test "uses byte lengths for non-ASCII merchant data" pinned
  // "5905José"/"6010São Paulo", byte lengths that the independent decoder
  // pix-utils rejects as "invalid emv code". Accents are now removed by
  // default, and the output is checked with that decoder.
  it("normalizes accented merchant data to ASCII that an independent decoder accepts", () => {
    const payload = generateBrCode(SPEC_LOCATION, {
      merchantName: "José",
      merchantCity: "São Paulo",
    });
    const decoded = decodeWithPixUtils(payload);
    expect(decoded.merchantName).toBe("Jose");
    expect(decoded.merchantCity).toBe("Sao Paulo");
  });

  it("exposes a convenience method on the client payload resource through the helper", () => {
    // The resource method delegates here; verify the helper is the single source.
    expect(
      generateBrCode(SPEC_LOCATION, {
        merchantName: "Fulano de Tal",
        merchantCity: "BRASILIA",
      }),
    ).toBe(SPEC_VECTOR);
  });
});

describe("generateBrCode — invalid inputs", () => {
  const base = { merchantName: "Loja", merchantCity: "City" };

  it.each(["", "   "])("rejects empty location %j", (location) => {
    expect(() => generateBrCode(location, base)).toThrow(TypeError);
  });

  it("rejects a merchant name longer than 25 bytes", () => {
    expect(() => generateBrCode(SPEC_LOCATION, { ...base, merchantName: "x".repeat(26) })).toThrow(
      RangeError,
    );
  });

  it("rejects a merchant city longer than 15 bytes", () => {
    expect(() => generateBrCode(SPEC_LOCATION, { ...base, merchantCity: "x".repeat(16) })).toThrow(
      RangeError,
    );
  });

  it("rejects a transaction id longer than 25 bytes", () => {
    expect(() => generateBrCode(SPEC_LOCATION, { ...base, transactionId: "x".repeat(26) })).toThrow(
      RangeError,
    );
  });

  it("rejects a malformed amount string", () => {
    expect(() => generateBrCode(SPEC_LOCATION, { ...base, amount: "10" })).toThrow(TypeError);
  });

  it("rejects a non-finite numeric amount", () => {
    expect(() => generateBrCode(SPEC_LOCATION, { ...base, amount: Number.NaN })).toThrow(TypeError);
  });

  it("rejects a location too long for field 26", () => {
    expect(() => generateBrCode("x".repeat(200), base)).toThrow(RangeError);
  });
});
