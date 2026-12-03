/**
 * Create a Pix cobrança imediata (cob) and print its BR Code.
 *
 * Usage (from a checkout of this repository):
 *   PIX_PSP=efi PIX_ENV=sandbox \
 *   PIX_CLIENT_ID=... PIX_CLIENT_SECRET=... \
 *   PIX_CERT_PFX=./certificate.p12 PIX_KEY=your-pix-key \
 *   npx tsx examples/create-cob-brcode.ts
 *
 * CI runs `run()` against a fake `fetch` that returns the spec's own example
 * response (test/examples-run.test.ts); no real request is made there.
 */

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  PixClient,
  createDynamicBrCode,
  fromReais,
  generateTxid,
  isPspId,
  parsePspEnvironment,
  presetClientOptions,
} from "../src/index.js";

export interface ExampleResult {
  readonly txid: string;
  readonly location: string;
  readonly brCode: string;
}

type Env = Readonly<Record<string, string | undefined>>;

function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
}

/** Creates the charge and prints its BR Code. Exported so tests can run it. */
export async function run(
  client: PixClient,
  env: Env,
  log: (line: string) => void = console.log,
): Promise<ExampleResult> {
  // A generated txid makes PUT /cob/{txid} safely idempotent on retry.
  const txid = generateTxid();
  const cob = await client.cob.createWithTxid(txid, {
    calendario: { expiracao: 3600 },
    valor: { original: fromReais(37) },
    chave: required(env, "PIX_KEY"),
    solicitacaoPagador: "Pedido de exemplo",
  });

  const location = cob.loc?.location ?? cob.location;
  if (location === undefined) throw new Error("PSP did not return a payload location");

  // Most PSPs already return the copy-paste code: show it as-is. Build it
  // locally only as a fallback. A dynamic BR Code never carries the txid or
  // the amount (BCB manual §2.7): the payload behind the location does.
  const brCode =
    cob.pixCopiaECola ??
    createDynamicBrCode({
      location,
      merchantName: env["MERCHANT_NAME"] ?? "Minha Loja",
      merchantCity: env["MERCHANT_CITY"] ?? "Sao Paulo",
    });
  log(`txid:    ${txid}`);
  log(`loc:     ${location}`);
  log(`BR Code: ${brCode}`);
  return { txid, location, brCode };
}

async function main(): Promise<void> {
  const env = process.env;
  const psp = env["PIX_PSP"] ?? "efi";
  if (!isPspId(psp)) {
    throw new Error(`PIX_PSP must be one of the confirmed presets (efi, inter), got ${psp}`);
  }
  const environment = parsePspEnvironment(env["PIX_ENV"] ?? "sandbox");
  const passphrase = env["PIX_CERT_PASSPHRASE"];

  const client = new PixClient({
    ...presetClientOptions(psp, environment, {
      clientId: required(env, "PIX_CLIENT_ID"),
      clientSecret: required(env, "PIX_CLIENT_SECRET"),
    }),
    certificate: {
      pfx: readFileSync(required(env, "PIX_CERT_PFX")),
      ...(passphrase === undefined ? {} : { passphrase }),
    },
    timeoutMs: 15_000,
  });
  try {
    await run(client, env);
  } finally {
    await client.close();
  }
}

// Run only when executed directly (not when imported by a test).
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  await main();
}
