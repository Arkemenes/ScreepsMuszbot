# 0216 — Drenar torres antes do saque

- **Status:** done
- **Owner:** Arkemenes
- **Created:** 2026-11-09

## Problem

`lootRoom` (0177, 0182) manda looters CARRY/MOVE direto para a sala, e a missão
é cancelada quando um looter chega a `loot.cancelHpRatio` (50%). Em sala com
dono e torres com energia, isso perde a missão em poucos ticks.

Caso real, W7N48 em 2026-11-09 (`room-objects`): dono `jjooeeyylluu`, RCL6,
0 creeps, storage com 1.000.000 de energia, torres em (23,22) e (24,23) com 810
e 770 de energia, sem rampart. O storage fica em (21,24), a 2–3 tiles das
torres. Ali cada torre causa 600 de dano. Um looter de W4N48 (RCL5, 1800 de
energia, cerca de 3600 hits) chegaria a 50% em 2 ticks se as torres atirarem.

Torre não atira sozinha: depende do código do dono rodar. Hoje não sabemos se
roda. Sem creeps, as torres não são reabastecidas e a energia é finita: 1580 de
energia, ou 158 tiros, cerca de 79 ticks com as duas atirando.

Não existe role nem lógica de drenagem em `src/`.

## Desired outcome

Ao mandar saquear uma sala com dono e torres com energia, um drainer vai antes
dos looters. Se ninguém atirar nele, os looters são liberados. Se atirarem, ele
aguenta o fogo na borda, recua para se curar e volta, até as torres secarem.
Só então os looters saem.

O bot lembra do comportamento de cada oponente. Quem não reagiu fica marcado
como `passive`, e os próximos saques contra ele dispensam o drainer. A marca
vale até ele atacar um creep nosso; a partir daí o drainer volta a ser exigido.

## In scope

- Memória por oponente em `Memory.opponents[username] = { state, tick, room }`:
  - Sem registro: o saque passa por `probe`.
  - `passive`: o gate é dispensado e nenhum drainer é spawnado. Marcado quando
    o `probe` chega ao alvo sem tomar dano, ou quando um looter pega recursos
    sob torres ativas e sai da sala sem dano, se ainda não houver registro. Não
    expira por tempo.
  - `aggressive`: o saque passa por `probe`. Marcado quando um looter ou drainer
    nosso perde hits em sala de dono desse oponente, com a queda medida entre
    ticks no heap e sem Invader ou Source Keeper armado na sala.
  - O resultado de um novo `probe` sobrescreve o registro. Secar as torres não
    muda para `passive`, porque ele atirou.
- `opponentStatus(name?)` e `setOpponent(name, "passive" | "aggressive" | null)`
  no console, para consultar e corrigir a classificação.

- Role `towerDrainer`, com fases em `Memory.lootTargets[id].drain`:
  - `probe`: entra e fica na borda; sem dano, avança até o alvo do saque.
  - `drain`: tomou dano; fica em tile de alcance ≥ 20 das torres (150 de dano
    por tiro) e recua à sala vizinha abaixo de `drain.retreatRatio`.
  - `clear`: nenhum tiro até o alvo, ou todas as torres abaixo de 10 de energia.
    Libera os looters.
  - `aborted`: ver critério 6.
- Gate em `looting.candidates`: não spawna looter enquanto a fase não for
  `clear`.
- Só conta torre ativa: com energia e dentro de
  `CONTROLLER_STRUCTURES[STRUCTURE_TOWER][level]` (`isActive()` quando há visão).
  RCL abaixo de 3 não controla torre, então o saque dispensa o drainer. Vale
  também para `clear`: basta secar as torres ativas.
- Corpo: `drain.attackParts` (1) ATTACK para puxar aggro, HEAL e TOUGH, MOVE 1:1.
  Referência: 1 ATTACK + 12 HEAL + 12 TOUGH + 25 MOVE, 4450 de energia e 144 de
  cura por tick.
- Sala de spawn do drainer: a de maior `energyCapacityAvailable` dentro de
  `loot.maxHops`, independente da mãe do saque.
- `lootStatus` mostra a fase, o tick e a energia restante nas torres.

## Out of scope

- Destruir torres, spawns ou o controller do dono.
- Squads, boosts e múltiplos drainers simultâneos.
- Salas com rampart cobrindo o alvo, ou com creeps armados do dono: viram
  `aborted`, sem combate.
- Mudar a regra de cancelamento por vida dos looters (0182).

## Acceptance criteria

1. The smoke test asserts `0216: looters are not spawned while a drain mission is not clear`.
2. The smoke test asserts `0216: a probe that took no damage up to the loot target becomes clear`.
3. The smoke test asserts `0216: a damaged probe switches to drain and holds a tile at range 20+ from every tower`.
4. The smoke test asserts `0216: the drainer retreats below retreatRatio and returns once healed`.
5. The smoke test asserts `0216: active towers under 10 energy make the mission clear, inactive ones are ignored`.
6. The smoke test asserts `0216: safe mode, armed hostiles or rising tower energy abort the drain`.
7. The smoke test asserts `0216: a room with no owner, no energized tower or an RCL that cannot run towers skips the drain`.
8. The smoke test asserts `0216: a probe with no damage marks the owner passive`.
9. The smoke test asserts `0216: a passive owner skips the drainer and releases looters at once`.
10. The smoke test asserts `0216: losing hits in a passive owner's room marks it aggressive and restores the gate`.
11. The smoke test asserts `0216: arriving already damaged does not mark the owner aggressive`.
12. The smoke test asserts `0216: a looter that takes loot under active towers and leaves unhurt marks the owner passive`.
13. In-game, em W7N48: `lootStatus` mostra a fase correta e, com a fase `clear`,
    os looters saem sem cancelar por dano. `opponentStatus` mostra o resultado.

## Constitution check

- **CPU (1):** no máximo um drainer por missão; usa `census` e `roomCache`.
- **Memory (2):** só fase, ticks e ids em `Memory.lootTargets[id].drain`, e uma
  entrada curta por oponente testado. O último valor de hits fica no heap.
- **Fail soft (3):** roda sob o `guard` existente das roles; a fase `aborted` é
  a saída de qualquer estado inesperado.
- **Testável offline (4):** critérios 1–11 no `test/smoke.js`.
- **Config (6):** `drain.retreatRatio`, `drain.attackParts`, `drain.probeTicks`.
- **Prefer the no-op (7):** sem torre com energia, não há drainer.
- **Cascata (9):** sem nova cascata de gasto; o drainer é spawn opcional e não
  sai com a sala de spawn em economia `critical`.

## Decisions (usuário, 2026-11-09)

- O gate é automático em todo `lootRoom` que encontrar sala com dono e torre com
  energia, com `{drain:false}` para desligar, enquanto o oponente não for
  `passive`.
- A marca `passive` não expira por tempo: vale até o oponente atacar.
- Sala cujo RCL não controla torre dispensa o drainer.
- Corpo de referência com 12 HEAL e recuo. É ajustável por config.
