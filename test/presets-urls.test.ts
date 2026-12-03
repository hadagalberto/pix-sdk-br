/**
 * IMPROVEMENTS-2026-12 item 3: the URLs each preset really calls, recorded
 * from an injected fetch. Expected URLs are written from the PSPs' own docs
 * (cited per value), not from `src/presets.ts`.
 */

import { describe, expect, it } from "vitest";
import { PixClient } from "../src/client/client.js";
import type { HttpFetch } from "../src/client/types.js";
import { presetClientOptions, type PspEnvironment, type PspId } from "../src/presets.js";

const TXID = "a".repeat(26);

const EXPECTED: Record<PspId, Record<PspEnvironment, { token: string; cob: string }>> = {
  efi: {
    production: {
      // https://dev.efipay.com.br/docs/api-pix/credenciais/ — "Rotas base"
      // Produção https://pix.api.efipay.com.br + "POST /oauth/token".
      token: "POST https://pix.api.efipay.com.br/oauth/token",
      // https://dev.efipay.com.br/docs/api-pix/cobrancas-imediatas — "PUT /v2/cob/:txid".
      cob: `PUT https://pix.api.efipay.com.br/v2/cob/${TXID}`,
    },
    sandbox: {
      // credenciais page — Homologação https://pix-h.api.efipay.com.br + POST /oauth/token.
      token: "POST https://pix-h.api.efipay.com.br/oauth/token",
      // cobrancas-imediatas page — "PUT /v2/cob/:txid" on the homologação host.
      cob: `PUT https://pix-h.api.efipay.com.br/v2/cob/${TXID}`,
    },
  },
  inter: {
    production: {
      // https://developers.inter.co/redocusaurus/swagger-token-yaml.yaml — servers
      // https://cdpj.partners.bancointer.com.br/oauth/v2, operation POST /token.
      token: "POST https://cdpj.partners.bancointer.com.br/oauth/v2/token",
      // https://developers.inter.co/redocusaurus/swagger-api-pix-automatico-yaml.yaml —
      // servers https://cdpj.partners.bancointer.com.br/pix/v2 + PUT /cob/{txid}.
      cob: `PUT https://cdpj.partners.bancointer.com.br/pix/v2/cob/${TXID}`,
    },
    sandbox: {
      // Same two documents, sandbox servers.
      token: "POST https://cdpj-sandbox.partners.uatinter.co/oauth/v2/token",
      cob: `PUT https://cdpj-sandbox.partners.uatinter.co/pix/v2/cob/${TXID}`,
    },
  },
};

describe.each(["efi", "inter"] as const)("preset %s", (id) => {
  it.each(["production", "sandbox"] as const)("%s calls the documented URLs", async (env) => {
    const calls: string[] = [];
    const fetch: HttpFetch = (url, init) => {
      calls.push(`${init.method.toUpperCase()} ${url}`);
      const body = url.includes("oauth") ? { access_token: "t", expires_in: 3600 } : { txid: TXID };
      return Promise.resolve({
        status: 200,
        headers: { get: () => "application/json" },
        text: () => Promise.resolve(JSON.stringify(body)),
      });
    };
    const client = new PixClient({
      ...presetClientOptions(id, env, { clientId: "id", clientSecret: "secret" }),
      fetch,
      retry: false,
    });
    await client.cob.createWithTxid(TXID, {
      calendario: { expiracao: 3600 },
      valor: { original: "1.00" },
      chave: "7d9f0335-8dcc-4054-9bf9-0dbd61d36906",
    });
    expect(calls).toEqual([EXPECTED[id][env].token, EXPECTED[id][env].cob]);
    await client.close();
  });
});
