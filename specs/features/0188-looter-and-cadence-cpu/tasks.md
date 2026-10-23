# 0188 — CPU de looters, saque de batalha e cadência de terminal/craft — Tasks

- [x] 1. `roomDistance` no heap com TTL `(AC1)`
  - verify: `node --check src/rooms/remotes.js` · `"0188: roomDistance reuses the route across ticks"`
- [x] 2. Looter: alvo de coleta no heap; `lootablePiles`/`looters` por tick `(AC2, AC3)`
  - verify: `"0188: a looter keeps its pile instead of re-searching"` · `"0188: an emptied pile is replaced at once"`
- [x] 3. `battlefieldLootJob` por sala/tick + cache do vazio `(AC4, AC5)`
  - verify: `"0188: battlefieldLoot is computed once per room"` · `"0188: an empty battlefieldLoot scan is reused"`
- [x] 4. `terminalOps.tickInterval` 10 `(AC6)` — `craft.policyTickInterval` descartado (ver Notes)
  - verify: smoke verde
- [x] 5. Bundle `dist/main.js`; ROADMAP → done (local)

## Notes

- Craft: a asserção ARK-128 `"per-tick lab execution does not promote all-chain
  maintenance to every tick"` exige a política de lab todo tick (ela dispara as
  reações). Espaçar cortaria produção dos labs; mudança revertida e retirada do
  escopo.
- `roomDistance` vive no heap entre ticks: o smoke troca o stub de
  `Game.map.findRoute` em vários testes, então o setter do stub chama
  `remotes.resetRoomDistances()` (um mapa novo = um mundo novo).
- `Gruntfile.js` não está no repositório (local do usuário); o bundle foi
  conferido com o mesmo `module-concat` do `grunt-scripts/mergeFiles.js`.
- Sem medição live ainda (AC7): medir uma janela depois do deploy.
