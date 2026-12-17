# 0229 — Terminal Nodes — Tasks

- [x] 1. `src/utils/terminalLink.js` + defaults em `utils/config.js` `(AC2, AC7)`
  - verify: `node --check`; smoke `0229: connected() ...`, `0229: isolated() ...`
- [x] 2. `damagedStructures.ids()` ignora o nó `(AC1)`
  - verify: smoke `0229: damagedStructures ignores the terminal node`
- [x] 3. Filtros de conexão em `terminalOps` (ordens, transfer, send, relay, mensagem) e `terminalRouting` `(AC3, AC4, AC5)`
  - verify: smoke `0229: scoredOrders ...`, `0229: transfer() ...`, `0229: tickTransfer ...`, `0229: relay quote ...`
- [x] 4. Filtros em `swingTrade`, `craftPurchaseBook`, `powerPurchase`, `marketFlip`, `terminalMessenger` `(AC8)`
  - verify: smoke `0229: market helpers skip disconnected orders`
- [x] 5. `energyBalancing` + `stats.terminalIsolated` `(AC6, AC7)`
  - verify: smoke `0229: energyBalancing reports terminal-disconnected ...`, `0229: stats publish terminalIsolated per room`
- [x] 2b. `damagedStructures.repairable()`: só tipos de `CONSTRUCTION_COST` `(AC1)`
  - verify: smoke `0229: damagedStructures skips types outside CONSTRUCTION_COST`
- [x] 6. Revisão independente (outra família de modelo), `npx grunt`, `ROADMAP.md`, `ARCHITECTURE.md`
  - verify: smoke verde, `dist/main.js` gerado
