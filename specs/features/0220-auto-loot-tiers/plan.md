# 0220 — Plan

## Módulos

- `src/rooms/autoLoot.js`: dividir `sample()` em `survey()` e `watch()`; extrair de
  `estimate()` o modelo de custo compartilhado com `breakEven()`.
- `src/utils/config.js`: bloco `autoLoot` (`surveyTicks`, `watchTicks`,
  `maxWatched`, `observeEvery`). `sampleTicks` sai; `maxSampleGap` passa a valer
  dentro do watch e deve ser ≥ `2 × watchTicks`.
- `test/smoke.js`: reescrever o bloco 0219 que assume amostragem de 60 ticks.

## Dados

`Memory.autoLoot = { candidates: { room: [idleSince, sampledAt, owner, breakEven,
mother, surveyedAt] }, watch: [room, ...] }`. Decisões seguem no heap.

## Fluxo

`observe()`: sai se a faixa for `low`/`critical` ou se ainda não passou
`observeEvery`. Escolhe primeiro uma sala do watch vencida, depois a linha de
survey mais antiga vencida.

`tick()`: sala visível é processada conforme a camada. `watch` só lê
`energyEquivalent` e atividade do dono; `survey` também recalcula o break-even.

## Riscos

- Uma sala visível por outro motivo (scout, observer) não pode contar como
  amostra fora do prazo. O prazo da camada segue valendo.
- Sem preços no survey: mantém o break-even anterior; sem anterior, não entra em
  watch.
