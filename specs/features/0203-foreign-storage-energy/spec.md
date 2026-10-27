# 0203 — Usar energia de storage estrangeiro em sala própria

- **Status:** done (local)
- **Owner:** ARK-236
- **Created:** 2026-10-26
- **Linear:** [ARK-236](https://linear.app/arkemenes/issue/ARK-236/0185-sala-sem-storage-hauler-por-demanda-e-sobra-vira-upgrader)

## Problem

Uma sala própria pode conter um storage cujo dono é outro jogador. Em W4N48, `Game.rooms[name].storage` referencia esse storage (`my === false`). Para a economia do bot, `room.storage` é o storage oficial da sala sem distinção de dono: estoque, reservas, destinos, seleção de fontes e necessidades usam a mesma estrutura.

## Desired outcome

Builders, upgraders, haulers e os subsistemas de economia usam `room.storage` como storage oficial, independente de `my`. O engine permite retirar e depositar recursos nessa estrutura quando acessível; ramparts estrangeiros não públicos continuam bloqueando a retirada.

Smoke, sintaxe e build validados; bundle publicado por `npx grunt` em 2026-10-26. Confirmação live do spawn de builder/upgrader ainda pendente.

## In scope

- Incluir `room.storage` como estoque, reserva, destino e fonte oficial sem verificar o dono.
- Contar no cálculo de população a mesma energia estrangeira acessível que `energyPiles` oferece ao builder, para não deixar a demanda de builder em zero.
- Respeitar reservas de retirada e entrega, range/path e capacidade do creep.
- Não selecionar storage sob rampart hostil não público; rampart público não bloqueia o acesso do engine.

## Out of scope

- Retirar minerais do storage estrangeiro.
- Atacar ou desmontar ramparts/estruturas estrangeiras.
- Ignorar limites de acesso aplicados pelo engine, inclusive rampart não público.

## Acceptance criteria

1. Smoke confirma `0203: hauler withdraws energy from an accessible foreign storage for a hungry room consumer` e agenda retirada do storage estrangeiro para um consumidor próprio elegível.
2. Smoke confirma `0203: hauler skips foreign storage protected by a hostile rampart`.
3. Smoke confirma que `room.storage` estrangeiro participa de economia, reservas, estoque e destinos.
4. Smoke confirma que reservas de carga/entrega impedem uma segunda coleta sem demanda restante.
5. Smoke confirma que storage sob rampart privado é ignorado e storage sob rampart público permanece elegível.
6. Smoke confirma `0203: accessible foreign room.storage energy makes a builder wanted` e que o storage desativa a política de sala sem storage.
7. `node --check`, smoke e `npx grunt` passam.

## Constitution check

- **CPU:** estruturas usam `roomCache.structuresByType`; nenhuma nova chamada de `room.find` por creep.
- **Memory:** jobs guardam apenas IDs e recurso; nenhum objeto de jogo é serializado.
- **Fail soft:** o recurso só é candidato se visível e revalidado por ID no momento da retirada; falhas do intent não criam destino persistente.
- **Deterministic:** cenários de storage acessível, proteção por rampart e demanda esgotada ficam cobertos no smoke.
