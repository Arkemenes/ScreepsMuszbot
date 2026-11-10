# 0221 — Rota compartilhada por missão para os looters

- **Status:** done (local)
- **Owner:** usuário (pedido 2026-11-10)
- **Created:** 2026-11-10

## Problem

Medido em 2026-11-10 (12h): o role `looter` custa 1,27 CPU/tick com 1,9 looters,
~0,67 por creep, contra 0,15 de um miner. Spans que surgiram com o loot:
`routing.moveFallback` 0,43 (1,68 chamadas/tick), `move.native` 0,39,
`routing.graphRoute` 0,24 (1,38 chamadas/tick), `routing.graphSearch` 0,16. Pico de
4,6 CPU em um tick.

Causas no código:

- `roles/looter.js travel()` caminha em modo incremental: um `creep.moveTo` nativo
  por tick e uma busca nova a cada sala ou expiração.
- `headroom()` e `deliveryDestination()` chamam `tripHops`, que chama
  `routing.findRoute`, para cada sala própria (8) a cada verificação.
- A rota é calculada por looter, embora a mãe e o destino sejam os mesmos.
- O plano compartilhado de `rooms/lootRelay.js` só existe com relay ativo e bucket
  ≥ `loot.relayMinBucket` (3000). Com 1 looter por missão na faixa `low`, nunca roda.

## Desired outcome

Uma busca de caminho por missão, compartilhada por todos os looters dela, nos dois
sentidos. Andar custa uma consulta de índice mais o intent. Vida útil e entrega não
consultam rotas enquanto o plano é válido. **As missões continuam em qualquer faixa
do bucket.**

Meta: script do `looter` abaixo de 0,35 CPU/tick por creep em trânsito.

## In scope

- Plano por missão em `rooms/lootRelay.js`, reaproveitando `searchPath`/`newPlan`
  (heap), disponível também sem relay e com um só looter.
- Busca limitada por missão: uma a cada `loot.relayRepathTicks`, com o `retryAt`
  existente. A busca é permitida em qualquer faixa, sujeita a uma reserva de CPU do
  tick (`loot.routeMinTickCpu`).
- Passo por índice: `pos.getDirectionTo(path[i ± 1])` e `creep.move(dir)`, sem
  `moveByPath` nem cópia do array.
- Fora do caminho: `moveTo` para o ponto mais próximo do plano. Sem plano, cai no
  `routing.travelToRoom` atual.
- Creep parado: depois de `loot.routeStuckTicks` (3) sem mudar de posição, cede ao
  fallback por `loot.routeFallbackTicks` (10). A mesma regra cobre bloqueio por
  outro creep.
- `headroom()`: com plano válido e o creep sobre ele, usa passos restantes em vez
  de `tripHops`.
- Entrega: se o destino do plano ainda tem capacidade para a carga, usa-o direto.
  Sem capacidade, cai em `looting.deliveryDestination`.
- Invalidação pelas chaves atuais (`towerDrain.transitKey`,
  `transitSafety.restrictionKey`) e quando a missão termina.

## Out of scope

- Regras de spawn, número de looters e faixas de bucket.
- Decisão de alvos (0220).
- Protocolo do relay com vários looters, além de usar o mesmo plano.

## Acceptance criteria

Strings de assertion em `test/smoke.js`:

- [ ] `0221: two looters of one mission share a single path search`
- [ ] `0221: a looter on the plan moves by index without calling moveTo`
- [ ] `0221: the plan is used in both directions`
- [ ] `0221: headroom uses remaining steps without calling findRoute`
- [ ] `0221: delivery uses the plan destination while it has capacity`
- [ ] `0221: a full plan destination falls back to deliveryDestination`
- [ ] `0221: a looter stuck for routeStuckTicks falls back to travelToRoom`
- [ ] `0221: a transit policy change invalidates the plan`
- [ ] `0221: a mission keeps walking in the low and critical bands`
- [ ] `0221: no plan falls back to travelToRoom`

Medição ao vivo depois do deploy: `roles.looter` por chamada abaixo de 0,35;
`routing.graphRoute` e `routing.moveFallback` abaixo de 0,1 CPU/tick cada.

## Constitution check

§1 e §7: uma busca por missão em vez de uma por creep, com antes/depois medido.
§2: o plano fica no heap; a Memory não cresce. §3: fallback para o caminho atual em
qualquer falha. §4 com as assertions acima. §5: o plano fica em `rooms/`, o role só
executa. §6: tudo em config.
