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
| `src/utils/cpuSankey.js` (novo) | fecha a janela de 100 ticks, monta folhas exclusivas e publica `Memory.stats.cpu.sankey`. |
| `src/utils/cpuMeter.js` | já tem `creepRooms` e `roles` (verificado, `cpuMeter.js:5-9`). Adiciona o grupo `operations` (CPU de creep por operação/sala-alvo) e expõe o delta por creep ao Sankey. |
| `src/main.js` | `guard()` já mede cada subsistema e grava `modules`/`roles` (verificado, `main.js:180-193`); aqui só se registra o coletor do Sankey sob `guard("stats.cpuSankey")`. |
| `src/utils/config.js` | `stats.flows.cpu.{enabled:true, windowTicks:100, topOps:8, topManagers:8}`. |
| `exporter.py`, `grafana.json` | gauge `screeps_cpu_flow` e painel A. |
| `test/cpuSankeyCases.js` (novo) | casos A1–A10. |

### Atribuição exclusiva
Árvore de folhas, cada unidade de CPU em **uma** folha:

```
total = limit (+ bucket) ─┬─ role groups (haulers, upgraders, miners, builders, …)  [creeps, cpu/creep]
                          ├─ operations ─ "<kind> <room>" (top-N) + other operations
                          ├─ managers  ─ subsistema (módulos guard, exceto os acima) + other
                          ├─ memory+instrumentation (span 'stats.*' + resíduo de Memory)
                          └─ other (total medido − soma das folhas, ≥ 0)
```

- Um creep de loot/remote/helper conta em **operations** (chave
  `activityId` ou `memory.home`/sala-alvo), e **não** também no role — a soma
  de folhas fecha no total (A1). Regra de precedência: operação > role.
- Módulos que já contêm o CPU dos creeps (o módulo `creeps` do `guard`)
  entram como `managers` só pelo que **sobra** depois de descontar os creeps
  atribuídos (evita contar duas vezes). **(confirmar no scout: nomes dos
  módulos e onde o delta por creep é gravado.)**
- Cabeçalho: `spent`, `limit`, `overLimit = max(0, spent − limit)`, `bucket`,
  `memoryWriteEstimate` (A6).
- "Memory write" = `Game.cpu.getUsed()` no fim do `loop` − soma medida, rotulado
  estimativa: a serialização real acontece depois do script e não é observável.

### Formato publicado
```
Memory.stats.cpu.sankey = {
  at, ticks, from, to,
  head: { spent, limit, over, bucket, memEst },
  groups: [[nome, cpu, creeps]],          // creeps 0 para não-role
  ops:    [[kind, room, cpu]],            // top-N + ["other"]
  mgrs:   [[subsistema, cpu]],            // top-N + ["other"]
}
```
Tamanho esperado ≤ ~1.5 KB; substituído a cada fechamento (não cresce).

### Budgets
- CPU: ≤ 0.05/tick médio (acumular = uma soma por creep já medido; fechar =
  ordenar ≤ 40 itens a cada 100 ticks). Medido por `stats.cpuSankey`.
- Memory: ≤ 1.5 KB fixos.

## Tranche B — energia Sankey

### Modules
| Path | Mudança |
|------|---------|
| `src/utils/energyFlow.js` (novo) | acumuladores por sala (eventos), pares de terminal, delta de reserva, resíduo, fechamento de janela, `status()`. |
| `src/utils/energyFlowStore.js` (novo) | segmento (formato 0211 em colunas), poll/save/restore. |
| `src/utils/energyLedger.js` / `energyReport.js` | ganchos de evento já existentes alimentam os acumuladores **(confirmar no scout: pontos exatos de emissão de harvest, deliver, spawn, build, repair, market)**; sem segunda varredura. |
| `src/utils/terminalOps.js` | registra o par *enviado/chegou* na transferência (id do par; taxa = enviado − chegou). |
| `src/utils/stats.js` | publica `Memory.stats.economy.{rooms,transfers,head}`. |
| `src/utils/planStore.js` | pseudo-chave do segmento. |
| `src/utils/config.js` | `stats.flows.energy.{enabled:true, windowTicks:1000, sampleTicks:10, remotesTopN:6, persist.*}`. |
| `exporter.py`, `grafana.json` | `screeps_energy_flow` + painel B. |
| `test/energyFlowCases.js` (novo) | B1–B10. |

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
