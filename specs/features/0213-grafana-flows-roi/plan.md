# 0213 — Fluxos no Grafana: CPU, energia e ROI — Plan

Derivado de `spec.md`. Três tranches independentes: A → B → C (cada uma
entregável e revertível sozinha). **(confirmar no scout)** marca âncoras que
devem ser reconciliadas com os `result.md` do scout.

## Approach (comum)

1. O bot calcula, por janela fechada, um pequeno objeto de **arestas** já
   agregado (`{source, target, value}` em listas curtas) e o publica em
   `Memory.stats.*` — o `exporter.py` só traduz para gauges.
2. O `exporter.py` ganha uma função por tranche que emite gauges rotulados
   **dedicados** (`screeps_cpu_flow`, `screeps_energy_flow`,
   `screeps_activity_*`), fora do flattener genérico, com cardinalidade
   limitada (top-N + `other`, slots estáveis).
3. O Grafana usa o painel `netsage-sankey-panel` 1.1.4 com uma *instant query*
   por painel, transformada em tabela `source,target,value` (labels →
   colunas). Nós de lados distintos recebem prefixo (`src:`, `dst:`) para o
   grafo ser acíclico.
4. **Janela pareada:** cabeçalho, arestas e contagens saem do mesmo
   fechamento (um objeto, um `tick`), nunca de acumuladores lidos em momentos
   diferentes.
5. **Persistência entre resets** (B e C): igual à 0211 — `planStore` aloca o id
   de segmento por pseudo-chave (`stats.flows.energy.segmentKey`,
   `stats.flows.roi.segmentKey`), ativo só enquanto a restauração pende; lacuna
   aparece como `coverage`, nunca como fluxo zero.

## Tranche A — CPU Sankey

### Modules
| Path | Mudança |
|------|---------|
| `src/utils/cpuSankey.js` (novo) | vetor por tick (heap), janela de 100 ticks observados, folhas exclusivas, `Memory.stats.cpu.sankey` (publicado por `stats.js`). |
| `src/utils/cpuMeter.js` | já tem `creepRooms` e `roles` (verificado, `cpuMeter.js:5-9`). Novo grupo `operations` (CPU de creep por operação, só creeps que têm uma — é parte de `roles`/`modules.creep`, nunca somado a eles); `setTap(fn)` (escuta só `modules`/`structures`, `record`/`add`) e `scriptOf(tick)` (o `getUsed()` do `endTick`). |
| `src/main.js` | `guard("stats.cpuSankey", …)` é o primeiro guard do tick (só se `cpuSankey.enabled()`); no laço de creeps existente, `cpuSankey.enter(role, memory)` antes do throttle/role e `cpuSankey.creepDone(role, op, used)` com o delta que o laço já mede — nenhuma varredura nova de `Game.creeps`. |
| `src/utils/stats.js` | `hangSankey`: pendura a última janela fechada em `cpu.sankey` (e a carrega por cima do rebuild/reset); flag desligada remove. |
| `src/utils/config.js` | `stats.flows.cpu.{enabled:true, windowTicks:100, topOps:8, topManagers:8, instrumentation:[…]}`. |
| `exporter.py`, `grafana.json` | gauge `screeps_cpu_flow` e painel A (outro worker). `CPU_METER_GROUPS` do exporter pode ganhar `operations` (o flattener passa a emitir `cpu.meter.operations`; opcional). |
| `test/cpuSankeyCases.js` (novo) | casos A1–A10 (registrado em `test/smoke.js`). |

### Reconciliação com o scout (A) — tarefa 0.1
Âncoras conferidas contra `inputs/scout-cpu-flow.md` e o código (linhas da base antes da tranche):

| Âncora "confirmar no scout" | Resultado |
|------|------|
| nomes dos módulos e onde o delta por creep é gravado | `guard(label, …)` grava `modules.<label até ":">` (`meterKey`, `main.js:176-193`); o laço de creeps grava `modules.creep`, `roles.<role>`, `creepRooms.<home ‖ sala atual>` via `cpuMeter.batch()` com **um relógio por creep** (`main.js:408-455`; lap = delta desde a leitura anterior). O delta por creep é esse `used`: não há outro relógio. |
| operação/sala-alvo | **não existe** `memory.operation`/`activityId` ainda (scout). `looter.js:62,321`, `remoteMiner.js:56`, `remoteHauler.js:81`, `raider.js:41`, `pioneer.js:60`: `memory.targetRoom`; `reserver.js:36-41`: `mission` (reserve/claim/contest) + `targetRoom`; esquadrões (`defenderStriker`/`defenderMedic`/`squadDismantler`): `memory.squadId` → `Memory.squads[id].room` (`squad.js:537-546`); `scout.js`: `targetRoom` é waypoint (fora). |
| "Memory write" | não é medível (`RawMemory._parsed = Memory`, `memory.js:24`); `cpuAccounting` já infere o débito do bucket − script (`cpuAccounting.js:62`); o Sankey refaz a mesma observação por tick (janela própria de 100, a do accounting é 600) e publica o resíduo pós-script como **estimativa** `memEst`. |
| janelas | meter 60 ticks, accounting 600, Sankey 100: cada um fecha o seu; o Sankey **não** reaproveita o snapshot do meter (a janela difere e `cpuMeter.reset()` o zera); ele escuta `record`/`add` do meter por `setTap` e tem acumuladores próprios. |
| módulos × estruturas | `guard("rampart:…", …, "structures", "rampart")` grava o módulo `rampart` **e** `structures.rampart`: o Sankey ignora `structures.rampart`; o módulo agregado `structure` e `creep` não são managers. `traffic` (creeps sem logic de role + `traffic:trace/decay`) é manager. |
| população | contada por tick antes do throttle (`cpuTier.skip("role:…")`), com a mesma passagem de `Game.creeps` — `calls` do medidor não serve (throttling). |
| Resíduo do `endTick` | `endTick()` roda depois de `stats`; só `cpuReport` roda depois. O Sankey liga cada tick ao `getUsed()` do `endTick` (`scriptOf`), não a uma leitura própria. |

### Atribuição exclusiva
Árvore de folhas, cada unidade de CPU em **uma** folha:

```
total = limit (+ bucket) ─┬─ role groups (haulers, upgraders, miners, builders, …)  [creeps, cpu/creep]
                          ├─ operations ─ "<kind> <room>" (top-N) + other operations
                          ├─ managers  ─ subsistema (módulos guard, exceto os acima) + other
                          ├─ memory+instrumentation (span 'stats.*' + resíduo de Memory)
                          └─ other (total medido − soma das folhas, ≥ 0)
```

- Um creep de loot/remote/squad/reserve conta em **operations** (sala-alvo, ver
  reconciliação; `activityId` depois da C), e **não** também no role — a soma
  de folhas fecha no total (A1). Regra de precedência: operação > role.
- O módulo `creep` (que já contém o CPU dos creeps) e o módulo `structure`
  **não** entram como `managers`: o CPU de creep já está nos grupos de role e
  nas operações, e o de estruturas entra pelos tipos (`structures.<tipo>`,
  menos `rampart`, que já é o módulo `rampart`). Não há "o que sobra".
- Folha `memory+instrumentation` = módulos de `stats.flows.cpu.instrumentation`
  (stats, stats.cpuSankey, intentMeter, energyReport, labReport, terminalReport,
  memoryCleanup) + prelúdio do tick (`tick.prelude`, wrappers de Memory/profiler)
  + `memEst`. `tick.entry` (setup do motor/carga de módulos) fica em `other`.
- Por tick, `spent = max(script, medido) + pós-script`; `other = spent − folhas`
  (≥ 0 por construção: um guard tardio como `cpuReport` não estoura o total).
- Cabeçalho: `spent`, `limit`, `over` = média de `max(0, spent_tick − limit)`,
  `bucket` (no fechamento), `memEst` (A6).
- `memEst` = média por tick de `max(0, debitado − script)`, onde debitado =
  `limit + bucket − bucket do tick seguinte`: é o resíduo **pós-script** inteiro,
  rotulado estimativa — a serialização real não é observável.
- Custo medido: span `stats.cpuSankey` (o módulo do guard tem o mesmo nome) —
  vai para `memory+instrumentation`. O trabalho por creep (`enter`/`creepDone`)
  cai no lap do próprio creep (dentro de `modules.creep`/role) — viés conhecido.

### Formato publicado
```
Memory.stats.cpu.sankey = {
  at, ticks, from, to,
  head: { spent, limit, over, bucket, memEst },
  groups: [[nome, cpu, creeps]],          // creeps 0 para não-role
  ops:    [[kind, room, cpu]],            // top-N + ["other", "", cpu]
  mgrs:   [[subsistema, cpu]],            // top-N + ["other", cpu]
}
```
Tamanho esperado ≤ ~1.5 KB; substituído a cada fechamento (não cresce).
Detalhes (valores por tick, 3 casas): `groups` = roles por CPU decrescente (nome do role + `s`), depois
`operations` (creeps = população média das operações), `managers`, `memory+instrumentation`, `other`
(0 creeps); `sum(groups[i][1]) == head.spent`. `ticks` = ticks observados; `from..to` o intervalo de
jogo; `at` = tick do fechamento. Exemplo: `{at:1005,ticks:5,from:1000,to:1004,head:{spent:25,limit:20,over:5,bucket:4975,memEst:2},groups:[["haulers",4,4],["looters",0.3,1],["scouts",0.2,1],["builders",0,1],["operations",3.45,7],["managers",3.4,0],["memory+instrumentation",3.51,0],["other",10.14,0]],ops:[["remote","W7N42",1.8],["loot","W16N40",1],["squad","W5N5",0.4],["reserve","W7N42",0.25]],mgrs:[["spawn",1.5],["market",0.8],["tower",0.6],["link",0.3],["rampart",0.2]]}`.

### Budgets
- CPU: ≤ 0.05/tick médio (acumular = uma soma por creep já medido; fechar =
  ordenar ≤ 40 itens a cada 100 ticks). Medido por `stats.cpuSankey`. Por tick:
  `enter` + `creepDone` por creep (dois lookups em mapa), um `tap` por guard, uma dobra
  O(chaves) no início do tick; o fechamento (ordenação) é a cada `windowTicks`.
- Memory: ≤ 1.5 KB fixos.

## Tranche B — energia Sankey

### Modules
| Path | Mudança |
|------|---------|
| `src/utils/energyFlow.js` (novo) | acumuladores por sala (eventos), pares de terminal, delta de reserva, resíduo, fechamento de janela, `status()`. |
| `src/utils/energyFlowStore.js` (novo) | segmento (formato 0211 em colunas), poll/save/restore. |
| `src/utils/energyLedger.js` / `energyReport.js` | ganchos de evento já existentes alimentam os acumuladores (reconciliado com o scout: categorias de `energyLedger.tickCategories()`, harvest e entregas); sem segunda varredura. |
| `src/utils/terminalOps.js` | registra o par *enviado/chegou* na transferência (id do par; taxa = enviado − chegou). |
| `src/utils/stats.js` | publica `Memory.stats.economy.{rooms,transfers,head}`. |
| `src/utils/planStore.js` | pseudo-chave do segmento. |
| `src/utils/config.js` | `stats.flows.energy.{enabled:true, windowTicks:1000, sampleTicks:10, remotesTopN:6, persist.*}`. |
| `exporter.py`, `grafana.json` | `screeps_energy_flow` + painel B. |
| `test/energyFlowCases.js` (novo) | B1–B10. |

### Reconciliação com o scout (B) — tarefa 0.1
Âncoras conferidas contra `inputs/scout-energy-roi.md` e o código da base:

| Âncora "confirmar no scout" | Resultado |
|------|------|
| Gastos (spawn, renew, build, repair, upgrade, torres) | `energyLedger.js:42-53` define categorias; `:202` (`tickCategories(roomName)`) expõe o tick já finalizado por `energyLedger.finalize()`. `energyFlow` consome diretamente essas categorias sem recalcular nem varrer salas (`main.js:520`). |
| Controllers (upgrade) | `upgrade` de `energyLedger` é a energia consumida em upgrade. O progresso em `energyReport.js:246` mede progresso de GCL/RCL (que pode ser boostado); o Sankey foca no fluxo físico de energia consumida (`dst: controllers`). |
| Terminal entre salas próprias | `terminalOps.js:1453` (`settleSend`) e `:376` (`record`) registram transferências com `op.kind === "transfer"`. `op.sentAmount` e frete em `transactionEnergy`. Origem lança `to own rooms` (arrived) + `fees` (taxa); destino lança `from own rooms` (arrived); par pareado em `transfers: [[from, to, sent, arrived]]`. |
| Mercado (compras e vendas) | `terminalOps.js:376` (`record`) registra `kind: "buy"` e `"sell"`. Entram como `bought` (fonte) e `market` (destino) com taxas atribuídas a fees. |
| Harvest próprio e remoto | `Creep.prototype.harvest` é hookado em `energyLedger.js:153-161`; a produção é `workParts * 2` limitada pelo `source.energy`. Fontes locais alimentam `harvest` da sala própria; remotos (`remoteMiner`/`remoteHauler`) alimentam `remote <targetRoom>` para a sala home. |
| Reserva e residual | Reserva $R$ é `storage + terminal` (leitura no início e fim da janela de ~1000 ticks). $\Delta R > 0 \implies \text{to reserve} = \Delta R$; $\Delta R < 0 \implies \text{from reserve} = -\Delta R$. Resíduo $U = \text{sources} - \text{sinks} - \Delta R - \text{fees}$, publicado com sinal; Sankey desenha positivo como `dst: unaccounted` e negativo como `src: unaccounted` com magnitude positiva. |
| Persistência e segmento | `planStore.js` gerencia pseudo-chave `stats.flows.energy.persist.segmentKey` (`_energyFlow`) no mesmo padrão de `energyReportStore.js`. Janelas parciais e último fechamento persistem; lacuna após heap reset aparece como `coverage < 1`. |
| Plugin Sankey (netsage) | netsage-sankey-panel exige 1 linha por caminho completo (`screeps_energy_path{source, room, sink}` com prefixos únicos `src: ` e `dst: `); nó de sala no meio; divisão proporcional por sala preserva os totais de cada nó sem ciclos. |

### Fontes e destinos (nós)
- Fontes: `bought` (compras de energia), `harvest` (minas próprias), `remote
  <sala>` (top-N + other), `from own rooms` (terminal chegou), `from reserve`
  (estoque caiu), `other`.
- Salas (nó do meio): uma por sala própria, valor = trânsito; rótulo com hub e RCL.
- Destinos: `controllers`, `creeps: <finalidade>` (home, loot, remote, upgrader,
  builder…), `build+repair`, `market` (venda), `to own rooms` (terminal
  enviado), `to reserve`, `other`, `fees` (taxa de terminal).
- Resíduo: `unaccounted = sources − sinks − (to reserve − from reserve)` — o que
  não bateu. Mostrado sempre (B5); crescer é sinal de ponto de emissão faltando.

### Anti-dupla-contagem
- Terminal: o envio emite **um** evento de par; a origem lança `to own rooms`
  (enviado) e o destino `from own rooms` (chegou); a diferença vai para `fees`.
  A energia que entra por terminal **não** é recontada como harvest/compra.
- Reserva: variação de `storage+terminal` é lida **duas vezes** por janela
  (início e fim) e nunca é tratada como receita/gasto.
- Creep que carrega para o controller não gera evento de "creeps" *e* de
  "controllers": o evento é no ponto de consumo (upgrade/build/repair/spawn).

### Formato
```
Memory.stats.economy = {
  at, ticks, coverage,
  head: { in, reserve, ctrl, ctrlShare, unaccounted },
  rooms: { <sala>: { hub:0|1, rcl, src:[[nome,v]], dst:[[nome,v]] } },
  transfers: [[from, to, sent, arrived]],     // top-N + other
}
```
Segmento persistido: colunas por sala como na 0211 (`energyFlowStore`).

### Budgets
- CPU: por evento `O(1)`; fechamento a cada 100 ticks (parcial a cada
  `sampleTicks`); meta ≤ 0.1/tick. Span `stats.energyFlow`.
- Memory: `Memory.stats.economy` ≤ ~4 KB; segmento ≤ `stats.flows.energy.persist.maxBytes` (95 000), um segmento.

## Tranche C — ROI por atividade

### Modules
| Path | Mudança |
|------|---------|
| `src/utils/activity.js` (novo) | registro de atividades (`open`, `close`, `idFor(kind, room)`), custos, entregas, CPU, valoração, janela/vida. |
| `src/utils/activityStore.js` (novo) | segmento de atividades encerradas (limitado) + em curso. |
| `src/rooms/spawning.js` | grava `memory.activityId` ao spawnar creep de loot/remote/helper/home **(confirmar no scout: ponto de spawn e campos de memória por finalidade)**; reporta custo do corpo. |
| renovação e boost | custo de renovação (`spawn.renewCreep`) e de boost (minerais+energia por creep) creditados ao `activityId` do creep. |
| entrega | evento de entrega em casa (`transfer/drop` no storage/terminal da sala-home) credita o `activityId` **uma vez**, no depósito, não no coletar. |
| `src/utils/purchaseCost.js` / `resourcePolicy.js` | fonte de valoração: snapshot de mercado (preço de venda do recurso); sem preço → `unpriced` (flag + fora do líquido). |
| `src/utils/config.js` | `stats.flows.roi.{enabled:true, topRunning:8, topClosed:8, closedMax:40, cpuCredits:null, persist.*}`. |
| `exporter.py`, `grafana.json` | `screeps_activity_*` + tabela. |
| `test/activityRoiCases.js` (novo) | C1–C10. |

### Reconciliação com o scout (C) — tarefa 0.1
Âncoras conferidas contra `inputs/scout-energy-roi.md` e o código da base:

| Âncora "confirmar no scout" | Resultado |
|------|------|
| Ponto de spawn e campos de memória por finalidade | Ponto central de spawn: `spawnAffordable` em `src/rooms/spawning.js:421` (`spawn.spawnCreep`). `picked.memory` recebe `memory.activityId` estável gerado por `activity.idForCreep(picked.memory, room.name)` antes do spawn real. Spawns com `dryRun: true` (linha 403) são ignorados. Role looter: `targetRoom: loot.room`, `lootId: loot.id` (`looter.js:371-375`); remotes (`remoteMiner`/`remoteHauler`): `targetRoom: target` (`remoteMiner.js:151`, `remoteHauler.js:181`); helper: `home: target` (sala beneficiária), `mother: room.name` (sala pagadora) (`helper.js:97-100`); finalidades domésticas: `home: room.name, role: type`. |
| Custos de corpo, renovação e boost | Reaproveitamento do gancho de `spawnCreep` existente em `energyFlow.js:456` para debitar custo do corpo à atividade sem duplicação de wrapper; `renewCreep` (`energyFlow.js:492`) debita renovação; `StructureLab.prototype.boostCreep` (`energyFlow.js:339`) debita minerais + energia por parte boostada. |
| Entrega em casa | `Creep.prototype.transfer` hookado; entrega creditada apenas quando o destino é estrutura da sala `home` do creep com `activityId` (nunca no saque/pickup ou drop em salas remotas/trânsito). Idempotência por creep e tick (`curTickTransfers`). |
| Valoração e unpriced | Snapshot de mercado em `src/utils/market.js:371` (`market.snapshot()`). Recursos sem preço no snapshot são adicionados à lista `unpriced` e seu valor é excluído do lucro líquido (`net`), nunca avaliado silenciosamente como 0. |
| CPU por atividade | CPU bruto medido no laço de creeps existente em `main.js:454-460` (`used = now - lap`) e atribuído por `activity.recordCpu`, sem nova varredura de `Game.creeps`. Conversão para créditos apenas se `stats.flows.roi.cpuCredits` estiver configurado. |
| Segmento e persistência | `activityStore.js` gerencia segmento limitado (`_activityRoi`) para atividades encerradas (teto `closedMax`, mais antigas descartadas primeiro, nunca as em curso) e em andamento, coordenado via `planStore.js` sob as regras de 10 segmentos ativos/escritos. |

### Modelo
```
activity = { id, kind: "loot"|"remote"|"helper"|"home:<purpose>", room, home,
             openedAt, closedAt?,
             cost:  { spawn, renew, boost, cpu },       // créditos-equivalente + cpu bruto
             gain:  { <resource>: amount },              // entregue em casa
             value, unpriced:[<resource>], win:{…}, life:{…} }
```
- `roi = (value − cost) / cost` (null se `cost == 0`); `cost` em créditos;
  CPU bruto é publicado ao lado, convertido só se `cpuCredits` setado.
- Dupla contagem: um recurso coletado pelo creep A e entregue pelo creep B só
  conta no depósito; um creep sem `activityId` não credita nada (evita atribuir
  tudo a "other" sem querer).
- Valoração: preço do snapshot vigente na entrega, congelado no evento; recurso
  sem preço soma em `unpriced`, nunca em 0 silencioso.
- Encerramento: atividade fecha quando o último creep morre e nenhum depósito
  chega por `closeIdleTicks`; vai para o segmento de encerradas (limitado a
  `closedMax`, mais antiga sai primeiro).

### Budgets
- CPU: custos e entregas por evento; fechamento de janela barato; meta ≤ 0.05/tick. Span `stats.activityRoi`.
- Memory: só números pequenos no `Memory.stats.activities` (top-N); atividades em curso/encerradas no segmento (≤ ~40 KB).

## Exporter e Grafana (todas)

- `exporter.py`: funções `emit_cpu_flow`, `emit_energy_flow`, `emit_activities`;
  rótulos `source`, `target`, `kind`, `room`, `activity`; valores já
  normalizados por tick. Sem labels de alta cardinalidade (nada com
  `activityId` cru: usar slot `slot=1..N` + `kind`+`room`).
- `grafana.json` (repo): três painéis (`netsage-sankey-panel` ×2 + tabela) com
  *instant query* e transformação para colunas `source,target,value`. O lead
  aplica o JSON no dashboard vivo (o usuário aplica exporter/Grafana à mão: só
  notificar, não esperar — ver memória do projeto).
- Container `python:3.12-slim`: sem novas dependências (usa o que o exporter já importa).

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Dupla contagem (CPU de creep em role e em operação; energia de terminal nos dois lados) | precedência explícita operação > role; módulos reduzidos pelo que os creeps já contaram; um evento por par de terminal; testes de conservação A1/B6. |
| *Label churn* no Prometheus (activityId, salas de remota efêmeras) | top-N + `other`; slots estáveis; `kind`+`room` como labels, nunca o id cru. |
| Sankey com ciclo (salas se enviando energia) | nós distintos por lado (`src:`/`dst:`). |
| Resíduo grande (ponto de emissão faltando) | resíduo sempre desenhado; critério B6 em economia stubada; alarme visual no painel. |
| Janela desparelhada entre cabeçalho e arestas | um único objeto fechado (A4/B7). |
| Custo da instrumentação | span por tranche, flags separadas, rollback por flag. |
| Estimativa de "Memory write" lida como medida | rótulo `estimate`, texto no painel. |
| Dependência de plugin comunitário | painel degrada para tabela; dados continuam em gauges. |
| Limite de 10 chaves em `RawMemory.segments` | mesmo mecanismo da 0211 (`planStore` libera slot, restore só enquanto pendente). |

## Rollback

Flags `stats.flows.{cpu,energy,roi}.enabled = false` (independentes): o bot
para de acumular/publicar e o exporter emite gauges vazios. Segmentos antigos
podem ser apagados com `RawMemory.segments[<id>] = ""`. O painel Grafana volta
ao JSON anterior pelo histórico de versões do dashboard.
