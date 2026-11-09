# 0219 — Saque automático de salas inativas

- **Status:** done (local)
- **Owner:** Codex (unidade C)
- **Created:** 2026-11-09

## Problem

`lootRoom` exige intervenção manual mesmo quando o intel já identifica uma
sala estrangeira inativa com recursos que pagariam o transporte.

## Desired outcome

`autoLoot.enabled` vem ligado e inicia no máximo duas missões automáticas
concorrentes, somente com mais de 3600 ticks de inatividade amostrada e ROI
esperado positivo. Salas próprias e aliadas nunca são alvos automáticos.

## Decisions

- Candidatas são somente salas com dono estrangeiro e `lastVisit` no intel
  existente. Não explorar novas salas para esta feature.
- Interpretação conservadora da atividade: qualquer creep do dono **ou** spawn
  dele produzindo reinicia o contador. A ausência dos dois sinais permite
  contar inatividade; ausência de produção sozinha não autoriza atacar uma
  sala com creeps ativos. Esta decisão segue o reset explícito do briefing.
- Amostrar cada candidata no máximo uma vez a cada 60 ticks, com visão real.
  Observadores existentes atendem candidatas vencidas após pedidos manuais e
  de layout. Gap maior que `maxSampleGap` (120) reinicia a evidência; sem visão
  não há autorização. Mudança de dono também reinicia o contador.
- Persistir apenas `[idleSince, sampledAt, owner]` por candidata em
  `Memory.autoLoot.candidates`. O dono evita transferir inatividade entre
  jogadores. Limite 50 candidatas, poda por `candidateTtl` (7200 ticks),
  intel removido ou aliança/propriedade própria. Diagnóstico detalhado no heap.
- ROI em créditos: quantidades elegíveis por recurso × preço conservador do
  snapshot existente do mercado, menos corpos de looters × preço da energia e
  custo configurável por looter/tick (0.001 crédito). Sem scan/API de mercado.
  Preço de energia ausente ou snapshot vencido bloqueiam; recurso sem preço
  tem valor zero, mas ocupa capacidade e gera custo de transporte.
- Capacidade e custo vêm do `scaledBody` real CARRY/MOVE. Contar viagens por
  vida com `tripHops`, `freshTripFits`, margem e coleta/entrega; provisionar no
  mínimo `loot.maxHaulers`, pois o runtime pode preencher esse limite. Reservar
  o complemento máximo da mãe mesmo se ela estiver usando corpos mínimos;
  também corpos/CPU dos drainers quando o alvo ou trânsito exigirem drenagem.
  Adiar se não houver sala apta a spawnar drainer, a mãe estiver em defesa ou
  `loot.maxHaulers` for zero.
- A detecção de perigo independe de `drain.enabled`. Alvo ou trânsito que
  exijam drenagem não autorizam missão automática com drain desligado, limite
  de drainers zero ou sem sala apta. Desligar drain ou zerar o limite após
  admissão revoga um alvo automático ainda perigoso antes de ação/spawn.
- Criar via `looting.startMission`, também usado por `global.lootRoom`, com
  drain, relay e trânsito 0216–0218 preservados. CPU `normal`/`full` para novas
  missões; atividade observada cancela missão automática. Revalidar aliança e
  propriedade antes de cada ação/spawn de looter. Missão existente ou iniciada
  renova `idleSince`, exigindo uma nova janela após término/cancelamento para
  evitar recriação em loop.

## Acceptance criteria

1. Smoke prova amostragem de 60 ticks, reset por creep/spawn/dono, boundary
   estrita `>3600`, gap/visão e retomada após reset do heap.
2. Smoke prova candidatas limitadas/podadas, exclusão própria/aliada e uso do
   orçamento compartilhado dos observers sem ultrapassar um observe/tick.
3. Smoke prova ROI por recurso, custo/capacidade/viagens, custo CPU, preços
   ausentes/vencidos e rota ou TTL inviáveis, com decisões reais.
4. Smoke prova off switch, bandas CPU, cap concorrente, ausência de duplicata
   e criação pelo caminho normal com preparação do trânsito/drenagem.
5. `autoLootStatus(room?)` expõe candidatas, ROI e última decisão;
   `Memory.stats.autoLoot` publica somente agregado e última decisão limitada.
6. Novo subsistema no `main.js` usa `guard`; `node --check` e smoke verdes.
7. Smoke rejeita torre energizada de dono agressivo com drain desligado,
   rejeita limite zero e revoga a missão perigosa se drain for desligado após
   admissão. A comparação econômica usa alvo passivo como caso sem drenagem.

## Constitution check

CPU: roster limitado, discovery de intel a cada 60 ticks, scans via roomCache,
nenhuma varredura nova de Game.creeps. Memory: três escalares por candidata,
poda e limite; preços/rotas/diagnóstico no heap. Fail-soft: guard no main.
Gasto opcional só com economia positiva e bandas permitidas. Sem cascata nova.

## Out of scope

Deploy, Grunt, rede, alterações no Linear e commit são proibidos nesta unidade.
Não comprova lucro realizado nem cobertura contínua entre amostras.

## Open questions

Nenhuma; defaults conservadores definidos acima.

## Validation

Reparo do parecer `07-codexrev` (2026-11-09): nenhum achado descartado. Cinco JS
alterados passaram em `node --check`; smoke completo com 14213 assertions
executadas (16 sem log, contadas em memória) e exit 0. Regressões adicionais
de entrega/TTL e trânsito final documentadas na
0218. Build/deploy e validação live não executados, conforme o contrato.
