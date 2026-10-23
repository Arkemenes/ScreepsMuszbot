# 0189 — Looter coleta no caminho — Tasks

Plano: `looting.wayPile` decide; `roles/looter.js` `wayPickup` chama
`take()` antes de `travel()` / `lootRelay.walk()` quando vazio ou com espaço.

- [x] 1. `looting.wayPile` + `loot.wayPickupRange` `(AC3)`
  - verify: `node --check src/rooms/looting.js`
- [x] 2. `wayPickup` na ida 0184 e nos elos vazios da 0187 `(AC1, AC2)`
  - verify: `"0189: a looter heading out takes a tombstone it passes"` · `"0189: an empty looter on the way takes nearby floor loot, never far off nor in its own room"`
- [x] 3. Bundle `dist/main.js`; ROADMAP → done (local)

## Notes

- Stubs de sala da corrente 0187 no smoke ganharam `find` (salas visíveis,
  como no jogo).
