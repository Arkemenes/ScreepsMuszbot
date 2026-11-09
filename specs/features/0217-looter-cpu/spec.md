# 0217 — CPU dos looters em rotas longas

- **Status:** done
- **Owner:** Arkemenes
- **Created:** 2026-11-09

## Problem

Medição ao vivo de 2026-11-09 (ARK-344), janela de 60 ticks, com 6 looters em rota
de 8 ou mais salas: `looter` 3,06 de CPU por tick e `towerDrainer` 0,40. O uso total
foi a 25–27 com limite de 20, e o bucket caiu de cerca de 9.400 para cerca de 4.500.

`routing.moveFallback` soma 1,94 e `move.native` 1,80, sendo este aninhado naquele.
Cerca de 0,27 por chamada é `moveTo` com caminho em cache. Desses, 0,2 é o custo fixo
de CPU de toda ação aceita pelo engine, e `creep.move` paga o mesmo. Sobram cerca de
0,07 por chamada que seriam reduzíveis, em uma das áreas mais sensíveis do código
(0089/0090). Essa troca **não** faz parte desta feature.

O restante, cerca de 1,1 por tick, é trabalho fora do movimento: re-checagens
invalidadas a cada troca de sala e a varredura de `wayPile` em toda sala de trânsito.

A folga de CPU sem saque é quase zero, então nenhum ajuste fino sozinho impede o
bucket de cair. O bot só limita looters abaixo de 1000 de bucket.

## Desired outcome

Cada looter em trânsito custa menos, e com o bucket abaixo de 3000 o bot deixa de
repor looters além de um por missão, até o bucket se recuperar.

## In scope

1. `looting.wayPile`: varredura por sala em heap. Sala sem nada elegível não é varrida
   de novo por `loot.wayPickupIdleTicks` (10), compartilhado entre os looters.
2. `looter.deliveryDestination` e `headroom`: o memo deixa de ser invalidado só por
   trocar de sala. Os TTLs existentes continuam valendo, e o memo de entrega continua
   rechecando a capacidade do destino.
3. `looting.candidates`: com `cpuTier.band()` igual a `low` ou `critical`, o limite por
   missão vira `loot.maxHaulersLowBucket` (1). Looters já em campo continuam.

## Out of scope

- Trocar `moveTo` por `creep.move` em trânsito, ou qualquer mudança em `routing.js`.
- Mudar corpo dos looters, sala mãe ou o relay.

## Acceptance criteria

1. The smoke test asserts `0217: a room with nothing eligible is not scanned again within wayPickupIdleTicks`.
2. The smoke test asserts `0217: a room scan is shared and new loot is seen after the idle window`.
3. The smoke test asserts `0217: a delivery pick and headroom survive a room change within their TTL`.
4. The smoke test asserts `0217: a low bucket limits each mission to maxHaulersLowBucket and a normal bucket restores maxHaulers`.
5. Em jogo: `looter` por creep menor que o valor de referência de 0,51 por tick, com
   antes e depois publicados na ARK-344.

## Constitution check

- **CPU (1):** menos varreduras e re-checagens; degrada abaixo de 3000 de bucket.
- **Memory (2):** nada novo em Memory; caches no heap.
- **Testável offline (4):** critérios 1–4 no `test/smoke.js`.
- **Config (6):** `loot.wayPickupIdleTicks`, `loot.maxHaulersLowBucket`.
