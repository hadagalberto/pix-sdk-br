/* eslint-disable @typescript-eslint/no-deprecated -- these tests exercise the deprecated generateBrCode on purpose */
/**
 * IMPROVEMENTS-2026-12 items 1 and 2: dynamic BR Codes from the location the
 * API really returns (no scheme), checked against the BCB manual vectors and
 * the independent decoder pix-utils.
 */

import { describe, expect, it } from "vitest";
import { createDynamicBrCode, createStaticBrCode, generateBrCode } from "../src/payload/brcode.js";
import { MANUAL_DYNAMIC, MANUAL_STATIC, independentCrc, walkTlv } from "./brcode-oracle.js";
import { decodeWithPixUtils } from "./pix-utils-oracle.js";

const LOCATION = "pix.example.com/8b3da2f39a4140d1a91abd93113bd441";
const MERCHANT = { merchantName: "Fulano de Tal", merchantCity: "BRASILIA" } as const;

describe("manual vectors are self-consistent (oracle check)", () => {
  it("the independent CRC has the CCITT-FALSE check value", () => {
    expect(independentCrc("123456789")).toBe("29B1");
  });

  it.each([MANUAL_STATIC, MANUAL_DYNAMIC])("vector %s ends with its own CRC", (vector) => {
    expect(vector.slice(-4)).toBe(independentCrc(vector.slice(0, -4)));
  });
});

describe("dynamic BR Code (item 1)", () => {
  it("dynamic vector from Manual §2.7.2", () => {
    expect(createDynamicBrCode({ location: LOCATION, ...MERCHANT })).toBe(MANUAL_DYNAMIC);
  });

  it("strips an https:// prefix (manual §2.5.2: locations carry no scheme)", () => {
    expect(createDynamicBrCode({ location: `https://${LOCATION}`, ...MERCHANT })).toBe(
      MANUAL_DYNAMIC,
    );
    expect(createDynamicBrCode({ location: `HTTPS://${LOCATION}`, ...MERCHANT })).toBe(
      MANUAL_DYNAMIC,
    );
  });

  it("legacy generateBrCode with the schemeless location equals the manual vector", () => {
    expect(generateBrCode(LOCATION, MERCHANT)).toBe(MANUAL_DYNAMIC);
  });

  it("legacy generateBrCode with https:// prepended equals the same vector", () => {
    expect(generateBrCode(`https://${LOCATION}`, MERCHANT)).toBe(MANUAL_DYNAMIC);
  });

  it("static vector from Manual §2.6.3 still passes", () => {
    expect(createStaticBrCode({ key: "123e4567-e12b-12d1-a456-426655440000", ...MERCHANT })).toBe(
      MANUAL_STATIC,
    );
    expect(generateBrCode("123e4567-e12b-12d1-a456-426655440000", MERCHANT)).toBe(MANUAL_STATIC);
  });

  it("location over 77 characters throws RangeError", () => {
    // 16 + 62 = 78 characters after the (absent) scheme.
    const location = `pix.example.com/${"x".repeat(62)}`;
    expect(location).toHaveLength(78);
    expect(() => createDynamicBrCode({ location, ...MERCHANT })).toThrow(RangeError);
    expect(() => createDynamicBrCode({ location: `https://${location}`, ...MERCHANT })).toThrow(
      RangeError,
    );
    // Exactly 77 is allowed.
    expect(() =>
      createDynamicBrCode({ location: location.slice(0, 77), ...MERCHANT }),
    ).not.toThrow();
  });

  it.each(["http://pix.example.com/x", "ftp://pix.example.com/x", "javascript:alert(1)"])(
    "scheme %s throws TypeError",
    (location) => {
      expect(() => createDynamicBrCode({ location, ...MERCHANT })).toThrow(TypeError);
      expect(() => generateBrCode(location, MERCHANT)).toThrow(TypeError);
    },
  );

  it("rejects a location that is not host/path", () => {
    expect(() => createDynamicBrCode({ location: "not a url", ...MERCHANT })).toThrow(TypeError);
    expect(() => createDynamicBrCode({ location: "pix.example.com", ...MERCHANT })).toThrow(
      TypeError,
    );
  });

  it("pix-utils decodes the dynamic output as DYNAMIC with the same URL", () => {
    const decoded = decodeWithPixUtils(createDynamicBrCode({ location: LOCATION, ...MERCHANT }));
    expect(decoded.type).toBe("DYNAMIC");
    expect("url" in decoded ? decoded.url : undefined).toBe(LOCATION);
  });

  it("pix-utils decodes the legacy output for the schemeless location as DYNAMIC", () => {
    // Before the fix the location went to sub-field 01 and pix-utils
    // reported STATIC with pixKey = the URL.
    const decoded = decodeWithPixUtils(generateBrCode(LOCATION, MERCHANT));
    expect(decoded.type).toBe("DYNAMIC");
  });
});

describe("dynamic BR Code rejects txid and amount (item 2, manual §2.7)", () => {
  it("createDynamicBrCode throws TypeError for transactionId, txid or amount", () => {
    for (const extra of [{ transactionId: "abc123" }, { txid: "abc123" }, { amount: "10.00" }]) {
      expect(() =>
        createDynamicBrCode({ location: LOCATION, ...MERCHANT, ...(extra as object) }),
      ).toThrow(TypeError);
    }
  });

  it("legacy generateBrCode throws TypeError for transactionId or amount with a location", () => {
    for (const location of [LOCATION, `https://${LOCATION}`]) {
      expect(() => generateBrCode(location, { ...MERCHANT, transactionId: "abc123" })).toThrow(
        TypeError,
      );
      expect(() => generateBrCode(location, { ...MERCHANT, amount: "10.00" })).toThrow(TypeError);
      expect(() => generateBrCode(location, { ...MERCHANT, amount: 10 })).toThrow(TypeError);
    }
  });

  it.each([
    LOCATION,
    "pix.example.com/qr/v2/cobv/9d36b84fc70b478fb95c12729b90ca25",
    "qrcodes.psp.example:8443/v2/abc",
  ])("output for %s has 62 = 05 *** and no field 54 (TLV walk)", (location) => {
    const code = createDynamicBrCode({ location, merchantName: "Loja", merchantCity: "Recife" });
    const top = walkTlv(code);
    const ids = top.map(([id]) => id);
    expect(ids).not.toContain("54");
    const additional = top.find(([id]) => id === "62")?.[1];
    expect(additional).toBe("0503***");
    expect(walkTlv(additional ?? "")).toEqual([["05", "***"]]);
    const account = walkTlv(top.find(([id]) => id === "26")?.[1] ?? "");
    expect(account).toEqual([
      ["00", "br.gov.bcb.pix"],
      ["25", location],
    ]);
    expect(top.find(([id]) => id === "01")?.[1]).toBe("12");
  });
});
