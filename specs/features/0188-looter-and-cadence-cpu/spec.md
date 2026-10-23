# 0188 — CPU de looters, saque de batalha e cadência de terminal/craft

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23 (janela 83824143..83824202): média 17,8, warm 19,1 com limite
20; bucket ~3000 sobe só ~0,5/tick. Os looters foram desligados à noite por
custo e, ao religar, o primeiro tick de um looter custou 4,19 CPU. No código:

- `remotes.roomDistance` (`src/rooms/remotes.js`) guarda `Game.map.findRoute`
  só dentro do tick. Todo looter carregado chama `mustHeadHome` todo tick
  (uma rota nova por tick) e `looting.deliveryDestination` roda uma rota por
  sala própria a cada escolha.
- `looter.collect` recalcula `looting.lootablePiles` (varre todas as
  estruturas) e `findClosestByPath` (pathfinding) todo tick, por looter.
- `looting.looters()` filtra o census ~3 vezes por creep por tick
  (`checkHealth`, `link`, spawn).
- `hauler.battlefieldLoot` (0,31/tick) é um cálculo por sala, mas roda para
  cada hauler vazio, e quase sempre não acha nada.
- `terminalOps.operations` (~1,0/tick) roda em grade de 5 ticks;
  `craft.chains` (0,4/tick) roda todo tick enquanto há uma política de lab
  em `working`.

## Desired outcome

Looters custam perto do piso de intents enquanto viajam e coletam; distâncias
entre salas vêm do heap; o saque de batalha do hauler é calculado uma vez por
sala; terminal e craft rodam em grades mais largas. Ganho esperado ~1,5–2
CPU/tick com os looters ligados, o suficiente para o bucket encher.

## In scope

- Cache de heap de `roomDistance` com validade `routing.roomDistanceTicks`.
- Looter: alvo de coleta mantido no heap por `loot.pileRepickTicks`;
  `lootablePiles` uma vez por sala por tick; `looters(loot)` uma vez por
  missão por tick.
- `battlefieldLootJob`: uma vez por sala por tick; resultado vazio reaproveitado
  por `hauler.battlefieldLootIdleTicks`.
- `terminalOps.tickInterval` padrão 5 → 10. (`craft.policyTickInterval` foi
  descartado na implementação: a política de lab dispara as reações todo tick,
  ARK-128.)

## Out of scope

- Desligar `planner.visualizeEnabled` (o usuário roda `planVisual(false)` no
  console; o token é só leitura).
- Mudanças estruturais (links, tamanho dos corpos, reparo de torre).
- Comportamento do revezamento (0187).

## Acceptance criteria

1. The smoke test asserts `"0188: roomDistance reuses the route across ticks"` —
   duas chamadas em ticks diferentes fazem 1 `findRoute`.
2. The smoke test asserts `"0188: a looter keeps its pile instead of re-searching"` —
   ticks seguidos no mesmo alvo fazem 1 `findClosestByPath`.
3. The smoke test asserts `"0188: an emptied pile is replaced at once"`.
4. The smoke test asserts `"0188: battlefieldLoot is computed once per room"` —
   dois haulers vazios na mesma sala/tick fazem 1 cálculo.
5. The smoke test asserts `"0188: an empty battlefieldLoot scan is reused"`.
6. Defaults: `terminalOps.tickInterval` 10;
   asserções existentes de 0177/0182/0184/0187 e de terminal/craft seguem verdes.
7. In-game: com looters ativos, `creep` e as spans `looter`/`hauler.battlefieldLoot`
   caem frente à janela de 2026-10-23 (medição do usuário/agente pós-deploy).

## Constitution check

- **CPU (§1):** rotas e listas derivadas no heap, chaveadas por `Game.time` ou
  TTL; nada recalculado por creep.
- **Memory (§2):** nenhuma chave nova em Memory; só config com defaults.
- **Fail soft (§3):** um alvo em cache que sumiu, esvaziou ou ficou protegido é
  revalidado no uso e cai para a busca normal.
- **Offline (§4):** as asserções acima no smoke.

## Open questions

- Nenhuma. TTLs são config (`Memory.settings`) para ajuste ao vivo.
