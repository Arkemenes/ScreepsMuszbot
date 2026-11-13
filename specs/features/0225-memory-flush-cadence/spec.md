# 0225 — Gravar a Memory 1 tick em N

- **Status:** done (local)
- **Owner:** usuário (pedido 2026-11-13, ARK-358)
- **Created:** 2026-11-13

## Problem

O limite é de 20 CPU e a demanda real fica em ~19,2 na faixa `low` e 20–22,4 na `normal`
(ARK-358). `utils/memory.js` entrega a `Memory` ao engine em todo tick
(`RawMemory._parsed = Memory`) e o engine a serializa depois do loop: 187 KB custam
~1,75 CPU/tick, dentro do resíduo pós-script de 1,97 medido pelo bucket.

O objeto vivo já fica no heap entre ticks. A gravação por tick só serve para sobreviver a
um reset global.

## Desired outcome

A `Memory` é entregue ao engine 1 tick em `memory.flushEvery` (padrão 5). Nos demais o
engine não serializa nada. As ações cujo registro não pode se perder gravam no próprio
tick. O resíduo pós-script cai ~1,4 CPU/tick.

## In scope

- `utils/memoryFlush.js`: cadência (`due`), pedido explícito (`request`) e pedido por
  intent (`intent(key)`, lista em `memory.flushIntents`).
- `utils/memory.js`: grava só quando `due`; carimba `Memory.flushedAt`; nos outros ticks
  limpa `RawMemory._parsed`.
- Tick pulado (o script não rodou em `tick + 1`): o heap é mais novo que o gravado. O
  heap é mantido quando `flushedAt` gravado é igual ao do heap; se outro global gravou no
  intervalo, vale o gravado. Nos dois casos o tick grava.
- `utils/intentMeter.js`: todo intent OK passa por `memoryFlush.intent`. Padrão:
  `spawn.spawnCreep`, `terminal.send`, `nuker.launchNuke`, `controller.activateSafeMode`,
  `controller.unclaim`, `creep.claimController`, `lab.boostCreep`, `lab.unboostCreep`.
- `utils/terminalOps.js`: `deal`, `createOrder`, `cancelOrder`, `extendOrder` e
  `changeOrderPrice` aceitos pedem a gravação.
- Rollback: `Memory.settings.memory.flushEvery = 1`.
- Emenda da constituição §2 (a gravação deixa de ser por tick).

## Out of scope

- Migrar `rooms`, `terminalOps.operations` e `craft` para segmentos (item 1 original da
  ARK-358). Com a cadência, o ganho restante é ~0,2 CPU/tick.
- Gravar antes de um deploy: o reset global não avisa.

## Risco aceito

Um reset global perde até `flushEvery − 1` ticks de mudanças na `Memory` que não passaram
por um dos gatilhos: estado de creeps volta até 4 ticks, contadores e ledgers perdem até
4 ticks. Edição pela aba Memory do cliente já era sobrescrita pelo heap antes desta spec.

## Acceptance criteria

Strings de assertion em `test/smoke.js`:

- [x] `0225: Memory is handed to the engine once per flushEvery`
- [x] `0225: a spawn or market action forces the flush on its tick`
- [x] `0225: flushEvery 1 keeps the per-tick flush`
- [x] `0225: a skipped tick keeps the newer heap Memory when nobody else wrote`
- [x] `0225: a Memory written by another global replaces the heap copy`

Medição ao vivo depois do deploy: `cpu.accounting.residual` (Prometheus) com queda de pelo
menos 1,0 CPU/tick numa janela de 600 ticks.

## Constitution check

§1: antes/depois pelo resíduo do bucket. §2: emendada, a gravação passa a ser por
cadência. §4: assertions acima. §6: `memory.flushEvery` e `memory.flushIntents` em config.
