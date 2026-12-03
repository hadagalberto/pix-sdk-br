/**
 * IMPROVEMENTS-2026-12 item 5: a received Pix can carry the txid of a static
 * QR Code. BCB "Manual de Padrões para Iniciação do Pix" v2.10.0 §2.6.2
 * limits that txid to 25 characters of a-z, A-Z and 0-9 and requires the
 * payer PSP to retransmit it intact. The spec's own override on `Pix.txid`
 * is `[a-zA-Z0-9]{1,35}`, so the accepted range is 1..35 alphanumerics.
 * Before erratum `pix-txid-allof-static-qr`, the conjunction with `TxId`
 * (26..35) rejected every static-QR payment.
 */

import { describe, expect, it } from "vitest";
import { handleWebhookRequest } from "../src/webhooks/http.js";
import { parseWebhook } from "../src/webhooks/parse.js";

function body(txid: string): string {
  return JSON.stringify({
    pix: [
      {
        endToEndId: "E12345678202012211340abcdefghijk",
        txid,
        chave: "+5511999999999",
        valor: "10.00",
        horario: "2020-12-21T13:40:34.000Z",
      },
    ],
  });
}

describe("parseWebhook accepts static-QR txids (item 5)", () => {
  it.each([
    ["1 character", "a"],
    ["9 characters (manual-style)", "abc123XYZ"],
    ["25 characters (static QR maximum, §2.6.2)", "A".repeat(25)],
    ["35 characters (spec override maximum)", "z9".repeat(17) + "Q"],
  ])("accepts %s", (_label, txid) => {
    const result = parseWebhook(body(txid));
    expect(result.ok).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["36 characters", "a".repeat(36)],
    ["a hyphen (outside a-z, A-Z, 0-9)", "pedido-123"],
  ])("rejects %s", (_label, txid) => {
    const result = parseWebhook(body(txid));
    expect(result.ok).toBe(false);
  });

  it("the shared HTTP pipeline answers 200 for a 9-character txid", async () => {
    const seen: unknown[] = [];
    const outcome = await handleWebhookRequest({
      method: "POST",
      url: "/pix",
      body: body("abc123XYZ"),
      options: { onWebhook: (result) => void seen.push(result) },
    });
    expect(outcome.status).toBe(200);
    expect(seen).toHaveLength(1);
  });
});
