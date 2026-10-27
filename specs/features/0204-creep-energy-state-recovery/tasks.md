# 0204 — Tasks

- [x] T1 separar o movimento da execução de `withdraw`/`pickup`.
  - verify: smoke `GetEnergy moves toward a distant store without issuing an out-of-range withdraw`.
- [x] T2 emitir uma única intent de `harvest` por tick.
  - verify: smoke `GetEnergy issues a single harvest intent for an adjacent source`.
- [x] T3 liberar `loadTarget` quando `GetEnergy` termina ou perde o alvo.
  - verify: smoke `GetEnergy releases its pile reservation when the target disappears`.
- [x] T4 executar `node --check`, smoke, `npx grunt` e `graphify update .`.
