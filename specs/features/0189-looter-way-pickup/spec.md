# 0189 — Looter coleta no caminho

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Pedido do usuário (2026-10-23): quando um looter morre, o tombstone fica com a
carga dele; recursos no chão e tombstones no trajeto também ficam para trás.
O looter que está indo buscar saque passa ao lado e segue até a sala alvo,
desperdiçando parte da ida.

## Desired outcome

Um looter com espaço livre, a caminho do saque, pega primeiro o que está no
chão por perto (drop, tombstone, ruína) e depois continua a viagem. Se encher,
entrega pelo fluxo normal (0184 ou corrente 0187).

## In scope

- `looting.wayPile(creep)`: drops/tombstones/ruínas com `lootResource`, a até
  `loot.wayPickupRange` (10) tiles por range, fora de rampart hostil; o que
  decai primeiro (0169), depois o mais perto.
- Só fora da sala alvo (lá `collect()` já cobre) e fora de salas próprias
  (lá é o salvage dos haulers).
- Ida do fluxo 0184 e elos vazios da corrente 0187 (andando para o início do
  trecho ou para a sala alvo).

## Out of scope

- Desvio na volta carregada (TTL/`mustHeadHome` continuam como estão).
- Estruturas em salas de trânsito.
- Pausa por perigo na sala de trânsito (a 0182 já cancela a ≤50% HP).

## Acceptance criteria

1. The smoke test asserts `"0189: a looter heading out takes a tombstone it passes"`.
2. The smoke test asserts `"0189: an empty looter on the way takes nearby floor loot, never far off nor in its own room"`.
3. `loot.wayPickupRange: 0` desliga.

## Constitution check

- **CPU:** listas do `roomCache` (já por tick) + range; nenhum pathfinding novo.
- **Memory:** nada novo.
- **Fail soft:** sem pilha elegível, o looter só viaja como antes.

## Open questions

- Nenhuma.
