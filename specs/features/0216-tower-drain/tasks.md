# 0216 — Drenar torres antes do saque — Tasks

- [x] 1. Seção `drain` em `src/utils/config.js`.
  - verify: `node --check src/utils/config.js`
- [x] 2. `src/rooms/towerDrain.js`: oponentes, `trackDamage`, `required`, torres ativas, gate, sala de spawn e globais `opponentStatus` e `setOpponent`.
  - verify: smoke `(AC7)`, `(AC8)`, `(AC9)`, `(AC10)`, `(AC11)`
- [x] 3. Gate em `src/rooms/looting.js`, `{drain:false}` e `lootStatus`; `trackDamage` em `src/roles/looter.js`.
  - verify: smoke `(AC1)` e as assertions 0177/0182/0183 seguem verdes
- [x] 4. `src/roles/towerDrainer.js`, registro em `src/roles/index.js`, integração com `src/rooms/spawning.js` e nomes.
  - verify: smoke `(AC2)`, `(AC3)`, `(AC4)`, `(AC5)`, `(AC6)`
- [x] 5. Ajuda no `src/utils/console.js`.
  - verify: `node --check src/utils/console.js`
- [x] 6. Lead: revisar diff, `npx grunt`, `ROADMAP.md` e `ARCHITECTURE.md`, commit.
  - verify: smoke verde; `(AC12)` em jogo

## Notes

- A revisão do diff do worker corrigiu: repouso em tile de saída, corte por RCL antes de `isActive()`, marca em sala própria, contagem de drainers antes de existirem, recarga de torre já drenada, sala de spawn em economia crítica e dados de spawn duplicados. Cada um tem assertion de regressão, exceto os dados duplicados.
- `(AC12)` depende de observação em jogo depois do deploy.
