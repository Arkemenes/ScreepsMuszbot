# 0205 — Folga de CPU: primeira tranche segura

- **Status:** done (código e janela live inicial); estabilidade prolongada na ARK-203
- **Owner:** lead
- **Created:** 2026-10-26
- **Linear:** [ARK-289](https://linear.app/arkemenes/issue/ARK-289/reducao-de-cpu-auditoria-alethe-blocos-abc), issue existente de auditoria/redução de CPU.

## Problem

Na leitura live de 2026-10-26, o bucket caiu para 3.383, o script usou em média 19,973 CPU/tick e o saldo estimado dos últimos 600 ticks foi 21,348/tick, acima do limite 20. O agregado de creeps e os haulers dominam a média. Há trabalho repetido na classificação de links por hauler, pathfinding para um único container adjacente e preview de plano desenhado todo tick na faixa normal.

## Desired outcome

Reduzir trabalho repetido de baixo risco sem alterar prioridades econômicas, seleção de alvos ou segurança. O preview normal passa a ser menos frequente; a lista de links próprios é classificada uma vez por sala/tick; e um único container de origem elegível já adjacente não exige busca de caminho. O ganho total será confirmado live somente após sincronização e uma janela estável.

## In scope

- Definir `planner.visualizeEveryByBand.normal` como 3 por padrão; respeitar override explícito e permitir `0` para desligar.
- Compartilhar a classificação de links próprios entre `hasLinkNetwork()` e `receivingLink()` por sala/tick, mantendo seleção, opção `awayFromController` e filtro de perigo.
- Pular `findClosestByPath()` apenas quando existir exatamente um container de origem elegível e ele estiver a alcance 1.
- Adicionar regressões offline e spans/assertions necessárias para provar os caminhos rápidos e preservar o comportamento normal.

## Out of scope

- Alterar algoritmo de roteamento, orçamento de busca, stalls ou recuperação de movimento.
- Desligar market, craft, looters, haulers ou alterar prioridades de gameplay.
- Afirmar que esta tranche sozinha recupera o déficit estimado de 1,348 CPU/tick.
- Publicar diretamente no jogo.

## Acceptance criteria

1. Sem override, `planner.visualizeEveryByBand.normal` retorna 3; overrides para 1 e 0 continuam respeitados.
2. Cinco consultas de links na mesma sala/tick classificam cada estrutura uma vez; o tick seguinte refaz a classificação.
3. Um único container elegível adjacente é escolhido sem `findClosestByPath`; com múltiplos candidatos ou sem candidato adjacente, a busca mantém o caminho atual.
4. As seleções de links mantêm semântica para collector, link do controller, sala sob ameaça e opção `awayFromController`.
5. `node --check`, smoke e `npx grunt` passam. O resultado live fica pendente até uma janela pós-sincronização de ao menos 60 ticks.

## Constitution check

- **CPU:** caches derivados ficam no heap e são invalidados por `Game.time`; nenhuma busca adicional por sala ou creep.
- **Memory:** nenhum dado novo persistente; o override de preview continua em `Memory.settings`.
- **Fail soft:** caminhos atuais permanecem para alvos múltiplos, distantes ou sem caminho rápido comprovado.
- **Determinístico:** smoke cobre frequência, cache por tick e equivalência de seleção.
