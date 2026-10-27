# 0210 — power-market-buy

- **Status:** in-progress
- **Owner:** Arkemenes (via agente)
- **Created:** 2026-10-27

## Problem

Hoje nenhuma fonte de power existe: a [0150](../0150-power-creeps/spec.md) proibiu criar ordens de power ("nenhuma compra/listing nova") e power banks não são colhidos. Live 2026-10-27: GPL nível 1 (400/3000), estoque de power 0 em todas as salas, operador nível 0 em `waiting:levels` (o GPL1 foi consumido criando-o, `freeLevels` = 0). Sem power, `powerSpawn.processPower()` nunca roda e o GPL não sobe.

Além disso, `Memory.stats.power` mostra `{status:'unknown', reason:'no-lab-evidence'}` com `labReport` em evidência `bounded` em E1N45/E1N47/W7N49. Em `src/utils/powerEconomics.js` a razão `no-lab-evidence` mistura dois casos opostos: dado ausente (sem labs, sem reação registrada, sem preço) e veredito econômico real (melhor margem de reação `<= 0`). O primeiro deve seguir `unknown`; o segundo é prova de ganho não positivo e, pela 0150 (critério 2: "dados ausentes/vencidos, margem não positiva ou profundidade insuficiente bloqueiam novo gasto"), não pode autorizar gasto.

## Desired outcome

**Decisão do usuário (2026-10-27):** comprar power no mercado é permitido, desde que o ganho se pague dentro do horizonte configurado (`power.maxPaybackDays`, padrão 90 dias). O preço é avaliado pelo custo real da compra, nunca às cegas.

1. `powerEconomics` devolve razões distintas: `no-lab-data`, `no-reaction`, `no-lab-throughput`, `price-unknown:<resource>` (status `unknown`, processamento segue) e `no-profitable-reaction` (status `hold`, processamento e alimentação param).
2. Com veredito `process`, sala com power spawn e terminal, e power livre abaixo do próximo bloco, o bot abre uma operação de compra no `terminalOps` (somente `deal` em ordens SELL existentes; nunca cria ordem), em lotes limitados, com teto de créditos por lote e reserva de créditos, até o GPL atingir `power.targetLevel`.
3. O payback da compra usa o custo real do lote (preço pedido das ordens efetivamente tomadas + energia de frete a fair price), não o bid usado como custo de oportunidade do power já em estoque.
4. `stats.power.buy` e `powerStatus()` mostram a última decisão, a operação aberta e os totais comprados.

## In scope

- Divisão de razões em `powerEconomics.labEvidence()/evaluate()` e recheck mais curto para veredito `unknown` (`power.unknownRecheckTicks`).
- `powerEconomics.evaluate({ powerPrice })` para recalcular o payback com o custo unitário real.
- Novo `src/utils/powerPurchase.js`: decisão, dimensionamento do lote, operação via `terminalOps.buy()` (`automaticPurchase`, owner `power:<sala>:power`), cancelamento, totais.
- Configuração em `power.buy.*` (`src/utils/config.js`).
- Diagnóstico em `stats.power.buy` e `powerStatus().purchase`.
- `test/powerPurchaseCases.js` e ajuste de `test/powerEconomicsCases.js`.

## Out of scope

- Criar ordens de compra (BUY) no mercado ou listings.
- Colher power banks; vender power.
- Mudar o modelo de benefício (OPERATE_LAB) ou a hysteresis da 0150.
- Comprar para além de `power.targetLevel` (alvo ainda é um marco para o processamento, mas teto para a compra).
- Alterar `energyReport`, `planStore`, `ROADMAP`/`ARCHITECTURE` por este worker (o lead faz).

## Acceptance criteria

1. `powerEconomics.evaluate()`: sem output lab/labReport → `unknown`/`no-lab-data`; labs sem histórico de produção nem reação registrada → `unknown`/`no-reaction` (ver AC15); preço de produto/reagente ausente → `unknown`/`price-unknown:<resource>`; margem positiva sem throughput observado → `unknown`/`no-lab-throughput`; todas as margens `<= 0` → `hold`/`no-profitable-reaction`. (smoke: `"0210 reason split: ..."`)
2. Veredito `unknown` é reavaliado após `power.unknownRecheckTicks` (100), não após `power.checkTicks` (500). (smoke: `"0210 an unknown verdict is re-checked after ..."`)
3. `evaluate({ powerPrice })` usa o custo unitário informado no lugar do bid: payback proporcional a `(preço + 50 × energia) / (bid + 50 × energia)`. (smoke: `"0210 payback with the real unit cost ..."`)
4. Compra só com veredito `process` na verificação do bid **e** na verificação do custo real; `unknown`/`hold` nunca compram. (smoke: `"0210 no buy while the verdict is hold"`, `"... unknown (missing data)"`, `"0210 an ask above the payback break-even is never bought ..."`)
5. Lote limitado por `power.buy.lotSize`, `power.buy.maxLotCredits`, `power.buy.creditReserve` e pelo piso compartilhado de `marketAccounting.available()`; o lote encolhe e é reprecificado antes de ser aberto. (smoke: `"0210 the lot shrinks so power.buy.creditReserve ..."`, `"... maxLotCredits ..."`)
6. No máximo uma compra criada por tick e uma operação aberta por vez; o `limit` da operação é o pior preço unitário efetivo planejado (+`limitSlack`) e nunca passa do break-even, de modo que cada `deal` do `terminalOps` revalida contra o ask vivo. (smoke: `"0210 at most one purchase is opened per tick"`, `"... no second purchase while the first operation is still open"`)
7. Power livre (estoque + spawns + transferências e compras em trânsito) acima de `refillBelow` do próximo bloco suprime a compra. (smoke: `"0210 free power = ..."`)
8. A compra para quando `Game.gpl.level >= power.targetLevel`, quando `power.buy.enabled` é false ou quando o veredito deixa de ser `process`; operação aberta é cancelada. (smoke: `"0210 no buy once GPL reaches ..."`, `"... is cancelled when the target level is reached"`)
9. `stats.power.buy` / `powerStatus().purchase` mostram `status`, `reason`, `opId`, último lote e totais. (smoke: `"0210 summary (stats.power.buy) ..."`)

Correções da revisão independente (2026-10-27):

10. O teto do lote e a reserva viajam com a operação (`op.maxCredits` = `maxLotCredits` − energia de frete planejada; `op.creditFloor` = `creditReserve`) e o `terminalOps` os revalida antes de CADA `deal` (`purchaseCost.capReason`, em `canExecutePurchase` e em `executeDeal`), somando o que a operação já gastou (`op.buyCredits`). O `limit` com `limitSlack` sozinho não garante nenhum dos dois; um deal que quebraria um deles não é feito e a operação (`op.capBlock`) é cancelada pelo `maintain()`. (smoke: `"0210 review 1: ..."`)
11. Com `power.buy.enabled` (ou `powerSpawn.enabled`) desligado, a operação aberta ainda é reconciliada: `settle()`/`maintain()` rodam antes do retorno por flag e a cancelam (`cancelled:disabled`). (smoke: `"0210 review 2: ..."`)
12. `powerPurchase.tick()` roda em `main.js` sob `guard("powerPurchase")` ANTES de `guard("terminalOps")` (não mais no despacho de `structures/powerSpawn.js`, que vem depois), de modo que o cancelamento (alvo atingido, flag, veredito) chega antes de outro `deal` ser aceito. (smoke: `"0210 review 3: ..."`)
13. O lote é dimensionado pelos pontos VIVOS (`breakeven()` recalcula `points` com o GPL atual), nunca pelo `verdict.points` em cache (até 500 ticks); o cache só serve de limite superior para a saída antecipada `stocked`. (smoke: `"0210 review 5: ..."`)
14. Power destinado ao GPL não é excedente: `powerEconomics.reserved(room)` (pontos até `power.targetLevel` menos o power já nos power spawns da sala) entra em `resourcePolicy.commitments()`, a mesma proteção que `swingTrade`, `marketFlip`, listings e vendas manuais já respeitam (`saleAvailable`/`available`). Vale de qualquer origem do power, com `swing.test` ligado ou não, e zera ao atingir `power.targetLevel`. (smoke: `"0210 review 6: ..."`)

Correção live (2026-10-27, decisão do usuário — labs entre jobs):

15. `OPERATE_LAB` é valorizado pelo que os labs REALMENTE produziram na janela do `labReport`, não só pela reação registrada agora (`labReactions.list` só tem reação enquanto um passo da cadeia roda; labs entre jobs davam `unknown`/`no-reaction` e nada era comprado). `labReport.products(sala)` expõe o tally de produtos confirmados que o `labReport` já mantém (`c.products`, finais + intermediários somados; só lê Memory, sem contador novo). `powerEconomics.labEvidence()` calcula, por sala com histórico, a margem média ponderada pela produção (`produto − reagentes`, fair price; a receita vem de `REACTIONS`) × a vazão da janela inteira; a sala sem histórico segue usando as reações registradas. Regras:
    - `no-reaction` só quando não há histórico nem reação registrada; o histórico tem precedência na sala (margem do histórico `<= 0` → `hold`/`no-profitable-reaction`, mesmo com uma reação registrada lucrativa). Sala com histórico NUNCA volta à reação registrada, nem quando o histórico não pode ser valorado (todo produto sem preço); sem nenhuma sala com evidência válida → `unknown`.
    - Vazão da janela inteira: reações por lab por tick = produção ÷ `LAB_REACTION_AMOUNT` ÷ labs de saída ÷ ticks da janela, com os labs de saída = `summary.outputLabsRunning` (labs atribuídos enquanto uma reação roda; `outputLabs`, a média da janela, só quando a época não tem o contador de gaps). Assim a ociosidade entre jobs reduz o benefício (6 labs por 20 de 1000 ticks, 30 un → 0,001 reação/lab/tick, não 0,05). O caminho das reações registradas usa o mesmo denominador.
    - Histórico parcialmente precificado (qualquer produto produzido sem preço ou sem receita) não autoriza compra: o produto sem preço pode ter margem negativa, então não há piso demonstrável. Veredito `unknown`/`price-unknown:<recurso>` com os produtos em `excluded`, qualquer que seja o sinal da margem do restante; nunca `hold`.
    - O veredito, `evaluate()` e `stats.power` trazem `source` (`"history"` | `"registered"`) e `excluded` (até 5 produtos, ou `null`). (smoke: `"0210 history: ..."`)

## Constitution check

- **CPU:** avaliação a cada `power.buy.checkTicks` (25) sem operação aberta; o livro de ordens vem de `orderBook.query` (cache por tick compartilhado com `terminalOps`); só roda em sala com power spawn (chamada dentro de `structures/powerSpawn.js`, uma vez por tick).
- **Memory:** só `Memory.powerPurchase = { opId, lastBuy, total }`, escrito ao comprar/liquidar; a última decisão fica no heap. Nenhum objeto de jogo em Memory (só ids).
- **Fail-soft:** a chamada em `powerSpawn.run` está em `try/catch`; falha de compra nunca impede `processPower`.
- **Config:** tudo em `power.buy.*`; flag `power.buy.enabled` (padrão true, autorizado pelo usuário).
- **Teste offline:** `test/powerPurchaseCases.js` stuba `market.snapshot`, `labReport`, `labReactions`, `orderBook.query`, `marketAccounting.available` e `powerPurchase.deps`.

## Open questions

- (resolvida em 2026-10-27, AC14) o power destinado ao GPL é protegido via `resourcePolicy.commitments()`, não por alvo de estoque; power acima dos pontos restantes até o alvo (ou após o alvo) continua sendo excedente vendável.
- `refillBelow` e `lotSize` devem ser calibrados com o volume real do livro de power e o saldo de créditos live.
