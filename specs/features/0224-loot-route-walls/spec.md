# 0224 — Caminho dos looters checa muralhas de salas vistas depois da busca

- **Status:** done (local)
- **Owner:** usuário (relato 2026-11-12)
- **Created:** 2026-11-12

## Problem

Ao vivo em 2026-11-12, tick ~84231760: quatro looters vazios estavam em fila em
W5N48, de (29,46) a (32,43), parados havia ~1000 ticks. Uma looter com 900 de energia
estava em (19,48), indo e voltando entre W5N48 e W5N47. W5N48 tem `constructedWall`
em y=47, de x=19 a 28 e em x=15.

Causa: a busca da rota compartilhada (`lootRelay.searchPath`, 0221) só conhece
estruturas de salas visíveis naquele tick (`routing.knownStructureMatrix`). A busca
do tick 84189914 foi feita sem visão de W5N48, e o caminho atravessou a muralha.
O plano vale 1500 ticks (`loot.relayRepathTicks`). O fallback de travamento
(`routeStuckTicks`/`routeFallbackTicks`) leva o creep para outro lado por 10 ticks,
e depois o `step` o puxa de volta ao tile do caminho junto à muralha, sem fim.
O vai e vem na borda vem do `nearestIndex`: em empate de distância, ele escolhe
o menor índice, que fica do lado da missão. Aqui esse tile era o de saída (20,49),
e pisar nele joga o creep para W5N47.

O laço também custa CPU: o role `looter` estava em 2,27 CPU/tick com 6 creeps.

## Solution

Em `src/rooms/lootRelay.js`:

1. `blockedByStructure(plan)`: na primeira vez que uma sala do plano fica visível,
   confere se algum tile do caminho nela tem estrutura bloqueante. A regra é a de
   `OBSTACLE_OBJECT_TYPES` e rampart alheio não público. Havendo bloqueio, o plano
   é revogado (`routeNotes` estado `blocked`, com `blockedRoom`) e uma nova busca
   pode rodar, agora com a sala visível. Cada plano confere cada sala uma vez só
   (`plan.checked`).
2. `knownObstacles` (heap): os tiles bloqueantes vistos ficam guardados por sala.
   `withKnownObstacles` os marca com 255 na matriz de buscas feitas sem visão da
   sala, para a muralha não voltar ao caminho no próximo repath.
3. `nearestIndex(plan, pos, ahead)`: um tile de saída custa +1 de distância, e o
   empate é decidido na direção da viagem (`step` passa +1 indo ao depósito e -1
   indo à missão).

## Acceptance

Smoke, `0224: ...`:

- um plano cujas salas não mostram muralha é mantido;
- uma muralha no caminho de uma sala que ficou visível revoga o plano e busca de novo;
- uma busca seguinte sem visão mantém a muralha vista (custo 255);
- uma looter carregada fora do caminho volta à frente, nunca por um tile de saída.

Ao vivo: os looters de W5N48 saem da fila depois do deploy, e
`Memory.stats.autoLoot.routes` mostra `blocked` seguido de `found`.
