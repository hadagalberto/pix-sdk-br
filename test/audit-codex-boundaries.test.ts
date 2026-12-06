/** Protocol and input-boundary regressions from the December independent audit. */
import { expect, it, vi } from "vitest";
import { PixClient } from "../src/client/client.js";
import { PixAbortError } from "../src/client/errors.js";
import { parseRetryAfter } from "../src/client/retry.js";
import type { HttpFetch } from "../src/client/types.js";
import { fromReais, toCents } from "../src/money.js";
import {
  deepEqual,
  isInt64Decimal,
  isRfc3339DateTime,
  isUri,
  validate,
} from "../src/validation/engine.js";
import { parseWebhook } from "../src/webhooks/parse.js";
import { validateCobSolicitada, validatePayloadLocationId } from "../src/generated/validators.js";
import { paramValidators, validateGetCobvQuery } from "../src/generated/operations.js";

function makeClient(fetch: HttpFetch) {
  return new PixClient({
    baseUrl: "https://api.example.test/pix/v2",
    clientId: "ex: client",
    clientSecret: "a+% /é",
    fetch,
    retry: false,
  });
}

const txid = "0123456789ABCDEFGHIJKLMNOP";
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

it("form-encodes each credential and can use a token without a declared lifetime", async () => {
  const seen: string[] = [];
  const fetch: HttpFetch = (_url, init) => {
    seen.push(Buffer.from(init.headers["authorization"]?.slice(6) ?? "", "base64").toString());
    return Promise.resolve(response({ access_token: "synthetic", token_type: "Bearer" }));
  };
  const sdk = makeClient(fetch);
  // RFC 6749 sections 2.3.1 and 5.1. An unspecified lifetime provides no cache deadline.
  expect(await sdk.auth.getToken()).toBe("synthetic");
  expect(await sdk.auth.getToken()).toBe("synthetic");
  expect(seen).toEqual(["ex%3A+client:a%2B%25+%2F%C3%A9", "ex%3A+client:a%2B%25+%2F%C3%A9"]);
});

it("bounds token responses and releases an oversized declared body", async () => {
  const cancel = vi.fn();
  const sdk = makeClient(() =>
    Promise.resolve(
      new Response(new ReadableStream({ cancel }), {
        headers: { "content-length": "1048577" },
      }),
    ),
  );
  // A response declaring over 1 MiB can be canceled without reading any part of it.
  await expect(sdk.auth.getToken()).rejects.toMatchObject({ name: "PixAuthError" });
  expect(cancel).toHaveBeenCalledOnce();
});

it("keeps short-lived tokens cached until their proactive refresh threshold", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi
      .fn<HttpFetch>()
      .mockResolvedValueOnce(response({ access_token: "first", expires_in: 10 }))
      .mockResolvedValueOnce(response({ access_token: "second", expires_in: 10 }));
    const sdk = makeClient(fetch);
    // RFC 6749 section 5.1: expires_in is seconds. A 10s lifetime with a skew clipped
    // to half the lifetime should be reused at 4s and refreshed after 5s.
    expect(await sdk.auth.getToken()).toBe("first");
    vi.advanceTimersByTime(4_000);
    expect(await sdk.auth.getToken()).toBe("first");
    vi.advanceTimersByTime(1_001);
    expect(await sdk.auth.getToken()).toBe("second");
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("never starts a refresh for an already canceled call", async () => {
  const fetch = vi.fn<HttpFetch>();
  const sdk = makeClient(fetch);
  await expect(sdk.cob.get(txid, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(
    PixAbortError,
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("applies a per-call timeout while waiting for a nonresponsive OAuth adapter", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn<HttpFetch>(() => new Promise(() => undefined));
    const sdk = makeClient(fetch);
    const result = expect(sdk.cob.get(txid, { timeoutMs: 25 })).rejects.toMatchObject({
      code: "ETIMEDOUT",
      timeout: true,
    });
    await vi.advanceTimersByTimeAsync(25);
    await result;
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("does not discard a fresh token when a delayed 401 belongs to the previous token", async () => {
  let authorizeSecond: (response: Response) => void = () => {
    throw new Error("pending response missing");
  };
  let onSecond: () => void = () => undefined;
  const secondStarted = new Promise<void>((resolve) => {
    onSecond = resolve;
  });
  let tokenRequests = 0;
  const sdk = makeClient((url, init) => {
    if (url.endsWith("/oauth/token")) {
      tokenRequests += 1;
      return Promise.resolve(
        response({ access_token: `token-${String(tokenRequests)}`, expires_in: 60 }),
      );
    }
    if (init.headers["authorization"] === "Bearer token-1") {
      if (url.endsWith(txid)) return Promise.resolve(response({}, 401));
      return new Promise<Response>((resolve) => {
        authorizeSecond = resolve;
        onSecond();
      });
    }
    return Promise.resolve(response({ status: "ATIVA" }));
  });
  // Send the second request first and hold its response while the first refreshes.
  const second = sdk.cob.get("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  await secondStarted;
  expect(await sdk.cob.get(txid)).toMatchObject({ status: "ATIVA" });
  authorizeSecond(response({}, 401));
  expect(await second).toMatchObject({ status: "ATIVA" });
  expect(tokenRequests).toBe(2);
});

it("starts a list iterator at the requested page and detects non-progressing responses", async () => {
  const pages: string[] = [];
  const sdk = makeClient((url) => {
    if (url.endsWith("/oauth/token")) {
      return Promise.resolve(response({ access_token: "synthetic", expires_in: 60 }));
    }
    const page = new URL(url).searchParams.get("paginacao.paginaAtual") ?? "";
    pages.push(page);
    return Promise.resolve(
      response({
        cobs: [{ txid }],
        parametros: { paginacao: { paginaAtual: 2, quantidadeDePaginas: 4 } },
      }),
    );
  });
  // Pinned BCB OpenAPI, GET /cob, paginacao.paginaAtual and Paginacao are zero-based.
  const items = sdk.cob.listAll({
    inicio: "2026-12-01T00:00:00Z",
    fim: "2026-12-02T00:00:00Z",
    "paginacao.paginaAtual": 2,
  });
  expect(await items.next()).toMatchObject({ done: false, value: { txid } });
  await expect(items.next()).rejects.toThrow("Invalid Pix pagination metadata");
  expect(pages).toEqual(["2", "3"]);
});

it("rejects inherited operation names and ill-formed UTF-16 path values locally", async () => {
  const fetch = vi.fn<HttpFetch>();
  const sdk = makeClient(fetch);
  await expect(sdk.request("toString")).rejects.toThrow("unknown Pix operation");
  await expect(sdk.payload.get("token" + String.fromCharCode(0xd800))).rejects.toMatchObject({
    name: "PixValidationError",
    fieldPaths: ["pixUrlAccessToken"],
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("validates own JSON properties and bounds diagnostics for oversized invalid arrays", () => {
  const inherited = Object.create({ calendario: { expiracao: 300 } }) as unknown;
  const invalid = validateCobSolicitada(inherited);
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) {
    expect(invalid.issues).toContainEqual({
      path: "",
      message: 'missing required property "calendario"',
    });
  }
  expect(parseWebhook(Object.create({ pix: [] }))).toMatchObject({
    ok: false,
    issues: [{ code: "missing-kind" }],
  });
  expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false);
  const result = parseWebhook({ pix: Array.from({ length: 500 }, () => ({})) });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.issues.length).toBe(101);
    expect(result.issues[0]?.path).toBe("pix[0]");
  }
  // Pinned BCB OpenAPI, CobV descontoDataFixa maxItems is 3.
  const bounded = validate(
    { kind: "array", items: { kind: "string" }, maxItems: 3 },
    [0, 0, 0, 0],
    new Map(),
  );
  expect(bounded).toEqual({
    ok: false,
    issues: [{ path: "", message: "array length 4 exceeds maxItems 3" }],
  });
});

it("checks RFC 3339 leap-second placement in UTC, including offset rollover", () => {
  // RFC 3339 §5.7 and Appendix D. The 2016-12-31 leap second is 2017-01-01 in UTC+01.
  expect(isRfc3339DateTime("2017-01-01T00:59:60+01:00")).toBe(true);
  expect(isRfc3339DateTime("2017-01-01T01:00:60+01:00")).toBe(false);
  expect(isRfc3339DateTime("2016-12-30T23:59:60Z")).toBe(false);
  // RFC 3986 sections 2.1–2.4. WHATWG URL normalization must not silently accept whitespace.
  expect(isUri("https://example.test/name%20with%20spaces")).toBe(true);
  expect(isUri("https://example.test/name with spaces")).toBe(false);
  expect(isUri("example.test/%zz")).toBe(false);
  expect(isInt64Decimal("9223372036854775807")).toBe(true);
  expect(isInt64Decimal("9".repeat(100_000))).toBe(false);
});

it("compares deeply nested uniqueItems values without overflowing the call stack", () => {
  function nested(leaf: number): unknown {
    let result: unknown = leaf;
    for (let index = 0; index < 5_000; index += 1) result = { extension: result };
    return result;
  }
  // JSON Schema validation §6.4.3: members are equal by value, regardless of identity.
  expect(deepEqual(nested(1), nested(1))).toBe(true);
  expect(deepEqual(nested(1), nested(2))).toBe(false);
});

it("rounds decimal half cents without moving values across the boundary", () => {
  // Decimal integer arithmetic: 10.075 lies halfway between 1007 and 1008 cents.
  // A negative tie rounds toward positive infinity, as Math.round has always done.
  expect(fromReais(10.075)).toBe("10.08");
  expect(fromReais("-10.075")).toBe("-10.07");
  expect(fromReais("0.00499999999999999999")).toBe("0.00");
  expect(toCents("90071992547409.91")).toBe(9_007_199_254_740_991);
  expect(() => toCents("90071992547409.92")).toThrow(RangeError);
});

it("honors only RFC 9110 Retry-After syntax and saturates very large delays", () => {
  const now = Date.UTC(1994, 10, 6, 8, 49, 35);
  // RFC 9110 §§5.6.7 and 10.2.3. All three HTTP-date forms denote the same UTC instant.
  expect(parseRetryAfter("Sun, 06 Nov 1994 08:49:37 GMT", now)).toBe(2000);
  expect(parseRetryAfter("Sunday, 06-Nov-94 08:49:37 GMT", now)).toBe(2000);
  expect(parseRetryAfter("Sun Nov  6 08:49:37 1994", now)).toBe(2000);
  expect(parseRetryAfter("2026-01-01", now)).toBeUndefined();
  expect(parseRetryAfter("9".repeat(100), now)).toBe(Number.MAX_SAFE_INTEGER);
});

it("enforces the signed bounds of pinned OpenAPI int32 and int64 integers", () => {
  // OpenAPI 3.0.3 §4.4: signed 32- and 64-bit integers. The pinned Pix
  // GET /cobv query loteCobVId uses int32 and PayloadLocationId uses int64.
  const range = { inicio: "2026-12-01T00:00:00Z", fim: "2026-12-02T00:00:00Z" };
  expect(validateGetCobvQuery({ ...range, loteCobVId: 2_147_483_647 }).ok).toBe(true);
  expect(validateGetCobvQuery({ ...range, loteCobVId: 2_147_483_648 }).ok).toBe(false);
  expect(validatePayloadLocationId(-9_223_372_036_854_775_808).ok).toBe(true);
  expect(validatePayloadLocationId(2 ** 63).ok).toBe(false);
});

it.each(["GetCob", "GetCobv", "GetPix", "GetRec", "GetCobr"])(
  "%s enforces the pinned OpenAPI's mutually exclusive CPF/CNPJ query filters",
  (operation) => {
    const validator = paramValidators[operation]?.query;
    const range = { inicio: "2026-12-01T00:00:00Z", fim: "2026-12-02T00:00:00Z" };
    const cpf = "00000000000";
    const cnpj = "00000000000000";
    expect(validator?.({ ...range, cpf }).ok).toBe(true);
    expect(validator?.({ ...range, cnpj }).ok).toBe(true);
    expect(validator?.({ ...range, cpf, cnpj })).toEqual({
      ok: false,
      issues: [{ path: "cnpj", message: "cpf and cnpj cannot be used together" }],
    });
  },
);

it("keeps OAuth URL user info and query values out of logs", async () => {
  const debug = vi.fn();
  const info = vi.fn();
  const sdk = new PixClient({
    baseUrl: "https://api.example.test",
    clientId: "example",
    clientSecret: "synthetic",
    oauth: { tokenUrl: "https://username:synthetic@api.example.test/token?param=private" },
    fetch: () => Promise.resolve(response({ access_token: "synthetic", expires_in: 60 })),
    logger: { debug, info },
  });
  await sdk.auth.getToken();
  for (const log of [debug, info]) {
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        tokenUrl: "https://api.example.test/token",
      }),
    );
  }
});

it("preserves operation context and the cause when an API transport fails", async () => {
  const cause = new Error("synthetic socket closure");
  const sdk = makeClient((url) =>
    url.endsWith("/oauth/token")
      ? Promise.resolve(response({ access_token: "synthetic", expires_in: 60 }))
      : Promise.reject(cause),
  );
  await expect(sdk.cob.get(txid)).rejects.toMatchObject({
    name: "PixNetworkError",
    context: { operation: "GetCobTxid", path: "/cob/" + txid },
    cause,
  });
});

it("passes the uppercase PATCH method through a WHATWG fetch adapter", async () => {
  const methods: string[] = [];
  const sdk = makeClient((url, init) => {
    if (url.endsWith("/oauth/token")) {
      return Promise.resolve(response({ access_token: "synthetic", expires_in: 60 }));
    }
    // Fetch §2.2.1 normalizes only a fixed set of verbs. PATCH is case-sensitive.
    methods.push(new Request(url, { method: init.method }).method);
    return Promise.resolve(response({ status: "ATIVA" }));
  });
  await sdk.cob.update(txid, { solicitacaoPagador: "Synthetic note" });
  expect(methods).toEqual(["PATCH"]);
});

it("sends POST /locrec without a body and rejects a body before transport", async () => {
  const seen: (string | undefined)[] = [];
  const sdk = makeClient((url, init) => {
    if (url.endsWith("/oauth/token")) {
      return Promise.resolve(response({ access_token: "synthetic", expires_in: 60 }));
    }
    seen.push(init.body);
    return Promise.resolve(response({ id: 42 }, 201));
  });
  // Pinned BCB OpenAPI POST /locrec omits requestBody and returns HTTP 201.
  await expect(sdk.locrec.create()).resolves.toMatchObject({ id: 42 });
  await expect(sdk.locrec.create({ tipo: "rec" })).rejects.toMatchObject({
    name: "PixValidationError",
  });
  expect(seen).toEqual([undefined]);
});

it("derives anonymous JOSE transport defaults and sends due-date payload query options", async () => {
  const seen: { url: string; auth: string | undefined }[] = [];
  const sdk = makeClient((url, init) => {
    seen.push({ url, auth: init.headers["authorization"] });
    return Promise.resolve(new Response("compact-document"));
  });
  // The pinned OpenAPI declares security: [] and application/jose on
  // /{pixUrlAccessToken} and /cobv/{pixUrlAccessToken}, and declares DPP/codMun.
  await expect(
    sdk.request("GetPixUrlAccessToken", { path: { pixUrlAccessToken: "synthetic" } }),
  ).resolves.toBe("compact-document");
  await expect(
    sdk.payload.cobv("synthetic", { codMun: "3550308", DPP: "2026-12-02" }),
  ).resolves.toBe("compact-document");
  expect(seen).toEqual([
    { url: "https://api.example.test/pix/v2/synthetic", auth: undefined },
    {
      url: "https://api.example.test/pix/v2/cobv/synthetic?codMun=3550308&DPP=2026-12-02",
      auth: undefined,
    },
  ]);
});
