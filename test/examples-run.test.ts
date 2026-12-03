/**
 * IMPROVEMENTS-2026-12 item 2: the README / example flow must run as written.
 * Before the fix it always threw `RangeError: transactionId must be between 1
 * and 25 bytes`, because it passed the 32-character txid into the BR Code.
 *
 * The fake PSP returns the spec's own example response for PUT /cob/{txid}
 * (`cobResponse1`, schemeless `loc.location`, no `pixCopiaECola`) so the
 * example takes its BR Code fallback path; a second case returns a
 * `pixCopiaECola` and checks it is shown as-is.
 */

import { describe, expect, it } from "vitest";
import { run } from "../examples/create-cob-brcode.js";
import { PixClient } from "../src/client/client.js";
import type { HttpFetch } from "../src/client/types.js";
import { specExamples } from "../src/generated/examples.js";
import { MANUAL_DYNAMIC } from "./brcode-oracle.js";
import { decodeWithPixUtils } from "./pix-utils-oracle.js";

function fakePsp(cobBody: unknown): { fetch: HttpFetch; calls: string[] } {
  const calls: string[] = [];
  const fetch: HttpFetch = (url, init) => {
    calls.push(`${init.method.toUpperCase()} ${url}`);
    const body = url.endsWith("/oauth/token")
      ? { access_token: "token", expires_in: 3600 }
      : cobBody;
    return Promise.resolve({
      status: url.endsWith("/oauth/token") ? 200 : 201,
      headers: { get: () => "application/json" },
      text: () => Promise.resolve(JSON.stringify(body)),
    });
  };
  return { fetch, calls };
}

function client(fetch: HttpFetch): PixClient {
  return new PixClient({
    baseUrl: "https://pix.example.com/api/v2",
    clientId: "id",
    clientSecret: "secret",
    retry: false,
    fetch,
  });
}

describe("examples/create-cob-brcode.ts run()", () => {
  it("runs without throwing and prints a BR Code pix-utils decodes as DYNAMIC", async () => {
    const example = specExamples["cobResponse1"] as { loc: { location: string } };
    const psp = fakePsp(example);
    const sdk = client(psp.fetch);
    const lines: string[] = [];

    const result = await run(sdk, { PIX_KEY: "7d9f0335-8dcc-4054-9bf9-0dbd61d36906" }, (line) =>
      lines.push(line),
    );

    expect(psp.calls[1]).toMatch(
      /^PUT https:\/\/pix\.example\.com\/api\/v2\/cob\/[a-zA-Z0-9]{32}$/,
    );
    expect(result.location).toBe("pix.example.com/qr/9d36b84fc70b478fb95c12729b90ca25");
    expect(lines).toContain(`BR Code: ${result.brCode}`);
    const decoded = decodeWithPixUtils(result.brCode);
    expect(decoded.type).toBe("DYNAMIC");
    expect("url" in decoded ? decoded.url : undefined).toBe(example.loc.location);
    await sdk.close();
  });

  it("shows the PSP's pixCopiaECola as-is when the response has one", async () => {
    const example = specExamples["cobResponse1"] as Record<string, unknown>;
    const psp = fakePsp({ ...example, pixCopiaECola: MANUAL_DYNAMIC });
    const sdk = client(psp.fetch);
    const result = await run(
      sdk,
      { PIX_KEY: "7d9f0335-8dcc-4054-9bf9-0dbd61d36906" },
      () => undefined,
    );
    expect(result.brCode).toBe(MANUAL_DYNAMIC);
    await sdk.close();
  });
});
