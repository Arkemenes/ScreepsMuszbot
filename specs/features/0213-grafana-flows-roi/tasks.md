# 0213 — Fluxos no Grafana: CPU, energia e ROI — Tasks

Ordenadas por tranche; cada tranche é entregável sozinha. Cada tarefa termina
num check. `(A1…)` referencia `spec.md`. Checks de código: `node --check` nos
arquivos tocados · `node test/smoke.js "$(pwd)"` · `npx grunt` (lead). Workers
não fazem deploy nem consultas à API do Screeps (lead).

## Tranche 0 — antes de tudo

- [x] 0.1 Reconciliar `spec.md`/`plan.md` com os `result.md` do scout (âncoras `file:line` marcadas "confirmar no scout"); status → `ready`/`planned`.
  - **Tranches A, B e C: feitas** (reconciliação de A, B e C no `plan.md`).
  - Reconciliação C: spawn central em `spawning.js:421` com `memory.activityId` via `activity.idForCreep(mem, room.name)` para looter (`loot.room`/`loot.id`), remoteMiner/Hauler (`targetRoom`), helper (`mother`/`targetRoom`), home (`room`/`purpose`); dryRun ignorado. Custos de corpo, renew e boost reutilizam hooks em `energyFlow.js:456,492,339` sem duplo envelopamento. Entregas creditadas em `Creep.prototype.transfer` apenas na sala home com idempotência por creep/tick. Valoração via `market.snapshot()` com unpriced excluído de net. CPU bruto em `main.js:454-460` via `recordCpu`. Persistência em segmento limitado `_activityRoi` via `planStore.js`.
  - verify: revisão do lead
- [ ] 0.2 Linha 0213 (A/B/C) no `ROADMAP.md` (status `spec`).
  - verify: leitura

## Tranche A — CPU Sankey

- [x] A.1 Config `stats.flows.cpu.*` em `src/utils/config.js`. (escrito; `node --check` a rodar pelo lead)
  - verify: `node --check src/utils/config.js`
- [x] A.2 `cpuMeter`: grupo `operations` + delta por creep exposto; `src/utils/cpuSankey.js` (folhas exclusivas com grupo unificado `creeps`, janela de 14 ticks ~ 1 min, cabeçalho, estimativa de Memory write). `(A1–A7)`
  - verify: `node --check` · smoke `"0213A exclusive attribution: …"`, `"0213A operations: …"`, `"0213A paired window: …"`
- [x] A.3 Publicar `Memory.stats.cpu.sankey` sob `guard("stats.cpuSankey")` em `src/main.js` (+ `hangSankey` em `src/utils/stats.js`); span de custo; flag desligada publica nada. `(A8–A10)` (escrito; smoke a rodar pelo lead)
  - verify: `node --check src/main.js` · smoke `"0213A cost: …"`, `"0213A disabled: …"`
- [x] A.4 `test/cpuSankeyCases.js` + registro em `test/smoke.js`. `(A1–A10)` (escrito; smoke a rodar pelo lead)
  - verify: smoke verde, 0 FAIL
- [x] A.5 `exporter.py`: `screeps_cpu_path{group,kind,leaf}` (intent 0.2/acao vs logica otimizavel, grupo unificado `creeps`) (+ cabeçalho `screeps_cpu_sankey_head`). `(A11)`
  - verify: `python -m py_compile exporter.py` · lead confere `/metrics`
- [x] A.6 `grafana.json`: painel Sankey A ("CPU — para onde vai", instant query `sum_over_time/count_over_time` no `$__range` → colunas group, kind, leaf, value; descrição atualizada; header panel 361 mantido). Lead aplica no dashboard vivo.
  - [x] A.6.1 Paridade CPU (P2/P3): Header com spent/limit (361), memEst (364), over (365), bucket/10000 (366); Sankeys por role (367) e por sala (368); tabela de roles e grupos com CPU/tick, creeps e CPU/creep (362). Médias de $__range em todos os painéis.
  - verify: JSON válido · painel renderiza no Grafana vivo
- [ ] A.7 `npx grunt`; `ROADMAP.md` 0213A → done; `ARCHITECTURE.md` (chave `stats.cpu.sankey`).
- [ ] A.8 Ao vivo (uma consulta, `node tools/screeps-api.js memory stats.cpu.sankey`): soma das folhas = gasto; `spent` próximo do medidor existente; custo do span `stats.cpuSankey` pequeno.

## Tranche B — energia Sankey

- [x] B.1 Config `stats.flows.energy.*` (inclui `persist.*`).
  - verify: `node --check src/utils/config.js`
- [x] B.2 `src/utils/energyFlow.js`: acumuladores por sala (fontes/destinos), ganchos de evento e categorias de ledger nos pontos de emissão (harvest, deliver, spawn, upgrade, build/repair, market, towers, link loss, labs, powerSpawn, factory, nuker; suporte a `reserveMode` stock/net). `(B1, B2, B10)`
  - verify: `node --check` · smoke `"0213B source accumulators: …"`, `"0213B sink accumulators: …"`
- [x] B.3 Pares de terminal em `terminalOps.js` (id do par, enviado/chegou/taxa). `(B3)`
  - verify: smoke `"0213B terminal pairs: …"`
- [x] B.4 Delta de reserva, resíduo e fechamento atômico da janela (janela de 14 ticks ~ 1 min); `Memory.stats.economy`. `(B4–B7)`
  - verify: smoke `"0213B reserve delta: …"`, `"0213B residual: …"`, `"0213B conservation: …"`, `"0213B paired window: …"`
- [x] B.5 `src/utils/energyFlowStore.js` + pseudo-chave no `planStore`; restauração com lacuna como `coverage`. `(B8)`
  - verify: `node --check` · smoke `"0213B persist: …"`
- [x] B.6 Cardinalidade (remotas top-N + other, rótulos estáveis). `(B9)`
  - verify: smoke `"0213B cardinality: …"`
- [x] B.7 `test/energyFlowCases.js` + registro em `test/smoke.js` (inclui testes de hooks automáticos, fluxos conhecidos com resíduo zero e reserveMode net).
  - verify: smoke verde, 0 FAIL
- [x] B.8 `exporter.py`: `screeps_energy_path{source,room,sink}`, `screeps_energy_head`, `screeps_energy_transfer{from,to,phase}`. `(B11)`
  - verify: `python -m py_compile exporter.py`
- [x] B.9 `grafana.json`: painel Sankey B ("Energia — de onde vem e para onde vai", netsage-sankey-panel, instant query `sum_over_time/count_over_time` no `$__range`). Lead aplica no dashboard vivo.
  - [x] B.9.1 Paridade Energia (P1/P4): Header com in (369), net reserve (370), ctrl/ctrlShare (371), resíduo/incerteza (372), terminal (373); Sankey B (363) com rótulos de sala "W7N41 · hub" / "W9N43 · RCL7" via join PromQL label_join/group_left. Médias de $__range em todos os painéis.
- [ ] B.10 `npx grunt`; `ROADMAP.md`/`ARCHITECTURE.md` (módulos novos, `stats.economy`, segmento) — pelo lead.
- [ ] B.11 Ao vivo: `unaccounted` pequeno em relação ao fluxo; `coverage >= 0.9` volta em poucos ticks depois do próximo deploy; conferir terminal enviado vs chegou — pelo lead.
- [x] B.12 Auditoria e paridade de estoques/buffers e colheita: buffer slosh em extensões/spawns/torres/labs/containers/links/factory/power spawn/nuker/dropped/creep carry contabilizado nas bordas da janela como 'to buffers'/'from buffers' sem novos room.find; gancho de Creep.prototype.harvest ignora minerais/depósitos, respeita limite físico do Source (10/tick) e previne dupla contagem por empilhamento de wrappers; conservação com resíduo quase zero. `(B12, B13)`
  - verify: `node --check src/utils/energyFlow.js` · smoke `"0213E audit: …"`

## Tranche C — ROI por atividade

- [x] C.1 Config `stats.flows.roi.*`.
  - verify: `node --check src/utils/config.js`
- [x] C.2 `src/utils/activity.js`: registro, `idFor`, abrir/fechar, custos, entregas, valoração, janela e vida. `(C3–C6)`
  - verify: `node --check` · smoke `"0213C deliveries: …"`, `"0213C valuation: …"`, `"0213C window and lifetime: …"`
- [x] C.3 `memory.activityId` no spawn (loot/remote/helper/home) e custos de spawn/renovação/boost. `(C1, C2)`
  - verify: `node --check src/rooms/spawning.js` e demais · smoke `"0213C activityId: …"`, `"0213C costs: …"`
- [x] C.4 CPU por atividade (bruto; conversão só com `cpuCredits`). `(C5)`
  - verify: smoke `"0213C cpu: …"`
- [x] C.5 `src/utils/activityStore.js`: atividades encerradas num segmento limitado + em curso; `planStore`. `(C7, C9)`
  - verify: smoke `"0213C closed activities: …"`, `"0213C persist: …"`
- [x] C.6 Cardinalidade (top-N, slots estáveis, sem label por `activityId`). `(C8)`
  - verify: smoke `"0213C cardinality: …"`
- [x] C.7 `test/activityRoiCases.js` + registro em `test/smoke.js`; span `stats.activityRoi`. `(C10)`
  - verify: smoke verde, 0 FAIL
- [x] C.8 `exporter.py`: `screeps_activity_{cost,value,roi,cpu}{slot,kind,room,scope}` (`scope` = window|life), `screeps_activity_info{slot,id,status,home,unpriced}`, `screeps_activity_unpriced{slot,scope}`; slots estáveis (`run_1..N`, `close_1..N`, `other`), supressão de ROI nulo, limpeza de séries obsoletas e skip de `activities` no flattener genérico. `(C11)`
  - verify: `python -m py_compile exporter.py`
- [x] C.9 `grafana.json`: seção/linha "ROI por atividade" com stat panel 374 (ROI consolidado e lucro líquido das atividades running) e tabela 375 (1 linha por slot, colunas de atividade, tipo, sala alvo, status, custos, valores, lucro líquido, ROI janela e vida com coloração verde/vermelho, CPU janela e vida, recursos sem preço com flag/lista, ordenada por Valor de Vida decrescente via outer join nos slots e médias em $__range). Lead aplica no dashboard vivo.
  - verify: `python -c "import json;json.load(open('grafana.json',encoding='utf-8'))"` · sem sobreposição de gridPos
- [ ] C.10 `npx grunt`; `ROADMAP.md`/`ARCHITECTURE.md`.
- [ ] C.11 Ao vivo: um loot real aparece com custo, entrega e ROI coerentes com o `energyLedger`/mercado.

## Notes

- Exporter e Grafana: o lead faz o deploy do container `python:3.12-slim`; o usuário aplica `exporter.py`/`grafana.json` à mão — notificar, não esperar (memória do projeto).
- Consultas à API do Screeps ficam com o lead (rate limit compartilhado); workers: "sem rede/API".
- Ordem sugerida de entrega: A (menor risco, reaproveita o medidor) → B → C (depende do `activityId` e dos eventos de B para custo de energia).
- Esta spec foi escrita sem acesso aos `result.md` do scout: reconciliar a tarefa 0.1 antes de implementar.
