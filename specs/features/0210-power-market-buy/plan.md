# 0210 — power-market-buy — Plan

Derivado de `spec.md`. Depende de [0150](../0150-power-creeps/spec.md) (modelo de payback, critério "margem não positiva bloqueia gasto").

## Approach

`powerEconomics` continua sendo o único dono do modelo de payback (custo do ponto de GPL × benefício de OPERATE_LAB nas labs). Duas mudanças: (a) `labEvidence()` devolve a razão exata em vez de `null`, separando dado ausente (`unknown`) de margem provadamente não positiva (`hold`); (b) `evaluate(options)` aceita `powerPrice`, o custo unitário real do power, substituindo o bid.

`powerPurchase` decide *quando* e *quanto* comprar e delega a execução ao `terminalOps.buy()`, que já cuida de frete, combustível do terminal, créditos, piso global (`marketAccounting`), recibos e liquidação. A decisão: alvo GPL → sala-alvo (power spawn + terminal + storage) → veredito `process` → power livre abaixo do bloco → break-even unitário (`maxPaybackDays × benefício/dia ÷ pontos − 50 × energia`) → varredura do livro SELL (preço + frete × energia a fair price, mais barato primeiro, limitada por break-even e `maxPriceRatio × fair`) → encolher o lote até os tetos de créditos → verificar `evaluate({ powerPrice: custo real })` → `lockConflict` → `buy(limit = pior unitário planejado × (1+slack))`. Uma operação por vez; enquanto aberta é mantida (limite apertado se o break-even cair) ou cancelada (alvo atingido, flag off, veredito ≠ `process`).

## Modules

### New

| Path | Responsibility |
|------|----------------|
| `src/utils/powerPurchase.js` | `tick()` (cadência + manutenção da operação), `decide()`, `plan()` (varredura do livro), `breakeven()`, `freePower()`, `summary()`; `deps` injetável para teste |
| `test/powerPurchaseCases.js` | divisão de razões, payback ask vs bid, sem compra em hold/unknown, tetos de lote/reserva, uma compra por tick, parada no alvo |

### Changed

| Path | Change |
|------|--------|
| `src/utils/powerEconomics.js` | razões distintas; `evaluate({ powerPrice })`; recheck curto para `unknown`; linha de log para `hold` sem payback |
| `src/main.js` | `guard("powerPurchase")` antes de `guard("terminalOps")` (revisão 3); `structures/powerSpawn.js` não chama mais o tick |
| `src/utils/purchaseCost.js` | `capReason(op, credits, balance)`: `op.maxCredits` / `op.creditFloor` (revisão 1) |
| `src/utils/terminalOps.js` | `canExecutePurchase` e `executeDeal` aplicam `capReason` antes de cada deal; `op.capBlock` |
| `src/utils/powerEconomics.js` (adicional) | `reserved(room)` |
| `src/utils/resourcePolicy.js` | `commitments()` soma `powerEconomics.reserved(room)` em power (revisão 6) |
| `src/utils/powerStatus.js` | campo `purchase` (somente leitura) |
| `src/utils/stats.js` | `Memory.stats.power.buy` |
| `src/utils/config.js` | `power.unknownRecheckTicks`, `power.buy.*` |
| `test/powerEconomicsCases.js` | margem negativa → `hold`/`no-profitable-reaction` |
| `test/smoke.js` | registro de `powerPurchaseCases` |

## Data shapes

- Heap (`powerPurchase.js`): `last = { tick, status: idle|blocked|bought, reason, opId?, quantity?, ask?, unit?, limit?, paybackDays? }`, `nextCheck`, `lastTick`.
- Memory: `Memory.powerPurchase = { opId?: string, lastBuy?: { tick, opId, quantity, ask, unit, limit, paybackDays }, total: { power, credits, energy, lots } }`.
- Razões de `blocked`: `verdict:<status>:<reason>`, `price-unknown:<resource>`, `payback-too-long`, `no-orders-within-limit`, `book-unavailable`, `credit-reserve`, `lot-cap`, `terminal-full`, `terminal-busy`, `buy-refused`. Razões de `idle`: `target-reached`, `no-power-spawn`, `stocked`, `cancelled:<motivo>`.
- Config (padrões): `power.unknownRecheckTicks` 100; `power.buy.enabled` true, `lotSize` 100, `refillBelow` 0.5, `maxLotCredits` 300000, `creditReserve` 200000, `maxPriceRatio` 1.5, `limitSlack` 0.02, `checkTicks` 25.

## How it satisfies the constitution

- **CPU:** cadência de 25 ticks, uma varredura de livro de uma só mercadoria (`orderBook.query`), nada em ticks ociosos além de comparação de tick; roda só com power spawn.
- **Memory:** só `opId`/`lastBuy`/`total`; a decisão ociosa vive no heap.
- **Fail-soft:** `guard("powerPurchase")` em `main.js`; `buy()` recusado vira `blocked:buy-refused` e tenta de novo na próxima cadência.
- **Offline test:** `powerPurchase.deps.terminalOps/powerSpawns` e propriedades de módulo (`orderBook.query`, `marketAccounting.available`) substituídas no teste.

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Comprar power caro demais | break-even por payback real + `maxPriceRatio` + `limit` da operação (revalidado a cada deal) |
| Gastar caixa demais | `maxLotCredits`, `creditReserve` e o piso `marketAccounting` (que o `terminalOps` reaplica no deal) |
| Power comprado revendido (swing, flip, listing) | `powerEconomics.reserved()` entra em `commitments()`: pontos até o alvo menos o power nos spawns são intocáveis para qualquer vendedor |
| `limitSlack` estourando teto/reserva | os tetos viajam na operação e são revalidados por deal (`purchaseCost.capReason`); operação bloqueada pelo teto é cancelada |
| Operação presa em `waiting` (livro secou) | `maintain()` aperta/cancela se o veredito cair; depth planejada limita o lote |
| `hold` por `no-profitable-reaction` pausa o processamento de power já em estoque | intencional (0150 AC2); reverter com `power.economicGate:false` |

## Rollback

`Memory.settings.power.buy.enabled = false` (cancela a operação aberta no próximo tick). `power.economicGate:false` restaura o processamento incondicional.
