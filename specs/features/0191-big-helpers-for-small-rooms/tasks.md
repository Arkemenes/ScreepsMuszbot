# 0191 — Helpers grandes para salas pequenas — Tasks

Plano: `rooms/helping.js` decide (alvo, mãe, déficit com antecedência, WORK);
`roles/helper.js` executa; `rooms/needs.js` desconta; `rooms/spawning.js`
enfileira (luxo) e renova (opcional); `cpuMeter` ganha `creepRooms`.

- [x] 1. `cpuMeter` `creepRooms` + `main.js` guard + `tools/screeps-api.js` + `exporter.py` `(AC1)`
- [x] 2. `rooms/helping.js` + config `helpers` `(AC2, AC3)`
- [x] 3. `roles/helper.js` + registro em `roles/index.js` `(AC4, AC7)`
- [x] 4. Spawn: luxo + veredito ocioso; reposição antecipada `(AC5)`
- [x] 5. `needs.coverWithHelpers` `(AC6)`
- [x] 6. Renew em `spawning.renewIdleSpawns` `(AC8)`
- [x] 6b. Modo renew para alvos longe: `helping.renewMode`, `helper.renewTrip`, alcance/viagem vazia, cobertura até `renewGiveUpTicks` `(AC9, AC10)`
- [x] 7. `test/helperCases.js`; smoke verde; bundle
- [ ] 8. Aceite live `(AC11)`

## Notes

- O corpo do helper não usa `population.scaledBody` (que encolhe para 1 unidade
  em sala "instável"): a mãe já passou por `canHelp`.
- E5N41/E6N41 têm capacidade exatamente 1800 → fora do alvo por padrão.
