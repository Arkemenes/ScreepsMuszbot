# 0188 — CPU de looters, saque de batalha e cadência de terminal/craft — Plan

## Approach

Cada ponto vira um cache de heap pequeno, revalidado no uso, ou um padrão de
config. Nenhuma decisão muda: o looter continua indo ao que decai primeiro, o
hauler continua pegando o mesmo saque; só o recálculo repetido sai.

## Modules

### Changed

| Path | Change |
|------|--------|
| `src/rooms/remotes.js` | `roomDistance`: Map de heap `from:to → {dist, tick}`, válido por `routing.roomDistanceTicks` (1500); limpeza ao passar de 2000 entradas. |
| `src/rooms/looting.js` | `lootablePiles` memorizado por sala/tick; `looters(loot)` memorizado por missão/tick (mesma semântica do census, que já é por tick). |
| `src/roles/looter.js` | `collect` mantém `{id, room, tick}` por creep; reaproveita enquanto o objeto existe, está na sala, ainda tem saque (`lootResource`) e não passou `loot.pileRepickTicks` (10). |
| `src/roles/hauler.js` | `battlefieldLootJob` memorizado por sala/tick; um resultado `null` vale por `hauler.battlefieldLootIdleTicks` (5). |
| `src/utils/config.js` | defaults novos; `terminalOps.tickInterval` 10. |

## Data shapes

Somente heap: `routeCache` (Map), `pileCache` / `looterCache` (por tick),
`pileTargets` (Map por creep), `lootJobCache` (por sala). Config:
`routing.roomDistanceTicks`, `loot.pileRepickTicks`,
`hauler.battlefieldLootIdleTicks`; `terminalOps.tickInterval` 10.

## How it satisfies the constitution

- **CPU:** remove `findRoute`/`findClosestByPath`/varreduras repetidas.
- **Memory:** nada novo.
- **Fail-soft:** cache inválido → caminho antigo.
- **Offline test:** contadores sobre os stubs de `Game.map.findRoute`,
  `findClosestByPath` e da varredura de saque.

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Rota muda (zona novata/respawn) | TTL 1500; `Game.time < tick` invalida. |
| Pilha nova que decai aparece enquanto o looter mira uma estrutura | repick a cada 10 ticks. |
| Saque novo surge logo após um scan vazio | no máximo 5 ticks de atraso. |
| Terminal nota um negócio até 9 ticks depois | ainda dentro do cooldown de 10. |

## Rollback

Config: `routing.roomDistanceTicks: 1`, `loot.pileRepickTicks: 1`,
`hauler.battlefieldLootIdleTicks: 1`, `terminalOps.tickInterval: 5`.
