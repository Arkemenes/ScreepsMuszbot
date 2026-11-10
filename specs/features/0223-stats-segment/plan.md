# 0223 — Plan

## Módulos

- Novo `src/utils/statsStore.js`: `attach`, `flush`, `wantsSlot`, `SEGMENT`.
- `src/utils/memory.js`: `attach()` depois de resolver `Memory`, antes do `fn()`.
- `src/main.js`: `guard("statsFlush")` logo depois de `autoLootStats`.
- `src/utils/planStore.js`: `MAX_SEGMENT` 98 e vaga depois de um flush adiado.
- `src/utils/config.js`: `stats.segment`.
- `exporter.py`, `tools/screeps-api.js`, `docs/exporter-deploy.md`, `test/smoke.js`.

## Ordem de deploy

1. Exporter primeiro: o segmento 99 ainda vazio cai no fallback.
2. Depois o bot: o segmento passa a ter dados e o exporter troca sozinho.

## Riscos

- Vários módulos escrevem em `Memory.stats` antes de `stats()` no tick do reset:
  `attach` cria `{}`, então a escrita não falha.
- Reversão do bot deixaria o segmento parado: o rollback inclui apagar o segmento.
