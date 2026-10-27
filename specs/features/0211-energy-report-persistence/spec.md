# 0211 — energyReport persistence

- **Status:** planned
- **Owner:** agente (Alethe worker)
- **Created:** 2026-10-27

## Problem

`src/utils/energyReport.js` guarda os anéis de blocos (`energyReport.sampleTicks`
= 10 ticks por bloco, janela `energyReport.windowTicks` = 1500) só no heap.
Todo deploy reseta o heap, então a janela recomeça em 1 tick. Evidência ao vivo
(2026-10-27): `observedTicks` foi de 1 para 121 em dois minutos e
`persistent.lastGlobalReset` coincidia com o tick do deploy.

`energyReport.context()` exige `coverage >= energyReport.minCoverage` (0.9).
Resultado: por ~1350 ticks depois de cada deploy
`boostBreakeven.actionEvidence()` devolve `null` e `buildContext` falha com
`no-action-evidence`; com vários deploys por dia nenhum boost de builder foi
aplicado. A atribuição de upgrade (0209), a readiness (0157, `subwindowRates`),
`upgraderDemand` e `onDemandPopulation` (`energyReport-coverage`) leem os
mesmos anéis e sofrem igual.

## Desired outcome

Um reset de heap só perde os ticks que de fato não foram observados. Os
blocos completos são gravados num segmento de `RawMemory` e restaurados no
primeiro `observe()` depois do reset; os ticks entre o último bloco gravado e o
primeiro tick vivo aparecem como lacuna real (`coverage`, `gapTicks`), nunca
como atividade zero. Um deploy curto mantém `coverage >= 0.9` e a evidência
de builder deixa de se perder.

## In scope

- Módulo `src/utils/energyReportStore.js`: serializa os anéis (só blocos
  completos, colunas por sala, campos zero omitidos) em UM segmento, com
  `version`; restaura com dedupe por tick inicial de bloco.
- Alocação do id do segmento por `planStore` (pseudo-chave
  `energyReport.persist.segmentKey` no mapa `Memory.planSegments`) e inclusão
  no `setActiveSegments` sem tirar o lugar de plano, histórico de mercado ou
  de qualquer outro usuário. O segmento só fica ativo enquanto a restauração está
  pendente (leitura); depois disso o slot é devolvido, e a gravação respeita o
  limite de dez chaves em `RawMemory.segments` por tick (revisão 2026-10-27).
- Limite de tamanho: payload ≤ `energyReport.persist.maxBytes`; acima disso o
  histórico antigo é agrupado (blocos de 50/100/150 ticks) e só depois os blocos
  mais antigos são descartados ("os mais novos que cabem").
- Config `energyReport.persist.*` (flag `enabled`, default `true`).
- Span `energyReport.persist` no `cpuMeter`.
- `test/energyReportPersistCases.js` registrado em `test/smoke.js`.

## Out of scope

- Persistir `energyLedger` (a janela do ledger tem seu próprio ciclo).
- Mudar o formato dos blocos vivos ou os consumidores de `report()`.
- Expor o estado no Grafana/`exporter.py` (o `energyReportPersistStatus()`
  de console basta; o lead decide a exposição).
- Reidratar salas que não são mais nossas.

## Acceptance criteria

Strings em inglês/código são as assertions de `test/energyReportPersistCases.js`.

1. `"0211 round trip: complete blocks come back identical (gaps, short block, missing controller), the open tail is not persisted"`
2. `"0211 reset mid-window: prior blocks are restored, only the unobserved ticks are missing"` — e `gapTicks` conta exatamente os ticks não observados
   (`"0211 reset mid-window: the ticks between the last persisted block and the first live one show as gapTicks"`).
3. `"0211 reset mid-window: spend, utilization and upgrade attribution of restored blocks count like live ones, no zero activity in the gap"`
   e `"0211 readiness: subwindow coverage shows the gap, rates of restored subwindows are kept"`.
4. `"0211 late restore: blocks arriving after live ones are merged without double counting"`,
   `"0211 late restore: nothing is saved over a segment that has not been read yet"` e
   `"0211 dedupe: a restored block that overlaps the live ring is dropped, not counted twice"`.
5. `"0211 coverage: after a short reset the full window still answers context()"` e
   `"0211 boost: actionEvidence keeps its builder evidence across the reset (no no-action-evidence for ~1350 ticks)"`;
   o controle `"0211 control: persist.enabled = false restarts the window as before"`.
6. `"0211 fail soft: a corrupt segment is ignored and overwritten by the next save"` (idem `version`, `foreign`) e
   `"0211 fail soft: a segment that never becomes readable stops blocking saves after restoreWaitTicks"`.
7. `"0211 size: 8 rooms x 151 blocks fit one segment"` (≤ 95000 caracteres, janela inteira coberta, totais exatos) e
   `"0211 size: over the bound the oldest history is coarsened or dropped, never the newest"`.
8. `"0211 save cadence: one serialization per saveTicks, not per tick"`.
9. `"0211 segments: while the restore is pending the active set holds market history's root and every city plan, plus the report"`,
   `"0211 segments: the report never displaces an owned room's plan or the market history pages"` e
   `"0211 segments: energyReport.persist.enabled = false requests no segment"`.

Correções da revisão independente (2026-10-27):

10. Nunca mais de dez chaves em `RawMemory.segments` ao fim do tick: `save()` não grava (nem serializa) quando o segmento do relatório não está entre os presentes e já há dez; marca `deferred`, `due()` fica verdadeiro, e `planStore.activate()` libera um slot no tick seguinte (primeiro a página de histórico em hidratação, depois planos já no heap; nunca um plano próprio ainda não lido) até a gravação caber. Vale também quando a restauração termina por `restoreWaitTicks`. Enquanto a restauração está pendente o relatório ocupa o slot da página de histórico (que espera uns ticks), não o de um plano. (`"0211 segments: with ten segments already present a save is deferred and never writes an eleventh key"`, `"... a deferred save frees one slot (the history page first), no owned plan is dropped"`, `"... the deferred save lands on the next tick as the tenth key"`, `"... a pending restore takes the slot of the hydrating history page, never an owned plan's"`)
11. O relatório não retém slot ativo depois de hidratado, e planos de salas que não são nossas deixam de disputar slots assim que estão no heap (segmentos conhecidos vazios por último): oito planos próprios + raiz do histórico deixam o décimo slot para um plano de preview, sem exclusão permanente. (`"0211 segments: after the restore the report no longer holds an active slot"`, `"... eight owned plans + root leave the tenth slot to a preview plan, not to the report"`, `"... a preview segment known to be empty does not starve the next plan"`, `"... a preview plan already in the heap releases its slot to the next one"`)

## Constitution check

- **§1 CPU:** a serialização roda no máximo uma vez por `saveTicks` (30) e só
  quando um bloco fecha; o resto do tick é uma comparação. Medido pelo span
  `energyReport.persist`.
- **§2 Memory:** nada novo em `Memory` além de uma chave no mapa
  `Memory.planSegments` (um inteiro); o dado grande fica em `RawMemory.segments`
  (no máximo dez chaves por tick, ver critério 10).
- **§3 Fail soft:** `observe()` já roda em `guard("energyReport")`; payload
  corrupto/de outra versão é ignorado e sobrescrito; segmento ilegível por
  `restoreWaitTicks` deixa de bloquear a gravação; coluna de sala inconsistente
  descarta só essa sala.
- **§4 Offline:** `test/energyReportPersistCases.js` simula o reset com
  `energyReport.resetHeap()` mantendo o segmento.
- **§6 Config:** `energyReport.persist.*` em `src/utils/config.js`.
- **§9:** não há cascata de gasto aqui.

## Open questions

- `minCoverage` continua 0.9: com persistência um deploy custa só o seu
  intervalo real (≤ `saveTicks` + o tempo de deploy), ~3% de 1500 ticks.
  Se vários deploys caírem dentro de uma mesma janela a cobertura soma as
  lacunas e pode voltar a cair abaixo de 0.9 — é o comportamento correto.
