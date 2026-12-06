/** Fastify webhook receiver for BCB Pix callbacks. See the README for mTLS setup. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import { fastifyWebhook } from "../src/webhooks/fastify.js";
import { isMtlsAuthorized } from "../src/webhooks/http.js";

export function createWebhookApp(env: NodeJS.ProcessEnv, logger = true) {
  const pfxPath = env["PIX_WEBHOOK_PFX"];
  const caPath = env["PIX_WEBHOOK_CA"];
  const passphrase = env["PIX_WEBHOOK_PASSPHRASE"];
  const app = Fastify({
    logger,
    ...(pfxPath === undefined
      ? {}
      : {
          https: {
            pfx: readFileSync(pfxPath),
            ...(passphrase === undefined ? {} : { passphrase }),
            ...(caPath === undefined ? {} : { ca: readFileSync(caPath) }),
            requestCert: true,
            rejectUnauthorized: true,
          },
        }),
  });
  const handler = fastifyWebhook({
    path: { basePath: "/webhook", pathSuffix: "strip" },
    ...(pfxPath === undefined ? {} : { authorize: isMtlsAuthorized }),
    onWebhook: (event, context) => {
      app.log.info({ kind: event.kind, path: context.path, suffix: context.suffix }, "webhook");
      if (event.kind === "pix") {
        for (const pix of event.data.pix ?? []) {
          app.log.info({ endToEndId: pix.endToEndId }, "pix received");
        }
      }
    },
    onError: (error, context) => {
      app.log.error({ err: error, path: context.path }, "webhook handler failed");
    },
  });
  for (const path of [
    "/webhook",
    "/webhook/pix",
    "/webhook/rec",
    "/webhook/cob",
    "/webhook/cobv",
    "/webhook/cobr",
  ]) {
    app.post(path, handler);
  }
  return app;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  const port = Number(process.env["PORT"] ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  const app = createWebhookApp(process.env);
  await app.listen({
    port,
    host: process.env["PIX_WEBHOOK_PFX"] === undefined ? "127.0.0.1" : "0.0.0.0",
  });
}
