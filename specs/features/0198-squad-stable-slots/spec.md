# 0198 — Squad sem troca de lugar

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23 (prints do usuário): o squad de 4 na sala perigosa fica
trocando de posição entre si (2x2, diagonal, coluna) sem avançar.

Causas em `utils/squad.js` (modo tático, `advance` depois de `ensureDecision`):

1. `slotsFor` dava os slots aos seguidores pela **ordem fixa do roster**. A
   coluna muda de orientação a cada mudança de direção do líder, e a formatura
   alterna block↔column conforme o terreno. A cada mudança o slot de cada
   seguidor podia ficar do outro lado do squad: eles se cruzavam, se
   bloqueavam, e o líder esperava (`formed` falso) até o timeout de 5 ticks.
2. O seguidor fora do slot mirava o slot em volta da posição **atual** do
   líder. No tick em que o líder anda, chegava sempre um passo atrasado.
3. A uma tile do slot, `moveTo` trata o colega que está nele como obstáculo
   e contorna, mesmo que o colega esteja saindo no mesmo tick.

## Desired outcome

- `assignSlots`: quando a formatura (e, na coluna, a direção) muda, os slots são
  distribuídos por distância (menor soma de alcance entre as ≤6 permutações de
  3 seguidores; empate mantém a ordem anterior) e mantidos em
  `squad.slotOrder` até a próxima mudança.
- No tick de passo, o atrasado mira o slot em volta da próxima tile do líder.
- A uma tile do alvo, o seguidor usa `move(direção)`; mais longe, `moveTo`.

## Acceptance criteria

1. `"0198: followers keep the slot they stand on, so the formed squad steps in lockstep instead of swapping"`
2. `"0198: the slot assignment is kept while the shape stays the same"`
3. `"0198: a straggler on a step tick heads for its slot around the leader's next tile"`
4. Testes de squad existentes (formed, shapeFits, reforma, lockstep, 0178) verdes.

## Constitution check

- **CPU:** a atribuição roda só quando a formatura muda (≤6 permutações × 3
  distâncias); `move()` a uma tile é mais barato que `moveTo`.
- **Memory:** `slotKey` (string curta) e `slotOrder` (ids) por squad.
