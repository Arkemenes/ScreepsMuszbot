# 0191 — Helpers grandes para salas pequenas

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23 (room-objects): W4N49 (RCL2, capacidade 500) e W9N49 (RCL3, 700)
somam 17 creeps de 3–12 partes, mais de 1/3 da população, enquanto as salas
RCL7/8 rodam com 5–8 creeps de 22–48 partes. Cada creep paga a mesma lógica e
os mesmos intents; os pequenos produzem 5–8× menos por CPU. O medidor só
separa CPU por role, não por sala.

## Desired outcome

Uma sala forte (W7N49, RCL8) mantém um helper de 48 partes (W16 C16 M16) em
cada sala pequena ao alcance; a sala pequena desconta o trabalho dele da
própria demanda e roda com bem menos creeps locais. A reposição sai antes do
helper atual morrer (viagem + spawn). O `cpuMeter` mostra o CPU dos creeps por
sala para medir antes/depois.

## In scope

- `cpuMeter` grupo `creepRooms` (`memory.home`, senão a sala atual);
  `tools/screeps-api.js cpu` e `exporter.py` incluem o grupo.
- `rooms/helping.js`: alvo = sala minha com spawn, capacidade <
  `helpers.maxTargetCapacity` (1800), sem defesa ativa nem hostis; mãe = sala
  minha RCL ≥ `helpers.minMotherRcl` (7), storage ≥ `helpers.minMotherStorage`
  (50k), sem hostis, bucket fora de critical, até `helpers.maxHops` (4) e
  chegando com `helpers.minWorkTicks` (500) de vida; cada alvo usa a mãe mais
  próxima. `helpers.perRoom` (1) — um helper de 16 WORK já gasta a renda de
  uma sala de 2 fontes.
- `roles/helper.js`: enche no storage da mãe, viaja, trabalha como builder
  (obra → reparo → controller). Corpo sempre cheio (até 48 partes).
- Spawn: luxo, depois de scout/raider/pioneer; não fica preso no veredito
  "nada a spawnar".
- `rooms/needs.js` `coverWithHelpers`: WORK dos helpers presentes na sala cobre
  vagas locais de upgrader e depois de builder (WORK local = capacidade/200,
  máx 16). Helpers em trânsito não cobrem vagas até chegarem, para não deixar a
  sala sem worker durante uma viagem longa.
- Modo renew (pedido do usuário 2026-10-23, alvos longe): com `helpers.renew`
  `"far"` (padrão), um alvo cuja viagem carregada passa de
  `helpers.renewTravelTicks` (250, ~3 salas) recebe um helper com
  `memory.renew`: viaja vazio (1 tick/tile, `helpers.ticksPerHopEmpty` 50),
  alcance até `helpers.maxHopsRenew` (10) e, abaixo de
  `helpers.renewBelowTicks` (300), vai ao spawn da sala e é renovado até
  `helpers.renewUntilTicks` (1400). Sem ganho de vida por
  `helpers.renewWaitTicks` (100), volta ao trabalho por 100 ticks. A mãe só
  repõe quando ele cai abaixo de `helpers.renewGiveUpTicks` (150). A sala
  guarda `helpers.renewMinEnergyRatio` (0,5) da energia de spawn e não renova enquanto a própria economia
  espera o spawn (miner a repor ou nenhum hauler vivo; deadlock na W9N48, 2026-12-13).
- Sala sem miner vivo (pedido do usuário 2026-12-13): o helper vazio e sem pilha ≥50 para pegar minera a
  source mais próxima até encher, abastece spawn/extensions primeiro e não faz viagem de renew.
- Sala minha abaixo de RCL8 sempre quer pelo menos 1 upgrader próprio; o WORK dos helpers não cobre essa
  vaga (pedido do usuário 2026-12-13). Só `wantedOverride.upgrader` pode pedir zero. `true` =
  todo helper renova se estiver no spawn; `false` = só reposição antecipada.
  Conta: 8 salas = 400–800 ticks de viagem por vida nova (27–53%) contra ~100
  ticks no spawn a cada 1200 de vida (~8%), mesma energia.

## Out of scope

- Segundo link da E5N41 (fase 3, feature própria).
- Renew para alvos perto (≤ ~2 salas): a reposição antecipada custa o mesmo
  e não gasta energia da sala pequena.

## Acceptance criteria

1. `"0191: creep CPU is metered by the room each creep works for"`
2. `"0191: a small room gets the nearest strong mother (a weak storage never helps)"`
3. `"0191: no helper while the bucket is critical or the small room has hostiles"`
4. `"0191: the mother spawns one 48-part helper for the small room"`
5. `"0191: the replacement is spawned before the current helper dies"`
6. `"0191: helper WORK covers the small room's upgrader slots first, then the builder"`
7. `"0191: a helper loads at the mother, travels, then works as a builder"`
8. `"0191: only a renew-mode helper next to its room's spawn is renewed"`
9. `"0191: a renew-mode helper walks to its spawn, waits, and works again once renewed or stuck"`
10. `"0191: a far room is helped in renew mode only, and its renewing helper is replaced only once renew fails"`
11. `"0191: a helper in transit does not cover local worker slots"`
12. In-game: `creepRooms` de W4N49/W9N49 cai e a contagem de creeps delas
   diminui ao longo de ~1 vida (os locais atuais morrem naturalmente).

## Constitution check

- **CPU:** 1 creep grande no lugar de vários pequenos; decisão por tick com
  cache (`assignments` uma vez por tick).
- **Memory:** só a memória do próprio creep (`home`, `mother`, `loaded`).
- **Fail soft:** sem mãe elegível ou helper morto, a demanda local volta sozinha.
- **Offline:** `test/helperCases.js` + asserção do medidor no smoke.

## Open questions

- Nenhuma. Tudo em `Memory.settings.helpers`.
