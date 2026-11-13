# 0227 — Governor contínuo de CPU

- **Status:** done (local)
- **Owner:** usuário (pedido 2026-11-13, ARK-358 item 2)
- **Created:** 2026-11-13

## Problem

As faixas do bucket (`utils/cpuTier`, 0162) ligam e desligam carga em degrau. Medição de
2026-11-13, depois da 0225 e da 0226:

- faixa `low`: 17,4–17,6 CPU reais, bucket sobe;
- faixa `normal`: 20,6–21,7 CPU reais, bucket cai de 4.362 a 2.685 em ~90 min.

Dos ~3,9 CPU de diferença no script, os módulos T2 respondem por ~0,9 (`craftPlanner`
0,61, `swingTrade` 0,17, `marketFlip` 0,07, `market` 0,05). O resto vem de `cpu.shed`
deixar de valer de uma vez: `creep` +1,7, `terminalOps` +0,46, `spawn` +0,3.

A trava `cpu.bands.exitHeadroom.low` (script ≤ 15) segura a faixa `low` com o bucket em
6.400: os T2 ficam parados por horas com bucket sobrando.

## Desired outcome

A carga volta aos poucos conforme o bucket sobe. A demanda se iguala ao limite em algum
bucket entre `floorBucket` e `relaxBucket`, sem dente de serra, e os T2 rodam sempre que o
bucket está acima da borda `low`.

## In scope

- `cpuTier.pressure()`: 1 até `cpu.governor.floorBucket` (3000) e na faixa `critical`;
  0 a partir de `cpu.governor.relaxBucket` (8000); linear entre os dois.
- `cpuTier.scaled()`: fora da faixa `full`, o fator de `cpu.shed` vira
  `1 + (fator − 1) × pressure`, nas faixas `low` e `normal`. A faixa `full` mantém `cpu.boost`.
- Sair da faixa `low` deixa de exigir `exitHeadroom`: basta o bucket passar da borda com a
  histerese. A trava da faixa `critical` continua.
- `Memory.stats.cpu.pressure` publicado junto de `bandLevel`.
- Rollback: `Memory.settings.cpu.governor.enabled = false`.

## Out of scope

- Orçamento por módulo T2 em tokens: eles somam ~0,9 CPU e não são o que desequilibra.
- Mudar quais módulos pertencem a cada tier, ou os fatores de `cpu.shed`.
- Pausar loot ou estatísticas por faixa (decisão do usuário, 2026-11-13).

## Acceptance criteria

Strings de assertion em `test/smoke.js`:

- [x] `0227: pressure falls from 1 at floorBucket to 0 at relaxBucket`
- [x] `0227: shed factors apply in proportion to the pressure`
- [x] `0227: the full band keeps its boost`
- [x] `0227: the low band is left by the bucket alone, tier 2 back with it`
- [x] `0227: governor off restores the per-band shed`

Medição ao vivo: em 6 h o bucket fica acima de 3.000 sem voltar à faixa `low`, e
`cpu.skipped.craftPlanner` zera.

## Constitution check

§1: degrada de forma gradual com o bucket; antes/depois por `cpu.accounting.used` e pelo
bucket. §4: assertions acima; os casos anteriores fixam o modo por faixa com
`cpuTier.forceGovernor(false)`. §6: `cpu.governor.*` em config.
