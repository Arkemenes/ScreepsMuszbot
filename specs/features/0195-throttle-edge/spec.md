# 0195 — Throttle de role nunca pula creep na borda

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23: looter Kael Vaelor (vazio, ~690 de vida, missão W7N49 → W13N51)
"parado entre 2 mapas" em W9N49 (43,0)/(43,1) ↔ W9N50, highway vazia, sem
marca e borda aberta dos dois lados. Começava ticks em W9N49 (43,0) — só
possível chegando da W9N50. Um creep que cruza aparece no tile de saída; se não
sair dele no tick seguinte, o motor o devolve. `cpu.throttle` (ARK-235) roda
builder/upgrader/looter 1 tick a cada 2 abaixo da faixa full; a travessia
também leva 2 ticks, então a chegada caía sempre no tick pulado e o creep
voltava, para sempre.

## Desired outcome

Um creep de role com throttle que está num tile de borda (x/y 0 ou 49) roda
todo tick; fora da borda o throttle segue igual.

## Acceptance criteria

1. `"0195: a throttled creep standing on a room edge is never skipped, so it cannot be bounced back across"`
2. O teste existente do throttle (`cpu.throttle: builders run one tick in two...`) segue verde.

## Constitution check

- **CPU:** 4 comparações de coordenada por creep com throttle; roda a mais só
  nos ticks em que está na borda.
