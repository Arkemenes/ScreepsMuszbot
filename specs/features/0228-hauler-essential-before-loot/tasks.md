# 0228 — Hauler prioriza essentialConsumer antes de roomLootJob — Tasks

- [x] 1. Atualizar `src/roles/hauler.js` (`run()`) para priorizar `hasEssentialConsumer` + `src` sobre `roomLootJob` e abortar `lootJob` vazio quando surgir demanda essencial `(AC1, AC2, AC3)`
  - verify: `node --check src/roles/hauler.js`
- [x] 2. Adicionar testes de regressão em `test/smoke.js` cobrindo `(AC1)`, `(AC2)` e `(AC3)`
  - verify: `node test/smoke.js` verde
- [x] 3. Buildar `dist/main.js` com `npx grunt` e atualizar `specs/ROADMAP.md` (`done`)
  - verify: `npx grunt` limpo e `node test/smoke.js` verde
