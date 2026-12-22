# pix-sdk-br

[![versão no npm](https://img.shields.io/npm/v/pix-sdk-br)](https://www.npmjs.com/package/pix-sdk-br)

SDK TypeScript, agnóstico de PSP e totalmente tipado para a **API padrão Pix publicada pelo Banco
Central do Brasil** (a OpenAPI oficial "API Pix" `2.11.0-rc1`, repositório
[`bacen/pix-api`](https://github.com/bacen/pix-api)).

Todo PSP brasileiro que implementa a API Pix padrão — Efí, Inter, Sicoob, Banco do Brasil, Itaú,
Santander, Sicredi, … — expõe o mesmo contrato, diferindo apenas em URL base, detalhes de OAuth e
mTLS. Este projeto é **um SDK para todos eles**, gerado diretamente da especificação oficial.

> **Status:** pipeline de spec fixada, geração de código completa, cliente principal,
> parsing/adapters de webhook, verificação de JWS, geração e leitura de BR Code e **presets de PSP
> com evidência documental** estão prontos. O pacote é publicado no npm como `pix-sdk-br`. Os exemplos em `examples/` são checados por tipo no CI.

---

## Instalação

É necessário **Node.js 22 ou superior**. Instale pelo npm:

```bash
npm install pix-sdk-br
```

Também é possível instalar pelo repositório ou por um clone local:

```bash
npm install github:hadagalberto/pix-sdk-br
# ou, a partir de um clone deste repositório:
npm install ../pix-sdk-br
```

`dist/` não é versionado. Na instalação via git, o npm roda o script `prepare` do pacote, que gera
`dist/` a partir dos fontes versionados (o npm instala as ferramentas de build só para essa etapa). O
build não precisa da spec OpenAPI. Versões recentes do npm listam esse `prepare` em
`npm install-scripts`; se a sua configuração bloqueia scripts de instalação, aprove com
`npm install-scripts approve pix-sdk-br` ou instale a partir de um clone local depois de rodar
`npm run build` nele. O pacote no npm já vem com `dist/` pronto e não precisa de build.

O SDK é ESM + CJS e inclui declarações de tipo:

```ts
import { PixClient as EsmPixClient, createDynamicBrCode } from "pix-sdk-br";
const { PixClient } = require("pix-sdk-br");
```

`express` e `fastify` são **peers opcionais** — instale apenas se usar o adapter de webhook
correspondente (`npm i express` ou `npm i fastify`). A única dependência de runtime é `undici`.

Para gerar ou ler BR Codes no navegador, em edge runtimes ou no React Native, importe de
`pix-sdk-br/brcode`. Essa entrada não tem imports do Node.js e não carrega o cliente HTTP (cerca de
6 KB minificado para os dois geradores). O pacote é marcado `"sideEffects": false` e traz declarações
de tipo separadas para `import` e `require`.

---

## O que já existe

| Parte               | Localização                                 | O que é                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec fixada         | `spec/spec.lock.json`, `npm run spec:fetch` | Baixa a spec em commit fixo e verifica o SHA-256. O YAML não é commitado (o upstream não tem licença); o código gerado a partir dele é.                                                                                                                                                              |
| Gerador de código   | `scripts/generate.ts` (`npm run generate`)  | Gera tipos para **todos** os schemas, tipos de request/response por operação, validadores em runtime, o registro `OPERATIONS` e os exemplos oficiais. A saída fica em `src/generated/` e um teste detecta divergências.                                                                              |
| Cliente principal   | `src/client/`                               | `PixClient` com namespaces tipados (`cob`, `cobv`, `lotecobv`, `loc`, `locrec`, `pix.devolucao`, `webhook*`, `rec`, `solicrec`, `cobr`, `payload`), mTLS via undici, cache OAuth2 com single-flight, retries idempotentes, timeouts e erros RFC 7807.                                                |
| Webhooks            | `src/webhooks/`, `pix-sdk-br/webhooks/*`    | `parseWebhook(body)` com resultados discriminados e validados para `pix`, `rec`, `cobr`, `cob` e `cobv`; adapters Node `http`, Express e Fastify com tratamento configurável do sufixo de path.                                                                                                      |
| Payload assinado/QR | `src/payload/`                              | `client.payload.fetch(location)` verifica JWS RS256/ES256/PS256 (cadeia, validade e hostname) antes de validar o payload; `createStaticBrCode`/`createDynamicBrCode`/`createCompositeBrCode` geram o "copia e cola" e `parseBrCode` o valida (CRC16/CCITT-FALSE, vetores do manual do BCB cobertos). |
| Presets de PSP      | `src/presets.ts`                            | Presets apenas para PSPs cujas URLs de produção e sandbox e URL de token foram confirmadas em documentação oficial pública (URLs e data de verificação no código). Atualmente Efí e Inter.                                                                                                           |
| Exemplos            | `examples/`                                 | Exemplo de criar cob + BR Code e receptor de webhook com Fastify, checados por tipo no CI (`npm run typecheck:examples`).                                                                                                                                                                            |
| Testes              | `test/`                                     | Unidades, provas de cobertura spec↔código, testes de contrato com ajv, vetores válidos/inválidos, presets, integração mTLS/OAuth com mock local. Cobertura ≥ 90% de linhas.                                                                                                                          |

---

## Início rápido

### Validando antes de enviar

```ts
import { validateCobSolicitada, type CobSolicitada } from "pix-sdk-br";

const body: CobSolicitada = {
  calendario: { expiracao: 3600 },
  devedor: { cpf: "12345678909", nome: "Francisco da Silva" },
  valor: { original: "37.00" },
  chave: "5f84a4c5-c5cb-4599-9f13-7eb4d419dacc",
};
const result = validateCobSolicitada(body);
if (!result.ok) {
  for (const issue of result.issues) console.error(`${issue.path}: ${issue.message}`);
}
```

Para dados JSON, entradas inválidas produzem `{ ok: false, issues: [...] }` com
caminhos precisos e até 100 problemas relatados.

### Usando o cliente

```ts
import { PixClient, PixApiError, PixValidationError, generateTxid } from "pix-sdk-br";
import { readFileSync } from "node:fs";

const client = new PixClient({
  baseUrl: "https://pix.psp.example.com",
  clientId: process.env.PIX_CLIENT_ID!,
  clientSecret: process.env.PIX_CLIENT_SECRET!,
  certificate: {
    pfx: readFileSync("certificate.pfx"),
    passphrase: process.env.PIX_CERT_PASSPHRASE!,
  },
  scopes: ["cob.read", "cob.write"],
  timeoutMs: 15_000,
  retry: { maxAttempts: 3 }, // somente chamadas idempotentes
});

try {
  const txid = generateTxid();
  const cob = await client.cob.createWithTxid(txid, {
    calendario: { expiracao: 3600 },
    valor: { original: "37.00" },
    chave: "5f84a4c5-c5cb-4599-9f13-7eb4d419dacc",
  });
  console.log(cob.loc?.location);
} catch (error) {
  if (error instanceof PixValidationError) console.error(error.fieldPaths);
  else if (error instanceof PixApiError) console.error(error.status, error.violations);
  throw error;
} finally {
  await client.close();
}
```

`certificate` também aceita `{ cert, key, ca? }` em PEM. Passe `fetch` (e opcionalmente um
`dispatcher` undici) para ambientes como Bun/Deno. O SDK chama um `fetch` injetado com
`redirect: "manual"` e nunca segue um 3xx (chamadas de API, OAuth e location, como o transporte
undici padrão); repasse esse campo ao `fetch` da plataforma. Todo método aceita
`{ signal, timeoutMs }`.

### Presets de PSP

Um preset só existe quando a documentação **oficial e pública** do PSP informa as três coisas:
URL base de produção, URL base de sandbox e URL de token (nos dois ambientes). Cada entrada em
`src/presets.ts` traz a URL da fonte e a data da verificação — nenhuma URL é inferida de outro SDK
ou fórum.

| PSP   | Ambiente | URL base                                           | URL do token                                               | Fonte oficial                                                                                                                                                                                                | Verificado em |
| ----- | -------- | -------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| Efí   | sandbox  | `https://pix-h.api.efipay.com.br/v2`               | `https://pix-h.api.efipay.com.br/oauth/token`              | [Credenciais](https://dev.efipay.com.br/docs/api-pix/credenciais/) "Rotas base" + `POST /oauth/token`; [Cobranças imediatas](https://dev.efipay.com.br/docs/api-pix/cobrancas-imediatas) `PUT /v2/cob/:txid` | 2026-12-03    |
| Efí   | produção | `https://pix.api.efipay.com.br/v2`                 | `https://pix.api.efipay.com.br/oauth/token`                | [Credenciais](https://dev.efipay.com.br/docs/api-pix/credenciais/) "Rotas base" + `POST /oauth/token`; [Cobranças imediatas](https://dev.efipay.com.br/docs/api-pix/cobrancas-imediatas) `PUT /v2/cob/:txid` | 2026-12-03    |
| Inter | sandbox  | `https://cdpj-sandbox.partners.uatinter.co/pix/v2` | `https://cdpj-sandbox.partners.uatinter.co/oauth/v2/token` | [OpenAPI Pix](https://developers.inter.co/redocusaurus/swagger-api-pix-automatico-yaml.yaml) + [OpenAPI OAuth](https://developers.inter.co/redocusaurus/swagger-token-yaml.yaml) (`servers`)                 | 2026-11-20    |
| Inter | produção | `https://cdpj.partners.bancointer.com.br/pix/v2`   | `https://cdpj.partners.bancointer.com.br/oauth/v2/token`   | [OpenAPI Pix](https://developers.inter.co/redocusaurus/swagger-api-pix-automatico-yaml.yaml) + [OpenAPI OAuth](https://developers.inter.co/redocusaurus/swagger-token-yaml.yaml) (`servers`)                 | 2026-11-20    |

```ts
import { readFileSync } from "node:fs";
import { PixClient, isPspId, parsePspEnvironment, presetClientOptions } from "pix-sdk-br";

const psp = process.env["PIX_PSP"] ?? "efi";
if (!isPspId(psp)) throw new Error(`PSP não suportado: ${psp}`);
const ambiente = parsePspEnvironment(process.env["PIX_ENV"] ?? "sandbox");

const client = new PixClient({
  ...presetClientOptions(psp, ambiente, {
    clientId: process.env["PIX_CLIENT_ID"]!,
    clientSecret: process.env["PIX_CLIENT_SECRET"]!,
  }),
  certificate: { pfx: readFileSync("certificado.p12"), passphrase: "" },
});
```

`presetClientOptions` preenche `baseUrl`, `oauth.tokenUrl` e (quando documentados) os escopos
padrão. Credenciais e certificados nunca fazem parte de um preset.

Os demais PSPs foram pesquisados, mas não podem virar preset sem inventar endpoints. Configure-os
manualmente com os valores do seu portal:

| PSP             | Portal oficial consultado                                                                  | Motivo                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Sicoob          | [Portal Developers](https://developers.sicoob.com.br/portal/)                              | A documentação pública exige login para as URLs; o sandbox usa token estático do portal, não um endpoint OAuth documentado.                |
| Banco do Brasil | [API Pix](https://www.bb.com.br/site/developers/api-pix/)                                  | A página pública descreve o produto, mas não informa os hosts concretos de produção/homologação (guias exigem login).                      |
| Itaú            | [Autenticação mTLS](https://devportal.itau.com.br/autenticacao-documentacao)               | O guia público informa o host do STS, mas diz que a URL base de cada API está no catálogo com login; o sandbox não usa OAuth.              |
| Santander       | [Referência API Pix](https://developer.santander.com.br/api/documentacao/pix)              | A referência de Pix não é recuperável publicamente sem autenticação no portal.                                                             |
| Sicredi         | [Getting started — Pix](https://developers.sicredi.com.br/public/docs/getting-started-pix) | A produção é pública, mas os docs dizem explicitamente que as URLs de homologação são enviadas pela equipe Sicredi na liberação do acesso. |

```ts
import { readFileSync } from "node:fs";
import { PixClient } from "pix-sdk-br";

// Configuração manual para um PSP sem preset.
const client = new PixClient({
  baseUrl: process.env["PIX_BASE_URL"]!,
  clientId: process.env["PIX_CLIENT_ID"]!,
  clientSecret: process.env["PIX_CLIENT_SECRET"]!,
  oauth: { tokenUrl: process.env["PIX_TOKEN_URL"]! },
  certificate: {
    cert: readFileSync("client-cert.pem"),
    key: readFileSync("client-key.pem"),
    ca: readFileSync("psp-ca.pem"),
  },
});
```

### Webhooks

`parseWebhook` valida o payload contra os schemas gerados e retorna um resultado discriminado:

```ts
import { parseWebhook, parseWebhookOrThrow } from "pix-sdk-br";

const result = parseWebhook(requestBody);
if (!result.ok) {
  console.error(result.issues); // { code, path, message }[]
} else if (result.kind === "pix") {
  for (const pix of result.data.pix ?? []) console.log(pix.endToEndId);
}
```

Adapters vivem em subpath exports de peers opcionais:

```ts
import { createServer } from "node:http";
import { createNodeWebhookHandler } from "pix-sdk-br/webhooks/node";

// HTTP local, apenas para desenvolvimento:
createServer(
  createNodeWebhookHandler({
    path: { basePath: "/webhook", pathSuffix: "strip" },
    onWebhook: (event) => console.log(event.kind, event.data),
  }),
).listen(3000, "127.0.0.1");

// Express: use express.json() e monte expressWebhook em /webhook e /webhook/pix.
// Fastify: registre o mesmo handler fastifyWebhook nas duas rotas.
```

**Sufixo de path.** Os callbacks BCB são registrados como `{webhookUrl}/pix`, então o PSP costuma
chamar `/webhook/pix`. `path.pathSuffix` controla isso: `"strip"` (padrão) remove o sufixo,
`"reject"` devolve 404/`next()` e `"ignore"` mantém a URL. Use `path.basePath` para restringir os
paths aceitos.

#### Webhooks com mTLS

Normalmente o PSP apresenta um certificado cliente e seu endpoint valida contra a CA do PSP. A
verificação é feita na camada de transporte — o SDK não altera o handshake nem o corpo:

```ts
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { createNodeWebhookHandler } from "pix-sdk-br/webhooks/node";

createServer(
  {
    pfx: readFileSync("webhook.p12"),
    passphrase: process.env["WEBHOOK_CERT_PASSPHRASE"],
    ca: readFileSync("psp-ca.pem"),
    requestCert: true,
    rejectUnauthorized: true,
  },
  createNodeWebhookHandler({ onWebhook: (event) => console.log(event.kind) }),
).listen(443);
```

Detrás de nginx/Envoy/ALB, termine o mTLS no proxy e **rejeite** certificados ausentes ou inválidos
(repassar um header `X-Client-Cert` sem validar não é mTLS). Mantenha a CA do PSP atualizada. O
exemplo `examples/fastify-webhook.ts` faz o mesmo com a opção `https` do Fastify.

### Payload assinado e BR Code

A resposta da API para uma cobrança normalmente já traz o "copia e cola" em `pixCopiaECola`. Exiba
esse valor como está e gere o código localmente só quando o PSP não o devolver:

```ts
import { createDynamicBrCode } from "pix-sdk-br";

const cob = await client.cob.createWithTxid(txid, body);
const location = cob.loc?.location ?? cob.location; // "pix.psp.example/qr/v2/…" (sem esquema)
const copiaECola =
  cob.pixCopiaECola ??
  createDynamicBrCode({
    location: location!,
    merchantName: "Minha Loja",
    merchantCity: "Sao Paulo",
  });
console.log(copiaECola);

// Um BR Code inteiro também é aceito: ele é validado e a location dele é usada.
// Só o host da API e os hosts listados aqui são contatados.
const verified = await client.payload.fetch(location!, {
  allowedLocationHosts: ["pix.psp.example"],
  trustedCa: caPem,
});
console.log(verified.payloadKind, verified.payload);
```

Um BR Code dinâmico (manual §2.7) nunca leva txid nem valor: o payload por trás da location leva.
Por isso `createDynamicBrCode` rejeita `amount`/`txid` com `TypeError`, grava `62` = `05 ***` e usa
`01` = `12` por padrão. A location pode vir com ou sem `https://`; outros esquemas e locations com
mais de 77 caracteres são rejeitados.

`createStaticBrCode` valida a chave (formatos do §2.5.1), o txid (`[A-Za-z0-9]{1,25}`) e remove
acentos de nome/cidade por padrão ("José Café" vira "Jose Cafe"; `normalize: false` desliga).
`createCompositeBrCode` gera o QR composto do Pix Automático (§2.8, URL de recorrência no campo
80). `parseBrCode` valida TLV, CRC, GUI e campos obrigatórios e lança `PixBrCodeError` com `code`
estável. Tudo isso também está em `pix-sdk-br/brcode`, sem imports do Node.js (navegador/edge).
`generateBrCode` continua disponível, mas obsoleto.

`verifyJws(jws, options)` também é exportado. Rejeita assinaturas forjadas, algoritmos inválidos,
certificados não confiáveis/vencidos, hostname divergente e payloads malformados com `PixJwsError`.
A checagem de hostname não aceita certificados curinga: o certificado de assinatura precisa trazer o
próprio host esperado (ou o IP), senão a verificação falha com `HOSTNAME_MISMATCH`.

### Segurança da URL de chave do JWS

O cabeçalho `x5u`/`jku` é controlado pelo atacante. A verificação **exige `https:`** e só busca
chaves em hosts declarados confiáveis pelo chamador: o host de `locationUrl`, `expectedHostname` ou
uma lista explícita `allowedKeyHosts`. Sem nenhuma âncora, falha fechada
(`KEY_URL_HOST_MISMATCH`). Redirecionamentos são recusados (`redirect: "error"`, repassado também a
um `keyFetch` injetado, mais checagem de 3xx e do host final), documentos têm limite de tamanho
(`maxKeyBytes`, 1 MiB) e timeout (`timeoutMs`, 10 s). A opção **apenas para testes**
`insecureAllowHttpKeyUrlForTesting: true` libera `http:` em fixtures locais — nunca em produção.

### Segurança da location do payload

Uma location (`client.payload.get`, `fetch`, `fetchVerified` com URL) costuma vir de um QR Code, então
o host é entrada não confiável. O SDK:

- só acessa o host da API e os hosts listados em `allowedLocationHosts`. Qualquer outro host é
  rejeitado com `LOCATION_URL_HOST_MISMATCH` antes de qualquer I/O de rede;
- busca locations por um transporte **separado**: o certificado mTLS do recebedor nunca é
  apresentado, `certificate.ca` e `rejectUnauthorized: false` não são herdados e redirecionamentos
  nunca são seguidos: um `fetch` injetado recebe `redirect: "manual"` e qualquer 3xx falha com
  `LOCATION_FETCH_FAILED` antes de o destino do `Location` ser contatado. O servidor é verificado
  pelo repositório de CAs do sistema ou por
  `payloadLocation.ca`, se informado;
- limita a resposta a `maxPayloadBytes` (padrão 64 KiB; padrão do cliente em
  `payloadLocation.maxBytes`) e aborta corpos maiores com `LOCATION_FETCH_FAILED`.

`payload.fetch` retorna o payload verificado e os metadados de assinatura. Use `payload.get` para
ler o JWS compacto. Para `jku`, a verificação Pix exige a cadeia de certificados e confere o
thumbprint e a chave pública. `fetchVerified` continua disponível para verificação JWS genérica.

Se você injetar um `fetch` próprio, ele também é usado para locations, mas sem o dispatcher da API.
Garanta que o adaptador não anexe um certificado de cliente por conta própria, ou passe
`payloadLocation.fetch`. O adaptador também precisa respeitar `init.redirect` (o `fetch` global e o
`undici.fetch` respeitam quando você repassa o `init`): um adaptador que segue redirecionamentos por
conta própria envia a requisição ao destino antes que o SDK possa recusá-la.

---

## Tratamento de erros

Todo erro do SDK estende `PixError`:

| Classe               | Quando                                                      | Campos úteis                                                                                               |
| -------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `PixValidationError` | Body/parâmetro falha na validação local derivada da spec    | `operation`, `issues`, `fieldPaths`                                                                        |
| `PixApiError`        | Resposta não-2xx, interpretada como RFC 7807 `problem+json` | `status`, `type`, `title`, `detail`, `correlationId`, `violations`, `violationPaths`, `problem`, `context` |
| `PixAuthError`       | Falha ao obter/renovar token                                | `tokenUrl`, `status`, `cause`                                                                              |
| `PixNetworkError`    | Falha de conexão/TLS/DNS/timeout após os retries            | `code`, `timeout`, `context`, `cause`                                                                      |
| `PixAbortError`      | Chamada cancelada por `AbortSignal`                         | `cause`                                                                                                    |
| `PixWebhookError`    | `parseWebhookOrThrow` rejeitou o callback                   | `issues`                                                                                                   |
| `PixJwsError`        | Falha ao buscar/verificar o JWS                             | `code`                                                                                                     |

```ts
import { PixApiError, PixValidationError, PixError } from "pix-sdk-br";

try {
  await client.cob.createWithTxid(txid, body);
} catch (error) {
  if (error instanceof PixValidationError) {
    console.error(error.operation, error.fieldPaths, error.issues); // nada foi enviado
  } else if (error instanceof PixApiError) {
    console.error(error.status, error.detail, error.correlationId, error.violations);
  } else if (error instanceof PixError) {
    console.error(error.name, error.message);
  } else {
    throw error;
  }
}
```

Retries ocorrem automaticamente **apenas em chamadas idempotentes** (GET, PUT com txid, DELETE)
em 429/5xx/erros de rede, respeitando `Retry-After`, com backoff exponencial e jitter. Desative com
`retry: false`. O timeout padrão é 15 s (global `timeoutMs` ou por chamada).

---

## Qual versão da spec está fixada

`spec/spec.lock.json` fixa o commit `3ebbd6a` ("release 2.11.0-rc1") de `bacen/pix-api`.
**`2.11.0-rc1` é uma release candidate.** A última tag estável do upstream é `2.10.0` (2026-08-19).
O código em `src/generated/` e toda a suíte de testes têm como alvo `2.11.0-rc1`.

Para gerar a partir da `2.10.0` estável, coloque estes valores em `spec/spec.lock.json` e rode
`npm run spec:fetch && npm run generate`:

```json
{
  "source": "https://raw.githubusercontent.com/bacen/pix-api/3d1b6997a397c745a5bc4c0e53c6abc835fe89db/openapi.yaml",
  "pinnedCommit": "3d1b6997a397c745a5bc4c0e53c6abc835fe89db",
  "specVersion": "2.10.0",
  "sha256": "5c39d711674551c2ce2ced9263724d58237ea84cf9594950a5c479a96e354310"
}
```

A geração a partir da `2.10.0` foi conferida uma vez (todas as pré-condições das erratas valem), mas a
suíte de testes não roda contra ela e alguns testes fixam fatos da `2.11.0-rc1`. Trate como um fork
seu.

## A spec, as erratas e os exemplos oficiais inválidos

A spec fixada contém constructos objetivamente quebrados (chaves `required` undeclared, regex com
barras, `oneOf` insatisfazível etc.). O gerador aplica uma **lista de erratas documentada**, com
asserts que falham alto se o upstream mudar, e a expõe em runtime como `SPEC_ERRATA`.

Um exemplo com efeito direto em produção: `pix-txid-allof-static-qr`. Na spec, o `txid` de um Pix
recebido é `allOf [TxId, {1,35}]`, o que ainda exige 26 a 35 caracteres e rejeitaria pagamentos
feitos com QR Code estático (manual §2.6.2: até 25 alfanuméricos). A errata aplica o padrão
pretendido, `^[a-zA-Z0-9]{1,35}$`, então `parseWebhook` e os adaptadores aceitam esses pagamentos.

Alguns exemplos oficiais contradizem os próprios schemas (campos obrigatórios ausentes, valores
numéricos como string, `endToEndId` com 34 caracteres). Os validadores seguem o schema fielmente e a
suíte fixa cada exemplo como **fixture inválida documentada** — provando que as regras são
enforçadas, não enfraquecidas.

Os validadores aplicam `pattern` ao valor inteiro. O formato `uri` também aceita as locations sem esquema usadas nos exemplos do BCB.

---

## Estrutura do projeto

```
spec/spec.lock.json        # spec fixada (URL + commit + sha256)
scripts/                   # fetch-spec + gerador
src/generated/             # saída do gerador (checada contra divergências)
src/validation/            # motor de validação escrito à mão
src/client/                # HTTP/OAuth/retry/erros/logger + PixClient
src/webhooks/              # parser discriminado + adapters
src/payload/               # verificação JWS + BR Code
src/presets.ts             # presets com evidência e configuração manual
examples/                  # exemplos checados por tipo no CI
test/mock-server/          # API Pix local com mTLS, OAuth e falhas injetáveis
test/                      # suíte vitest; cobertura ≥ 90% de linhas
```

## Desenvolvimento

Requisitos: Node.js ≥ 22 e npm.

```bash
npm install
npm run spec:fetch        # baixa a spec fixada (verifica checksum)
npm run generate          # regenera src/generated (falha alto em divergência)
npm test                  # roda a suíte (baixa a spec fixada antes, se faltar)
npm run test:coverage     # ...com limites de cobertura
npm run lint              # eslint rígido — política de zero warnings
npm run format            # prettier
npm run typecheck         # tsc --noEmit (src, scripts, testes e exemplos)
npm run typecheck:examples # exemplos isoladamente (também no CI)
npm run build             # tsup → dist/ (ESM + CJS + d.ts)
```

## FAQ

**Quais PSPs têm preset e por que não todos os sete?** Apenas Efí e Inter publicam as três URLs
necessárias em docs oficiais públicas. Os outros cinco estão listados com o portal oficial e o
motivo exato; use configuração manual. Preset nunca é criado a partir de fórum ou constantes de
outro SDK.

**Os testes chamam bancos reais?** Não. Rodam contra um mock HTTPS + mTLS local com certificados
gerados na própria suíte. A rede é usada apenas para buscar a spec fixada e a documentação dos PSPs.

**Por que valores monetários são strings like `"10.00"`?** É o que a spec do BCB exige. Use
`fromReais`/`fromCents`/`toCents` para converter por inteiros.

**O PSP chama `/webhook/pix` mesmo eu tendo registrado `/webhook`?** Não é bug: callbacks BCB são
registrados como `{webhookUrl}/pix`. Os adapters usam `path.pathSuffix: "strip"` por padrão.

**Preciso de mTLS para receber webhooks?** Em geral sim. Termine o mTLS no seu servidor/proxy e
valide o certificado do PSP contra a CA dele.

**Posso rodar em Bun/Deno?** A camada HTTP é pluggable via `fetch`. A verificação de JWS usa
`crypto` do Node e permanece voltada a Node.

**É publicado no npm?** Não. Instale pelo repositório ou por um build local. Licença: MIT —
Hadagalberto Junior.
