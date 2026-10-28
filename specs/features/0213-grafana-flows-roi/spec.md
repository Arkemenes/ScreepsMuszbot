# 0213 — Fluxos no Grafana: CPU, energia e ROI por atividade

- **Status:** spec — tranches A e B reconciliadas com o scout (A implementada, B em implementação); C ainda a reconciliar (0.1)
- **Owner:** agente (Alethe worker) · lead integra e faz o deploy
- **Created:** 2026-10-27

> **Nota de evidência.** Os relatórios do scout estão em
> [`inputs/scout-cpu-flow.md`](inputs/scout-cpu-flow.md) e
> [`inputs/scout-energy-roi.md`](inputs/scout-energy-roi.md) (com âncoras `file:line`).
> Quem escreveu esta spec não conseguiu lê-los; as âncoras abaixo foram conferidas
> só onde está escrito "verificado", o resto está marcado **(confirmar no scout)**
> e é reconciliado com esses arquivos na tarefa 0.1, antes de implementar cada tranche.
> **Tranches A e B: reconciliadas** (tarefa 0.1, A e B) — as âncoras e correções vêm de `inputs/scout-*.md`; ver `plan.md`. C pendente.


## Problem

Pedido do usuário (2026-10-27): *"queria ter uma visão bem parecida com essas no
grafana, queria saber inclusive o ROI por atividade (um loot, por exemplo)"*.
Referências em `inputs/ref-cpu.png` e `inputs/ref-energy.png`.

Hoje o Grafana mostra séries soltas (flattener genérico do `exporter.py` sobre
`Memory.stats`): CPU por módulo/role/estrutura/span
(`Memory.stats.cpu.meter`, `utils/cpuMeter.js`, verificado) e relatórios de
energia por sala. Falta:

1. **Fluxo de CPU** — de onde vem (limite + bucket) e para onde vai: grupos de
   role com nº de creeps e CPU por creep, e **operações por sala-alvo** ("loot
   W16N40", "remote W7N42") e managers por subsistema. O medidor já tem o grupo
   `creepRooms` (CPU de creep pela sala a que serve, ROADMAP 0191, verificado),
   mas é atribuição por sala, não por *operação*, e não é exclusiva (um creep
   entra em role e em sala; não há soma que feche em "gasto total").
2. **Fluxo de energia** — fontes (comprado, harvest próprio, remotas, vindo de
   salas próprias pelo terminal, da reserva, outros) → salas (hub, RCL) →
   destinos (controllers, creeps por finalidade, build+repair, mercado, salas
   próprias, reserva, outros), com o par terminal *enviado → chegou* e a taxa, e
   o **resíduo não contabilizado** explícito.
3. **ROI por atividade** — quanto uma atividade (um loot, uma remota, um
   helper, uma finalidade doméstica) *custou* (spawn + renovação + boost + CPU)
   e quanto *entregou* (recurso creditado uma vez, em casa), valorado pelo
   mercado, para dizer "esse loot rendeu X em Y ticks".

O que `Memory.stats` guarda hoje não responde isso e o flattener genérico não
deve ser esticado: um Sankey precisa de arestas `origem → destino → valor` com
cardinalidade limitada.

## Desired outcome

Três painéis no dashboard `grafana.json` (e no dashboard vivo), entregues em
**três tranches independentes**, cada uma verde sozinha:

- **A — CPU Sankey:** `Memory.stats.cpu.sankey` com atribuição **exclusiva**
  (cada CPU gasto cai em exatamente um destino; a soma fecha no total medido),
  janela pareada de 14 ticks (~1 min a ~14 ticks/min, alinhada à raspagem de 60s do Prometheus),
  gauges rotulados no exporter (`screeps_cpu_path{group,kind,leaf}` com grupo unificado `creeps`
  para todas as roles sem operação, dividindo custo de intent vs lógica de script otimizável),
  painel Sankey com média sobre o intervalo selecionado no painel ($__range).
- **B — Energia Sankey:** acumuladores por sala de fontes e destinos, pares de
  terminal, delta de reserva e resíduo; `Memory.stats.economy` (salas e
  transferências, janela pareada de 14 ticks / ~1 min); gauges; painel Sankey com
  média sobre o intervalo selecionado no painel ($__range).
- **C — ROI por atividade:** `memory.activityId` na criação do creep, custos e
  entregas por atividade, valoração por snapshot de mercado, janela e vida
  inteira; atividades encerradas num segmento limitado; gauges; tabela.

Decisões já tomadas pelo lead (não reabrir): Grafana 13.2.1 + Prometheus; painel
Sankey pelo plugin comunitário `netsage-sankey-panel` 1.1.4 (fonte em tabela
`source,target,value` vinda de uma *instant query*); `exporter.py` roda num
container `python:3.12-slim` no servidor, o lead faz o deploy (o usuário
autorizou atualizar exporter e container); o exporter emite **gauges rotulados
dedicados** (não o flattener) com cardinalidade limitada (top-N + `other`, slots
estáveis para atividades); janelas persistem entre resets globais como a 0211
(segmento via `planStore`); o CPU gasto na instrumentação é medido e pequeno;
"Memory write" aparece como **resíduo estimado pós-script**, rotulado como
estimativa; as janelas do bot foram encurtadas para ~1 minuto (14 ticks a ~4,3 s/tick)
para que cada raspagem do Prometheus (60 s) veja uma janela nova (o exporter guarda
somente o último snapshot); os painéis do Grafana exibem a média sobre o intervalo
selecionado ($__range) via instant query com `sum_over_time(...) / scalar(count_over_time(...))`
dividindo pelo número de janelas publicadas (caminhos ausentes contam como 0).

## In scope

Comum às três tranches:
- Config `stats.flows.*` em `src/utils/config.js` (flag por tranche, default `true`).
- Spans no `cpuMeter` para o custo de cada instrumentação.
- Exporter: gauges dedicados (`exporter.py`) + painéis em `grafana.json` +
  atualização do dashboard vivo (lead).
- Smoke: um arquivo de casos por tranche, registrado em `test/smoke.js`.

Por tranche: ver **Acceptance criteria**.

## Out of scope

- Alterar decisões de gasto ou de spawn com base nos números (isto é
  observabilidade; a cascata do §9 não muda).
- Painel de CPU em créditos como fonte de verdade de preço: a conversão
  CPU→créditos é opcional e apenas exibida (C).
- Histórico além da janela/vida atual no Prometheus (o Prometheus já guarda a
  série temporal; o bot não duplica).
- Segundo shard / outros mundos.
- Persistir o ledger de energia existente (continua 0211/ledger próprios).

## Acceptance criteria

Strings em inglês/código são as assertions dos arquivos de caso
(`test/cpuSankeyCases.js`, `test/energyFlowCases.js`, `test/activityRoiCases.js`).

### Tranche A — CPU Sankey

A1. `"0213A exclusive attribution: every CPU unit lands in exactly one leaf, leaves sum to the measured total"`
    — folhas = grupo `creeps` (unificando todos os roles sem operação: haulers, miners, builders, upgraders, scouts, etc.),
    `operations` por sala-alvo, `managers` por subsistema, `memory+instrumentation`,
    `other`; `sum(leaves) == head.spent` (tolerância 1e-6). Os módulos/roles/estruturas/spans/intents do
    medidor **se sobrepõem** (nunca somá-los): a partição exclusiva é construída a partir do CPU por creep
    (operação > role) e dos módulos `guard()` menos `creep`/`structure` (ver `plan.md`).
    **Reconciliação intent vs script:** o caminho publicado no Sankey usa 3 estágios (`screeps_cpu_path{group,kind,leaf}`):
    estágio 1 = grupo (`creeps`, `operations`, `managers`, `memory+instrumentation`, `other`); estágio 2 = kind ("intent 0.2/acao" vs "logica otimizavel"); estágio 3 = detalhe
    (para intent: `class.method` como `creep.move`, `spawn.spawnCreep`; para script: folha de subsistema/operação ou `<group> (script)`).
    Invariante: por grupo, intent + script == group CPU (script = max(0, group - intent)); totals somam `head.spent`.
A2. `"0213A operations: loot/remote/helper creeps are attributed to 'operation <kind> <room>' by memory.activityId or target room, not to their role"`
    — usa o delta de CPU por creep já medido; um creep sem operação cai no grupo do role. **Reconciliado:**
    hoje a operação vem dos campos de memória que os roles já carregam (`memory.targetRoom` de looter /
    remoteMiner / remoteHauler / raider / pioneer; reserver: o `mission` é o kind; roles de esquadrão:
    `Memory.squads[squadId].room`); o scout fica de fora (sua `targetRoom` é waypoint de exploração).
    `memory.activityId` só existe com a tranche C e passa a ter precedência então. A operação é resolvida
    **antes** de o role rodar (o role pode limpar a própria `targetRoom`).
A3. `"0213A creeps per group: count and cpu per creep are published for unified creeps group"` (ex.: "21 creeps · 0,42").
    A população é a média por tick de creeps com role sem operação unificados em `creeps` (contados antes do throttle); o grupo `operations`
    publica também a população média dos seus creeps, os demais grupos publicam 0.
A4. `"0213A paired window: the published snapshot comes from one closed 14-tick window, header and edges agree"`
    — `limit`, `bucket`, `spent`, `overLimit` e as arestas vêm do mesmo fechamento. **Reconciliado:** a janela
    fecha após `windowTicks` ticks *observados* (default 14 ticks ~ 1 min): um tick só entra quando o tick seguinte mostra o bucket
    (`limit + bucket - bucket'`, como `cpuAccounting`); tick com bucket saturado/vazio, lacuna ou mudança de
    limite é descartado inteiro (nunca meia média). `ticks` = ticks observados, `from..to` pode ser maior. Resultados são médias por tick independentes da duração da janela.
A5. `"0213A header: spent, limit, over-limit and bucket are published; over-limit = max(0, spent - limit)"`.
    **Reconciliado:** `spent` = CPU debitado do bucket por tick (script + resíduo pós-script) e `over` = média
    por tick de `max(0, spent_tick - limit)` — `max(média - limite, 0)` esconderia saques intercalados com
    reposição (scout). Com gasto constante os dois coincidem.
A6. `"0213A memory write: shown as estimated post-script residual, flagged estimate=1"` — resíduo = débito do bucket − CPU do script (como `cpuAccounting`), nunca negativo, rótulo `estimate`. **Decisão do lead (revisão 2026-10-27):** com bucket saturado (10000) ou vazio o débito não é observável; esses ticks **entram** na janela pela CPU do script (resíduo 0) e `memEst` é a média só dos ticks observáveis (`head.memTicks`; `null` se nenhum). Descartá-los deixaria o painel vazio justamente com a CPU saudável. Custos depois de `endTick()` (ex.: `cpuReport`) ficam só no resíduo, nunca em `managers`.
    **Reconciliado:** a escrita real de Memory (serialização depois do script) não é mensurável; `head.memEst`
    = média de `max(0, debitado - script)` (script = `getUsed()` no fim do tick, `cpuMeter.scriptOf`), o
    resíduo **pós-script** inteiro (serialização, GC, finalização), rotulado estimativa pelo próprio nome do
    campo; entra na folha `memory+instrumentation` junto do prelúdio do tick e dos módulos de
    medição/relatório (`stats.flows.cpu.instrumentation`). Nunca negativo.
A7. `"0213A cardinality: at most N operations (stats.flows.cpu.topOps) + 'other operations', slot labels stable across windows"`.
    Linhas `ops` = `[kind, room, cpu]`; o resto é `["other", "", cpu]`; `mgrs` = `[subsistema, cpu]` com
    `["other", cpu]`. Ordem: mais pesado primeiro, empate por nome (rótulos estáveis).
A8. `"0213A persist: a heap reset keeps the last closed window available to the exporter"` (via `Memory.stats.cpu.sankey`, que já é Memory; ver plan sobre tamanho).
    `utils/stats.js` pendura a janela fechada em `cpu.sankey` (como o `cpu.meter`) e a carrega por cima do
    rebuild de `Memory.stats` e de um reset de heap até a próxima janela fechar.
A9. `"0213A cost: instrumentation span 'stats.cpuSankey' is recorded and the per-tick work is O(groups)"`.
A10. `"0213A disabled: stats.flows.cpu.enabled = false publishes nothing and adds no span"`.
A11. Exporter: `"exporter emits screeps_cpu_path{group,kind,leaf}"` e painel Sankey A em `grafana.json` (instant query `sum_over_time(screeps_cpu_path[$__range]) / scalar(count_over_time(screeps_cpu_sankey_head{field="ticks"}[$__range]))` em formato de tabela, refletindo a média do intervalo selecionado; grupo unificado `creeps`).

### Tranche B — energia Sankey

B1. `"0213B source accumulators: harvest, remote harvest, bought, terminal-in, reserve-out, other are summed per room per window"`.
B2. `"0213B sink accumulators: controller, creeps by purpose, build+repair, market sale, terminal-out, reserve-in, other"`.
    Destinos instrumentados por hooks e ledger: `controllers` (upgrades), `spawn` (spawning/renew), `towers` (attack/heal/repair),
    `build+repair` (construction/repair de creeps), `labs` (boosts de creep: 20 energia/parte), `factory` (commodities),
    `power spawn` (50 energia/power), `link loss` (3% de perda em transferEnergy), `market` (vendas), `to own rooms` (terminais),
    `fees` (taxas de terminal), `to reserve` (acúmulo de reserva), `other`.
    `reserveMode`: `"stock"` (delta de estoque direto) ou `"net"` (atribuição líquida de superávit/déficit, eliminando ruído de buffer slosh).
B3. `"0213B terminal pairs: sent and arrived are matched by transfer, fee = sent - arrived, each pair counted once at both ends"`
    (sem dupla contagem: a mesma energia aparece como destino "salas próprias" na origem e fonte "de salas próprias" no destino, e a conta global fecha).
B4. `"0213B reserve delta: storage+terminal stock change over the window is shown as 'to reserve'/'from reserve', never as income or spend"`.
B5. `"0213B residual: unaccounted = sources - sinks - reserveDelta - fees, published with its sign; the Sankey draws it as 'unaccounted'"`.
B6. `"0213B conservation: on a stubbed 3-room economy sources == sinks + reserve delta + residual"`.
B7. `"0213B paired window: ~14-tick window closes atomically, per-tick rates (÷ ticks) are published independent of window length"`.
B8. `"0213B persist: windows survive a heap reset, gap shows as coverage < 1 rather than zero flow"` (modelo da 0211, segmento via `planStore`).
B9. `"0213B cardinality: rooms ≤ owned rooms, remotes top-N + other, labels stable"`.
B10. `"0213B cost: span 'stats.energyFlow' recorded; accumulate-on-event, no per-tick room scan added"`.
B11. Exporter `screeps_energy_path{source,room,sink}` + painel Sankey B em `grafana.json` (instant query `sum_over_time(screeps_energy_path[$__range]) / scalar(count_over_time(screeps_energy_head{field="ticks"}[$__range]))` em formato de tabela, refletindo a média do intervalo selecionado).
B12. `"0213E stock accounting: buffer slosh in extensions, spawns, towers, labs, containers, links, factory, power spawn, nuker and ground piles/creep carry is accounted at window boundaries as 'to buffers'/'from buffers' with near-zero residual"`.
B13. `"0213E harvest audit: Creep.prototype.harvest ignores minerals/deposits, clamps multi-creep harvest to available source energy (up to 10/tick physical cap), and prevents double booking across stacked wrappers"`.

### Tranche C — ROI por atividade

C1. `"0213C activityId: creeps spawned for loot/remote/helper/home purpose get memory.activityId, stable for the activity's life"`.
C2. `"0213C costs: spawn, renew and boost cost accrue to the activity of the creep"` (corpo + renovação + minerais/energia de boost).
C3. `"0213C deliveries: a delivery event credits the activity once, at the home room, never at pickup and drop"`.
C4. `"0213C valuation: resources are valued by the market snapshot, unpriced resources are flagged and excluded from net, not valued at 0 silently"`.
C5. `"0213C cpu: raw CPU is attributed per activity; credits conversion only when stats.flows.roi.cpuCredits is set"`.
C6. `"0213C window and lifetime: both published; roi = (value - cost) / cost, null when cost is 0"`.
C7. `"0213C closed activities: kept in a bounded segment, oldest dropped first, never the running ones"`.
C8. `"0213C cardinality: top-N running + top-N closed + other, slot ids stable; no label churn per activityId"`.
C9. `"0213C persist: activities survive heap reset and global reset"`.
C10. `"0213C cost: span 'stats.activityRoi' recorded"`.
C11. Exporter `screeps_activity_{cost,value,roi,cpu}{activity,kind,room}` + tabela Grafana.

Fechamento (todas): `ROADMAP.md` linha 0213 com A/B/C, `ARCHITECTURE.md` (módulos e
chaves de `Memory.stats`), `grafana.json` no repo **e** dashboard vivo atualizado
pelo lead.

## Constitution check

- **§1 CPU:** A reaproveita o delta por creep que o medidor já calcula; não há
  segunda varredura de `Game.creeps` (usa `utils/census`). B é por evento (soma em
  acumuladores), sem `room.find` novo (usa `roomCache`). C acumula no evento. Cada
  tranche tem span próprio; meta de orçamento em `plan.md`.
- **§2 Memory:** só números pequenos publicados em `Memory.stats.*`; janelas
  longas e atividades encerradas em `RawMemory.segments` via `planStore`, como a
  0211. Orçamento por tranche em `plan.md`.
- **§3 Fail soft:** cada coletor roda sob `guard()`; payload corrupto ignorado e
  sobrescrito; segmento ilegível não bloqueia.
- **§4 Offline:** três arquivos de caso no smoke; reset de heap simulado como na 0211.
- **§6 Config:** `stats.flows.*` em `config.js`; N de top-N, janelas e flags não
  são literais.
- **§9:** não há cascata de gasto nova (somente leitura).

## Open questions

- Reconciliar âncoras `file:line` com os `result.md` do scout (ver nota no topo).
- Como o plugin `netsage-sankey-panel` lida com ciclos (energia "de salas
  próprias" ↔ "para salas próprias"): o plano usa nós distintos por lado
  (`src:` / `dst:`) para manter o grafo acíclico; validar no dashboard vivo.
- Taxa CPU→créditos (C5): sem fonte de preço oficial estável; fica opcional e
  desligada por padrão.
