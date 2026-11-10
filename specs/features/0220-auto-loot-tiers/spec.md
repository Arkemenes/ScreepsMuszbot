# 0220 — autoLoot em duas camadas e break-even pré-calculado

- **Status:** done (local)
- **Owner:** usuário (pedido 2026-11-10)
- **Created:** 2026-11-10

## Problem

`rooms/autoLoot.js` (0219) trata as 50 salas do roster da mesma forma: cada uma é
observada a cada `autoLoot.sampleTicks` (60). Ao vivo, em 2026-11-10, o roster
tinha `sampledAt` em ticks consecutivos: ~83% dos ticks do observer vão para o
autoLoot, sempre antes de `throttledHighwayScan`/`throttledExplore`.

Custo medido (12h, antes × depois): `observer.observeRoom` 0,06 → 0,18;
`observer` +0,1; `intel` +0,05; módulo `autoLoot` +0,12. Nenhum candidato
amadureceu (`idleSince` nulo nas 50 linhas). Com a janela `maxSampleGap` (120), o
intervalo não pode crescer sem perder a evidência de inatividade.

A inatividade e o estoque de uma sala mudam em horas, não em ticks. Além disso, o
ROI completo (`estimate`) refaz rotas e preços, quando a distância quase não muda.

## Desired outcome

Duas camadas:

1. **Survey** — cada linha do roster é observada 1x por hora. Classifica a sala
   como potencial alvo ou não, e recalcula o break-even.
2. **Watch** — só os potenciais alvos (no máximo `autoLoot.maxWatched`) são
   observados 1x por minuto, até a decisão de saquear ou o descarte.

O break-even em energia, dada a distância, fica na Memory. A checagem periódica
compara apenas a energia equivalente da sala com esse número.

## In scope

- Ritmo por camada, com config: `autoLoot.surveyTicks` (800, ~1h: 793 ticks/h
  medidos em 2026-11-10), `autoLoot.watchTicks` (15, ~1 min),
  `autoLoot.maxWatched` (3).
- Linha do roster: `[idleSince, sampledAt, owner, breakEven, mother, surveyedAt]`.
  Linha antiga (3 campos) vale como não analisada.
  `Memory.autoLoot.watch` lista as salas em watch.
- `breakEven(name, mother)`: `ceil(custo em créditos / preço de venda da energia)`,
  com o mesmo modelo de custo de `estimate()` (corpos, drainers, CPU, viagens).
  Usa o complemento de `loot.maxHaulers` looters, e aumenta os looters enquanto a
  carga exigida passar da capacidade deles em `tripsPerLife`.
- `energyEquivalent(room)`: soma de `quantidade × preço / preço da energia` sobre
  `looting.lootablePiles(room)`, com os mesmos filtros de `estimate()`.
- Entrada no watch: no survey, sala sem atividade do dono e com
  `energyEquivalent >= breakEven`. Se houver mais que `maxWatched`, entram as de
  maior folga (`energyEquivalent - breakEven`).
- Saída do watch: atividade do dono, energia abaixo do break-even, owner trocado
  ou missão iniciada.
- Inatividade: `idleSince` só é contada durante o watch. Um intervalo maior que
  `maxSampleGap` dentro do watch zera a evidência, como hoje.
- Lançamento: `Game.time - idleSince > idleTicks` e energia acima do break-even.
  Só então `estimate()` roda completo, uma vez, como confirmação final. Com ROI
  não positivo, a sala sai do watch e espera o próximo survey.
- `observe()` não pede visão nas faixas `low` e `critical` (`cpuTier.band()`).
- Uma observação do autoLoot a cada `autoLoot.observeEvery` (4) ticks, no máximo.
  O restante fica livre para highway scan e explore.
- `publishStats()` e `autoLootStatus` passam a expor `watched` e `breakEven`.

## Out of scope

- Pausar ou limitar missões em andamento. Decisão do usuário: bloquear missões só
  adia o problema para as faixas altas.
- Mudar os gates já existentes de início de missão e de reposição de looters.
- Custo de movimento dos looters (0221).

## Acceptance criteria

Strings de assertion em `test/smoke.js`:

- [ ] `0220: a roster room is observed once per surveyTicks, not per sampleTicks`
- [ ] `0220: only potential targets enter the watch, capped at maxWatched by surplus`
- [ ] `0220: a watched room is observed once per watchTicks`
- [ ] `0220: breakEven is stored on the row and grows with the trip distance`
- [ ] `0220: a watched room below breakEven leaves the watch without calling estimate`
- [ ] `0220: estimate runs once at launch and a nonpositive ROI leaves the watch`
- [ ] `0220: no autoLoot observation in low or critical bands`
- [ ] `0220: observations respect observeEvery and leave free ticks for other scans`
- [ ] `0220: a legacy 3-field row is treated as not surveyed`

Medição ao vivo depois do deploy: `observer.observeRoom` abaixo de 0,08 CPU/tick e
módulo `autoLoot` abaixo de 0,05.

## Constitution check

§1 reduz intents e varreduras, com antes/depois medido. §2 acrescenta três números
por linha em um roster limitado a 50 (<1 KB); a Memory é escolha explícita do
usuário e poupa refazer ~100 rotas a cada reset de heap. §3 segue sob `guard`.
§4 com assertions acima. §6 tudo em config.
