# 0221 — Plan

## Módulos

- `src/rooms/lootRelay.js`: expor `routeFor(loot)` (cria ou devolve o plano, sem
  exigir relay nem `relayMinBucket`), `step(creep, plan, towardMission)` e
  `stepsLeft(plan, creep, towardMission)`. O relay existente passa a usar o mesmo
  plano; `canSearch` ganha o caminho sem gate de bucket para `routeFor`.
- `src/roles/looter.js`: `travel()`, `headroom()` e `deliveryDestination()` consultam
  o plano primeiro.
- `src/utils/config.js`: bloco `loot` (`routeStuckTicks`, `routeFallbackTicks`,
  `routeMinTickCpu`).
- `test/smoke.js`: assertions da spec, depois dos blocos de loot existentes.

## Dados (heap)

`plan = { path, index, destId, policyKey, ... }`, já existente. `path[0]` está na
sala da missão e o último ponto perto do destino. Rumo à missão é índice decrescente.
Estado de creep parado fica em um `Map` de heap por nome, com limpeza periódica.

## Riscos

- Fronteira entre salas: os tiles de saída ficam contíguos no índice. A direção usa
  `getDirectionTo` entre salas, que considera coordenadas de mundo.
- Reset de heap: o plano some e cada missão refaz uma busca. O `retryAt` limita.
- Sala de entrega diferente da mãe: nesse caso segue o fluxo atual, sem plano.
