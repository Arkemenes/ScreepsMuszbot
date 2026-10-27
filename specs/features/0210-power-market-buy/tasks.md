# 0210 — power-market-buy — Tasks

Ordenadas. Cada tarefa é pequena, verificável de forma independente, e termina
num check. Referencie critérios de aceitação como `(AC#)`.

- [x] 1. `powerEconomics.labEvidence()` devolve razão distinta; `evaluate()` mapeia `unknown` vs `hold` (AC1)
  - verify: `node --check src/utils/powerEconomics.js` · smoke `"0210 reason split: ..."`
- [x] 2. Recheck curto para `unknown` via `power.unknownRecheckTicks` (AC2)
  - verify: smoke `"0210 an unknown verdict is re-checked after power.unknownRecheckTicks ..."`
- [x] 3. `evaluate({ powerPrice })` (AC3)
  - verify: smoke `"0210 payback with the real unit cost ..."`
- [x] 4. `power.buy.*` e `power.unknownRecheckTicks` em `src/utils/config.js` (AC5)
  - verify: `node --check src/utils/config.js`
- [x] 5. `src/utils/powerPurchase.js`: `plan()`, `breakeven()`, `decide()`, `tick()`, `summary()` (AC4–AC8)
  - verify: `node --check src/utils/powerPurchase.js` · smoke `"0210 buys one bounded lot ..."`
- [x] 6. ~~Hook em `structures/powerSpawn.js`~~ → `guard("powerPurchase")` em `main.js` (ver tarefa 9), `stats.power.buy`, `powerStatus().purchase` (AC9)
  - verify: `node --check` · smoke `"0210 summary (stats.power.buy) ..."`
- [x] 7. `test/powerPurchaseCases.js` + ajuste de `test/powerEconomicsCases.js` + registro em `test/smoke.js`
  - verify: `node test/smoke.js "$(pwd)"` verde
- [x] 9. Revisão independente (7 defeitos) — escritos, execução pendente do lead (AC10–AC14)
  - 9.1 teto do lote + reserva revalidados por deal: `purchaseCost.capReason`, `terminalOps.canExecutePurchase`/`executeDeal`, `op.maxCredits`/`creditFloor`/`capBlock`, `powerPurchase.decide`/`maintain` · smoke `"0210 review 1: ..."`
  - 9.2 flag desligada cancela a operação aberta: `powerPurchase.tick` reconcilia antes do retorno · smoke `"0210 review 2: ..."`
  - 9.3 manutenção antes do terminalOps: `guard("powerPurchase")` em `main.js`, hook removido de `powerSpawn.js` · smoke `"0210 review 3: ..."`
  - 9.5 lote pelos pontos vivos: `powerPurchase.decide` usa `breakeven().points` · smoke `"0210 review 5: ..."`
  - 9.6 power do GPL protegido: `powerEconomics.reserved` + `resourcePolicy.commitments` · smoke `"0210 review 6: ..."`
  - verify: `node --check` em powerPurchase/powerEconomics/purchaseCost/terminalOps/resourcePolicy/powerSpawn/main · `node test/smoke.js "$(pwd)"` verde
- [x] 10. Segunda revisão independente (4 defeitos residuais) — escritos, execução pendente do lead
  - 10.1 reserva de créditos contra o saldo líquido dos débitos já aceitos no tick: `marketAccounting.pending()`, `terminalOps.purchaseBalance` (usado em `executeDeal` e `canExecutePurchase`; só lê o ledger quando `op.creditFloor` existe) · smoke `"0210 review2 1: ..."`
  - 10.2 frete real contra `maxLotCredits`: `purchaseCost.capReason(op, credits, balance, freight)` soma `(op.transactionCost + frete do deal) × op.capEnergyPrice`; `powerPurchase.decide` passa `maxCredits = maxLotCredits` e `capEnergyPrice = energyFair` · smoke `"0210 review2 2: ..."`
  - 10.4 déficit global do GPL reservado uma vez: `powerEconomics.reserved` reparte entre as salas com power spawn (maior estoque primeiro, nome desempata; o que nenhuma sala tem ainda vai à primeira) · smoke `"0210 review2 4: ..."`
  - (o defeito 3 da segunda revisão é do 0211, tarefa 9)
  - verify: `node --check` em purchaseCost/marketAccounting/terminalOps/powerPurchase/powerEconomics · `node test/smoke.js "$(pwd)"` verde
- [x] 11. Valor de OPERATE_LAB pelo histórico de produção do `labReport` (AC15) — escrito, execução pendente do lead
  - 11.1 `labReport.products(sala)` (accessor sobre `c.products`, sem contador novo) · smoke `"0210 history: labReport.products merges ..."`
  - 11.2 `powerEconomics`: `recipeOf()`, `historyValue()`, `labEvidence()` com `source` (`history`|`registered`) e `excluded`; `evaluate()`/`summary()`/`line()` o expõem · smoke `"0210 history: ..."` (`test/powerEconomicsCases.js`)
  - verify: `node --check src/utils/labReport.js src/utils/powerEconomics.js` · `node test/smoke.js "$(pwd)"` verde
- [x] 12. Revisão independente do AC15 (3 P1) — escritos, execução pendente do lead
  - 12.1 sala com histórico nunca volta à reação registrada (`continue` sempre que `past` existe) · smoke `"0210 review 15.1: ..."`
  - 12.2 vazão da janela inteira: `labCount()` (`outputLabsRunning`) no histórico e nas reações registradas · smoke `"0210 review 15.2: ..."`
  - 12.3 histórico parcialmente precificado → `unknown`/`price-unknown`, sem piso · smoke `"0210 review 15.3: ..."`
  - verify: `node --check src/utils/powerEconomics.js` · `node test/smoke.js "$(pwd)"` verde
- [ ] 8. Lead: `npx grunt`, atualizar `ROADMAP.md` (linha 0210) e `ARCHITECTURE.md`; exporter/Grafana: expor `stats.power.buy.*` (aplicado manualmente pelo usuário)

## Notes

- 2026-10-27: decisão do usuário — comprar power é permitido se o payback real ≤ `power.maxPaybackDays`.
- `hold` por `no-profitable-reaction` agora pausa alimentação/processamento (antes seguia como `unknown`); é a consequência direta de "margem não positiva não autoriza gasto".
- Acompanhar live: `Memory.stats.power.buy` (status/razão) e a operação `terminal-N` com `owner power:<sala>:power`.
- Verificação neste worktree: o harness bloqueou execução de comandos (`node --check`, `node test/smoke.js`); as checagens devem ser rodadas pelo lead.
