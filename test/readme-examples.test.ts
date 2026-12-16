/** Execute the published TypeScript snippets with synthetic configuration and transports. */
import { createHash, createPrivateKey, sign, X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import { compileFunction } from "node:vm";
import { transform } from "esbuild";
import { expect, it, vi } from "vitest";
import { createWebhookApp } from "../examples/fastify-webhook.js";
import * as sdk from "../src/index.js";
import type { PixClientOptions } from "../src/client/types.js";
import type { PayloadFetchVerifiedOptions } from "../src/payload/verified.js";
import type { NodeWebhookHandler } from "../src/webhooks/node.js";
import { testCertificates } from "./mock-server/certs.js";
import { decodeWithPixUtils } from "./pix-utils-oracle.js";
import { MANUAL_DYNAMIC } from "./brcode-oracle.js";

const root = join(import.meta.dirname, "..");
const read = (name: string) => readFileSync(join(root, name), "utf8");
const tsBlocks = (name: string) =>
  [...read(name).matchAll(/^```ts\r?\n([\s\S]*?)^```/gm)].map((match) => match[1] ?? "");
const txid = "0123456789ABCDEFGHIJKLMNOP";
// Pinned BCB OpenAPI WebhookPixBody/Pix: synthetic E2E ID, amount and timestamp.
const VALID_PIX = {
  endToEndId: "E12345678202012211340abcdefghijk",
  valor: "37.00",
  horario: "2026-12-01T12:30:00Z",
};
const VALID_PIX_WEBHOOK = { pix: [VALID_PIX] };
const charge = {
  calendario: { expiracao: 3600 },
  valor: { original: "37.00" },
  chave: "7d9f0335-8dcc-4054-9bf9-0dbd61d36906",
};
const location = "pix.psp.example/qr/example";
const options = {
  baseUrl: "https://pix.psp.example",
  clientId: "example",
  clientSecret: "synthetic",
};
const environment = {
  PIX_CLIENT_ID: "example",
  PIX_CLIENT_SECRET: "synthetic",
  PIX_BASE_URL: "https://configured.example/pix",
  PIX_TOKEN_URL: "https://configured.example/oauth/token",
};

function qrFixture(host: string, payload: unknown) {
  const pki = testCertificates();
  const cert = new X509Certificate(pki.serverCertPem);
  const ca = new X509Certificate(pki.caCertPem);
  const thumbprint = createHash("sha256").update(cert.raw).digest("base64url");
  const header = { alg: "RS256", kid: "test", jku: `https://${host}/keys`, "x5t#S256": thumbprint };
  const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = encoded(header) + "." + encoded(payload);
  const signature = sign("sha256", Buffer.from(input), createPrivateKey(pki.serverKeyPem));
  return {
    compact: input + "." + signature.toString("base64url"),
    jwks: JSON.stringify({
      keys: [
        {
          ...cert.publicKey.export({ format: "jwk" }),
          kid: "test",
          key_ops: ["verify"],
          "x5t#S256": thumbprint,
          x5c: [cert.raw.toString("base64"), ca.raw.toString("base64")],
        },
      ],
    }),
  };
}

type Outcome = Record<string, unknown>;
interface SnippetModule {
  exports: { execute(): Promise<Outcome> };
}

interface SnippetInput {
  client: sdk.PixClient;
  txid: string;
  body: typeof charge;
  caPem: string;
  requestBody: typeof VALID_PIX_WEBHOOK;
  options: typeof options;
  copyPaste: string;
}

async function loadPackage(name: string): Promise<{ PixClient: unknown }> {
  return (await import(name)) as { PixClient: unknown };
}

async function runSnippet(
  code: string,
  outcome: string,
  status = 200,
): Promise<{
  result: Outcome;
  calls: string[];
  log: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  closed: Set<sdk.PixClient>;
  serverOptions: Record<string, unknown> | undefined;
  handler: NodeWebhookHandler | undefined;
}> {
  const imports = [...code.matchAll(/^import\s+(?:[^;]*?from\s+)?["'][^"']+["'];/gm)].map(
    (match) => match[0],
  );
  const statements = imports.reduce((text, line) => text.replace(line, ""), code);
  const program = await transform(
    imports.join("\n") +
      "\nasync function execute() {\n" +
      statements +
      "\nreturn " +
      outcome +
      ";\n}\nexport { execute };",
    { loader: "ts", format: "cjs" },
  );
  const calls: string[] = [];
  const closed = new Set<sdk.PixClient>();
  const pki = testCertificates();
  const cobPayload = sdk.specExamples["cobPayload1"];
  const cobvPayload = sdk.specExamples["cobPayload2"];
  const cobJws = qrFixture("pix.psp.example", cobPayload);
  const cobvJws = qrFixture("qrcodes.psp.example", cobvPayload);
  class LocalClient extends sdk.PixClient {
    constructor(configuration: PixClientOptions) {
      super({
        ...configuration,
        retry: false,
        fetch: (url, init) => {
          calls.push(init.method + " " + url);
          const target = new URL(url);
          if (target.pathname.endsWith("/oauth/token")) {
            return Promise.resolve(Response.json({ access_token: "docs-token", expires_in: 20 }));
          }
          if (target.hostname === "qrcodes.psp.example" || target.pathname.startsWith("/qr/")) {
            return Promise.resolve(
              new Response(
                target.hostname === "qrcodes.psp.example" ? cobvJws.compact : cobJws.compact,
              ),
            );
          }
          if (status !== 200) {
            return Promise.resolve(
              Response.json({ title: "Denied", status, detail: "Synthetic denial" }, { status }),
            );
          }
          return Promise.resolve(
            Response.json(
              { status: "ATIVA", loc: { location } },
              { status: init.method === "PUT" ? 201 : 200 },
            ),
          );
        },
      });
      const fetch = this.payload.fetch.bind(this.payload);
      this.payload.fetch = <T>(target: string, opts?: PayloadFetchVerifiedOptions) =>
        fetch<T>(target, {
          ...opts,
          keyFetch: (url) =>
            Promise.resolve({
              status: 200,
              text: () =>
                Promise.resolve(url.startsWith("https://qrcodes.") ? cobvJws.jwks : cobJws.jwks),
            }),
        });
    }

    override async close(): Promise<void> {
      closed.add(this);
      await super.close();
    }
  }
  let serverOptions: Record<string, unknown> | undefined;
  let handler: NodeWebhookHandler | undefined;
  const createServer = (
    opts: Record<string, unknown> | NodeWebhookHandler,
    listener?: NodeWebhookHandler,
  ) => {
    serverOptions = typeof opts === "function" ? undefined : opts;
    handler = typeof opts === "function" ? opts : listener;
    return { listen: () => undefined };
  };
  const requireModule = (id: string): unknown => {
    switch (id) {
      case "pix-sdk-br":
        return { ...sdk, PixClient: LocalClient };
      case "pix-sdk-br/webhooks/node":
        return {
          createNodeWebhookHandler: sdk.createNodeWebhookHandler,
          isMtlsAuthorized: sdk.isMtlsAuthorized,
        };
      case "node:fs":
        return { readFileSync: () => pki.clientPfx };
      case "node:http":
      case "node:https":
        return { createServer };
      default:
        throw new Error("Unexpected snippet import " + id);
    }
  };
  const log = vi.fn();
  const error = vi.fn();
  const module: SnippetModule = {
    exports: { execute: () => Promise.reject(new Error("Missing snippet export")) },
  };
  // The repository's own TypeScript snippets use synthetic dependencies at their IO boundary.
  const run = compileFunction(
    "const { client, txid, body, caPem, requestBody, options, copyPaste } = inputs;\n" +
      program.code,
    ["module", "require", "process", "console", "inputs"],
  ) as (
    module: SnippetModule,
    requireModule: (id: string) => unknown,
    process: { env: typeof environment },
    console: { log: typeof log; error: typeof error; warn: ReturnType<typeof vi.fn> },
    inputs: SnippetInput,
  ) => void;
  run(
    module,
    requireModule,
    { env: environment },
    { log, error, warn: vi.fn() },
    {
      client: new LocalClient(options),
      txid,
      body: charge,
      caPem: pki.caCertPem,
      requestBody: VALID_PIX_WEBHOOK,
      options,
      copyPaste: MANUAL_DYNAMIC,
    },
  );
  const result = await module.exports.execute();
  return { result, calls, log, error, closed, serverOptions, handler };
}

const examples = {
  "README.md": [
    ["module exports", "{ EsmPixClient, PixClient, createDynamicBrCode }"],
    ["generated validation", "{ result, params, exampleBodies }"],
    ["API client", "{ client, txid }"],
    ["PSP preset", "{ client }"],
    ["manual PSP configuration", "{ client }"],
    ["webhook parsing", "{ result }"],
    ["Node HTTPS routing", "{}"],
    ["mTLS transport options", "{}"],
    ["signed payload and BR Code", "{ verified, copyPaste }"],
    ["static and composite BR Code", "{ staticCode, compositeCode, parsed }"],
    ["isolated location client", "{ client }"],
    ["error handling", "{}"],
  ],
  "README.pt-BR.md": [
    ["module exports", "{ EsmPixClient, PixClient, createDynamicBrCode }"],
    ["generated validation", "{ result }"],
    ["API client", "{ client }"],
    ["PSP preset", "{ client }"],
    ["manual PSP configuration", "{ client }"],
    ["webhook parsing", "{ result }"],
    ["Node HTTP routing", "{}"],
    ["mTLS transport options", "{}"],
    ["signed payload and BR Code", "{ verified, copyPaste: copiaECola }"],
    ["error handling", "{}"],
  ],
} as const;

for (const [file, cases] of Object.entries(examples)) {
  const snippets = tsBlocks(file);
  it(file + " lists every TypeScript example in the executable test table", () => {
    expect(snippets).toHaveLength(cases.length);
  });
  for (const [index, [label, outcome]] of cases.entries()) {
    it(file + " runs " + label, async () => {
      const snippet = snippets[index];
      if (snippet === undefined) throw new Error("Missing documentation example");
      const { result, calls, closed, log, error, handler, serverOptions } = await runSnippet(
        snippet,
        outcome,
        label === "error handling" ? 403 : 200,
      );
      switch (label) {
        case "module exports": {
          // CI builds dist/ before tests. Resolve both published package conditions.
          const loaded = await loadPackage("pix-sdk-br");
          const cjs = createRequire(import.meta.url)("pix-sdk-br") as { PixClient: unknown };
          expect(typeof loaded.PixClient).toBe("function");
          expect(typeof cjs.PixClient).toBe("function");
          expect(result["EsmPixClient"]).toBe(result["PixClient"]);
          expect(result["createDynamicBrCode"]).toEqual(expect.any(Function));
          break;
        }
        case "generated validation":
          expect(result["result"]).toMatchObject({
            ok: true,
            value: { valor: { original: "37.00" } },
          });
          if (file === "README.md") {
            expect(result["params"]).toMatchObject({ ok: true });
            expect(result["exampleBodies"]).toEqual(expect.any(Array));
          }
          break;
        case "API client":
          expect(calls[0]).toBe("POST https://pix.psp.example.com/oauth/token");
          expect(calls[1]).toMatch(/^PUT https:\/\/pix\.psp\.example\.com\/cob\/[a-zA-Z0-9]{32}$/);
          expect(closed.has(result["client"] as sdk.PixClient)).toBe(true);
          break;
        case "PSP preset":
          // Ef? Credenciais and Cobran?as imediatas docs specify sandbox origin and /v2.
          expect((result["client"] as sdk.PixClient).baseUrl.href).toBe(
            "https://pix-h.api.efipay.com.br/v2/",
          );
          break;
        case "manual PSP configuration":
          expect((result["client"] as sdk.PixClient).baseUrl.href).toBe(
            "https://configured.example/pix/",
          );
          break;
        case "webhook parsing":
          expect(result["result"]).toMatchObject({ ok: true, kind: "pix" });
          expect(log).toHaveBeenCalledWith(VALID_PIX.endToEndId);
          break;
        case "Node HTTPS routing":
        case "Node HTTP routing":
        case "mTLS transport options": {
          if (label !== "Node HTTP routing") {
            expect(serverOptions).toMatchObject({ requestCert: true, rejectUnauthorized: true });
          }
          if (handler === undefined) throw new Error("Missing documentation webhook listener");
          const body = Readable.from([Buffer.from(JSON.stringify(VALID_PIX_WEBHOOK))]);
          const req = Object.assign(body, {
            method: "POST",
            url: "/webhook/pix",
            socket: { authorized: true },
          }) as unknown as IncomingMessage;
          const sent = await new Promise<{ status: number; body: unknown }>((resolve) => {
            const res = {
              statusCode: 0,
              headersSent: false,
              setHeader: vi.fn(),
              end: (data: string) =>
                resolve({ status: res.statusCode, body: JSON.parse(data) as unknown }),
            };
            handler(req, res as unknown as ServerResponse);
          });
          expect(sent).toEqual({ status: 200, body: { received: true, kind: "pix" } });
          break;
        }
        case "signed payload and BR Code": {
          expect(result["verified"]).toMatchObject({
            payloadKind: "cob",
            payload: sdk.specExamples["cobPayload1"],
          });
          const decoded = decodeWithPixUtils(result["copyPaste"] as string);
          expect(decoded).toMatchObject({ type: "DYNAMIC", url: location });
          break;
        }
        case "isolated location client":
          expect(calls).toEqual(["GET https://qrcodes.psp.example/v2/cobv/abc"]);
          break;
        case "static and composite BR Code":
          expect(decodeWithPixUtils(result["staticCode"] as string)).toMatchObject({
            type: "STATIC",
            pixKey: "+5561912345678",
          });
          expect(decodeWithPixUtils(result["compositeCode"] as string)).toMatchObject({
            type: "DYNAMIC",
            urlRec: "pix.psp.example/rec/2353c790eefb11eaadc10242ac120002",
          });
          expect(result["parsed"]).toMatchObject({ kind: "dynamic" });
          break;
        case "error handling":
          expect(error).toHaveBeenCalledWith(403, "Synthetic denial", undefined, []);
          break;
      }
    });
  }
}

it.each(["README.md", "README.pt-BR.md", "CONTRIBUTING.md"])(
  "%s development commands refer to package scripts and its illustrative files exist",
  (file) => {
    const markdown = read(file);
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    const commands = [...markdown.matchAll(/^npm run ([\w:-]+)/gm)].map((match) => match[1] ?? "");
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(typeof pkg.scripts[command]).toBe("string");
    // Unlabeled directory listings use a path followed by a shell-style comment.
    const paths = [...markdown.matchAll(/^([\w./-]+)\s+# [^\r\n]+$/gm)].map(
      (match) => match[1] ?? "",
    );
    for (const path of paths) expect(existsSync(join(root, path))).toBe(true);
  },
);

it.each(["README.md", "README.pt-BR.md"])(
  "%s uses the official 2.10.0 pin in its lock example",
  (file) => {
    const block = /^\x60{3}json\r?\n([\s\S]*?)^\x60{3}/m.exec(read(file))?.[1];
    if (block === undefined) throw new Error("Missing lockfile example");
    // bacen/pix-api release 2.10.0 commit and checksum of that release's raw openapi.yaml.
    const stableCommit = "3d1b6997a397c745a5bc4c0e53c6abc835fe89db";
    expect(JSON.parse(block) as unknown).toEqual({
      source: "https://raw.githubusercontent.com/bacen/pix-api/" + stableCommit + "/openapi.yaml",
      pinnedCommit: stableCommit,
      specVersion: "2.10.0",
      sha256: "5c39d711674551c2ce2ced9263724d58237ea84cf9594950a5c479a96e354310",
    });
  },
);

it("runs the Fastify example on both the registered URL and the PSP's /pix suffix", async () => {
  const app = createWebhookApp({}, false);
  try {
    for (const url of ["/webhook", "/webhook/pix"]) {
      const result = await app.inject({ method: "POST", url, payload: VALID_PIX_WEBHOOK });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toEqual({ received: true, kind: "pix" });
    }
    const invalid = await app.inject({
      method: "POST",
      url: "/webhook/pix",
      payload: { pix: [{}] },
    });
    expect(invalid.statusCode).toBe(422);
  } finally {
    await app.close();
  }
});
