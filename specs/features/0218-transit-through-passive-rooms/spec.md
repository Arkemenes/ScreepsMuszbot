# 0218 — Trânsito por salas de oponentes passivos

- **Status:** done
- **Owner:** Arkemenes
- **Created:** 2026-11-09

## Problem

`routing.selectGraphRoute` soma `routing.hostilePenalty` (10) a toda sala com dono, e
looters desviam para longe. De W4N48 a W7N48 a rota real tem cerca de 17 salas pelo
corredor W10, enquanto W4N48 → W5N48 → W5N47 → W6N47 → W7N47 → W7N48 tem 5.

Live em 2026-11-09 (`room-objects` e `room-terrain`):

- A rota de 5 salas está aberta tile a tile, de W4N48 até o storage de W7N48, contando
  os muros existentes. A entrada de W7N48 pelo sul só tem 2 tiles livres.
- W5N47 e W6N47 são de `Hameln`, RCL4, 0 creeps, sem rampart ou muro. Cada uma tem 1
  torre: 740 e 600 de energia.
- `jjooeeyylluu` (W7N48) já está `passive`. `Hameln` não tem registro.

Com a viagem ~3,4 vezes menor, cada looter entrega ~3,4 vezes mais carga pela mesma
CPU. O custo por tick de um looter em movimento não muda.

## Desired outcome

Looters e drainer passam por salas de oponentes que não atiram. Se o oponente da sala
de passagem for desconhecido, o drainer testa antes, e se ele atirar o drainer seca as
torres. Enquanto isso, os looters continuam pela rota longa.

## In scope

- Opção `opts.trustPassiveOwners` em `routing.travelToRoom`, usada só por `looter` e
  `towerDrainer`. Com ela, `isDangerousRoom` não considera perigosa a sala cujo dono é
  `passive`, que está em `loot.drain.drainedRooms` dentro do prazo, ou cujo RCL não
  controla torre. A opção entra na chave de cache de `selectGraphRoute`.
- `towerDrain.transitRooms(loot, mother)`: rota sem penalidade por dono, da mãe ao alvo.
  Retorna as salas de passagem com dono não aliado, torre ativa e oponente não `passive`.
- Fila em `loot.drain.rooms`, percorrida em ordem pelo drainer, antes da sala alvo:
  - sem dano até `drain.probeTransitTicks` (30) no centro da sala → `markPassive`;
  - com dano → `markAggressive` e drenagem como em 0216; seca → grava em
    `loot.drain.drainedRooms[room] = Game.time`, válido por `drain.transitDrainedTicks` (1500).
- A fila não bloqueia looters. Eles passam a usar a rota curta quando ela for liberada.
- Dano a looter em sala de passagem marca `aggressive` (já coberto por `trackDamage`) e
  remove a sala de `drainedRooms`, devolvendo o tráfego à rota longa.
- Ao encerrar a missão, looters com carga conservam somente as liberações ainda
  válidas em `creep.memory.lootReturnTransit`, com nomes/ticks e identidade da missão.
  O prazo original não se renova; dano revoga a sala para todos os retornantes,
  inclusive após serialização. Essa autorização serve só ao routing, sem spawn ou
  nova coleta, e é removida quando o creep está vazio ou muda de missão.
- Admissão, estimativa de TTL e entrega classificam os destinos pelo mesmo helper
  de rota segura; distância irrestrita não pode escolher uma entrega mais longa.
  A entrega continua revalidando recurso e capacidade para a carga inteira.
- `lootStatus` mostra a fila e a sala atual.

## Out of scope

- Outros roles usarem a rota por salas passivas.
- Destruir muros, ou criar passagem onde a rota estiver fechada.
- Atacar estruturas ou creeps do oponente.

## Acceptance criteria

1. The smoke test asserts `0218: a route with trustPassiveOwners crosses a passive owner's room at normal cost`.
2. The smoke test asserts `0218: without trustPassiveOwners the same room keeps its hostile penalty`.
3. The smoke test asserts `0218: an unknown owner with an active tower on the direct route is queued for the drainer`.
4. The smoke test asserts `0218: a transit room with no shots marks the owner passive and advances the queue`.
5. The smoke test asserts `0218: a transit room that shoots is drained and opens the route for transitDrainedTicks`.
6. The smoke test asserts `0218: damage in a transit room closes the route again`.
7. The smoke test asserts `0218: an aggressive owner's room stays out of the route while its towers have energy`.
8. In-game: depois de `Hameln` resolvido, um looter vai de W4N48 a W7N48 pela rota de 5 salas.
9. Smoke cobre entrega final após remoção da missão, serialização, expiração,
   revogação por dano para múltiplos retornantes e limpeza após descarregar.
10. Smoke ARK-346 admite a viagem e escolhe a entrega de duas salas seguras em vez
    da mãe com rota de 17, sem mandar o looter voltar vazio com TTL 650.

## Constitution check

- **CPU (1):** a fila é recalculada só ao criar a missão e ao mudar um oponente; rotas em cache.
- **Memory (2):** nomes de salas e ticks em `loot.drain`.
- **Fail soft (3):** erro ou rota ausente mantém a rota atual.
- **Testável offline (4):** critérios 1–7 no `test/smoke.js`.
- **Config (6):** `drain.probeTransitTicks`, `drain.transitDrainedTicks`.

## Decisions

- Aplica-se a toda missão de saque, por decisão do usuário em 2026-11-09.
- `trustPassiveOwners` só libera a penalidade de propriedade; hostis conhecidos,
  bans de trânsito e obstáculos continuam protegidos. Salas estrangeiras ainda
  não liberadas ficam fora do trânsito opt-in, exceto o destino da viagem
  (alvo de saque ou sala que o drainer está testando).
- Validação desta unidade é local: build/deploy e aceite in-game estão pendentes,
  pois o briefing proíbe `grunt` e rede.

## Validation

- Critérios 1–7 cobertos por assertions comportamentais no smoke, incluindo
  fila com múltiplas salas, cache/TTL por missão, relay, aliados e bans.
- `node --check`: 8 arquivos JS limpos; smoke: 14140 assertions verdes,
  das quais 32 cobrem a 0218.
- Critério 8 continua pendente de deploy e observação in-game pelo lead.
- Reparo do parecer `07-codexrev` (2026-11-09): três defeitos confirmados, com
  regressões de trânsito/entrega e autorização automática (0219). `node --check`
  limpo nos cinco JS alterados; smoke completo: 14213 assertions executadas
  (contador instrumentado em memória, incluindo 16 sem log), exit 0.
  Nenhum build, deploy ou acesso à rede nesta unidade.
