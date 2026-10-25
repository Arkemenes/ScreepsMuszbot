# 0201 — Folga de CPU para o bucket encher

- **Status:** in progress (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-24
- **Linear:** ARK-272 (A: ARK-273, B: ARK-274, C: ARK-275)

## Problem

Desde ~04:00 de 2026-10-23 o bucket oscila entre ~725 e ~1250 e nunca enche
(Grafana; live 2026-10-24: bucket 807, limite 20, script avg 19,28, saldo do
bucket infere 20,22/tick, residual ~2 CPU fora do script).

- O serrote é a histerese de `cpu.bands` (critical 1000 ± 250). Ao cruzar
  1250 a faixa vira low: voltam os módulos tier 1 (`market`, `terminalOps`,
  `energyReport`, `labReport`, `intelRemote`, `plan`…), a busca dos haulers
  ociosos com spawn faminto e os gates de spawn (builder ocioso, hauler mineral,
  looters). O bucket cai de volta abaixo de 750.
- `market.scan()` faz um `Game.market.getAllOrders()` sem filtro: 6–19 CPU num
  tick (max 19 no meter), mais o save horário do histórico em segments.
- Mesmo em critical a base já é ≈ 20: creep 11,6 (hauler 4,6, miner 4,1), um
  `Memory.layoutRequests` velho servido pelo observer todo tick, e ~1,1 CPU de
  serialização dos 190 KB de Memory.

## Desired outcome

- **B** — `utils/cpuTier.band()`: sair de critical exige também que a última
  janela do meter (`cpuMeter.snapshot().used`, 60 ticks) esteja
  `cpu.bands.exitHeadroom` (padrão 3) abaixo do limite. Sem janela publicada,
  fica em critical. `null` desliga. O gate só segura a saída de critical;
  descer de faixa continua pelo bucket.
- **A** — `market` passa a tier 2 (`cpu.tiers.market`): só roda a partir da faixa
  normal (bucket ≥ 3000).
- **C** — cortes na carga base: observer não serve `layoutRequests` enquanto o
  preview (tier 3) não pode rodar, e a requisição expira; miner dorme com a
  fonte seca quando não há link/torre ao lado para escoar o container; miner
  guarda na heap os ids dos vizinhos (container/link/torre) por alguns ticks.

## Acceptance criteria

1. `"0201: the band leaves critical only with exitHeadroom under the limit"`
2. `"0201: market (unfiltered getAllOrders) is tier 2, off in the critical and low bands"`
3. Asserções `0201:` do C (observer/miner) verdes; testes 0162 existentes verdes.
4. Live: sem serrote 750↔1250; script avg em critical < 17; bucket > 3000 em
   6 h e subindo (janela longa → ARK-203).

## Constitution check

- **CPU:** o gate custa uma leitura do snapshot do meter por tick, só quando a
  faixa estaria saindo de critical.
- **Economia:** preços do market ficam mais velhos enquanto o bucket está
  abaixo de 3000; consumidores T0 (`boostExecutor`) já tratam snapshot nulo.
- **Config:** `cpu.bands.exitHeadroom`, `cpu.tiers.market` em `Memory.settings`.
