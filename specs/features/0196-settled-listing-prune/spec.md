# 0196 — Venda encerrada não fica presa na Memory

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23 (`cpuAuditMemory()`): Memory com 305 KB, serialização ~1,75
CPU/tick; `terminalOps` sozinho com 88 KB. 31 das 61 operações eram vendas já
encerradas (`cancelled`/`completed`), 47 KB (~15% da Memory), todas com
`listingLifecycle.cancelConfirmed: true` e `halted: "unconfirmed-create"`.

Causa: `syncManagedOrders()` continua chamando `listingLifecycle.observe()` para
operações finais geridas. A limpeza confirmada apaga `op.marketOrderId`; no
próximo `observe()` a operação tem `createdListing` + `listedTick`, nenhuma
ordem e nenhum `marketOrderId` — exatamente o padrão de criação não confirmada.
Passado `terminalOps.orderConfirmationTicks` ela vira `halted`, e
`terminalHistory.prune` protege toda operação com lifecycle `halted`. Resultado:
nunca é coletada.

## Desired outcome

Operação final cuja ordem foi confirmada como removida (`cancelConfirmed` e
nenhuma ordem viva) não é mais observada: nunca ganha `halted`, e um
`halted: "unconfirmed-create"` antigo nessa situação é removido. O prune passa a
coletá-la na cadência normal (60 ticks ou mudança de `nextId`).

Operação ativa continua com a quarentena de criação não confirmada; outros
`halted` (`manual-edit`, `missing-order-unknown`) ficam intactos.

## Acceptance criteria

1. `"0196: a finished sale whose listing is confirmed gone is never halted as an unconfirmed create, and an old false halt heals"`
2. `"0196: an active sale still halts on an unconfirmed create, and other halts are kept"`
3. Testes 0153 (`listingPolicyCases`) seguem verdes.
4. Live: `cpuAuditMemory()` mostra `terminalOps` caindo de ~88 KB para ~40 KB
   depois do deploy.

## Constitution check

- **CPU:** uma checagem a mais por operação gerida observada; menos ~47 KB
  serializados por tick (~0,25 CPU).
- **Memory:** só remove dados mortos; nada de objeto de jogo.
