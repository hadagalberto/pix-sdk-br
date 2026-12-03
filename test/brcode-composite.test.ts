/**
 * IMPROVEMENTS-2026-12 item 10: composite BR Code for Pix Automático (BCB
 * "Manual de Padrões para Iniciação do Pix" v2.10.0 §2.8). Expected strings
 * are the manual's §2.8.5.x vectors (see test/brcode-oracle.ts).
 */

import { describe, expect, it } from "vitest";
import { PixClient } from "../src/client/client.js";
import type { HttpFetch } from "../src/client/types.js";
import { brCodeLocation, parseBrCode } from "../src/payload/brcode-parse.js";
import { inferPayloadSchema } from "../src/payload/verified.js";
import { createCompositeBrCode } from "../src/payload/brcode.js";
import {
  MANUAL_COMPOSITE_DYNAMIC,
  MANUAL_COMPOSITE_REC_ONLY,
  MANUAL_COMPOSITE_STATIC,
  independentCrc,
  walkTlv,
} from "./brcode-oracle.js";
import { decodeWithPixUtils } from "./pix-utils-oracle.js";

const MERCHANT = { merchantName: "Fulano de Tal", merchantCity: "BRASILIA" } as const;
const REC = "pix.example.com/rec/2353c790eefb11eaadc10242ac120002";
const PAYMENT = "pix.example.com/8b3da2f39a4140d1a91abd93113bd441";

describe("manual §2.8.5 vectors", () => {
  it.each([MANUAL_COMPOSITE_REC_ONLY, MANUAL_COMPOSITE_STATIC, MANUAL_COMPOSITE_DYNAMIC])(
    "vector ends with its own CRC (oracle check): %s",
    (vector) => {
      expect(vector.slice(-4)).toBe(independentCrc(vector.slice(0, -4)));
      // Template 80 = 00 GUI + 25 recurrence URL, exactly as the manual's table.
      expect(walkTlv(walkTlv(vector).find(([id]) => id === "80")?.[1] ?? "")).toEqual([
        ["00", "br.gov.bcb.pix"],
        ["25", REC],
      ]);
    },
  );

  it("§2.8.5.1 recurrence only", () => {
    expect(createCompositeBrCode({ recLocation: REC, ...MERCHANT })).toBe(
      MANUAL_COMPOSITE_REC_ONLY,
    );
  });

  it("§2.8.5.2 static data (key, R$ 100,50) and recurrence", () => {
    expect(
      createCompositeBrCode({
        recLocation: REC,
        payment: { key: "123e4567-e12b-12d1-a456-426655440000", amount: "100.50" },
        ...MERCHANT,
      }),
    ).toBe(MANUAL_COMPOSITE_STATIC);
  });

  it("§2.8.5.3 dynamic payment and recurrence", () => {
    expect(
      createCompositeBrCode({ recLocation: REC, payment: { location: PAYMENT }, ...MERCHANT }),
    ).toBe(MANUAL_COMPOSITE_DYNAMIC);
    expect(
      createCompositeBrCode({
        recLocation: `https://${REC}`,
        payment: { location: `https://${PAYMENT}` },
        ...MERCHANT,
      }),
    ).toBe(MANUAL_COMPOSITE_DYNAMIC);
  });
});

/**
 * The pinned API Pix spec (2.11.0-rc1) ships three composite `pixCopiaECola`
 * examples (spec/openapi.yaml, `dadosQR.pixCopiaECola` in the rec response
 * examples, JORNADA_2/3/4). Copied verbatim; their CRCs check out with the
 * independent oracle below. A second official source next to the manual.
 */
const SPEC_JORNADA_2 =
  "00020126180014br.gov.bcb.pix5204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***80800014br.gov.bcb.pix2558pix.example.com/qr/v2/rec/2353c790eefb11eaadc10242ac120002630462C9";
const SPEC_JORNADA_3 =
  "00020101021226760014br.gov.bcb.pix2554pix.example.com/qr/v2/8b3da2f39a4140d1a91abd93113bd4415204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***80800014br.gov.bcb.pix2558pix.example.com/qr/v2/rec/94ed2badcbc04c15b0bb7fa35319489063047741";
const SPEC_JORNADA_4 =
  "00020101021226810014br.gov.bcb.pix2559pix.example.com/qr/v2/cobv/1e6c54d3ec9449b7a7fc53b6b0f998e75204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***80800014br.gov.bcb.pix2558pix.example.com/qr/v2/rec/3ffa640fa4f14080adccb949fa2dc0d06304A441";

describe("API Pix spec pixCopiaECola examples", () => {
  const cases = [
    [SPEC_JORNADA_2, "pix.example.com/qr/v2/rec/2353c790eefb11eaadc10242ac120002", undefined],
    [
      SPEC_JORNADA_3,
      "pix.example.com/qr/v2/rec/94ed2badcbc04c15b0bb7fa353194890",
      "pix.example.com/qr/v2/8b3da2f39a4140d1a91abd93113bd441",
    ],
    [
      SPEC_JORNADA_4,
      "pix.example.com/qr/v2/rec/3ffa640fa4f14080adccb949fa2dc0d0",
      "pix.example.com/qr/v2/cobv/1e6c54d3ec9449b7a7fc53b6b0f998e7",
    ],
  ] as const;

  it.each(cases)("generator reproduces %s", (vector, recLocation, location) => {
    expect(vector.slice(-4)).toBe(independentCrc(vector.slice(0, -4)));
    expect(
      createCompositeBrCode({
        recLocation,
        ...(location === undefined ? {} : { payment: { location } }),
        ...MERCHANT,
      }),
    ).toBe(vector);
    expect(parseBrCode(vector)).toMatchObject({
      kind: "composite",
      recLocation,
      ...(location === undefined ? {} : { location }),
    });
  });
});

describe("composite rules", () => {
  it("mismatched FQDNs between payment and recurrence URLs throw RangeError (§2.8.3)", () => {
    expect(() =>
      createCompositeBrCode({
        recLocation: REC,
        payment: { location: "other.example.com/8b3da2f39a4140d1a91abd93113bd441" },
        ...MERCHANT,
      }),
    ).toThrow(RangeError);
  });

  it("a recurrence URL over 77 characters throws RangeError", () => {
    const longRec = `pix.example.com/rec/${"a".repeat(58)}`;
    expect(longRec).toHaveLength(78);
    expect(() => createCompositeBrCode({ recLocation: longRec, ...MERCHANT })).toThrow(RangeError);
  });

  it("an http:// recurrence URL throws TypeError", () => {
    expect(() => createCompositeBrCode({ recLocation: `http://${REC}`, ...MERCHANT })).toThrow(
      TypeError,
    );
  });

  it("a dynamic payment rejects amount and txid (§2.7)", () => {
    expect(() =>
      createCompositeBrCode({
        recLocation: REC,
        payment: { location: PAYMENT, amount: "1.00" },
        ...MERCHANT,
      }),
    ).toThrow(TypeError);
  });
});

describe("parseBrCode on composite codes", () => {
  it("parses §2.8.5.1 as composite with only the recurrence location", () => {
    expect(parseBrCode(MANUAL_COMPOSITE_REC_ONLY)).toMatchObject({
      kind: "composite",
      recLocation: REC,
    });
    expect(parseBrCode(MANUAL_COMPOSITE_REC_ONLY)).not.toHaveProperty("location");
  });

  it("parses §2.8.5.2 as composite with key and amount", () => {
    expect(parseBrCode(MANUAL_COMPOSITE_STATIC)).toMatchObject({
      kind: "composite",
      recLocation: REC,
      key: "123e4567-e12b-12d1-a456-426655440000",
      amount: "100.50",
      txid: "***",
    });
  });

  it("parses §2.8.5.3 as composite with both locations", () => {
    expect(parseBrCode(MANUAL_COMPOSITE_DYNAMIC)).toMatchObject({
      kind: "composite",
      recLocation: REC,
      location: PAYMENT,
      pointOfInitiation: "12",
    });
  });

  it("pix-utils independently decodes the generated composite codes", () => {
    const recOnly = decodeWithPixUtils(createCompositeBrCode({ recLocation: REC, ...MERCHANT }));
    expect(recOnly).toMatchObject({ type: "RECURRENCE", urlRec: REC });
    const dynamic = decodeWithPixUtils(
      createCompositeBrCode({ recLocation: REC, payment: { location: PAYMENT }, ...MERCHANT }),
    );
    expect(dynamic).toMatchObject({ type: "DYNAMIC", url: PAYMENT, urlRec: REC });
  });
});

describe("fetchVerified accepts a composite BR Code", () => {
  it("fetches the recurrence location of a recurrence-only code and infers the rec schema", async () => {
    const urls: string[] = [];
    const fetch: HttpFetch = (url) => {
      urls.push(url);
      return Promise.resolve({
        status: 200,
        headers: { get: () => null },
        text: () => Promise.resolve("not.a.jws"),
      });
    };
    const client = new PixClient({
      baseUrl: "https://pix.example.com/api/",
      clientId: "id",
      clientSecret: "secret",
      retry: false,
      fetch,
    });
    // The body is not a valid JWS, so verification fails after the fetch:
    // what matters here is which URL was contacted.
    await expect(client.payload.fetchVerified(MANUAL_COMPOSITE_REC_ONLY)).rejects.toThrow();
    expect(urls).toEqual([`https://${REC}`]);
    // The "/rec/" path segment selects the recurrence payload schema.
    expect(inferPayloadSchema(brCodeLocation(MANUAL_COMPOSITE_REC_ONLY))).toBe("rec");
    // A corrupted BR Code is rejected before any I/O.
    await expect(
      client.payload.fetchVerified(`${MANUAL_COMPOSITE_REC_ONLY.slice(0, -4)}0000`),
    ).rejects.toMatchObject({ code: "CRC_MISMATCH" });
    expect(urls).toHaveLength(1);
    await client.close();
  });
});
