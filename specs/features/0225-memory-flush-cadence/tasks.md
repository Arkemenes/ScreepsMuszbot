# 0225 — Tasks

- [x] `utils/memoryFlush.js` e integração em `memory.wrap` (cadência, carimbo, tick pulado)
- [x] Gatilho por intent em `intentMeter` e por chamada de mercado em `terminalOps`
- [x] Defaults em `config.js` (`memory.flushEvery`, `memory.flushIntents`)
- [x] Assertions da spec no smoke; `node --check` e smoke verdes
- [x] Constituição §2, `ARCHITECTURE.md` e `ROADMAP.md`
- [x] Deploy e medição ao vivo: resíduo 1,97 → 0,79 CPU/tick (184 ticks após o reset, 2026-11-13); bucket na faixa `low` sobe ~1,45/tick (antes ~0,7)
