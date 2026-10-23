# 0192 — Vizinha de sala minha nunca é beco sem saída compartilhado

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23: 3 looters (missão W7N49 → W13N51) parados ~1000 ticks em
W7N49, e os 2 helpers da 0191 recém-nascidos com o mesmo destino de saída.
W7N49 só tem saídas a oeste (W8N49) e leste (W6N49); norte e sul são parede.
`Memory.rooms.W8N49.routeDeadEndUntil` = 83836425 e `W6N49` = 83834618
(marca compartilhada da 0076, 10000 ticks). Com as duas saídas em `Infinity`
no grafo (`selectGraphRoute`), `moveToRoom` devolve `ERR_NO_PATH` antes de
qualquer `moveTo` e nenhum creep sai de W7N49. A 0078 já protegia a sala
própria; a vizinha que é a única passagem não estava protegida.

Depois do `clearRouteDeadEnd`, W8N49 foi marcada de novo
(`[routing] W8N49 confirmed a route dead end`), mas a sala é toda transitável
(terreno conectado entre as saídas leste, oeste e norte; sem estruturas). Causa:
um looter vazio no fim da vida alternava destino na fronteira — em W8N49
`mustHeadHome` (medido da sala onde está até a entrega mais próxima, 1 sala)
mandava voltar; em casa (0 salas) mandava sair de novo. O rastro
W7N49→W8N49→W7N49→W8N49 é o padrão de `isBouncing`, que culpa a sala atual.
O rastro (`_routeTrail`) não era zerado quando o destino mudava.

## Desired outcome

Uma sala com saída para uma sala minha nunca é marcada nem lida como beco sem
saída compartilhado; uma marca existente nela é apagada na primeira leitura
(desbloqueia sozinho depois do deploy). Armadilha real ali continua tratada
por creep (`_routeAvoid` / recuo da 0063).

## In scope

- `routing.bordersMine(roomName)` (`mapExits.exits` + `remotes.isMine` /
  controller visível).
- `isKnownDeadEnd`: falso e apaga a marca para sala vizinha de sala minha.
- `markDeadEnd`: não marca sala vizinha de sala minha.
- `moveToRoom`: destino novo zera `_routeTrail` junto com `_routeStack`.
- `roles/looter.js` `tripTooLong`: looter vazio sem vida para ir ao alvo e
  voltar para casa (`loot.ticksPerHop` × hops + `loot.returnMargin`) se recicla
  em vez de sair.

## Out of scope

- Descobrir por que W8N49/W6N49 foram marcadas (a consequência fica impossível).

## Acceptance criteria

1. `"0192: a room's only exit marked as a dead end no longer isolates it"`
2. `"0192: a room next to one of mine is never marked a dead end; one further out still is"`
3. `"0192: a creep flipping between two destinations across a border marks no dead end"`
4. `"0192: an empty looter without life for the round trip retires instead of heading out"`
5. In-game: looters e helpers saem de W7N49 após o deploy (ou após
   `clearRouteDeadEnd("W8N49")` / `clearRouteDeadEnd("W6N49")` no console).

## Constitution check

- **CPU:** `bordersMine` só roda quando a sala tem marca; saídas vêm do heap.
- **Memory:** só apaga uma chave existente.
- **Fail soft:** remove um bloqueio global; o recuo por creep continua.
