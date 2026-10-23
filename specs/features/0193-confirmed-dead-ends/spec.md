# 0193 — Beco sem saída só marcado quando a sala confirma

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

A marca compartilhada da 0076 (`Memory.rooms[x].routeDeadEndUntil`, 10000 ticks)
era gravada por heurística: 2 ticks de `ERR_NO_PATH` ou o padrão de vai-e-vem
(`isBouncing`) bastavam para culpar a sala onde o creep estava. Live
2026-10-23: W8N49, W6N49 e W10N48 — todas abertas (W8N49 conferida por
flood-fill: entrada leste chega às saídas oeste e norte, sem estruturas) —
foram marcadas, cortando corredores inteiros; o usuário pediu que a marcação
incorreta seja corrigida. Além disso, um `defenderStriker` (squad
`squad83829322-2`) que marcou W10N48 ficou preso na borda dela: as funções de
custo (`avoidCostCallback`, `hopCostCallback`, `roomCallback` de
`computeRealRoute`) bloqueavam também a sala onde o creep está, e o caminho de
recuo saía vazio (`_move.path: ""`).

## Desired outcome

Só um beco de verdade é compartilhado; a sala onde o creep está nunca vira
parede no cálculo dele; as marcas antigas podem ser limpas de uma vez.

## In scope

- `routing.confirmsDeadEnd(creep)`: flood-fill da posição do creep sobre
  terreno + estruturas que bloqueiam (rampart só passa se meu ou público). Se
  alcança saída para uma sala diferente da anterior no `_routeStack`, não é
  beco: `retreatFrom` não chama `markDeadEnd` (o creep evita sozinho,
  `_routeAvoid`).
- `avoidCostCallback`, `hopCostCallback`, `computeRealRoute.roomCallback`: a
  sala atual sempre usa `travelMatrix` (marcas = "não entrar", nunca "não sair").
- Console `clearRouteDeadEnds()`.

## Out of scope

- Revalidar marcas antigas automaticamente (sem visão das salas).

## Acceptance criteria

1. `"0193: a creep stalled in a room with open exits avoids it alone - no shared dead-end mark"`
2. `"0193: a real cul-de-sac (its only reachable exit leads back) is still shared as a dead end"`
3. `"0193: the room a creep stands in is never walled off for its own way out (a marked room still is for others)"`
4. `"0193: clearRouteDeadEnds() drops every shared mark at once"`
5. Teste da 0076 (`WMazeRoom`) segue marcando — agora com terreno de bolsão
   fechado de verdade.

## Constitution check

- **CPU:** flood-fill ≤ 2500 tiles só no momento raro do recuo.
- **Memory:** menos marcas; nada novo.
- **Fail soft:** sem terreno/saídas → não marca (o creep evita sozinho).
