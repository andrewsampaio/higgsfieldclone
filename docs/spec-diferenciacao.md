# Vireo: plano e spec de diferenciação

Data: 2026-11-28. Estado: proposta, nada implementado.

## 1. Tese

Hoje o mercado está partido em dois grupos que não se falam:

| Grupo | Exemplos | Faz | Não faz |
|---|---|---|---|
| Pesquisa de conteúdo | Sandcastles, Virlo | Acha vídeos fora da curva num nicho, acompanha concorrentes, explica o gancho, escreve roteiro | Não gera o vídeo |
| Geração | Higgsfield, Kling, Runway, Krea | Gera clipes e imagens | Não sabe o que vale a pena gerar |
| Anúncio de produto | Creatify, Arcads, Clone | URL do produto vira anúncio com avatar; Creatify tem rastreador de concorrentes (plano Business, a partir de US$ 195/mês) | Focado em produto físico e avatar falando; não faz história com personagens |

A ideia "pesquisar tendências e depois gerar" já existe em pedaços. O que nenhuma plataforma entrega é o **ciclo completo para conteúdo narrativo**:

> pesquisa com evidência → história com personagens consistentes → versão nativa por rede → publicação → métricas → próxima rodada de propostas

O Vireo se diferencia fechando esse ciclo, e não por um recurso isolado. Três apostas sustentam isso:

1. **Propostas com evidência.** Toda ideia sugerida cita os vídeos reais em que se baseia e o que neles funcionou.
2. **História, não clipe.** Elenco, cenário e planos persistentes, para séries com os mesmos personagens.
3. **Aprende com o resultado.** As métricas dos vídeos publicados alimentam as propostas seguintes.

Um quarto ponto é diferencial em nichos regulados (saúde, psicologia, direito): **regras de publicidade embutidas**.

## 2. Validação com o PsicoLogistica (antes de construir)

O PsicoLogistica é o primeiro cliente. Antes de escrever código, um experimento manual de 1 a 2 semanas:

- Produzir 5 vídeos de 30 a 45 s com ferramentas existentes, seguindo à mão o fluxo desta spec.
- Publicar em Instagram, TikTok e YouTube Shorts.
- Anotar onde o tempo foi gasto e o que falhou.

Já respondido por um vídeo feito no Higgsfield (relato do dono do produto, 2026-11-28):

- **Consistência de personagem**: funciona, desde que cada personagem tenha um perfil próprio, o plano receba imagens de referência e o último quadro de um plano seja usado como primeiro quadro do seguinte. O motor de histórias (4.4) automatiza exatamente esse método.
- **Custo**: conhecido para o Higgsfield; serve de linha de base para comparar com os novos provedores.
- **Diálogo em português brasileiro**: fala com sincronia labial aceitável.
- **Modelo usado**: Seedance 2.5. É o modelo de referência do motor de histórias e o primeiro da lista de aprovados para fala em pt-BR.

Consequência para a migração: o Seedance 2.5 é o modelo em que o Higgsfield sai mais caro. Na tabela de preços do repositório ele custa cerca de US$ 0,46 por segundo em 720p; páginas públicas mostram cerca de US$ 0,23 na BytePlus e no Replicate, US$ 0,34 na MuAPI e US$ 0,10 em 480p na Runware (720p não confirmado). O primeiro teste no provedor novo é repetir o vídeo do PsicoLogistica com Seedance 2.5.

Perguntas ainda abertas:

| Pergunta | Se a resposta for não |
|---|---|
| Consistência e diálogo em pt-BR se repetem no mesmo modelo acessado pelo novo provedor? | Manter o Higgsfield como adaptador para os planos com personagem e fala |
| A pesquisa manual de referências melhora o resultado? | O Radar (seção 4.2) perde prioridade |

A documentação pública não confirma português brasileiro em Veo 3.1, Kling 3.0 ou Seedance 2.5, e uma fonte lista cinco idiomas para o Kling 3.0, sem português. O teste prático acima vale mais que essas fontes, mas só para o modelo que foi usado; por isso o roteador de modelos precisa de uma lista de "modelos aprovados para fala em pt-BR", preenchida por teste.

## 3. Acesso a dados das redes

O desenho do Radar depende do que cada rede permite. Situação encontrada:

| Fonte | Acesso oficial para uso comercial | Consequência |
|---|---|---|
| YouTube | API de dados pública, com cota diária | Fonte principal na primeira versão |
| Instagram | Métricas da própria conta conectada; dados públicos de contas profissionais informadas pelo usuário (a confirmar na documentação atual) | Acompanhar concorrentes nomeados; descoberta aberta é limitada |
| TikTok | A API de pesquisa exclui empresas; só acadêmicos e ONGs | Sem descoberta oficial; usar links colados pelo usuário e a conta conectada |
| Biblioteca de Anúncios da Meta | A API cobre anúncios políticos e os veiculados na UE; anúncios comerciais no Brasil ficam de fora | Consulta manual pelo site, com link colado pelo usuário |
| Provedores terceiros de dados | Existem, por raspagem | Risco de termos de uso; entra atrás de uma interface, desligável |

Decisão de projeto: a primeira versão funciona só com **links informados pelo usuário, YouTube e contas conectadas**. Descoberta aberta em TikTok e Instagram entra depois, por um provedor de dados plugável.

## 4. Funcionalidades

### 4.1 Onboarding em três perguntas

Entrada: URL do site ou perfil, o que quer promover, para quem.

O sistema:
- lê o site e monta um resumo de marca (o que vende, público, tom, diferenciais);
- pergunta em quais redes publica e pede até 5 concorrentes ou perfis de referência;
- detecta o nicho e ativa o pacote de regras correspondente (4.6);
- entrega as primeiras 5 propostas de vídeo, cada uma com custo estimado em créditos.

Critério de aceite: do cadastro à primeira proposta em menos de 5 minutos, sem escrever prompt.

### 4.2 Radar (pesquisa com evidência)

- **Referências**: o usuário cola links de vídeos ou perfis; o sistema também busca no YouTube por termos do nicho.
- **Análise de cada vídeo**: transcrição, quadros amostrados e métricas públicas vão para um modelo multimodal, que devolve uma ficha: tipo de gancho, estrutura em blocos, duração, ritmo de cortes, estilo de legenda, chamada final.
- **Fora da curva**: destaque para vídeos com desempenho muito acima da média do próprio perfil.
- **Painel de concorrentes**: o que cada perfil acompanhado publicou na semana e o que teve mais resultado.
- **Propostas**: ideias de vídeo e de post, cada uma ligada às fichas que a justificam.

Critério de aceite: toda proposta mostra ao menos duas referências reais e o motivo da escolha.

### 4.3 Estrutura, não cópia

A partir de uma ficha, o usuário aplica a **estrutura** (gancho nos 2 primeiros segundos, três blocos, virada, chamada) a uma história própria. Texto, personagens e imagens são novos.

Diferença para o que existe: o Clone reproduz o vídeo de referência; aqui só o esqueleto é reaproveitado, o que reduz o risco de plágio e de uso de imagem alheia.

### 4.4 Motor de histórias

- **Elenco**: personagens persistentes (por exemplo, "psicóloga Ana", "paciente Rui"). Cada um tem um perfil: descrição física e de figurino em texto, reaproveitada em todo prompt, mais uma folha de imagens de referência gerada uma vez.
- **Cenário**: ambientes persistentes (o consultório) com imagens de referência.
- **Roteiro em planos**: cada história vira 4 a 10 planos com fala, ação, enquadramento e duração.
- **Montagem automática do pedido**: para cada plano o sistema injeta o perfil e as referências dos personagens presentes e do cenário, sem o usuário repetir nada.
- **Encadeamento de planos**: o último quadro do plano aprovado vira o primeiro quadro do seguinte quando a cena é contínua; em corte de cena, parte de um quadro inicial novo. O catálogo já tem os papéis de mídia `start`, `end` e `reference`; falta extrair o último quadro do vídeo (worker com FFmpeg).
- **Regerar um plano**: os planos seguintes que dependem do último quadro dele são marcados como desatualizados.
- **Quadro inicial por plano**: imagem aprovada antes de gastar créditos de vídeo.
- **Rascunho e final**: prévia barata, e upgrade apenas dos planos aprovados.
- **Séries**: novas histórias reaproveitam elenco e cenário.
- **Áudio**: fala gerada pelo modelo quando a qualidade em pt-BR permitir; senão, narração em off.

Critério de aceite: uma história de 6 planos com os mesmos dois personagens reconhecíveis do início ao fim, sem edição externa.

#### Painel do plano

A experiência de cada plano segue a tela do Higgsfield que já funciona para o dono do produto, com o que ela não tem:

| Elemento | Como no Higgsfield | O que o Vireo acrescenta |
|---|---|---|
| Bandeja única de mídia | imagens e áudios juntos; cada item tem "Usar como": Referência, Quadro inicial, Quadro final | já vem preenchida com elenco, cenário e último quadro do plano anterior |
| Amostras de voz | áudios curtos anexados ao pedido | a voz fica salva no perfil do personagem e entra sozinha quando ele fala |
| Menções no prompt | botão "Elements" | menções pelo nome do personagem, não por número de imagem |
| Áudio | liga e desliga | igual |
| Rascunho | "Generate draft" com custo no botão | igual |
| Final | "Generate in 1080p" e "Generate in 4K" a partir do rascunho, com custo | igual, mais o custo acumulado da história |
| Refazer | "Rerun" | marca os planos seguintes como desatualizados |
| Trocar voz | "Change Voice" no vídeo pronto | fase posterior |

Mudança no código atual: `media-zone.tsx` mostra abas exclusivas "Frames" e "References"; passa a ser uma bandeja única com papel por item, e o mapeador do modelo decide como enviar ao provedor.

O perfil do personagem (Elenco) passa a incluir a amostra de voz.

### 4.5 Versões nativas por rede

A mesma história gera versões diferentes, não só recortes:

| | TikTok | Instagram Reels | YouTube Shorts |
|---|---|---|---|
| Duração e ritmo | definidos pelas fichas do Radar para o nicho | idem | idem |
| Legendas | área segura e estilo próprios de cada rede | idem | idem |
| Capa | quadro escolhido | capa compatível com a grade do perfil | título na capa |
| Texto do post | legenda e hashtags | legenda e hashtags | título e descrição |

Também gera o post estático ou carrossel correspondente para o feed. Os parâmetros de cada rede ficam em configuração, porque mudam com frequência.

### 4.6 Pacotes de regras por nicho

Verificação automática do roteiro antes de gerar, com explicação do que foi barrado. Pacote de psicologia, para começar:

- história fictícia ou composta, sem caso identificável;
- aviso de dramatização no vídeo;
- sem promessa de cura ou resultado;
- sem depoimento de paciente;
- rótulo de conteúdo gerado por IA conforme cada rede.

As regras precisam ser revisadas por alguém que conheça as normas do Conselho Federal de Psicologia; a lista acima é ponto de partida, não parecer.

### 4.7 Publicar e aprender

- Conectar contas e publicar ou agendar direto.
- Importar métricas de cada vídeo (visualizações, retenção, salvamentos, cliques).
- Relatório semanal: o que funcionou, por rede, e por quê.
- As próximas propostas do Radar passam a pesar os resultados da própria conta.

Critério de aceite: após 10 vídeos publicados, as propostas citam dados da conta do usuário além das referências externas.

## 5. Arquitetura

Tudo se apoia no que o repositório já tem (Next.js, MongoDB, R2, créditos, fila de gerações com webhook e reconciliador).

Novas coleções:

| Coleção | Conteúdo |
|---|---|
| `brands` | resumo de marca, redes, nicho, pacote de regras |
| `sources` | perfis e termos acompanhados |
| `references` | vídeos analisados e suas fichas |
| `ideas` | propostas, com ligação às referências |
| `characters`, `sets` | elenco e cenários com imagens de referência |
| `stories`, `shots` | história e planos; cada plano aponta para uma geração existente |
| `publications`, `metrics` | o que foi publicado, onde, e o resultado |

Novos serviços:

- **Modelo de linguagem** para resumo de marca, fichas, propostas, roteiros e verificação de regras. O projeto hoje não usa nenhum.
- **Transcrição e amostragem de quadros** para a análise de vídeos.
- **Conectores de rede** atrás de uma interface única (`fetchProfile`, `fetchVideo`, `publish`, `fetchMetrics`), um por rede.
- **Montagem**: juntar planos, legendas e cartela final. Precisa de um worker com FFmpeg; não roda nas funções da Vercel.

Dependência: a camada multi-provedor do plano de migração, para rotear cada plano ao modelo adequado.

## 6. Fases

| Fase | Entrega | Prova de que funcionou |
|---|---|---|
| 0 | Experimento manual (seção 2) | Respostas às quatro perguntas |
| 1 | Camada multi-provedor e modelos novos | Testes atuais passam; um modelo novo gera de ponta a ponta |
| 2 | Motor de histórias (4.4) e montagem | Vídeo de 6 planos do PsicoLogistica feito só no Vireo |
| 3 | Onboarding (4.1), Radar com links e YouTube (4.2, 4.3), regras (4.6) | Propostas com evidência a partir de uma URL |
| 4 | Versões por rede (4.5) e publicação (4.7) | Um vídeo publicado nas três redes a partir da plataforma |
| 5 | Ciclo de métricas e provedor de dados para descoberta aberta | Propostas citam resultados da própria conta |

A decisão de lançar como produto fica para depois da fase 3, comparando o Vireo com o experimento manual da fase 0 em tempo por vídeo e custo por vídeo aprovado.

## 7. Riscos

| Risco | Mitigação |
|---|---|
| Diálogo em pt-BR bom só em alguns modelos | Lista de modelos aprovados por teste; narração em off como alternativa |
| Acesso a dados de TikTok e Instagram | Primeira versão não depende de descoberta aberta |
| Revisão de aplicativo nas APIs de publicação (pode levar semanas) | Iniciar os pedidos durante a fase 2 |
| Concorrente grande fechar o mesmo ciclo | Foco em narrativa, pt-BR e nichos regulados, onde eles não estão |
| Escopo grande para equipe pequena | Cada fase é utilizável sozinha; cortar a fase 5 se necessário |
| Custo do modelo de linguagem e da análise de vídeo | Cobrar a pesquisa em créditos; cache das fichas por vídeo |

## 8. Decisões em aberto

1. Provedor principal de geração (pendente do plano de migração).
2. Qual modelo multimodal analisa os vídeos de referência.
3. Se a montagem roda num worker próprio ou num serviço de terceiros.
4. Se o produto final atende só narrativa ou também anúncio de produto.

## 9. Teste do Seedance 2.5 na Runware

Provedor escolhido para o primeiro teste: Runware. Dados lidos da documentação em 2026-11-28; nada foi executado.

### Encaixe com o fluxo atual

| Necessidade do repositório | Runware | Situação |
|---|---|---|
| Envio assíncrono | `POST https://api.runware.ai/v1`, corpo é uma lista de tarefas; `taskType: "videoInference"`, `deliveryMethod: "async"` | Encaixa |
| Identificador do pedido | `taskUUID` gerado por nós antes do envio | Melhor que hoje: um envio ambíguo pode ser consultado depois |
| Consulta de status | tarefa `getResponse`; estados `processing`, `success`, `error` | Encaixa |
| Webhook | campo `webhookURL`; sem assinatura, token na URL | Encaixa no desenho atual (token HMAC na URL e nova consulta de status) |
| Cancelamento | não encontrado | Timeout só reembolsa o usuário; o provedor pode cobrar |
| Deduplicação | reenviar a tarefa gera e cobra de novo | Manter a regra de nunca reenviar automaticamente |
| Upload de mídia | tarefa `mediaStorage`, aceita URL pública ou base64 | Encaixa; URLs do R2 também servem |
| Preço por API | `schema.json` de cada modelo (`x-pricing`) e `includeCost` por pedido | Substitui o `/estimate` do Higgsfield |
| Retenção da saída | não encontrada | Copiar para o R2 na hora, como já é feito |

### Seedance 2.5 na Runware

- Modelo: `bytedance:seedance@2.5`.
- Duração de 4 a 30 s; resoluções 480p, 720p, 1080p e 4K; áudio sincronizado ligado por padrão.
- Até 30 imagens, 10 vídeos e 10 áudios de referência.
- Modo rascunho: `settings.draft` gera prévia em 480p e devolve um `draftId`, usado depois para o final em 1080p ou 4K.
- Operações `edit` e `extend` sobre um vídeo de entrada.
- Preço por segundo, texto ou imagem para vídeo: US$ 0,104 em 480p (confirmado na lista de preços); US$ 0,233 em 720p e US$ 0,614 em 1080p (lidos de um resumo da página, a confirmar).

### Ponto de atenção para o motor de histórias

A documentação indica que `frameImages` (primeiro e último quadro) **não pode ser combinado** com imagens de referência no mesmo pedido. O método validado usa as duas coisas: referências de personagem e o último quadro do plano anterior. Três formas de contornar, a testar nesta ordem:

1. Enviar o último quadro como mais uma imagem de referência e pedir no prompt que a cena comece a partir dela.
2. Usar a operação `extend` sobre o plano anterior, que continua o vídeo em vez de partir de um quadro. Cobra a tarifa de vídeo para vídeo, mais alta.
3. Usar só o primeiro quadro, sem referências, confiando que ele já contém os personagens.

Atualização (telas do Higgsfield enviadas em 2026-11-28): o aplicativo web do Higgsfield aceita, num único pedido de Seedance 2.5 Draft, quadro inicial, quadro final, folha de personagens como referência e duas amostras de áudio. A API REST do Higgsfield documentada no repositório não permite isso: `seedance-2-5.ts` separa os modos "Frames" e "References", como a Runware. Ou seja, o aplicativo deles faz uma composição que a API pública não expõe, e o Vireo atual também não reproduz essa tela.

Hipótese mais provável, a testar primeiro: tudo vai como referência, e o papel de cada item é dito no prompt por menções (`@Image1` é o primeiro quadro, `@Image2` o último, `@Image3` a folha de personagens, `@Audio1` a voz de tal personagem). O botão "Elements" da tela deles sugere esse mecanismo.

### Roteiro do teste

1. Criar conta e chave na Runware (US$ 2 de crédito grátis com e-mail corporativo, cerca de 8 s em 720p; o teste completo pede recarga).
2. Refazer dois planos consecutivos do vídeo do PsicoLogistica, com os mesmos perfis e referências.
3. Comparar com o original: personagens, fala em português, continuidade entre planos e custo real (`includeCost`).
4. Testar rascunho em 480p seguido de finalização.
5. Verificar se rostos realistas passam pela moderação e por quanto tempo a URL de saída fica válida.

Critério de sucesso: qualidade equivalente ao original por cerca de metade do custo por segundo.

## Fontes
- Runware, Seedance 2.5: https://runware.ai/docs/models/bytedance-seedance-2-5
- Runware, conexão, consulta de tarefas e webhooks: https://runware.ai/docs/en/getting-started/how-to-connect , https://runware.ai/docs/models-api/task-polling , https://runware.ai/docs/models-api/webhooks
- Runware, preços: https://runware.ai/pricing?category=video

- Sandcastles: https://moge.ai/product/sandcastles
- Comparativo de buscadores de tendência no TikTok: https://socialhunt.co/resources/best-tiktok-trend-finder
- Alternativas ao Virlo: https://www.octupie.com/blog/virlo-alternative
- Geradores de anúncio em vídeo comparados: https://computingforgeeks.com/best-ai-video-ad-generators/
- Clone e concorrentes: https://quinn.live/clone/vs/
- Preços e planos do Creatify e similares: https://avastudio.com/blog/best-ai-ugc-video-ad-generators
- API de pesquisa do TikTok: https://apidojo.io/blog/tiktok-api/research-api/
- Preços e restrições da API do TikTok: https://crawlfeed.dev/blog/tiktok-api-pricing
- Ferramentas da Biblioteca de Anúncios da Meta: https://transparency.meta.com/pt-br/researchtools/ad-library-tools/
- Modelos de vídeo com áudio nativo: https://www.atlascloud.ai/blog/ai-video-models-native-audio-compared
- Seedance 2.5 vs Veo 3.1: https://www.krea.ai/blog/seedance-2-5-vs-veo-3-1-which-is-better-full-comparison-2026
