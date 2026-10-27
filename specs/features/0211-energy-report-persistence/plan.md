# 0211 — energyReport persistence — Plan

Derivado de `spec.md`.

## Approach

`energyReport` continua dono dos anéis em heap. Um módulo novo,
`energyReportStore`, só sabe codificar/decodificar e guardar o estado de
persistência (id do segmento ligado, restore resolvido, último save). No fim de
cada `observe()`, `persist()` (i) enquanto o restore não resolveu, pergunta ao
store se o segmento já está legível e funde os blocos restaurados *antes* dos
blocos vivos, e (ii) quando um bloco fecha e já passaram `saveTicks`, grava os
blocos completos da janela.

O id do segmento não é fixo: não existe id livre (histórico de mercado usa
0..9, planos 10..99). `planStore` aloca o id sob a pseudo-chave
`energyReport.persist.segmentKey` (`_energyReport`) no mesmo mapa
`Memory.planSegments`, então planos e relatório nunca colidem, e entrega o id ao
store com `bindSegment()` a cada `activate()` (que roda antes do `observe()`
no tick). No `setActiveSegments`, a ordem é: histórico de mercado, planos das
salas próprias, **relatório**, demais planos. O teto de 10 ativos continua o
mesmo: com 8 salas e uma página de histórico em hidratação o relatório fica de
fora por alguns ticks (o restore espera, até `restoreWaitTicks`), nunca um plano.

## Modules

### New

| Path | Responsibility |
|------|----------------|
| `src/utils/energyReportStore.js` | `encode`/`decode` (formato v1 em colunas), escada de tamanho, `poll` (restore), `due`/`save`, `status`, `wipe`/`reset`. |
| `test/energyReportPersistCases.js` | casos da feature (ver AC). |

### Changed

| Path | Change |
|------|--------|
| `src/utils/energyReport.js` | `persist()` + `mergeRestored()` no fim de `observe()` (span `energyReport.persist`); `resetHeap()` (o que um reset global faz) vs `reset()` (apaga também o persistido); relógio que volta apaga o persistido. |
| `src/utils/planStore.js` | `activate()` aloca o id da pseudo-chave, liga o store (`bindSegment`) e o inclui no `setActiveSegments` só enquanto a restauração está pendente (logo após a raiz do histórico); depois libera o slot. Um `save()` adiado (dez chaves já presentes) faz a ativação seguinte deixar um slot livre. Planos de salas não próprias só pedem slot até entrar no heap. |
| `src/utils/config.js` | bloco `energyReport.persist.*`. |
| `test/smoke.js` | registra `energyReportPersistCases`. |

`src/main.js` não muda: `planStore.activate` e `energyReport.observe` já estão
sob `guard()`.

## Data shapes

Segmento (JSON, versão 1):

```
{ v:1, k:"energyReport", tick, bs, cat:[...], role:[...], rsn:[...], uk:[...],
  rooms: { <sala>: { t, st:[Δstored], pr:[Δprogress], w:[...], wa:[...],
                     lv:[i,level,...], pt:[i,progressTotal,...],
                     sp:[0|[cat,valor,...]], ro:[0|[role,vivo,agindo,...]],
                     up:[0|[ok,off,fault,[[role,campos...]],[razão,n,...]]],
                     n?:[i,n,...], g?:[i,gap,...] } } }
```

- `cat`/`role`/`rsn`/`uk` são dicionários escritos uma vez; as linhas usam índices.
- `t` é o início do primeiro bloco; `n` e `g` são exceções esparsas a "bloco de
  `bs` ticks, contíguo ao anterior". O `last` de um bloco é `t + n - 1`.
- Só blocos completos (o bloco aberto, a cauda do anel com `n < sampleTicks`, não vai).
- Floats arredondados a 1e-3; campos zero omitidos (cauda de cada linha cortada).
- Heap (não persistido): `boundId`, `state` (resolved, since, lastSave, saves, bytes…).
- Config: `energyReport.persist.{enabled:true, segmentKey:"_energyReport",
  saveTicks:30, maxBytes:95000, restoreWaitTicks:30}`.

Restore: `poll(now)` devolve `null` enquanto `RawMemory.segments[id] === undefined`
(segmento ainda não ativo); `""` = vazio; payload inválido → `ignored` (sobrescrito
no próximo save). Os blocos restaurados só entram se `last > now - windowTicks`,
`last <= now`, `last < início do primeiro bloco vivo` e a sala é nossa agora.
Nada é gravado antes do restore resolver; depois de `restoreWaitTicks` sem leitura
ele resolve como `unreadable` e passa a gravar.

Escada de tamanho (acima de `maxBytes`): blocos mais velhos que 600/300/150 ticks
viram grupos contíguos de ≤ 50/100/150 ticks (somas exatas; `stored`/progresso do
primeiro tick); se ainda não couber, corta os blocos mais antigos de todas as
salas juntos (`truncated`).

## How it satisfies the constitution

- **CPU:** blocos fechados são imutáveis; a serialização é uma passada de colunas
  por save (a cada `saveTicks`=30 ticks, só no fechamento de bloco). Entre saves o
  custo é `poll` (até resolver) + um laço sobre as caudas dos anéis. Span
  `energyReport.persist` no `cpuMeter`.
- **Memory:** só um inteiro em `Memory.planSegments._energyReport`; o dado em
  `RawMemory.segments[id]`, lido uma vez por reset.
- **Fail-soft:** ver `spec.md`; `observe()` está sob `guard`.
- **Offline test:** `RawMemory` stubado por caso; reset de heap simulado por
  `resetHeap()`; ids de histórico de mercado stubados (`activeSegmentIds`).

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Mais de 8 salas próprias + hidratação do histórico: relatório fora do conjunto ativo. | Vem depois dos planos das salas próprias de propósito; restore espera `restoreWaitTicks`; fica registrado em `status().outcome === "unreadable"`. |
| Escrita em segmento não ativo se o motor exigir ativo. | A escrita não exige segmento ativo, só que a união (ativos + destino) fique em até dez chaves: `save()` confere e adia (mesmo padrão de `marketHistoryStore`), e `planStore.activate()` abre o slot no tick seguinte. |
| Payload cresce além de 100 KB com salas ricas. | Escada de agrupamento + corte dos mais antigos; `status()` expõe `bytes/level/truncated`. |
| `Memory.planSegments` apagado: id muda. | Payload no id antigo fica órfão (inofensivo; `planStore` valida a tag da sala); novo id começa vazio. |
| Janela mais grossa nas bordas após agrupamento. | Só afeta blocos > 150–600 ticks atrás; erro de borda ≤ span do grupo (≤ 100 ticks no pior caso); some quando o bloco sai da janela. |

## Rollback

`Memory.settings.energyReport.persist.enabled = false` (ou `energyReport.enabled`):
`planStore` deixa de alocar/ativar o segmento e `energyReport` volta a ser só
heap, como antes. O segmento antigo pode ser apagado com
`RawMemory.segments[<id>] = ""`.
