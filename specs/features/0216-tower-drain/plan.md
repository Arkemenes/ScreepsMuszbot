# 0216 — Drenar torres antes do saque — Plan

Derivado de `spec.md`.

## Approach

A decisão fica em `rooms/towerDrain.js` e a execução em `roles/towerDrainer.js`,
como já acontece entre `rooms/looting.js` e `roles/looter.js`. O gate entra em
`looting.candidates`: missão com drenagem pendente não gera looters. Missões já
em andamento passam pelo gate assim que o código entrar; os looters que já estão
em campo seguem normalmente.

Sem visão da sala, `required` usa `Memory.rooms[room]` (`owner`, `controllerLevel`,
`numberOfTowers`). Com visão, usa as torres reais. Se o drainer chegar e não houver
torre ativa com energia, a missão vira `clear` sem marcar o oponente.

## Modules

### New

| Path | Responsibility |
|------|----------------|
| `src/rooms/towerDrain.js` | Memória por oponente, `required`, gate, transições de fase, sala de spawn, `trackDamage`, globais de console |
| `src/roles/towerDrainer.js` | Máquina de fases do creep: `run`, `wanted`, `spawn`, `spawnData` |

### Changed

| Path | Change |
|------|--------|
| `src/rooms/looting.js` | `candidates` respeita o gate; `lootRoom(..., {drain:false})`; `lootStatus` mostra a drenagem |
| `src/roles/looter.js` | Chama `towerDrain.trackDamage(creep)` no início de `run` |
| `src/roles/index.js` | Registra `towerDrainer` |
| `src/rooms/spawning.js` | `towerDrainer` em todo ponto onde `looter` é tratado por demanda (`roleWanted`, lista de prioridade) |
| `src/utils/config.js` | Seção `drain` |
| `src/utils/console.js` | Ajuda de `opponentStatus` e `setOpponent` |
| `src/utils/names*` | Nomes do novo role, se o gerador exigir |
| `test/smoke.js` | AC1–AC11 |

## Data shapes

`Memory.opponents[username] = { state: "passive" | "aggressive", tick, room }`.

`Memory.lootTargets[id].drain = { phase: "probe" | "drain" | "clear", since, drained?, spawned, towerEnergy? }`.
Ausente significa que a drenagem ainda não começou. `Memory.lootTargets[id].noDrain = true` desliga o gate.

`creep.memory` do drainer: `{ role: "towerDrainer", lootId, targetRoom, home, fromRoom, retreating?, edgeTicks? }`.
O drainer tem `home` diferente de `loot.from`, então **não** passa por `looting.matches`
nem por `looters(loot)`: procure-o por `census.all("towerDrainer")` e `memory.lootId`.

Heap: `Map` nome → `{ hits, room, tick }` para `trackDamage`. Reset do heap só perde uma comparação.

Config:

```js
drain: {
    enabled: true,
    body: { tough: 12, heal: 12, move: 25, attack: 1 },
    retreatRatio: 0.5,
    returnRatio: 0.95,
    probeTicks: 10,      // ticks na borda antes de avançar
    probeArrivalRange: 3,
    holdRange: 20,       // distância mínima das torres
    minTowerEnergy: 10,
    towerRefillMargin: 100,
    maxDrainers: 2,      // por missão; acima disso aborta
    maxTicks: 5000,      // stall guard por missão
}
```

## Comportamento

**Oponente.** `state(username)`, `markPassive`, `markAggressive`. `markAggressive`
apaga `drain` das missões daquele dono cuja fase seja `clear`. Nas fases `probe` e
`drain` não mexe, senão o próprio dano zeraria a drenagem em curso.

**`trackDamage(creep)`.** Compara com o heap só se a sala é a mesma e o tick é o
seguinte (AC11). Com queda de hits, sala de dono que não é meu nem aliado e sem
Invader ou Source Keeper armado, chama `markAggressive`.

**`required(loot)`.** Falso se `noDrain`, `drain.enabled` falso, sem dono, dono aliado
ou meu, `CONTROLLER_STRUCTURES[STRUCTURE_TOWER][level]` zero ou indefinido, sem torre
ativa com energia, ou oponente `passive`.

**Torre ativa.** Com `store.energy >= minTowerEnergy` e `isActive()`, quando o método
existir. Calcule uma vez por sala e tick.

**Sala de spawn.** A de maior `energyCapacityAvailable`, própria, com spawn, dentro de
`loot.maxHops`, com capacidade para o corpo, sem `defenseActive`, sem economia
`critical`, respeitando `cpu.pauseLootersInCritical`. Só essa sala atende o `wanted`.

**Corpo.** TOUGH primeiro, depois MOVE, e por último ATTACK e HEAL.

**`run`, sempre:** `silenceAttackAlerts`, `heal(creep)` se ferido, `trackDamage`. Sem
missão, ou fase `clear`, volta para `home` e recicla.

| Fase | Ação |
|------|------|
| Fora da sala | Se `hits >= returnRatio`, viaja com `routing.travelToRoom(..., { range: 20, blockHostiles: false })`. Senão, sai da borda e se cura. Grava `fromRoom` ao entrar |
| `probe` | Dano neste tick → `drain` e `markAggressive`. Fica `probeTicks` junto à borda, depois avança ao alvo (storage, senão maior pilha). A `probeArrivalRange` sem dano → `markPassive` e `clear` |
| `drain` | `hits < retreatRatio` → `retreating` até `fromRoom`. Senão, tile mais próximo sem borda a `holdRange` ou mais de toda torre ativa |

**A cada tick na sala, antes das fases:** todas as torres ativas abaixo do mínimo →
`clear` com `drained: true`. Safe mode, creep hostil armado, ou energia somada das
torres subir mais de `towerRefillMargin` → aborta.

**Abortar.** `looting.finish(loot, "drain aborted: <motivo>")`. A missão termina com log
e o usuário decide se repete o `lootRoom`. Excede `maxDrainers` ou `maxTicks` → aborta.

## How it satisfies the constitution

- **CPU:** um drainer por missão; `census`, `roomCache`; `required` sem visão só lê Memory.
- **Memory:** entradas curtas; hits no heap.
- **Fail-soft:** o role roda no laço já protegido; toda saída inesperada aborta.
- **Offline test:** mocks de torre, controller e creep no `test/smoke.js`.

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Torre que só atira de perto engana a borda | O `probe` só libera ao chegar a `probeArrivalRange` do alvo |
| Muro impede chegar ao alvo | `maxTicks` aborta a missão com log |
| Sala de spawn em economia crítica por muito tempo | `lootStatus` mostra a espera; a missão não some |
| Dano fora de looter e drainer passa despercebido | Só esses dois entram em sala do oponente por esta feature |
