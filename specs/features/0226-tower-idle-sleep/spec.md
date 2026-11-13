# 0226 — Torres ociosas dormem

- **Status:** done (local)
- **Owner:** usuário (pedido 2026-11-13, ARK-358)
- **Created:** 2026-11-13

## Problem

`structures/tower.js` custa 0,96 CPU/tick para 21 torres (Prometheus, 2026-11-13) com as
salas em paz. Cada torre refaz em todo tick a busca de hostil, de creep ferido e de alvo
de reparo, e quase sempre não acha nada: os intents de torre somam menos de 0,1 CPU/tick.

## Desired outcome

Uma torre que não achou nada para fazer pula as varreduras por `tower.idleSleepTicks`
(padrão 5). A defesa não atrasa: hostil visto pela intel acorda a torre no mesmo tick.

## In scope

- `structures/tower.js`: `sleepUntil` por id de torre, no heap. Dorme só quem passou pelas
  três buscas sem alvo. Acorda no fim do prazo, ou quando `Memory.rooms[sala].enemies > 0`
  ou `defenseActive` (a intel atualiza os dois em todo tick nas salas próprias, antes das
  estruturas).
- `tower.idleSleepTicks` em config; 0 ou 1 desliga.

## Out of scope

- Torre que parou no limite de reparo em paz (`tower.peaceRepairPerRoom`): já sai cedo.
- Mudar prioridades de alvo ou de reparo.

## Atraso aceito

Cura de creep ferido sem hostil na sala e reparo novo esperam até 4 ticks. Mudança de
faixa de CPU que libera reparo não crítico também.

## Acceptance criteria

Strings de assertion em `test/smoke.js`:

- [x] `0226: an idle tower skips its scans for idleSleepTicks`
- [x] `0226: a hostile seen by intel wakes a sleeping tower at once`
- [x] `0226: idleSleepTicks 0 keeps the per-tick scan`

Medição ao vivo depois do deploy: `cpu.meter.structures.avg{span="tower"}` abaixo de 0,6.
Medido em 2026-11-13: 0,96 → 0,43 CPU/tick.

## Constitution check

§1: antes/depois pelo span `tower`. §2: estado no heap, nada na Memory. §4: assertions
acima. §6: `tower.idleSleepTicks` em config.
