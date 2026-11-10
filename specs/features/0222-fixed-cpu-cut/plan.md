# 0222 — Plan

Para cada item da spec, na ordem: localizar consumidores do dado, confirmar a
segurança, aplicar e registrar em `notes.md` o span, o custo atual, a mudança e o
ganho estimado (ou o motivo do descarte).

## Módulos prováveis

`src/utils/terminalOps.js`, `src/utils/craftPlanner.js` e arquivos que escrevem
`Memory.craft`, `swing*`, `src/utils/experiments.js`, `src/utils/stats.js`,
`src/utils/energyFlow.js`, `src/structures/observer.js` (fora do trecho do autoLoot),
`getIntel`, `src/roles/builder.js`, `src/rooms/spawning.js`, `src/roles/hauler.js`
(só `runLootJob`), `src/utils/config.js`, `test/smoke.js`.

## Riscos

- Histórico apagado que alimenta ledger ou relatório: confirmar por `grep` antes de
  limitar. Na dúvida, descartar o item.
- Cadência que muda série do Grafana: manter o valor publicado e os acumulados.
