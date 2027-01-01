# Arquitetura e decisões

Plataforma pessoal de estudo sobre vídeos hospedados no Google Drive de terceiros
(acesso somente leitura). Um único usuário.

## Visão geral

```
Navegador ──► Next.js :3000 ──(rewrite /api/*)──► Django/DRF :8000 ──► SQLite (volume)
   │  <video> ◄─ /api/lessons/<id>/video (trechos) ◄─────┤
   │                                                     └──► Google Drive API (drive.readonly)
   └── iframe drive.google.com/file/d/<id>/preview (.mkv e afins, ou plano B do player)
```

## Decisões

### 1. O Next.js faz proxy de `/api/*`

O navegador só fala com `localhost:3000`. O `next.config.ts` reescreve `/api/*` para o
Django (`BACKEND_URL`). Isso traz três vantagens:

- o cookie httpOnly do refresh token é *first-party* e não exige `SameSite=None` nem CORS
  com credenciais;
- o `middleware.ts` do Next enxerga esse cookie e consegue proteger as páginas;
- a CSP pode usar `connect-src 'self'`.

Exceção: o callback do OAuth do Google (`/api/google/callback`) aponta direto para
`localhost:8000`, porque é o redirect URI cadastrado no Google Cloud.

Os rewrites são resolvidos **no build**, por isso o Docker recebe `BACKEND_URL` como
build arg.

### 2. Sessão: JWT com access token em memória e refresh token em cookie httpOnly

| Token   | Onde fica                                         | Duração (padrão)             |
| ------- | ------------------------------------------------- | ---------------------------- |
| access  | memória do JS (`lib/api/client.ts`)               | 5 min                        |
| refresh | cookie `refresh_token`, httpOnly, SameSite=Lax    | 7 dias, rotacionado a cada uso |

- Ao carregar a página, o `AuthProvider` chama `POST /api/auth/refresh` para obter um
  access token novo.
- Qualquer resposta 401 dispara **um único** refresh compartilhado e uma nova tentativa.
  Se o refresh falhar, o usuário vai para `/login?next=...`.
- Refresh tokens usados ou do logout entram na blacklist do simplejwt.
- O middleware do Next só verifica se o cookie **existe**; quem valida é a API. Um cookie
  inválido é apagado pelo backend na primeira falha de refresh, o que evita loops de
  redirecionamento.
- O cookie fica em `Path=/` para que o middleware o veja nas rotas de página.
- CSRF: `SameSite=Lax` impede o envio do cookie em POSTs cross-site, e as respostas
  de refresh não são legíveis por outras origens (sem CORS liberado).

Limitação conhecida: duas abas fazendo refresh exatamente ao mesmo tempo podem invalidar
uma à outra (rotação + blacklist). A aba afetada pede login de novo. É aceitável para
uso pessoal.

### 3. Usuário único

O login só aceita um **superuser ativo**. Não existe endpoint de cadastro. O
`/admin` do Django só é montado se `DJANGO_ADMIN_ENABLED=true` (padrão: igual a
`DJANGO_DEBUG`).

- **Limite de tentativas de login global** (`LoginRateThrottle`, 10 por minuto por padrão,
  `LOGIN_THROTTLE_RATE`). O padrão do DRF separa por cliente usando o `X-Forwarded-For`
  inteiro, e atrás da Cloudflare e do proxy do Next a primeira parte desse cabeçalho é escrita
  pelo próprio cliente: trocando-a a cada tentativa, o limite nunca dispararia. Com um único
  usuário, um limite para todos não atrapalha ninguém e não dá para contornar. A contagem fica
  num cache em disco (`DATA_DIR/cache`), compartilhado pelos workers do gunicorn.

### 4. Banco de dados

SQLite em `DATA_DIR/db.sqlite3`, com `journal_mode=WAL` e transações `IMMEDIATE`. Isso
permite que a importação (que roda numa thread) escreva enquanto a API atende leituras.
Para usar PostgreSQL, basta definir `DATABASE_URL`.

### 5. Segredos

- Os tokens OAuth do Google são guardados com `EncryptedTextField` (Fernet). A chave
  `FIELD_ENCRYPTION_KEY` aceita várias chaves separadas por vírgula para rotação: a
  primeira criptografa e todas descriptografam.
- O `client_secret` do Google entra só por variável de ambiente.
- O `.env` é ignorado pelo git, e o pre-commit roda `detect-private-key`.

### 6. Cliente da API tipado

`drf-spectacular` gera `frontend/openapi.yml`, e o `openapi-typescript` gera
`src/lib/api/schema.d.ts`, consumido pelo `openapi-fetch`. Os dois arquivos são
versionados para que o frontend compile sem o backend rodando. Para regenerar:
`make schema`. Um teste do backend falha se o schema tiver avisos.

### 7. Content Security Policy

Definida em `next.config.ts`. Pontos principais: `frame-src https://drive.google.com
https://docs.google.com` (embed do Drive e preview de anexos), `frame-ancestors 'none'` e
`connect-src 'self'`. O `<video>` do player lê de `/api`, mesma origem: o `default-src 'self'`
já cobre o `media-src`. `script-src` precisa de `'unsafe-inline'` por causa dos scripts
de bootstrap do Next. Se for preciso endurecer, a evolução natural é usar nonce.

### 8. Dependências

- Backend: `pip-tools` (`requirements.in` → `requirements.txt` com versões travadas).
  Para atualizar: `make lock`.
- Frontend: `pnpm` com `pnpm-lock.yaml`.
- Utilitário `cn`: o shadcn/ui atual usa o pacote oficial `cn` (repositório
  `shadcn-ui/cn`) no lugar de `clsx` + `tailwind-merge`.

### 9. Google OAuth (Fase 2)

- **Escopo único:** `drive.readonly`. O e-mail da conta vem de `about.get` do próprio Drive,
  para não pedir `openid`/`email`. Um teste (`test_readonly_guard.py`) falha se surgir
  qualquer outro escopo no código.
- **Início do fluxo:** `GET /api/google/connect` é uma navegação de página inteira e não
  carrega o access token, que fica em memória. Por isso esse endpoint também aceita o
  **cookie de refresh**: valida assinatura, expiração e blacklist, sem rotacionar.
- **State e PKCE:** ficam no banco (`OAuthState`, com o verifier criptografado, TTL de
  10 minutos e uso único), não na sessão nem em cache local. Assim funciona com vários
  workers do gunicorn e com o callback indo direto para `:8000`.
- **Callback:** valida o state, troca o código (passando `code`, e não a URL, para o
  oauthlib não recusar o `http://localhost`), exige `drive.readonly` entre os escopos
  concedidos (o consentimento granular permite desmarcar) e exige o refresh token.
- **Erros do Google** voltam como **409** com `code` (`google_not_connected`,
  `google_reconnect_required`…), nunca 401: o 401 é reservado para a sessão JWT, e o
  frontend tenta um refresh quando recebe 401.
- **Renovação:** o token é renovado 5 minutos antes de expirar. Tokens renovados pela
  própria lib durante uma importação são persistidos ao final. Se o Google recusar o
  refresh token, `needs_reconnect=True` e a UI mostra "Reconectar Google".
- **Desconectar** revoga o token no Google (best-effort) e apaga a credencial local.

### 10. Cliente do Drive somente leitura

`apps/drive/client.py` é o **único** módulo que fala com a Drive API. Expõe `files.list`,
`files.get` (metadados), `about.get` e uma única leitura de conteúdo, `open_media`: um trecho
(`Range`) de um vídeo de aula, repassado ao player e nunca gravado (decisão 17). Um teste
(`test_readonly_guard.py`) falha se surgir qualquer método de escrita, outro pedido
`alt=media`, abertura ou escrita de arquivo no cliente, ou outro módulo pedindo conteúdo ao
Drive. Escrever continua impossível de qualquer forma: o escopo é `drive.readonly`.
Retentativas dos metadados:

| Situação | Ação |
| --- | --- |
| 429, 5xx, 403 `rateLimitExceeded`/`userRateLimitExceeded`, erro de rede | até 5 retentativas com backoff exponencial (1, 2, 4, 8, 16 s) + jitter |
| 401 | renova o token uma vez e repete |
| 404 / 403 | `DriveNotFound` / `DriveAccessDenied` (sem retentar) |
| 403 `accessNotConfigured` | `DriveApiDisabled` (API não ativada no projeto) |

### 11. Importação e sincronização (Fase 3)

- **Duas etapas:** (1) a *varredura* (`scanner.py`) lê o Drive inteiro para a memória,
  sem tocar no banco; (2) a *aplicação* (`sync.py`) grava tudo numa única transação.
  Se o Drive falhar no meio, nada fica pela metade.
- **Mapeamento:** raiz → curso; subpastas de 1º nível → módulos; a subpasta logo abaixo do
  módulo → **seção** da aula (`Lesson.section`), que a página do curso, a lista do player e a
  tela de organização mostram como grupo recolhível; pastas ainda mais profundas prefixam o
  título dentro da seção (`Extras / Bônus`); vídeos soltos na raiz → módulo "Geral"
  (identificado pelo id da própria raiz); demais arquivos → anexos (da aula, quando o nome bate
  com o do vídeo na mesma pasta).
- **Seções na tela:** são sequências de aulas da mesma seção, na ordem das aulas (a mesma do
  anterior/próxima). Por isso a reordenação na tela de organização acontece dentro de cada
  seção. A seção vem sempre do Drive e não é editável aqui.
- **Atalhos** do Drive são seguidos (vale o id do alvo, que é o que o embed precisa).
  Ciclos são ignorados e pastas atalho sem acesso são puladas sem derrubar a importação.
- **Vídeo** = `mimeType` `video/*`, ou `application/octet-stream` com extensão de vídeo
  (alguns `.mkv` chegam assim).
- **Ordenação natural** sem acentos e sem diferenciar maiúsculas: `Aula 2` < `Aula 10`,
  `1.2` < `1.10`.
- **Limpeza de títulos** (opcional, por curso) é conservadora: remove extensão e
  underscores e colapsa `01 - 01 - X` em `01 - X`, mas mantém `1.1 X` e `10 - 10 Anos`.
- **Idempotência:** tudo casa por id do Drive (e, para ids novos, pelo nome: decisão 18).
  Títulos editados (`title_is_custom`) não são sobrescritos, mas `drive_name_original` é sempre atualizado. Aulas **nunca são
  apagadas**: as que somem ficam com `missing_in_drive=True` e vão para o fim do módulo;
  progresso e anotações ficam intactos; se o arquivo voltar, a marca sai. Se o vídeo
  mudou de pasta no Drive, a aula muda de módulo e mantém o mesmo id e progresso. Anexos
  não guardam dados do usuário e são removidos quando somem.
- **Ordem personalizada:** os flags `modules_order_is_custom` e `lessons_order_is_custom`
  (definidos pela tela de organização, na Fase 6) fazem a sincronização manter a ordem
  existente e só acrescentar os itens novos no fim.
- **Jobs:** `ImportJob` registra status, contadores e estatísticas, e roda numa
  `threading.Thread` (sem Celery). O frontend consulta o status a cada 1,5 s. Um job
  "rodando" sem atualização há 10 minutos (servidor reiniciado, por exemplo) é marcado
  como falho e libera nova sincronização. Só um job ativo por curso.
- **Progresso agregado** conta apenas aulas visíveis, em módulos visíveis e presentes no
  Drive.

### 12. Player e progresso (Fase 4)

- **Player:** desde a Fase 9 o padrão é o player da plataforma (decisão 17). O que segue
  sobre o embed vale para quando ele é usado (formato que o navegador não toca, plano B ou
  escolha do usuário).
- **Embed do Drive:** iframe do embed oficial (`/file/d/<id>/preview`), `allow="autoplay;
  fullscreen; picture-in-picture"`. O iframe é de outra origem, então o
  evento `load` dispara mesmo quando o Google mostra erro ou tela de login: **não dá para
  saber se o vídeo carregou**. Por isso o link "O vídeo não carrega?" fica sempre visível
  e vira um alerta se o `load` não acontecer em 20 s. A ajuda cobre conta errada, várias
  contas abertas, cookies de terceiros (Safari/Chrome/Firefox) e vídeo recém-enviado. O
  "Abrir no Drive" usa `?authuser=<e-mail conectado>` para o Google escolher a conta certa
  numa aba nova.
- **Altura do player no celular:** com user agent de celular, o embed do Drive usa um layout
  próprio: uma barra de ~50 px acima do vídeo 16:9 e uma linha de controles (play, tempo,
  configurações, tela cheia) que passa ~30 px do fim do vídeo. Esse layout é dimensionado
  pela largura, não pela altura do iframe, então uma caixa 16:9 (ou 16:9 + 3rem) cortava os
  controles. Telas estreitas (`max-sm`) e telas de toque até a largura de tablet
  (`max-lg` + `pointer-coarse`) usam **16:9 + 6rem**; a sobra embaixo é preta.
- **iPhone e iPad (WebKit, inclusive o Chrome do iOS):** o embed do Drive é outro. O `<video>`
  ocupa o iframe inteiro, com a imagem centralizada e os controles nativos do iOS por cima
  dos do Drive. A faixa extra só acrescentava preto e espalhava os controles, por isso o
  padrão no iOS é **16:9** exato. O simulador de celular do Chrome no PC não reproduz isso
  (ele continua sendo Blink). Em tela de toque aparece um seletor **Formato do player**
  (16:9, 4:3, Alto), lembrado por aparelho no `localStorage`. No iPhone, uma dica aponta o
  botão de tela cheia do próprio vídeo, que abre o player nativo do iOS.
- **Tela cheia** (botão abaixo do vídeo e atalho `F`) atua na caixa do player, não no
  iframe: (1) Fullscreen API quando o navegador oferece (desktop, Android, iPad), tentando
  travar em paisagem no Android; (2) no iPhone, onde o Safari não tem tela cheia de
  elementos, a caixa é fixada sobre a tela inteira com CSS (rolagem da página travada, `Esc`
  ou o botão "Sair" fecham), e girar o celular dá o player em paisagem. Nos dois casos o
  `<iframe>` não é recriado, então o vídeo continua de onde estava. O botão de tela cheia
  do próprio Drive também funciona, porque o iframe tem `allowfullscreen`.
- **`GET /api/lessons/{id}` não tem efeito colateral.** "Última aula aberta" é gravada
  pelo primeiro heartbeat (`seconds=0`), enviado quando a página abre. Assim o prefetch da
  anterior e da próxima não conta como abrir.
- **Navegação:** anterior/próxima atravessam módulos e pulam aulas ocultas, de módulos
  ocultos ou fora do Drive. Uma aula fora da lista (aberta por link direto) tem
  `position=null`, mas ainda recebe as vizinhas mais próximas.
- **Tempo na página:** só conta com a aba visível (Page Visibility API), com base em
  timestamps (não em ticks do timer, que o navegador atrasa). O cliente envia a cada 15 s
  e também ao esconder a aba, sair da página ou trocar de aula, usando `fetch` com
  `keepalive` (o `sendBeacon` não envia o header `Authorization`). O servidor limita cada
  heartbeat a 60 s.
- **StudySession:** cada heartbeat estende a última sessão da aula se ela terminou há
  menos de 2 min; senão abre outra. `seconds` guarda só o tempo visível. É a base das
  estatísticas (ofensiva, tempo por semana).
- **Conclusão:** `POST`/`DELETE /api/lessons/{id}/complete`, idempotentes (concluir duas
  vezes mantém o primeiro `completed_at`). O frontend atualiza de forma otimista e
  oferece "Desfazer" no toast. Depois de concluir, a ação principal passa a ser "Próxima".
- **Sugestão de conclusão:** com a preferência ligada e a duração conhecida, quando o
  tempo na página (gravado + não enviado) passa de X% da duração, aparece um toast
  "Marcar como concluída?". Uma vez por visita, nunca marca sozinho. As preferências
  (`StudyPreferences`, registro único) ficam no backend para entrar no backup.
- **Continuar de onde parei** (`GET /api/continue[?course=<id>]`): (1) a última aula
  aberta, se não concluída; (2) se já concluída, a próxima não concluída depois dela no
  curso; (3) a aberta mais recente não concluída; (4) nada aberto: a primeira não
  concluída do curso mais recente. Cursos arquivados ficam de fora, a menos que sejam
  pedidos explicitamente.
- **Atalhos:** `M` concluir/desfazer, `N` próxima, `P` anterior, `F` tela cheia (ver
  acima), `S` modo foco; no player da plataforma também `K`/Espaço, `J`/`L` (±10 s), setas
  (±5 s), `<`/`>` (velocidade) e `I` (mini player). São ignorados ao digitar, com
  Ctrl/Alt/Meta e dentro de diálogos; Espaço num botão focado aciona o botão, e as teclas que
  os controles do próprio `<video>` já tratam (Espaço, setas) ficam com ele quando ele tem o
  foco. Limitação do embed: depois de clicar no vídeo, o foco fica dentro do iframe do Drive
  e as teclas vão para o player do Google.
- **Modo foco** (sidebar escondida) é lembrado no `localStorage`. No celular, a lista de
  aulas vira uma gaveta (`Sheet`).

### 13. Anotações, busca e estatísticas (Fase 5)

- **Anotações:** uma por aula (`GET/PUT /api/lessons/{id}/note`, upsert). Editor com abas
  Escrever/Visualizar; o preview usa `react-markdown` + GFM, que **não renderiza HTML
  cru**, então uma anotação não injeta markup. Salvamento automático com debounce de
  800 ms, serializado numa fila (sempre vence o texto mais recente, mesmo com respostas
  fora de ordem), `Ctrl+S` salva na hora e, ao sair da página ou trocar de aula, o
  pendente vai com `keepalive` (até 60 mil caracteres: o navegador limita o corpo de
  uma requisição `keepalive` a 64 KiB).
- **Busca (`Ctrl+K`/`⌘K`):** `GET /api/search?q=` procura em títulos de cursos (e
  descrição), títulos de aulas (e do módulo) e no texto das anotações. A comparação é
  feita em Python sobre texto sem acentos e sem maiúsculas (`unicodedata` + `casefold`),
  porque o `LIKE` do SQLite só ignora maiúsculas em ASCII. Todas as palavras precisam
  aparecer. Aulas ocultas e de módulos ocultos ficam de fora; o título que começa com a
  busca vem primeiro. Para anotações, a API devolve um trecho cortado em palavras e o
  deslocamento do termo, que o frontend destaca com `<mark>`. Para uma biblioteca
  pessoal (milhares de linhas), varrer tudo por requisição é rápido o bastante.
- **Estatísticas (`GET /api/stats`):** calculadas por **dia local** (`TIME_ZONE`). Um dia
  conta para a ofensiva (dias seguidos de estudo) com pelo menos 1 minuto em páginas de aula
  ou uma conclusão; `recent_days[].studied` diz quais dos últimos 7 contam, para o frontend não
  repetir a regra. A ofensiva atual sobrevive até o fim do dia seguinte ao último dia estudado
  (não zera de manhã antes de estudar). A semana começa na segunda-feira. O tempo total vem de
  `LessonProgress.time_on_page_seconds`; o tempo por dia, das `StudySession`.
- **Ofensiva no cabeçalho:** botão com a chama e o número de dias, em todas as telas; a chama
  só acende quando hoje já conta. Abre um card com a mensagem do dia (começou, marca atingida,
  recorde, em risco ou para começar), quanto falta para a próxima marca (3, 7, 14, 30, 60,
  100, 150, 200, 365, 500, 1000 dias, depois a cada 100), a semana atual de segunda a domingo,
  o recorde e o link "Ver minha jornada" para o calendário do ano no dashboard (`/#jornada`;
  o calendário rola até si mesmo porque carrega depois da página). Os dados são os de
  `/api/stats`: concluir uma aula já invalida a consulta, e os heartbeats também, mas só
  enquanto hoje ainda não conta.
- **Dashboard:** card "Continuar assistindo" em destaque, depois a linha de 3 indicadores
  (concluídas na semana, ofensiva, tempo de estudo com barras dos últimos 7 dias, hoje
  destacado, tooltip no hover e lista equivalente para leitores de tela) e a grade de
  cursos. Se as estatísticas falharem, elas somem e o resto da página continua.
- **Layout:** grids de uma coluna usam `grid-cols-1` (`minmax(0, 1fr)`). Uma trilha
  `auto` cresce até a largura mínima de textos com `truncate` (sem quebra) e empurra a
  coluna para baixo da sidebar.

### 14. Organização e configurações (Fase 6)

- **Nada disso toca no Drive.** Títulos, ordem e itens ocultos existem só aqui, e a
  sincronização preserva tudo (`title_is_custom`, `*_order_is_custom`).
- **Títulos:** `PATCH /api/modules/{id}` e `/api/lessons/{id}` com `title` e `is_hidden`.
  Título vazio restaura o nome derivado do Drive com **a mesma regra da importação**
  (`drive_file_title`/`drive_module_title`, extraídas do `sync.py`): limpeza opcional e
  prefixo de subpastas; o módulo da raiz volta a ser "Geral".
- **Ordem:** `POST /api/reorder` recebe **todos** os filhos do pai, cada um uma vez (lista
  incompleta, repetida ou com id de outro pai = 400). Reordenar só dentro do mesmo pai: o
  módulo de uma aula é definido pela pasta no Drive, e a sincronização desfaria uma
  mudança de módulo. `POST /api/courses/{id}/reset-order` aplica de novo a ordem natural
  (módulo "Geral" primeiro, itens fora do Drive no fim) e limpa os flags.
- **Arrastar e soltar** com `dnd-kit`: funciona com mouse, toque e teclado (espaço pega,
  setas movem, espaço solta, Esc cancela), com anúncios em português para leitores de
  tela. A lista muda na hora (otimista) e volta se a API recusar.
- **Ocultar** tira o item da contagem de progresso, da navegação anterior/próxima, do
  "continuar" e da busca. A página do curso avisa quantos itens estão ocultos.
- **Capa:** `PUT`/`DELETE /api/courses/{id}/thumbnail` (JPEG, PNG, WebP ou GIF, até 5 MB,
  validada pelo Pillow; SVG fica de fora por risco de script). Cada envio ganha um nome
  novo, o que permite cache longo. As imagens são servidas por `/api/media/…` (o
  `MEDIA_URL`) **com autenticação**: como `<img>` não envia o header `Bearer`, o cookie
  httpOnly de refresh também é aceito ali (só leitura). Funciona igual com gunicorn, sem
  depender do `runserver`.
- **Backup:** `GET /api/export?type=json|md` (o parâmetro não é `format` porque o DRF usa
  `?format=` para negociar o renderer). O JSON traz progresso, anotações, sessões e
  preferências, só de aulas com dados, identificadas por pasta do curso + arquivo da
  aula. O Markdown traz só as anotações, por curso e módulo.
- **Restaurar** (`POST /api/import-backup`, multipart, até 20 MB) **mescla**: nunca
  desmarca uma aula concluída, mantém a conclusão mais antiga, a anotação editada por
  último vence (preservando a data original), tempo na página fica com o maior valor e
  sessões entram uma vez só. Importar o mesmo arquivo duas vezes não muda nada. Cursos
  ainda não importados aparecem no resumo para importar e restaurar de novo.
- **Tema:** claro, escuro ou sistema (`next-themes`, guardado no navegador).

### 15. Acabamento e testes E2E (Fase 7)

- **Stack de E2E isolado** (`docker-compose.e2e.yml`, `make e2e`): projeto Compose próprio
  (`curso-platform-e2e`), sem portas publicadas e com banco dentro do container. Roda os
  **builds de produção** (gunicorn + `next start`) e o Playwright na imagem oficial, na mesma
  versão do pacote `@playwright/test`. Funciona igual no WSL e no Windows (só precisa de
  Docker), sem instalar navegadores na máquina.
- **Drive simulado no backend real:** `config.e2e_settings` instala o app `apps.e2e`, que
  troca o `build_service` do cliente do Drive pelo `FakeDrive` dos testes (o mesmo que
  verifica, a cada chamada, que só endpoints de leitura com `supportsAllDrives` são usados).
  O app também monta `POST /api/e2e/reset`, que zera os dados e opcionalmente importa o
  curso de teste. **Fora dessas settings o app não é instalado e a rota não existe**; um
  teste do backend garante isso.
- **No navegador**, o embed do Drive e os previews do Docs são substituídos por uma página
  simulada (`page.route`): não há sessão do Google no teste.
- **Vídeo de verdade no player:** o Drive simulado também responde aos trechos de vídeo
  (`media_transport`), servindo `apps/e2e/sample.webm` (30 s de padrão de teste, VP9, ~110 KB;
  WebM porque o Chromium do Playwright não tem H.264). "Aula 2" é `.mkv` (vai direto para o
  embed) e "Extras - Bônus" tem bytes que não decodificam (cobre a troca automática).
- **Cada teste começa do zero** (reset + login pela API, que grava o cookie de refresh no
  contexto do navegador). Os testes rodam em série, porque compartilham um banco.
- **Tempo controlado:** a sugestão de conclusão é testada com `page.clock`, avançando 40 s
  sem esperar 40 s de verdade. Isso revelou que os segundos já enviados e ainda sem
  resposta do servidor ficavam fora da conta; o hook passou a somá-los.
- **Acessibilidade:** axe-core (WCAG 2.0/2.1 A e AA) em login, dashboard, curso, player,
  organização, configurações e busca, nos temas claro e escuro. O iframe do Drive fica de
  fora (conteúdo de terceiros); o `<video>` do player da plataforma entra.
- **Celular** (projeto `mobile`, Pixel 7): sem rolagem horizontal nas telas principais, e a
  lista de aulas abre como gaveta e fecha ao escolher uma aula.
- **Regressão da sidebar:** um teste verifica que o vídeo nunca invade a coluna da lista.
- **Estados de erro:** página 404 e tela de erro inesperado em pt-BR, com caminho de volta.
- **Títulos:** com a limpeza ligada, quando o nome do arquivo começa pelo nome da subpasta
  ("01 - Welcome / 01 - Welcome - Parte 1"), o prefixo da pasta sai ("01 - Welcome - Parte 1").
  Vale para importações e sincronizações; títulos editados à mão não mudam.

### 16. Estudo ativo, planejamento e celular (Fase 8)

- **Prazo e ritmo** (`planning.py`): `Course.target_date` opcional. O ritmo é o que foi
  concluído no curso nos últimos 14 dias (ou desde a importação, se for mais recente), em
  aulas por dia e, quando o Drive informa durações, em segundos de vídeo por dia. A previsão
  divide o que falta por esse ritmo com aritmética inteira (sem surpresas de ponto
  flutuante). Status: `done`, `no_target`, `on_track` (a previsão cabe no prazo), `behind`,
  `overdue`. Na lista de cursos, o ritmo de todos sai de uma consulta só.
- **Metas** (`daily_goal_minutes`, `weekly_goal_minutes` em `StudyPreferences`, 0 = sem meta)
  usam o mesmo tempo das estatísticas. No início aparecem como medidor (barra com trilho do
  mesmo tom), não como anel: é uma razão contra um limite.
- **Calendário** (`GET /api/stats/calendar`): 53 semanas começando numa segunda-feira, só os
  dias com atividade. Um único tom (azul) do claro ao escuro, com a âncora invertida no tema
  escuro; tooltip por dia e uma lista equivalente em "Ver como lista".
- **Marcações** (`starred`, `review_later`, `difficult` em `LessonProgress`):
  `PATCH /api/lessons/{id}/marks`, otimista como a conclusão. `GET /api/marked` lista todas.
- **Revisão espaçada** (`cards.py`, modelo `ReviewCard`): os cartões nascem da anotação. Uma
  linha `P:` (ou `Pergunta:`, com marcador de lista ou negrito) seguida de `R:` forma um par; a
  resposta vai até uma linha em branco; blocos de código são ignorados. Cada `PUT` da anotação
  sincroniza os cartões, casando pelo hash da pergunta normalizada (sem acentos/maiúsculas):
  mudar a resposta mantém o agendamento, mudar a pergunta cria outro cartão. Agendamento SM-2
  com quatro botões; "Errei" mantém o cartão para hoje e a tela o devolve ao fim da fila. A
  fila da sessão é fixada ao abrir a página, para um refetch não reembaralhar.
- **Minutagem**: `[mm:ss]` ou `[h:mm:ss]` no texto (fora de código e de links) vira link por um
  plugin remark. No player da plataforma o clique pula para o ponto ali mesmo, e o botão
  "Minutagem" insere o tempo atual do vídeo; no caderno o link abre a aula com `?t=`. Com o
  embed, o link abre o **visualizador** do Drive com `?t=<segundos>s`: o `/preview` não
  respeita um tempo inicial de forma confiável, e recarregar o player levaria o vídeo de volta
  ao início.
- **Aulas novas**: `Course.new_lessons_seen_at` é gravado quando a primeira importação termina
  (e pela migração, nos cursos existentes). Uma aula criada depois disso e nunca aberta é
  "nova"; abrir a aula ou "Marcar como vistas" tira a marca.
- **Scheduler** (`manage.py scheduled_tasks --loop 600`, serviço próprio no Compose, mesma
  imagem e volume, `init: true` para responder ao SIGTERM): (1) lembrete, uma vez por dia
  depois do horário, só se o dia ainda não conta como estudado (mesma regra da ofensiva), por
  Telegram e/ou SMTP configurados por variável de ambiente; (2) sincronização automática: cada
  curso ativo sem nenhum job nas últimas 23 h (manual ou automático, com sucesso ou erro, para
  não insistir numa pasta quebrada), um de cada vez e dentro do próprio processo. Se já houver
  um job ativo, o tick inteiro pula a sincronização; erros de conta Google interrompem a rodada.
- **Caderno** (`GET /api/courses/{id}/notebook`): anotações na ordem do curso; a página tem
  índice, impressão (o cabeçalho e a navegação somem com `print:hidden`) e Markdown do curso
  (`GET /api/export?type=md&course=<id>`).
- **Resumo** (`GET /api/courses/{id}/recap`): tempo, dias de estudo, período, aula com mais
  tempo, dia mais intenso, anotações e cartões. Concluir a última aula mostra um aviso com
  "Ver resumo".
- **Tags**: modelo `Tag` (M2M com `Course`), reaproveitadas ignorando maiúsculas e acentos e
  apagadas quando nenhum curso as usa. Os filtros do início (situação e tag) ficam no
  `localStorage`.
- **Backup**: o mesmo formato (versão 1) ganhou campos opcionais: marcações, tags e prazo do
  curso, as novas preferências e o agendamento dos cartões já revisados (o cartão em si volta
  junto com a anotação). Arquivos antigos continuam válidos.
- **Celular**: abaixo de `sm`, a navegação vira uma barra de abas fixa embaixo (com o número
  de cartões do dia), o conteúdo reserva espaço para ela e para a área segura
  (`viewport-fit=cover`). Campos de texto usam 16 px no celular (o Safari do iPhone dá zoom
  em fontes menores), botões e linhas de lista têm pelo menos 40–44 px de altura, os diálogos
  rolam quando não cabem na tela e o card "Continuar" fica compacto.

### 17. Player da plataforma (Fase 9)

O embed do Drive não deixa a página controlar nada (velocidade, posição, fim do vídeo) e, no
celular, desenha controles cortados ou embaralhados. O player passou a ser um `<video>` com os
controles do próprio navegador (no iPhone, os do iOS), alimentado pela API.

- **Trechos, não cópias** (`GET /api/lessons/{id}/video`, `courses/video.py`): o navegador
  pede um `Range`; o backend pede o mesmo trecho ao Drive (`files.get?alt=media`, com
  `Range` e `Accept-Encoding: identity`) e repassa o corpo enquanto ele chega
  (`StreamingHttpResponse`). Nada vai para disco. Quando o navegador desiste (um pulo no
  vídeo), o Django fecha o gerador e a conexão com o Drive é liberada.
- **Trechos de no máximo 8 MiB:** o Chrome começa com `bytes=0-` (o arquivo inteiro). Repassar
  isso prenderia uma thread do gunicorn pelo vídeo todo enquanto o navegador só guarda alguns
  segundos. Uma resposta menor que o pedido é HTTP normal (o `Content-Range` diz o que foi
  enviado) e o player pede o trecho seguinte. Isso também mantém cada requisição curta para o
  proxy do Next e o túnel da Cloudflare.
- **Autenticação pelo cookie de refresh**, como nas capas: o `<video>` não envia o access token
  que fica em memória. O cookie gira a cada refresh (a cada ~5 min com a aba aberta); um trecho
  pedido exatamente nesse instante recebe 401. Por isso o player **reconstrói o `<video>` no
  ponto onde parou** quando um erro acontece depois de o vídeo ter carregado (até 5 vezes por
  visita); erros na Drive API passam pelo mesmo caminho.
- **Quando o player da plataforma não é usado:** `stream_url` vem `null` para formatos que os
  navegadores não tocam (só `video/mp4`, `x-m4v`, `webm` e `quicktime` entram), sem Google
  conectado ou com reconexão pendente: a aula abre direto no embed. Se o vídeo nunca chegou a
  carregar (codec que o navegador não tem, download bloqueado pelo dono do arquivo, cota de
  download do Drive), a página **troca sozinha para o embed** e avisa, com "Tentar de novo".
  O motivo fica no log do backend (`Drive video <id>: HTTP 403 cannotDownloadFile`). Se
  passar de 20 s sem carregar, aparece sobre o vídeo o botão "Usar o player do Drive", que
  também fica sempre disponível abaixo do player.
- **Retomar:** o heartbeat leva `position` (segundos no vídeo) quando ela mudou, inclusive com
  a aba escondida (mini player), e na pausa sai um heartbeat na hora; no fechamento da aba, o
  `keepalive` de sempre. Ao abrir a aula, a posição salva é usada se estiver entre 5 s e 10 s
  antes do fim, com o aviso "Retomado de 10:13 · Recomeçar". `?t=750` (minutagem do caderno)
  tem prioridade e sai do endereço depois de lido, para um F5 não voltar ao link.
- **Velocidade** (1x a 2x, botão que cicla e `<`/`>`): guardada por aparelho no `localStorage`
  e aplicada em todas as aulas. O Safari volta a velocidade para 1 ao carregar uma fonte: uma
  volta a 1 bem no início, que não foi pedida, recebe a velocidade salva de novo.
- **Mini player:** Picture-in-Picture padrão, ou o modo de apresentação do Safari no iPhone.
- **Tela cheia:** a caixa do player (Fullscreen API), para a tela de fim e os avisos
  continuarem visíveis. No iPhone, sem tela cheia de elementos, abre o player de tela cheia do
  iOS (`webkitEnterFullscreen`) em vez de esticar a caixa com CSS.
- **Toque duplo** nas laterais (±10 s) só no iPhone: o Chrome do Android já faz isso nos
  controles dele, e repetir somaria 20 s.
- **Fim do vídeo:** uma tela sobre o vídeo conta 5 s, conclui a aula e abre a próxima com
  `?autoplay=1` (o iOS pode recusar tocar sem um toque; aí fica no play). "Cancelar", "Assistir
  de novo" e "Fechar" ficam ali. A preferência `autoplay_next` (padrão ligada) troca a contagem
  por botões. A conclusão automática vale só para esse caso, em que o vídeo chegou ao fim; a
  sugestão por tempo na página continua igual.
- **Por que não copiar os vídeos para um storage** (como fazem plataformas que copiam do Drive
  para um bucket): seria mais rápido para pular no vídeo, mas exigiria job de cópia, bucket e
  credenciais, e guardaria cópias de conteúdo de terceiros. Repassar trechos entrega a mesma
  experiência sem infraestrutura nova; um cache pode entrar depois se os pulos ficarem lentos.

### 18. Trocar a pasta do curso e cursos sem acesso (Fase 10)

Cursos compartilhados por terceiros mudam de link: a pasta é apagada, movida ou copiada e
compartilhada de novo. Uma cópia tem **ids novos para tudo**, e a sincronização casava só por
id: o curso inteiro viraria aulas novas, e o progresso ficaria preso nas antigas "Fora do
Drive".

- **Trocar pasta do Drive** (`POST /api/courses/{id}/relink`): valida o link e a pasta na
  hora (link inválido, sem acesso, não é pasta, já é de outro curso: nada começa) e cria um job
  `relink` com a pasta nova em `ImportJob.folder_id`. O job lê a pasta nova; só se a leitura
  der certo o curso passa a apontar para ela, na mesma transação da aplicação. Se a pasta nova
  falhar no meio, o curso continua como estava. A mesma pasta de antes vira uma sincronização.
- **Casamento por nome** (`sync.py`, vale também para sincronizações comuns): um módulo que
  sumiu assume o id de uma pasta nova com o mesmo nome (o "Geral", sem nome, segue a raiz). Uma
  aula que sumiu assume o id de um vídeo novo com o mesmo nome (sem extensão, acentos e
  maiúsculas) e o mesmo caminho de subpastas, **no mesmo módulo**. Se o módulo também foi
  renomeado (sumiu por inteiro), as aulas dele podem casar com vídeos de um módulo novo, nunca
  com os de um módulo que continua lá. Só pares **um para um**: com duas aulas ou dois vídeos
  com a mesma chave, nada é adivinhado e vale o comportamento antigo (aula nova + aula "Fora do
  Drive", nada é apagado). Efeito colateral bom: um vídeo que o dono subiu de novo com o mesmo
  nome mantém o progresso. O job conta `lessons_relinked`.
- **Cursos sem acesso** (`courses/access.py`): `Course.folder_access_lost_at` é marcado quando
  a sincronização da pasta do próprio curso falha com `drive_not_found`,
  `drive_access_denied` ou `drive_not_a_folder` (a diária inclusive), e limpo quando a pasta é
  lida de novo. Outros erros (limite do Google, conta desconectada) não marcam nada. A pasta
  nova de um relink que falha também não marca o curso.
- **Verificar agora** (`POST /api/courses/check-access`, em Configurações e no aviso do
  início): um `files.get` por curso, sem varredura.
- **Avisos:** no início (lista dos cursos não arquivados sem acesso), no card do curso, na
  página do curso (com "Trocar pasta do Drive" e "Verificar de novo") e, quando a
  sincronização diária encontra um curso que acabou de perder o acesso, uma mensagem pelos
  canais do lembrete (Telegram/e-mail), uma vez por curso, mesmo com o lembrete de estudo
  desligado.
- **Backup:** o backup identifica cursos e aulas pelos ids do Drive. Um backup feito antes da
  troca guarda os antigos: restaurado depois dela, o curso não é encontrado. Depois de trocar a
  pasta, vale exportar um backup novo.

### 19. Pacotes de cursos (Fase 11)

Uma escola costuma entregar vários cursos numa pasta só. O pacote (`Bundle`) é essa pasta;
cada subpasta direta é um `Course` comum, com `bundle` e `bundle_order`.

- **Importar** (`POST /api/bundles/import`) faz uma listagem só da pasta (sem varrer a
  árvore): falha logo com link errado, sem acesso ou sem subpastas (`bundle_without_courses`).
  Os cursos são criados na hora, na ordem natural dos nomes, e a página do pacote abre em
  seguida. Uma subpasta que já era um curso importado sozinho é **anexada** (mesmo curso,
  progresso intacto), não duplicada. Se a pasta do pacote já tinha sido importada como um
  curso só, a resposta avisa (`duplicate_course_id`) para você arquivar o antigo. Vídeos
  soltos na pasta do pacote ficam de fora (só subpastas viram cursos) e são contados no aviso.
- **Uma execução, um curso de cada vez** (`bundles.py`): uma thread importa os cursos em
  sequência, cada um com seu `ImportJob`, exatamente como um curso avulso. O job só é criado
  quando chega a vez do curso: um job esperando na fila pareceria travado depois de 10 minutos.
  Por isso um curso do pacote que nunca foi importado e não tem job aparece como **na fila**
  (`queued`). A execução marca `run_heartbeat_at` a cada curso; ela conta como ativa enquanto
  esse batimento tem menos de 2 minutos ou um job do pacote está rodando, e uma segunda
  execução é recusada (`bundle_running`). Se o backend reiniciar no meio, os cursos que
  faltaram ficam na fila até a sincronização do pacote ou a automática do dia seguinte.
- **Sincronizar o pacote** lista a pasta de novo (subpastas novas viram cursos; um curso que
  sumiu da pasta continua, com seu progresso) e sincroniza todos, um de cada vez. A
  **sincronização automática** faz a listagem uma vez por dia antes do laço de cursos, então
  os cursos novos entram no mesmo laço.
- **Arquivar** o pacote arquiva os cursos dele (e desarquivar traz de volta).
- **Tela:** no início o pacote é um card só (os cursos dele saem da grade) e entra nos mesmos
  filtros, com o progresso somado e as tags dos cursos. A página do pacote mostra capa, totais
  (cursos, aulas, duração), busca sem acentos, cursos numerados em grade ou lista (lembrado no
  navegador) e o andamento da importação, atualizando a cada 2 s enquanto há curso na fila ou
  importando. Um curso sem capa própria mostra o título sobre a capa do pacote, esmaecida. A
  página do curso volta para o pacote.

### 20. Termos removidos dos títulos

Cursos repostados costumam trazer a assinatura de quem repostou em todo nome de arquivo e
pasta ("… - Catálogo Telegram @canal"). `StudyPreferences.title_removals` guarda os termos, um
por linha (Configurações → Limpar títulos).

- **Na origem:** `naming.make_title(..., remove=terms)` tira os termos de todo título que vem
  do Drive: curso, pacote, módulo, seção, aula e material, na importação, na sincronização e
  ao restaurar um título. A comparação ignora maiúsculas e acentos; separadores, espaços e
  parênteses vazios que sobram são limpos ("Aula 5 - Linux - Catálogo…" vira "Aula 5 -
  Linux"). Um título que ficaria vazio fica como estava.
- **No que já existe:** salvar a lista chama `titles.apply_removals`, que limpa os títulos
  salvos. Títulos editados à mão (`title_is_custom`) não mudam; seções, que vêm de nomes de
  pasta, sempre. Tirar um termo da lista não o devolve na hora: a próxima sincronização
  reconstrói os títulos a partir dos nomes do Drive.
- **Migração 0008:** em instalações que já tinham cursos, a lista começa com "Catálogo
  Telegram", "@listagemcursos" e "@mestredoscursoss", e os títulos existentes são limpos.
  Bancos novos começam com a lista vazia.
