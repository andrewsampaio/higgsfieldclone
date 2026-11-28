# Spec de implementação: Story Studio e Voice Studio

Data: 2026-11-28. Estado: pronta para implementar. Nada desta spec existe no código ainda.

Esta spec é autossuficiente: quem implementa não precisa de outra conversa. Leia antes `AGENTS.md`, `README.md`, `docs/decisions.md` e `docs/model-catalog.md`. O contexto de produto está em `docs/spec-diferenciacao.md`.

## 0. Estado de prontidão

Conferida contra o código em 2026-11-28. Resultado por pacote:

| Pacote | Pode começar? | O que falta |
|---|---|---|
| P1 camada de provedor | **Concluído** (4.4) | nada |
| P3 dados de histórias | **Concluído** (6.1) | nada |
| P0 testes manuais | Não | chaves da Runware e da ElevenLabs, criadas pelo dono do produto |
| P2 adaptador Runware | **Concluído contra o mock** (5.6) | confirmar com chave real os itens de 5.6 |
| P4 painel do plano | **Concluído contra o mock** (7.7) | redação final do bloco de papéis depende de S1 |
| P5 Voice Studio | Depois de P1 e P3 | decisão D4 (preço) e S7 |
| P6 áudio no vídeo | Não | S2, S3 e S4 escolhem o caminho |
| P7 exportação | Parcial | arquivo único depende de D1 |

Ordem recomendada: P1, P3, e em paralelo o P0 assim que houver chaves.

Decisões já tomadas pelo dono do produto:

- Provedor de vídeo do primeiro teste: Runware, com Seedance 2.5.
- Voicebox fica fora do primeiro momento (8.4.2).
- **O visual do frontend fica como está hoje.** As telas novas usam os componentes e estilos atuais do repositório. O design system "Fotograma" e a troca de nome da plataforma não fazem parte desta spec.

## 1. Objetivo

Permitir que uma pessoa produza, dentro do Vireo, um vídeo narrativo de vários planos com os mesmos personagens e com falas em português brasileiro gravadas por um humano e convertidas para a voz de cada personagem.

Primeiro uso real: vídeos de divulgação do PsicoLogistica, com cenas fictícias de consultório de psicologia.

Método já validado à mão no aplicativo do Higgsfield com Seedance 2.5 (é o que esta spec automatiza):

- cada personagem tem um perfil e uma folha de imagens de referência;
- cada plano recebe referências, quadro inicial, quadro final e amostras de voz;
- o último quadro de um plano vira o primeiro do seguinte;
- gera-se um rascunho barato e só o aprovado vai para 1080p.

### Fora de escopo

Radar de tendências, onboarding por URL, publicação em redes, métricas, espaços de equipe, pipeline Genjutsu. Ficam para specs próprias.

## 2. Pacotes de trabalho

| Pacote | Entrega | Depende de |
|---|---|---|
| P0 | Testes manuais com chaves reais (seção 3) | contas criadas pelo dono do produto |
| P1 | Camada de provedor, sem mudar comportamento | nada |
| P2 | Adaptador Runware e Seedance 2.5 pela Runware | P1, P0 |
| P3 | Elenco, cenários, histórias e planos | P1 |
| P4 | Painel do plano: bandeja única, encadeamento, rascunho e final | P2, P3 |
| P5 | Voice Studio: gravação, conversão de voz, vozes por personagem | P1, P3 |
| P6 | Áudio como referência do vídeo e legendas | P4, P5, P0 |
| P7 | Pré-visualização em sequência e exportação | P4 |

Cada pacote é um PR. Definição de pronto de todos: `pnpm typecheck && pnpm lint && pnpm test && pnpm build` passam, E2E passa, documentação atualizada (regra do `AGENTS.md`).

## 3. P0: o que testar antes de codificar

O dono do produto cria as contas e chaves (Runware e ElevenLabs) e as coloca em `.env.local`. O implementador não cria contas nem digita chaves em formulários.

Escreva um script `scripts/spike-runware.ts` que execute os casos abaixo e grave pedido, resposta e custo em `.data/spike/`. Os resultados decidem os caminhos marcados com "se falhar".

| # | Pergunta | Como testar | Se falhar |
|---|---|---|---|
| S1 | Dá para ter quadro inicial, quadro final, referências de personagem e áudio no mesmo pedido? | Enviar tudo em `referenceImages` e `referenceAudios`, com o papel de cada item dito no prompt (`@Image1` é o primeiro quadro…) | Usar `frameImages` e mover a identidade dos personagens para o próprio quadro inicial |
| S2 | Um áudio de referência com a fala completa dirige a fala e a sincronia labial do vídeo? | Enviar a fala convertida como `@Audio1` e pedir "o personagem diz exatamente o áudio @Audio1" | Caminho B da seção 9.4 |
| S3 | Um áudio curto serve como referência de timbre? | Amostra de 2 a 5 s por personagem, fala no prompt em texto | Caminho B da seção 9.4 |
| S4 | Dois personagens falando no mesmo plano funcionam? | Dois áudios, um por personagem, ou uma faixa única com o diálogo | Um personagem falante por plano |
| S5 | Rascunho e finalização funcionam e quanto custam? | `settings.draft: true`, depois `inputs.draftId` em 1080p, com `includeCost` | Gerar direto em 720p |
| S6 | Rostos realistas e desenhados passam pela moderação? Por quanto tempo a URL de saída vale? | Um plano de cada tipo; baixar a saída após 1 h e 24 h | Registrar limites na documentação |
| S7 | A conversão de voz da ElevenLabs preserva ritmo e sotaque em pt-BR? | Gravar 20 s, converter com `eleven_multilingual_sts_v2`, comparar duração e ouvir | Avaliar outro provedor (seção 9.2) |

Registre as respostas em `docs/decisions.md`, numa seção "Story Studio".

## 4. P1: camada de provedor

Hoje `lib/generations/{submit,finalize,reconcile,cancel}.ts` e `lib/uploads.ts` importam `lib/higgsfield/*` diretamente. Objetivo: passar por uma interface, mantendo o Higgsfield como primeira implementação e todos os testes atuais verdes.

### 4.1 Interface

Criar `lib/providers/types.ts`:

```ts
export type ProviderId = "higgsfield" | "runware" | "elevenlabs"

export type ProviderRequest = {
  provider: ProviderId
  /** Chave estável do endpoint; também indexa a tabela de preços. */
  path: string
  body: Record<string, unknown>
}

export type SubmitResult =
  | { state: "queued" | "in_progress"; requestId: string }
  | { state: "completed"; requestId: string; artifacts: PlatformArtifact[]; meta?: Record<string, unknown> }

export interface GenerationProvider {
  id: ProviderId
  /** `requestId` é gerado por nós quando o provedor aceita (Runware). */
  submit(req: ProviderRequest, ctx: { generationId: string; webhookUrl?: string }): Promise<SubmitResult>
  status(requestId: string, req: ProviderRequest): Promise<RequestStatus & { meta?: Record<string, unknown> }>
  cancel?(requestId: string): Promise<void>
  /** Devolve uma URL que o provedor consegue ler, a partir de um objeto nosso. */
  hostMedia?(input: { url: string; contentType: string }): Promise<string>
  estimate?(req: ProviderRequest): Promise<{ usd: number }>
  /** Normaliza o corpo do webhook; nunca é confiado, só dispara `finalize`. */
  parseWebhook(payload: unknown): { requestId: string; terminal: boolean } | null
}
```

`RequestStatus` e `PlatformArtifact` saem de `lib/higgsfield/types.ts` para `lib/providers/types.ts`. Os estados normalizados continuam sendo os de hoje: `queued`, `in_progress`, `completed`, `failed`, `nsfw`, `canceled`.

Erros comuns (`PlatformError`, `AmbiguousSubmitError`, `PlatformNotConfiguredError`) sobem para `lib/providers/errors.ts`. `describePlatformError` passa a receber o `ProviderId` para as mensagens de operador.

`lib/providers/index.ts` exporta `provider(id)` e `setProviderForTests(id, impl)`.

Pontos de chamada a migrar (todos os usos de `higgsfield()` fora de `lib/higgsfield`): `submit.ts` (estimate e submit), `finalize.ts` (status), `reconcile.ts` e `cancel.ts` (cancel), e `lib/uploads.ts` (`createUpload`). No P1 o upload continua usando o endpoint do Higgsfield, atrás de um método opcional `createUpload` no provedor; a troca por upload próprio é do P2 (5.4).

### 4.2 Mudanças no catálogo e no banco

- `PlatformRequest` em `generation/catalog/types.ts` ganha `provider: ProviderId`. Todos os mapeadores atuais devolvem `"higgsfield"`.
- `GenerationDoc`: novo campo `provider`; `hfRequestId` vira `providerRequestId`. Escrever migração em `scripts/db-init.ts` (renomear o campo, preencher `provider: "higgsfield"` nos documentos existentes) e atualizar `lib/db/indexes.ts`.
- `hfWebhookEvents` vira `providerWebhookEvents`, com `provider` no índice único.
- Rota `app/api/webhooks/higgsfield/route.ts` vira `app/api/webhooks/[provider]/route.ts`. Manter o desenho: token HMAC do id da geração na URL, corpo não confiado, `finalizeGeneration` reconsulta o status.
- Tabela de preços: a chave passa de `path` para `provider:path` em `pricing-table.ts`, `pricing.generated.json`, `pricing.ts` e `sync-pricing.ts`.
- Variáveis de ambiente: manter `HF_*`; acrescentar `WEBHOOK_BASE_URL` e `WEBHOOK_SECRET` genéricos, com as `HF_WEBHOOK_*` como alternativa aceita.

### 4.3 Critérios de aceite

- Nenhum arquivo fora de `lib/providers/higgsfield/` importa o cliente do Higgsfield.
- Suíte atual passa sem alterar asserções de comportamento.
- `scripts/mock-higgsfield.ts` continua funcionando para desenvolvimento offline.

### 4.4 Como ficou (implementado em 2026-11-28)

Diferenças em relação ao texto acima, decididas na implementação:

- **Interface**: `lib/providers/types.ts`. `submit(request, webhookUrl?)` devolve `{ status, requestId }`; `status(requestId)` só recebe o id. A variante de resultado síncrono (`state: "completed"`) fica para o P5, que é quem precisa dela.
- **Sem `setProviderForTests`**: os testes continuam trocando o cliente do Higgsfield por um `fetch` falso (`setHiggsfieldClientForTests`), o que já cobre o adaptador inteiro.
- **`ProviderId`** tem só `"higgsfield"` por enquanto; cada pacote acrescenta o seu ao criar o adaptador.
- **Mapeadores**: continuam devolvendo `{ path, body }` (tipo `PlatformCall`); `toPlatform` acrescenta `provider` a partir de `ModelEntry.platform` (Higgsfield quando ausente). Os snapshots do catálogo ganharam só essa linha.
- **Chave de preço**: `priceKey(request)` em `lib/billing/price.ts`. O Higgsfield mantém o caminho puro, para não migrar a tabela estática, o `pnpm pricing:sync` nem os preços manuais já gravados; os outros provedores usam `provedor:caminho`.
- **Webhook**: em vez de rota dinâmica `[provider]`, uma função comum (`lib/providers/webhook-handler.ts`) e uma rota fixa por provedor (`app/api/webhooks/higgsfield/route.ts`). A URL e o `vercel.json` não mudam, e só provedores conhecidos têm rota.
- **Migração**: `lib/db/migrations.ts`, rodada pelo `pnpm db:init` antes dos índices. Renomeia `hfRequestId`, marca `provider`, troca o índice e renomeia `hf_webhook_events` para `provider_webhook_events`. Coberta por `tests/migrations.test.ts`.
- **Variáveis**: `WEBHOOK_SECRET` e `WEBHOOK_BASE_URL`, com `HF_WEBHOOK_*` aceitas; em produção basta um dos dois nomes.

Verificado: type check, lint, 457 testes, build com checagem de segredos no bundle, e os 35 testes E2E contra o stack do Aspire (o AppHost desliga `HF_PRICE_GUARD`, porque o mock cobra US$ 0,010 por qualquer pedido e bloqueava os modelos mais baratos).

## 5. P2: adaptador Runware

Fatos lidos da documentação em 2026-11-28 (confirmar no P0):

- Endpoint único: `POST https://api.runware.ai/v1`, cabeçalho `Authorization: Bearer <chave>`, corpo é uma lista de tarefas com `taskType` e `taskUUID`.
- Vídeo: `taskType: "videoInference"`, `deliveryMethod: "async"`, `webhookURL`, `includeCost: true`.
- Status: tarefa `{ "taskType": "getResponse", "taskUUID": "…" }`; estados `processing`, `success`, `error`; sucesso traz `videoURL` e `cost`.
- Sem assinatura de webhook, sem cancelamento documentado, sem deduplicação: reenviar cobra de novo.
- Mídia: tarefa `mediaStorage` com `operation: "upload"` aceita URL pública ou base64 e devolve `mediaUUID`.

### 5.1 Implementação

Criar `lib/providers/runware/{client,errors,seedance}.ts`.

- `submit`: usar o `generationId` para derivar o `taskUUID` (UUID v5 do id) e gravá-lo como `providerRequestId` **antes** do envio. Assim um envio ambíguo é resolvido por `getResponse` em vez de reembolso cego. Continua proibido reenviar automaticamente.
- `status`: mapear `processing` para `in_progress`, `success` para `completed`, `error` para `failed`. Erros de moderação mapeiam para `nsfw` (descobrir o código no P0).
- `cancel`: não implementar; `reconcile.ts` já trata ausência com reembolso por timeout.
- Guardar em `meta` o `cost` real e, em rascunhos, o `draftId`.
- Limites de taxa: respeitar `Retry-After`; no máximo 4 pedidos simultâneos por instância.
- `hostMedia`: em produção devolver a URL pública do R2; em desenvolvimento local (URL `localhost`) subir por `mediaStorage`.

### 5.2 Seedance 2.5 pela Runware

Novo arquivo de modelo `generation/catalog/models/seedance-2-5-runware.ts`, citando as URLs da documentação (regra do `AGENTS.md`). Identificador do modelo: `bytedance:seedance@2.5`.

Campos confirmados: `positivePrompt`, `duration` (4 a 30, ou `auto`), `resolution` (`480p`, `720p`, `1080p`, `4k`), `settings.audio`, `settings.draft`, `settings.operation` (`edit`, `extend`), `inputs.frameImages`, `inputs.referenceImages` (até 30), `inputs.referenceVideos` (até 10), `inputs.referenceAudios` (até 10), `inputs.video`, `inputs.draftId`.

Restrição documentada: `frameImages` não pode ser usado com `referenceImages`, `referenceVideos`, `referenceAudios` ou `video`.

Referências são citadas no prompt por ordem: `@Image1`, `@Video1`, `@Audio1`.

Chave de caminho: `PlatformRequest.path` passa por `isModelPath`, que só aceita letras, dígitos, `.`, `_`, `/` e `-`. O identificador da Runware tem `:` e `@`, então o caminho é um apelido nosso e o identificador vai no corpo:

| `path` (chave de preço) | `model` no corpo | Uso |
|---|---|---|
| `seedance-2.5/generate` | `bytedance:seedance@2.5` | texto, quadros ou referências |
| `seedance-2.5/draft` | o mesmo, com `settings.draft` | rascunho |
| `seedance-2.5/finalize` | o mesmo, com `inputs.draftId` | final a partir do rascunho |
| `seedance-2.5/video` | o mesmo, com `inputs.video` | editar e estender |

A chave completa na tabela de preços é `runware:seedance-2.5/generate`, e assim por diante.

O mapeador tem dois modos, escolhidos automaticamente:

| Modo | Quando | Como envia |
|---|---|---|
| Quadros | só quadro inicial e, opcionalmente, final | `inputs.frameImages` |
| Composição | qualquer referência ou áudio presente | tudo em `referenceImages` e `referenceAudios`, mais um bloco de papéis acrescentado ao prompt |

Bloco de papéis (gerado pelo servidor, nunca pelo cliente), exemplo:

```
@Image1 is the exact first frame. @Image2 is the exact last frame.
@Image3 is the character sheet for Ana. @Image4 is the room.
@Audio1 is Ana's voice.
```

A redação final do bloco sai do resultado de S1 a S4. Ordem fixa das imagens: quadro inicial, quadro final, folhas de personagem na ordem do elenco, cenário, demais referências.

Preços lidos (por segundo, texto ou imagem para vídeo): 480p US$ 0,104; 720p US$ 0,233; 1080p US$ 0,614; 4K US$ 0,921. Vídeo para vídeo: 480p US$ 0,131; 720p US$ 0,295. `sync-pricing.ts` deve ler `https://runware.ai/docs/models/<modelo>/schema.json` (campo `info["x-pricing"]`) e o `guardPrice` de `submit.ts` deve comparar com o `cost` real devolvido, já que não há endpoint de estimativa.

### 5.3 Rascunho e final

- Rascunho: geração normal com `settings.draft: true`; o `draftId` devolvido fica em `GenerationDoc.providerMeta.draftId`.
- Final: nova geração com `parentGenerationId` apontando para o rascunho e `inputs.draftId`; resolução escolhida no botão. É cobrada à parte e aparece como versão do mesmo plano.

### 5.4 Uploads sem o Higgsfield

Hoje o navegador envia arquivos direto para uma URL assinada **do Higgsfield** (`createUploadTicket` em `lib/uploads.ts` chama `higgsfield().createUpload`), e só depois o servidor copia para o R2. Sem o Higgsfield esse fluxo deixa de existir. Substituir por upload próprio:

- **Produção (R2)**: `createUploadTicket` devolve uma URL de PUT pré-assinada do R2 (`@aws-sdk/s3-request-presigner`, dependência nova) para a chave `u/<userId>/uploads/<id>`. O formato do tíquete e o token HMAC continuam os mesmos, então o cliente não muda. `recordUpload` deixa de copiar e passa a ler o objeto para medir tamanho e duração.
- **Desenvolvimento local**: rota `PUT /api/upload/local/[id]`, só fora de produção, que grava em `.data/media`.
- **`UploadDoc.platformUrl`** deixa de ser obrigatório; a unicidade passa a ser pela chave do objeto.
- **URL que o provedor lê**: em `resolveOwnedMedia`, a escolha de URL (`fetchableOutputUrl`) passa a ser por provedor. Para a Runware em produção é a URL pública do R2; em desenvolvimento local o adaptador sobe os bytes por `mediaStorage` na hora do envio e usa o `mediaUUID` devolvido.
- **CORS do R2**: liberar `GET` e `PUT` para a origem do app; o `GET` é necessário para extrair o último quadro no navegador (7.4).

Manter o caminho antigo enquanto o provedor ativo for o Higgsfield.

### 5.5 Critérios de aceite

- Um upload de imagem, um de vídeo e um de áudio funcionam sem credenciais do Higgsfield, em produção e em desenvolvimento.
- Um plano de 5 s gera de ponta a ponta pela Runware em desenvolvimento, com webhook e sem webhook.
- Envio com timeout simulado é resolvido pelo reconciliador sem cobrança dupla e sem reembolso indevido.
- Teste de mapeador cobre os dois modos e a ordem das referências.
- Novo mock `scripts/mock-runware.ts` para testes offline.

### 5.6 Como ficou (implementado em 2026-11-28)

- **Cliente e adaptador**: `lib/providers/runware/`. O `taskUUID` é um UUID v5 do id da geração, gravado antes do envio (`requestIdFor`); um envio sem resposta é resolvido pelo reconciliador perguntando à Runware: se a tarefa existe, finaliza; se não existe (`not_found`), falha e reembolsa uma vez. Nunca reenvia.
- **Mídia local**: quando a API é remota e a URL é `localhost`, o adaptador sobe os bytes por `mediaStorage` e usa o `mediaUUID`.
- **Modelo**: `seedance-2.5-runware` (aparece no seletor como "Seedance 2.5 · Runware"), bandeja única (`unifiedTray`). Só quadros → `frameImages` + `resolution`; qualquer referência, vídeo ou voz → tudo em `referenceImages`/`referenceVideos`/`referenceAudios`, com `width`/`height` da tabela e o bloco de papéis no prompt. O nome de uma mídia entra no bloco quando não parece nome de arquivo.
- **Rascunho e final**: `draft: true` gera em 480p e guarda `providerMeta.draftId`; um envio com `fromDraft` (rascunho concluído, do mesmo usuário e modelo) vira `inputs.draftId` em 1080p ou 4K, com `parentGenerationId`, cobrado pela duração do rascunho.
- **Preço**: tabela da Runware em `pricing-table.ts` (`runware:seedance-2.5/...`). Campos só de preço no corpo começam com `_` e o adaptador os remove. O custo real devolvido fica em `providerMeta.costUsd`.
- **Uploads**: com R2, PUT pré-assinado direto no nosso bucket; sem R2 e com Higgsfield, o caminho antigo; sem os dois, `PUT /api/upload/local` assinado por nós. O `recordUpload` mede arquivos que já estão no nosso armazenamento sem copiar.
- **Local**: `pnpm mock:runware` (porta 4020; `[fail]`, `[nsfw]`, `[slow]`, `[lost]` no prompt). O AppHost usa o mock, ou a API real se `Parameters:runware-api-key` estiver nos user secrets.

A confirmar com chave real (entram no P0):

| # | O quê |
|---|---|
| R1 | Tabela de `width` × `height` (lida de um resumo da página) |
| R2 | Se o rascunho aceita tamanhos além de 854 × 480 |
| R3 | Se o final custa a tarifa cheia da resolução (hoje cobramos assim) |
| R4 | Código de erro de moderação e de tarefa desconhecida no `getResponse` |
| R5 | Formato exato do corpo do webhook |
| R6 | Se a `getResponse` de uma tarefa aceita e ainda não iniciada vem vazia (tratamos como `queued`) |

## 6. P3: modelo de dados de histórias

Novas coleções em `lib/db/collections.ts`, todas com `userId` e consultas sempre filtradas por ele (ids de outro usuário respondem 404).

```ts
interface CharacterDoc {
  _id: ObjectId; userId: ObjectId; projectId?: ObjectId | null
  name: string                      // "Ana"
  /** Descrição física e de figurino, injetada em todo prompt em que aparece. */
  profile: string
  /** Folha de referência e fotos extras (uploads ou gerações). */
  images: { url: string; key: string; isSheet: boolean }[]
  voiceId?: ObjectId                // VoiceDoc
  createdAt: Date; updatedAt: Date
}

interface SetDoc {                  // cenário
  _id: ObjectId; userId: ObjectId; name: string
  profile: string
  images: { url: string; key: string }[]
  createdAt: Date; updatedAt: Date
}

interface StoryDoc {
  _id: ObjectId; userId: ObjectId; projectId?: ObjectId | null
  title: string
  script: string                    // roteiro completo, texto livre
  characterIds: ObjectId[]; setIds: ObjectId[]
  aspectRatio: string               // "9:16" | "16:9" | "1:1"
  modelId: string                   // padrão "seedance-2.5-runware"
  createdAt: Date; updatedAt: Date
}

interface ShotDoc {
  _id: ObjectId; userId: ObjectId; storyId: ObjectId
  order: number
  action: string                    // o que acontece
  camera?: string                   // enquadramento e movimento
  lines: { characterId: ObjectId; text: string; takeId?: ObjectId }[]
  characterIds: ObjectId[]; setId?: ObjectId
  durationSec: number
  /** "continuous": começa do último quadro do plano anterior. */
  transition: "continuous" | "cut"
  startFrame?: { url: string; key: string; source: "previous" | "upload" | "generated" }
  endFrame?: { url: string; key: string }
  extraMedia: GenerationMedia[]
  /** Geração escolhida para o rascunho e para o final. */
  draftGenerationId?: ObjectId; finalGenerationId?: ObjectId
  /** Último quadro extraído da geração aprovada. */
  lastFrame?: { url: string; key: string }
  /** Verdadeiro quando um plano anterior do qual depende foi refeito. */
  stale: boolean
  createdAt: Date; updatedAt: Date
}
```

`GenerationDoc` ganha `shotId?`, `parentGenerationId?` e `providerMeta?`.

Ações de servidor em `app/actions/stories.ts` (criar, editar, ordenar, apagar) seguindo o padrão de `app/actions/projects.ts`: `requireUser`, validação com zod, resultado tipado.

Critério de aceite: testes de unidade para criação, reordenação e isolamento por usuário.

### 6.1 Como ficou (implementado em 2026-11-28)

Código em `lib/stories/` (`cast.ts` para personagens e cenários, `stories.ts` para histórias e planos, `view.ts` com os tipos que o navegador recebe) e ações em `app/actions/stories.ts`. Testes em `tests/stories.test.ts`.

Diferenças em relação ao texto acima:

- **Imagens** guardam só a URL de exibição, sem `key`: a posse é conferida com `resolveOwnedMedia` (upload ou saída do próprio usuário), e o arquivo continua pertencendo ao upload ou à geração.
- **Adiado para quem usa**: `CharacterDoc.voiceId` e `lines[].takeId` ficam para o P5; `GenerationDoc.shotId`, `parentGenerationId` e `providerMeta` ficam para o P4 e o P2.
- **Modelo padrão** da história é `seedance-2.5` (a entrada atual do Higgsfield) até existir a entrada da Runware; qualquer modelo de vídeo do catálogo é aceito.
- **Ordem dos planos**: começa em 0 e não tem buracos. Criar, reordenar e apagar rodam em transação que também grava a história, então edições simultâneas na mesma história se serializam.
- **Planos desatualizados**: um plano `continuous` fica `stale` sempre que o plano anterior a ele muda, ao reordenar ou ao apagar um plano. O primeiro plano novo nasce `cut`, os seguintes `continuous`.
- **Regras de referência**: o plano só usa personagens do elenco da história e cenários da história; só quem está em cena tem falas. Apagar um personagem ou cenário que algum plano usa é recusado com a mensagem do motivo; tirar alguém do elenco da história também.
- **Limites**: 200 personagens, cenários e histórias por usuário; 60 planos por história; 20 no elenco; 10 falas por plano; duração de 4 a 30 s.
- **Atualizações parciais** usam esquemas sem valores padrão: o Zod 4 aplica `.default()` mesmo dentro de `.partial()` e apagaria campos não enviados. Há teste para isso.

## 7. P4: painel do plano

### 7.1 Telas

- `app/(studio)/stories/page.tsx`: lista de histórias.
- `app/(studio)/stories/[id]/page.tsx`: à esquerda, a faixa de planos em ordem; ao centro, o painel do plano selecionado; à direita, elenco e cenários.
- O visual é o atual do repositório (tema escuro, tokens existentes). Não aplicar o design system "Fotograma" nem renomear a marca.
- Reaproveitar os componentes de `components/studio` (`PromptBox`, `AssetLibraryModal`, `SettingsDialog`, `UserGenerations`); não criar substitutos (regra de `components/studio/AGENTS.md`).

### 7.2 Bandeja única de mídia

Hoje `components/generator/media-zone.tsx` mostra abas exclusivas "Frames" e "References". Para modelos com a nova opção de catálogo `unifiedTray: true`:

- uma só bandeja com imagens, vídeos e áudios;
- cada item tem o menu "Usar como": Referência, Quadro inicial, Quadro final (só imagens); áudios entram como voz;
- no máximo um item por papel de quadro; trocar o papel de um item libera o anterior;
- os limites vêm de `model.roles` e `maxTotalMedia`.

A validação continua em `toPlatform`, no cliente e de novo no servidor.

O que muda no catálogo para isso funcionar:

- A entrada nova do Seedance 2.5 pela Runware **não declara `mediaModes`** (são eles que criam as abas) e declara `unifiedTray: true` em `ModelEntry`.
- O mapeador novo **não chama `assertFramesOrReferences`**, que hoje recusa quadros junto com referências; a regra "quadro final exige quadro inicial" continua.
- `inferInputMode`, `inputRoles` e `validateMedia` em `media-inputs.ts` já tratam modelo sem modos; conferir com teste que aceitam `start`, `end`, `reference` e `audio` no mesmo plano.
- `changeImageRole` já troca o papel de uma imagem; o menu "Usar como" o reaproveita.
- As entradas atuais do Higgsfield ficam como estão.

### 7.3 Montagem automática do pedido

Função pura `buildShotPlane(story, shot, cast, sets, previousShot)` em `lib/stories/plane.ts`, que devolve um `GenerationPlane`:

- prompt = ação + câmera + perfis dos personagens presentes + perfil do cenário + falas em texto;
- mídia = quadro inicial (o `lastFrame` do plano anterior quando `transition` é `continuous`), quadro final, folhas dos personagens presentes, imagens do cenário, áudios das falas ou amostras de voz (seção 9.4), mídia extra;
- no painel, o usuário menciona personagens por nome (`@Ana`); o servidor troca pelos índices `@ImageN` e `@AudioN` corretos.

Essa função roda no servidor dentro de `submitGeneration` quando o pedido traz `shotId`; o cliente só recebe a pré-visualização do resultado.

### 7.4 Encadeamento e planos desatualizados

- Ao aprovar uma geração para um plano, extrair o último quadro **no navegador**: carregar o vídeo num elemento `video`, ir ao fim, desenhar num `canvas`, exportar PNG e enviar pelo fluxo de upload existente. Isso evita FFmpeg no servidor. O domínio de mídia precisa responder com CORS liberado para a origem do app; em desenvolvimento, servir por `/api/media`.
- Salvar em `shot.lastFrame`.
- Ao refazer ou trocar a geração aprovada de um plano, marcar `stale: true` em todos os planos seguintes ligados por `continuous`, até o primeiro `cut`.
- Plano desatualizado mostra aviso e botão "Atualizar a partir do plano anterior".

### 7.5 Custos na interface

- Botão "Gerar rascunho" com o custo em créditos.
- Depois do rascunho: "Gerar em 1080p" e "Gerar em 4K", cada um com custo.
- Rodapé da história: créditos gastos e estimativa para finalizar os planos restantes.
- Os números vêm de `quoteRequest` no servidor; o cliente só exibe.

### 7.6 Critérios de aceite

- E2E com o mock: criar história com dois personagens e três planos contínuos, gerar rascunhos, aprovar, finalizar um plano.
- Refazer o plano 1 marca os planos 2 e 3 como desatualizados.
- O mesmo pedido montado no cliente e no servidor é idêntico (teste de unidade sobre `buildShotPlane`).

### 7.7 Como ficou (implementado em 2026-11-28)

- **Telas**: `/stories` (lista e criação) e `/stories/[id]` (planos à esquerda, plano no centro, elenco e cenários à direita), com os componentes e o visual atuais. Link "Stories" no topo.
- **Montagem no servidor**: `lib/stories/plane.ts` (`buildShotPlane`) e `lib/stories/shot-submit.ts`. Um envio com `shotId` ignora prompt, mídia e modelo do cliente; o cliente escolhe só rascunho ou não, e a resolução. As falas entram como `Ana says in natural Brazilian Portuguese: "…"`; `@Ana` vira `Ana` e o bloco de papéis liga cada nome às imagens.
- **Histórias exigem modelo com bandeja única** (`unifiedTray`); o padrão é `seedance-2.5-runware`.
- **Bandeja**: quadro inicial, final e mídia extra por plano (`setShotMedia`), sempre conferindo a posse. O menu "Usar como" por item ficou para depois: no editor, cada lugar já diz o papel (início, fim, extra).
- **Tomadas**: lista por plano, consulta enquanto há geração em andamento, rascunho → 1080p ou 4K, e "Approve", que extrai o último quadro no navegador, sobe como upload e o grava no plano. Os planos contínuos seguintes, até o próximo corte, ficam desatualizados.
- **Preço e prompt**: cada botão mostra o custo calculado no servidor; "What the model receives" mostra o prompt final.
- **Testes**: `tests/shots.test.ts` (montagem, envio, aprovação, posse) e `e2e/stories.spec.ts` (criar, rascunho, aprovar, desatualizado). O E2E precisa do stack reiniciado com o mock da Runware.
- **Não feito aqui**: reordenar arrastando (há botões subir e descer), bandeja única no gerador genérico (o gerador comum continua com o visual atual).

## 8. P5: Voice Studio

Objetivo: o usuário lê o roteiro com o próprio tom, sotaque e ritmo; o sistema aplica a voz do personagem a essa gravação, preservando a interpretação.

### 8.1 Dados

```ts
interface VoiceDoc {
  _id: ObjectId; userId: ObjectId; name: string
  source: "library" | "designed" | "cloned"
  provider: "elevenlabs"
  providerVoiceId: string
  /** Amostra curta para ouvir e para servir de referência de timbre no vídeo. */
  sample?: { url: string; key: string; durationSec: number }
  consentId?: ObjectId              // obrigatório quando source = "cloned"
  createdAt: Date
}

interface VoiceConsentDoc {
  _id: ObjectId; userId: ObjectId
  statement: "own_voice" | "has_permission"
  subjectName: string
  acceptedAt: Date; ip?: string
}

interface AudioTakeDoc {
  _id: ObjectId; userId: ObjectId; storyId?: ObjectId; shotId?: ObjectId
  characterId?: ObjectId
  text: string                      // fala esperada
  kind: "recording" | "tts"
  /** Gravação original do humano (ou saída de TTS). */
  source: { url: string; key: string; durationSec: number }
  /** Resultado da conversão para a voz do personagem. */
  converted?: { url: string; key: string; durationSec: number; voiceId: ObjectId; generationId: ObjectId }
  /** Transcrição com tempos por palavra. */
  words?: { text: string; start: number; end: number }[]
  createdAt: Date
}
```

### 8.2 Gravação

- Componente `components/voice/recorder.tsx`: mostra a fala a ler, grava pelo microfone (`MediaRecorder`), permite ouvir, refazer e cortar início e fim.
- Converter no navegador para WAV mono 16 bits antes do upload: o contrato de upload (`generation/upload-contract.ts`) só aceita `audio/wav`. Acrescentar `audio/mpeg` à lista para permitir envio de arquivos prontos, e com isso escrever `probeMp3` em `lib/storage/probe.ts`: hoje a duração de áudio só é medida para WAV, e sem duração não há preço nem duração de plano.
- Dois modos: uma gravação por fala, ou **uma gravação do roteiro inteiro**, dividida depois por fala com os tempos da transcrição (8.4).
- Limite: 5 minutos por gravação (limite do conversor de voz por segmento).

### 8.3 Vozes dos personagens

Três origens, na tela do personagem:

1. **Biblioteca**: escolher uma voz pronta do provedor.
2. **Desenhada**: descrever a voz em texto e escolher entre as prévias.
3. **Clonada**: enviar amostra de 1 a 5 minutos. Exige `VoiceConsentDoc`: o usuário declara que a voz é dele ou que tem permissão explícita da pessoa. Sem isso, o servidor recusa.

Para cada voz, gerar e guardar uma amostra curta (`sample`), usada na interface e como referência de timbre.

### 8.4 Conversão e ferramentas

Adaptador `lib/providers/elevenlabs/` implementando `GenerationProvider`, com resposta síncrona (`state: "completed"`). Chave só no servidor (`ELEVENLABS_API_KEY`).

| Ferramenta | Endpoint | Detalhes |
|---|---|---|
| Conversão de voz | `POST /v1/voice-changer/{voice_id}` (multipart) | `audio`, `model_id: "eleven_multilingual_sts_v2"` (suporta português), `remove_background_noise`, `seed`; até 5 min por segmento; US$ 0,12 por minuto |
| Texto para fala | `POST /v1/text-to-speech/{voice_id}` | para quem não quer gravar; modelos com português; US$ 0,04 a 0,08 por mil caracteres |
| Transcrição | `POST /v1/speech-to-text` | `model_id: "scribe_v3"`, `timestamps_granularity: "word"`; US$ 0,20 por hora |
| Isolar voz | `POST /v1/audio-isolation` | limpar ruído da gravação; US$ 0,12 por minuto |
| Clonar voz | `POST /v1/voices/add` | devolve `voice_id` e `requires_verification` |

Autenticação por cabeçalho `xi-api-key`. A documentação afirma que a conversão mantém emoção, tempo e entrega da gravação original; confirmar em S7.

Novas entradas de catálogo com `surface: "audio"` (a página `/audio` já existe e aparece sozinha quando houver modelo de áudio): `voice-changer`, `text-to-speech`, `voice-isolation`. A transcrição não é cobrada do usuário e roda como etapa interna.

Como a chamada é síncrona e pode levar dezenas de segundos:

- `submitGeneration` debita e grava a geração como `queued`, responde ao cliente e executa a chamada em `after()`;
- o resultado é gravado no R2 e a geração é finalizada pelo caminho único de `finalize.ts`;
- se a geração ficar parada além do prazo, o reconciliador marca falha e reembolsa. **Não** reexecuta: a conversão não é idempotente.

Preço: regra `per: "second"` com unidades lidas da duração do áudio de entrada. **Isso exige mudança em `lib/billing/price.ts`**: `generatedUnits` só lê a duração da mídia com papel `source`, e `ROLE_KIND` define `source` como vídeo. Acrescentar a `PriceRule` o campo `unitsFromRole?: MediaRole` (aqui, `"audio"`), com teto de 300 s, e teste em `tests/pricing.test.ts`.

Entradas de catálogo de áudio, o que precisa de atenção:

- **Papel de mídia**: o áudio de entrada usa o papel `audio` (`roles: { audio: 1 }`, `requiredRoles: ["audio"]`), sem prompt.
- **Voz escolhida**: `ModelEntry.settings` só aceita enum, faixa e booleano fixos, e `parseSettings` descarta chaves desconhecidas. A voz é um dado do usuário, então não cabe ali. Acrescentar `voiceId` opcional ao `submitSchema`; o servidor confere que o `VoiceDoc` é do usuário e passa o `providerVoiceId` ao mapeador por um campo novo `GenerationPlane.voice`.
- **Formato de saída**: a ElevenLabs devolve MP3 por padrão; WAV e PCM em 44,1 kHz exigem plano Pro ou superior. Pedir `mp3_44100_128`, guardar como `audio/mpeg` e medir a duração com `probeMp3`. Se S2 mostrar que o Seedance não aceita MP3 como referência, converter para WAV no navegador antes de anexar ao plano.
- **Plano da conta**: vozes da biblioteca não funcionam pela API no plano gratuito da ElevenLabs.
- **Tempo de execução**: a rota que dispara a conversão em `after()` precisa de `export const maxDuration = 300`.

### 8.4.1 Provedores de voz: não depender de um só

Decisão do dono do produto (2026-11-28): o Voice Studio não fica preso à ElevenLabs. O catálogo de áudio declara **capacidades**, e cada capacidade pode ter mais de um provedor:

| Capacidade | Voicebox (auto-hospedado) | ElevenLabs | fal Chatterbox |
|---|---|---|---|
| Texto para fala com voz clonada | sim (Qwen3-TTS, Chatterbox Multilingual e TADA listam português) | sim | não avaliado |
| Clonar voz por amostra | sim, a partir de poucos segundos | sim | não avaliado |
| Desenhar voz por descrição | sim (Qwen VoiceDesign) | sim | não |
| Vozes prontas | sim (Kokoro, Qwen CustomVoice) | sim | não |
| Transcrição | sim (Whisper) | sim, com tempos por palavra | não |
| Efeitos (tom, reverb, compressão, filtros) | sim | não | não |
| **Conversão de voz sobre gravação humana** | **não** | sim | sim (português não confirmado) |

`VoiceDoc.provider` passa a ser `"voicebox" | "elevenlabs" | "fal"`. Uma voz criada num provedor só serve para as capacidades dele; a interface mostra só as ações disponíveis para a voz escolhida.

### 8.4.2 Voicebox como serviço (adiado)

**Fora do primeiro momento**, por decisão do dono do produto em 2026-11-28. Não implementar agora: nem o provedor `voicebox`, nem o teste S8. Esta seção fica como registro da avaliação para uma fase futura. A regra de 8.4.1 continua valendo: o código não pode assumir um único provedor de voz.

Repositório: https://github.com/jamiepine/voicebox (MIT, versão 0.6.1 de 2026-11-27). Lido em 2026-11-28; nada foi executado.

O que é: estúdio de voz local, com backend FastAPI em Python (cerca de 90 endpoints REST), interface React/Vite e casca Tauri. Tem imagem Docker com interface web.

**Não fazer merge do código.** Motivos:

- o backend é Python com PyTorch e modelos de vários gigabytes; não roda no Next.js nem na Vercel;
- a interface é uma aplicação separada, com roteador, estado e cliente de API próprios, presa ao modelo de dados dela (SQLite local);
- o projeto muda rápido (centenas de issues abertas, versões frequentes); um fork fundido ficaria caro de manter.

**Como integrar:** rodar o backend do Voicebox como serviço à parte e falar com ele só pelo nosso servidor, como mais um `GenerationProvider`.

- `lib/providers/voicebox/client.ts`, com `VOICEBOX_BASE_URL` (padrão `http://localhost:17493`).
- Endpoints usados: `POST /profiles` e `POST /profiles/{id}/samples` (voz clonada), `POST /generate` (campos `text`, `profile_id`, `language: "pt"`, `engine`, `seed`, `instruct`), `GET /generate/{id}/status` (SSE), `GET /audio/{generation_id}`, `POST /transcribe`, `/effects`.
- A geração do Voicebox é assíncrona com fila serial, então encaixa em `queued` → `completed` e no reconciliador existente. Não há webhook: a finalização vem por consulta de status.
- O áudio gerado é copiado para o nosso armazenamento, como qualquer saída.

**Limites a tratar:**

| Limite | Consequência |
|---|---|
| Sem autenticação embutida | Nunca expor à internet; só o nosso servidor acessa, em rede privada |
| Um usuário só, perfis num SQLite local | O isolamento por usuário é nosso: `VoiceDoc` guarda o id do perfil no Voicebox e o `userId`; nenhum id do Voicebox vai ao navegador sem checagem |
| Fila serial, uma inferência por vez | Serve para uso próprio; para produto, várias instâncias ou hospedagem por motor em GPU sob demanda |
| Precisa de máquina própria (mínimo 8 GB de RAM, GPU recomendada) | Custo fixo de servidor em vez de custo por minuto |

Fase de uso próprio (PsicoLogistica): rodar o Voicebox na máquina do dono do produto, pelo aplicativo ou por `docker compose up`, com o Vireo em desenvolvimento apontando para `localhost`. Custo por minuto zero.

Componentes da interface do Voicebox (gravador, forma de onda, editor de trilhas de "Stories") podem servir de referência ou ser portados sob a licença MIT, mantendo o aviso de copyright. Portar é trabalho de reescrita, não cópia: eles dependem do cliente de API e do estado do Voicebox.

**O que o Voicebox não resolve:** a conversão de voz sobre a gravação humana, que é o centro do pedido (tom, sotaque e ritmo exatos de quem leu). No próprio repositório ela aparece como candidata futura, descrita como modalidade nova. Com o Voicebox, a fala é gerada a partir do texto; a interpretação é do modelo, não do humano.

Opções futuras para a conversão dentro do Voicebox: acrescentar a conversão de voz do Chatterbox a um fork pequeno (não verifiquei se a biblioteca instalada a expõe nem a qualidade em português), ou aplicar só os efeitos de mudança de tom à gravação original, o que preserva a interpretação mas muda pouco a identidade da voz.

### 8.4.3 Provedores do primeiro momento

Dois provedores hospedados, sem servidor próprio:

- **ElevenLabs**: conversão de voz, texto para fala, clonagem, transcrição e isolamento de voz (tabela de 8.4).
- **fal Chatterbox** (`fal-ai/chatterbox/speech-to-speech`, US$ 0,015 por minuto): segunda opção para a conversão de voz, se passar no teste abaixo.

Teste adicional do P0:

| # | Pergunta | Como testar |
|---|---|---|
| S9 | O Chatterbox na fal preserva ritmo e sotaque em pt-BR? | Mesma gravação de S7; comparar duração e qualidade com a ElevenLabs |

Ordem de implementação do P5: ElevenLabs primeiro, com todas as capacidades; o segundo provedor de conversão entra se S9 passar. As capacidades continuam declaradas por provedor no catálogo, para que acrescentar o Voicebox depois não exija mudar a interface.

### 8.4.4 Ferramentas locais para pt-BR (candidatas)

Levantamento de 2026-11-28, por busca e leitura de páginas públicas; nada foi instalado nem executado. Não muda a ordem do P5: ElevenLabs continua sendo o primeiro provedor. Estas ferramentas entram depois, na fase de uso próprio, se passarem nos testes abaixo.

Motivo: a camada de voz e texto é onde os concorrentes são fracos em português, e os modelos cabem numa máquina comum. Rodando local, a voz clonada e as gravações não saem da máquina, o custo por minuto é zero e dá para ajustar um modelo a um sotaque brasileiro específico. A geração de vídeo com fala continua hospedada (Runware): não há equivalente aberto que caiba na máquina de referência.

Máquina de referência (a do dono do produto): GPU NVIDIA RTX 5070 Laptop com 8 GB de VRAM, 64 GB de RAM.

| Função | Ferramenta | Licença | Cabe em 8 GB | Substitui | Observação para pt-BR |
|---|---|---|---|---|---|
| Conversão de voz sobre gravação humana | Seed-VC | conferir no repositório | sim | ElevenLabs voice changer (US$ 0,12/min) | Clona com 1 a 30 s de referência, sem treino; tem modelo de conversão de sotaque. Sem benchmark em português |
| Conversão de voz com voz treinada | RVC | MIT | sim | idem | Exige treinar um modelo por personagem; a voz fica mais estável |
| Texto para fala com voz clonada | OmniVoice BR-PT | Apache 2.0 (repositório auxiliar com acesso por formulário) | sim | ElevenLabs texto para fala | Ajuste feito para português brasileiro; taxa de erro informada pelo próprio autor |
| Texto para fala com voz clonada | F5-TTS, checkpoint pt-br | conferir no repositório | sim | idem | Já usado como base para ajuste de sotaque regional (Paraíba) |
| Texto para fala com voz clonada | Chatterbox Multilingual | MIT | sim | idem | Já disponível dentro do Voicebox (8.4.2) |
| Vozes prontas e leves | Kokoro, Kitsune-TTS | Apache 2.0 (Kokoro) | sim, até em CPU | vozes de biblioteca | Sem clonagem; servem para narração em off |
| Transcrição com tempo por palavra | Whisper large-v3 com WhisperX | MIT (Whisper) | sim | ElevenLabs Scribe (US$ 0,20/h) | Base das legendas (9.5) e da divisão da gravação única em falas (8.2). Não pesquisado nesta data; vem de conhecimento geral |
| Sincronia labial | MuseTalk 1.5 | MIT | no limite (cerca de 8 GB) | caminho B da seção 9.4 | Rápido; resolução de rosto baixa (256×256) |
| Sincronia labial de mais qualidade | LatentSync 1.6 | fontes divergem (Apache 2.0 ou OpenRAIL++) | não (cerca de 18 GB) | idem | Só em GPU sob demanda; conferir a licença antes de uso comercial |
| Legendas e montagem | FFmpeg | LGPL/GPL conforme a compilação | sim (CPU) | decisão D1 | Não pesquisado nesta data |

Fora da lista, de propósito: modelos de vídeo abertos (pedem GPU de 16 a 24 GB e não falam português com sincronia labial) e modelo de linguagem local para roteiro (um modelo hospedado escreve melhor em pt-BR; local só para checagens simples).

**Como integrar:** cada ferramenta roda como serviço à parte e entra como mais um `GenerationProvider`, com as mesmas regras do Voicebox em 8.4.2: só o nosso servidor acessa, em rede privada; o isolamento por usuário é nosso; a saída é copiada para o nosso armazenamento. `VoiceDoc.provider` ganha um valor por serviço adotado (por exemplo `"seedvc"`). O consentimento de clonagem (`VoiceConsentDoc`) vale igual para vozes locais.

Testes adicionais, com a mesma gravação de S7. Não bloqueiam o P5:

| # | Pergunta | Como testar | Se passar |
|---|---|---|---|
| S10 | O Seed-VC preserva ritmo e sotaque em pt-BR? | Converter a gravação de S7; comparar duração (critério de 3% de 8.6) e ouvir ao lado da ElevenLabs | Seed-VC vira provedor de conversão e a ElevenLabs passa a ser opcional |
| S11 | O Whisper com WhisperX acerta os tempos por palavra em pt-BR? | Transcrever a gravação de três falas de 8.6 e conferir a divisão | Transcrição local substitui a hospedada |
| S12 | Qual voz clonada por texto soa melhor em pt-BR? | Mesma frase e mesma amostra em OmniVoice BR-PT, F5-TTS pt-br e Chatterbox Multilingual | A melhor vira o provedor local de texto para fala |

Ordem sugerida: S10 primeiro, porque a conversão sobre gravação humana é o centro do pedido e o Voicebox não a resolve.

### 8.5 Fluxo na interface

No painel do plano, cada fala tem:

1. texto da fala e personagem;
2. "Gravar" ou "Enviar áudio" ou "Gerar por texto";
3. "Aplicar voz de \<personagem\>": cria a conversão, com custo no botão;
4. comparação lado a lado entre gravação original e convertida;
5. "Usar no plano".

Após a conversão, transcrever e comparar com o texto esperado; se divergir muito, avisar (não bloquear).

A duração do plano passa a ser calculada: soma das falas mais 0,5 s de margem no início e no fim, limitada a 4–30 s. Se passar de 30 s, sugerir dividir o plano.

### 8.6 Critérios de aceite

- Gravar 10 s no navegador, aplicar uma voz e ouvir o resultado, com débito correto e reembolso em caso de falha.
- A duração do áudio convertido difere da original em menos de 3%.
- Gravação única de um roteiro com três falas é dividida em três trechos corretos.
- Clonagem sem consentimento registrado é recusada no servidor.
- Mock `scripts/mock-elevenlabs.ts` para testes offline.

### 8.7 Como ficou (as-built)

- **Provedor**: `lib/providers/elevenlabs` (`client.ts` + `index.ts`). A ElevenLabs responde de forma síncrona; o `submit` devolve `in_progress` com um `run` que o `submit` comum executa depois da resposta (`after()` do Next). O resultado vai para `provider-results/elevenlabs/<id>.mp3` (ou um objeto de erro) e o `status` lê o armazenamento; o `finalize` segue sendo o único caminho para o estado terminal, com reembolso em falha.
- **Catálogo**: `generation/catalog/models/elevenlabs-voice.ts`, oculto do seletor (`voice-changer` com `eleven_multilingual_sts_v2`, `text-to-speech`, `audio-isolation`). Preço em `pricing-table.ts`: US$ 0,12/min de áudio de entrada (conversão e isolamento) e US$ 0,08 por 1.000 caracteres (texto para fala). A duração vem de `lib/storage/probe.ts` (WAV e MP3) no servidor. Isso responde D4 de forma provisória: preço de lista convertido pela margem padrão.
- **Vozes** (`lib/voice/voices.ts`, coleção `voices`): da biblioteca da ElevenLabs (a amostra é copiada para os uploads do usuário como "Voice sample · X") ou clonadas. A clonagem exige `{statement, subjectName, accepted: true}`; o consentimento é gravado em `voice_consents` com data e IP antes da chamada, e o servidor recusa sem ele. Vozes desenhadas por descrição ficam para depois.
- **Áudio das falas**: fica na própria fala do plano (`lines[i].audio = {recordingUrl, recordingSec, conversionId, convertedUrl, convertedSec}`), não numa coleção `AudioTakeDoc` separada; basta para um take de áudio por fala. Editar o texto ou o personagem descarta o áudio daquela fala.
- **Interface**: gravador no navegador (`components/voice/recorder.tsx`: MediaRecorder → WAV 16-bit mono → upload), "Usar um arquivo", "Aplicar a voz de X" (conversão) ou "Ler na voz de X" (texto para fala, quando não há gravação), as duas versões lado a lado e o painel "Voices" na coluna do elenco, com um seletor de voz por personagem. O botão "Fit to the lines" ajusta a duração do plano para a soma das falas + 1 s, entre 4 e 30 s; a convertida tem prioridade sobre a gravação.
- **Plano**: `buildShotPlane` usa o áudio convertido como `@Audio` com a instrução de sincronia labial (caminho A da seção 9.4).
- **Ainda não feito**: dividir uma gravação única em várias falas; transcrever depois da conversão e avisar se divergir do texto (o cliente já tem `transcribe`, com tempos por palavra, usado no P6).
- **Testes**: `tests/voice.test.ts` (consentimento, conversão com débito e reembolso, texto para fala, fala para plano) contra `FakeElevenLabs`; `scripts/mock-elevenlabs.ts` sobe na porta 4030 pelo AppHost quando não há `Parameters:elevenlabs-api-key`.

## 9. P6: áudio como referência do vídeo

### 9.1 Como o áudio entra no pedido

Para cada plano, `buildShotPlane` inclui áudios com papel `audio`:

| Situação da fala | O que entra |
|---|---|
| Tem gravação convertida | o áudio convertido, como condutor da fala |
| Só tem texto | a amostra de voz do personagem, como referência de timbre, e a fala em texto no prompt |
| Plano sem fala | nenhum áudio; `settings.audio` continua ligado para som ambiente |

### 9.2 Provedor de voz alternativo

Se S7 reprovar a ElevenLabs em pt-BR, avaliar `fal-ai/chatterbox/speech-to-speech` (US$ 0,015 por minuto; suporte a português não confirmado). A interface `GenerationProvider` isola a troca.

### 9.3 Bloco de papéis para áudio

Acrescentado ao prompt pelo servidor, conforme o caso:

- condutor: `@Audio1 is the exact speech of Ana in this shot. Lip-sync Ana to @Audio1. Do not change words or timing.`
- timbre: `@Audio1 is a sample of Ana's voice. Ana speaks in natural Brazilian Portuguese: "<fala>"`.

Redação final conforme S2 e S3.

### 9.4 Caminhos, por ordem de preferência

A documentação da Runware não diz se `referenceAudios` é referência de timbre ou condutor de sincronia labial. O resultado do P0 escolhe o caminho:

| Caminho | Condição | Funcionamento |
|---|---|---|
| A | S2 passa | o áudio convertido dirige a fala; o áudio do vídeo gerado já é o final |
| B | S2 falha, S3 passa | o vídeo é gerado com timbre de referência e fala em texto; depois o áudio convertido substitui a trilha, com um modelo de sincronia labial em pós-processo |
| C | S2 e S3 falham | narração em off: vídeo sem fala em cena e o áudio convertido como trilha |

Implementar A primeiro. B e C exigem juntar áudio e vídeo, o que depende do P7.

### 9.5 Legendas

Com os tempos por palavra da transcrição, gerar arquivo `.srt` por plano e por história. Queimar a legenda no vídeo fica para o P7.

### 9.6 Critérios de aceite

- Um plano com fala gravada e convertida gera vídeo em que a personagem diz o texto com a interpretação da gravação (verificação manual, registrada com o vídeo em `docs/`).
- Trocar a voz do personagem marca como desatualizadas as conversões e os planos que as usam.

### 9.7 Como ficou (as-built)

- **Caminho A** implementado no P5 (`buildShotPlane`): o áudio convertido entra como `@Audio` com a instrução de sincronia labial; sem áudio convertido, a amostra da voz do personagem entra como timbre. B e C continuam dependendo do P7 (FFmpeg, D1).
- **Transcrição**: cada take de voz (conversão ou texto para fala) é transcrito na mesma execução, com `scribe_v3` e tempos por palavra, e salvo ao lado do áudio (`provider-results/elevenlabs/<id>.words.json`). Falha na transcrição não falha o take: só fica sem tempos. O custo da transcrição não está no preço do take; confirmar o valor da API e decidir se entra (D4).
- A interface `GenerationProvider` ganhou `transcript?(requestId)`; `attachLineConversion` lê por ela, nunca pelo cliente da ElevenLabs.
- **Conferência do texto** (pendência do 8.5): ao anexar, `matchScore` compara script e transcrição (palavras normalizadas, maior sequência comum). Abaixo de 0,7 a fala mostra um aviso, sem bloquear.
- **Voz trocada** (critério 9.6): `assignVoice` marca `audio.stale` nas falas convertidas daquele personagem e `stale` nos planos que já têm take. O plano deixa de usar áudio desatualizado (volta para a amostra de timbre), e a interface pede para aplicar a voz de novo. O editor recarrega os planos depois da troca.
- **Legendas** (`lib/stories/captions.ts`, funções puras): o texto exibido é o do roteiro; a transcrição só dá os tempos. Com o mesmo número de palavras, cada palavra usa o seu tempo; senão, o roteiro é distribuído no intervalo ouvido; sem áudio, na duração da gravação ou a 15 caracteres/s. As falas tocam em sequência a partir de 0,5 s, cada uma pela duração do seu áudio. Isso é uma aproximação: o modelo de vídeo decide o tempo real das falas. Cada legenda tem no máximo 42 caracteres e 6 s.
- **Arquivos**: `GET /api/stories/:id/captions?shot=<id>` devolve o `.srt` do plano; sem `shot`, o da história, com os planos que têm take aprovado (ou todos, enquanto nenhum tem), cortando cada legenda no fim do seu plano. Há botões no cabeçalho da história e no painel do plano.
- **Testes**: `tests/captions.test.ts` (pontuação, tempos, divisão, sequência, SRT) e, em `tests/voice.test.ts`, a transcrição anexada à fala, o aviso de divergência e a marcação de desatualizado com a troca de voz.

## 10. P7: pré-visualização e exportação

- **Pré-visualização**: tocar os planos aprovados em sequência no navegador, sem renderizar arquivo.
- **Exportação simples**: baixar um `.zip` com os planos numerados, os áudios e as legendas.
- **Arquivo único**: juntar planos, trocar trilha e queimar legendas exige FFmpeg, que não roda nas funções da Vercel. Decisão em aberto (seção 12); não bloquear os pacotes anteriores por isso.

### 10.1 Como ficou (as-built)

- **O que toca**: `lib/stories/sequence.ts` monta a história como ela toca: os planos com take aprovado (final antes do rascunho), ou todos enquanto nenhum tem take. A duração de cada um é a do vídeo do take quando conhecida.
- **Pré-visualização** (`components/stories/sequence-preview.tsx`, botão "Preview" no cabeçalho): toca os takes em sequência no navegador, com legendas sobrepostas (`shotCues`), botões de anterior, tocar/pausar e próximo. Plano sem take aparece como cartela com a ação, pelo tempo planejado. Nada é renderizado em arquivo.
- **Exportação** (`GET /api/stories/:id/export`, botão "Export (.zip)"): `.zip` em fluxo, sem compressão (o vídeo já é comprimido), escrito por `lib/export/zip.ts` sem dependência nova (CRC de `node:zlib`, nomes em UTF-8, sem zip64). Conteúdo:
  - `NN-shot.mp4`: o take aprovado de cada plano;
  - `audio/NN-L-<personagem>-voice.mp3` (áudio convertido atual) e `-reading.<ext>` (gravação);
  - `captions/NN.srt` por plano e `captions/<história>.srt` da sequência;
  - `story.json`: título, formato e, por plano, ação, câmera, duração, transição, arquivos e falas;
  - `MISSING.txt`, quando algum arquivo não pôde ser lido.
  Os arquivos saem do nosso armazenamento por `openObject` (fluxo, sem carregar tudo na memória). Só o vídeo de um take ainda no CDN do provedor é buscado por URL. Limite de 6 exportações por minuto por usuário.
- **Arquivo único** (D1) continua em aberto; os caminhos B e C da seção 9.4 dependem dele.
- **Testes**: em `tests/shots.test.ts`, o zip (CRC conferido, arquivo faltante anotado), a sequência só com planos aprovados, a exportação com manifesto e legendas, e a recusa para outro usuário. O zip também foi aberto com o `zipfile` do Python. A interface foi verificada no navegador: cartela, fim da sequência e downloads de `.srt` e `.zip`.

## 11. Regras que não podem ser quebradas

Do `AGENTS.md`, valem para tudo acima:

- chaves de provedores, caminhos de modelo e corpos de pedido só no servidor; o corpo vem do catálogo, nunca do cliente;
- toda ação e rota chama `requireUser` e filtra por `userId`;
- créditos só mudam por `lib/billing/ledger.ts`, em transação, idempotente;
- preço sempre de `quoteRequest` no servidor;
- `finalizeGeneration` é o único caminho para estado terminal e reconsulta o status;
- o navegador consulta o nosso banco, não o provedor;
- arquivos de modelo citam as URLs da documentação; não inventar campos;
- sem `any`, `@ts-ignore` ou `@ts-expect-error`.

Acrescentadas por esta spec:

- pedidos pagos nunca são reenviados automaticamente;
- clonagem de voz só com consentimento registrado;
- vídeos do nicho de psicologia mostram aviso de dramatização e não usam casos identificáveis (lista inicial em `docs/spec-diferenciacao.md`, seção 4.6, a revisar por quem conhece as normas do CFP).

## 12. Decisões em aberto

| # | Decisão | Quem decide | Bloqueia |
|---|---|---|---|
| D1 | Onde roda o FFmpeg para arquivo único (worker próprio, serviço de terceiros ou no navegador) | dono do produto | P7 (arquivo único), caminhos B e C |
| D2 | Manter o Higgsfield como provedor ativo em paralelo | dono do produto, após P0 | nada |
| D3 | Modelo de linguagem para dividir roteiro em planos automaticamente | implementador propõe | nada; a divisão manual funciona |
| D4 | Preço em créditos das ferramentas de áudio | dono do produto | P5 |
| D5 | Termos de uso comercial da ElevenLabs e da Runware | dono do produto | lançamento como produto |

## 13. O que não foi verificado

- Nenhuma chamada real foi feita à Runware nem à ElevenLabs; tudo vem da documentação lida em 2026-11-28.
- Semântica de `referenceAudios` no Seedance 2.5 e limite de duração por áudio.
- Se a composição "tudo como referência" reproduz o resultado do aplicativo do Higgsfield.
- Limites de tamanho de upload, retenção de saída e código de erro de moderação na Runware.
- Latência da conversão de voz e campos de `voice_settings`.
- Os preços de 720p e acima do Seedance 2.5 na Runware foram lidos da página do modelo, não da lista de preços.
- Nenhuma ferramenta local de 8.4.4 foi instalada ou executada. Qualidade em pt-BR, uso real de VRAM e licenças marcadas "conferir" estão por verificar.

## Fontes

- Runware, Seedance 2.5: https://runware.ai/docs/models/bytedance-seedance-2-5
- Runware, conexão: https://runware.ai/docs/en/getting-started/how-to-connect
- Runware, consulta de tarefas: https://runware.ai/docs/models-api/task-polling
- Runware, webhooks: https://runware.ai/docs/models-api/webhooks
- Runware, mídia: https://runware.ai/docs/models-api/media-storage
- Runware, limites: https://runware.ai/docs/models-api/rate-limits
- ElevenLabs, conversão de voz: https://elevenlabs.io/docs/api-reference/speech-to-speech/convert e https://elevenlabs.io/docs/capabilities/voice-changer
- ElevenLabs, modelos: https://elevenlabs.io/docs/overview/models
- ElevenLabs, clonagem: https://elevenlabs.io/docs/api-reference/voices/add e https://elevenlabs.io/voice-cloning
- ElevenLabs, texto para fala: https://elevenlabs.io/docs/api-reference/text-to-speech/convert.md
- ElevenLabs, transcrição: https://elevenlabs.io/docs/api-reference/speech-to-text/convert.md
- ElevenLabs, isolar voz: https://elevenlabs.io/docs/api-reference/audio-isolation/convert.md
- ElevenLabs, preços: https://elevenlabs.io/pricing/api
- fal, Chatterbox: https://fal.ai/models/fal-ai/chatterbox/speech-to-speech
- Seed-VC: https://raw.githubusercontent.com/Plachtaa/seed-vc/main/README.md
- RVC: https://en.wikipedia.org/wiki/Retrieval-based_Voice_Conversion
- OmniVoice BR-PT: https://huggingface.co/edwixx/omnivoice-brpt-v15
- F5-TTS, checkpoints de sotaque da Paraíba: https://huggingface.co/acidente/fala_pb_checkpoints
- Kitsune-TTS: https://huggingface.co/Heitorkk2/Kitsune-TTS-V1
- Modelos locais de fala comparados: https://localaimaster.com/blog/best-local-tts-models
- LatentSync 1.6 e MuseTalk 1.5: https://studio.aifilms.ai/blog/latentsync-1-6-musetalk-1-5-open-source-lip-sync-dubbing
