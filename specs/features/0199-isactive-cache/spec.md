# 0199 — Cache de isActive() para labs e links

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23 (`stats.cpu.meter.intents` + `cpu`): estruturas com 3,56
CPU/tick; os 22 labs sozinhos com ~1,04 CPU/tick e **nenhum** `runReaction` na
janela (craft pausado na faixa critical). O gasto era lógica pura.

`labReactions.execute` chama `isActive()` em três labs (saída + duas entradas) a
cada tick para cada lab de saída, e `structures/link.js` chama no link coletor.
No motor, `isActive()` percorre os objetos da sala para contar as estruturas
daquele tipo mais perto do controller (limite por RCL), então cada chamada
custa O(objetos da sala).

## Desired outcome

`utils/structureActive.isActive(structure)` guarda a resposta na heap por id,
com a chave nível do controller + dono + número de estruturas daquele tipo
(`roomCache.structuresByType`), mais a identidade do método (mesma regra do
cache 0147 do `labPolicyRuntime`). Só recalcula quando a chave muda, ou depois
de 1500 ticks como rede de segurança.

Usado por `labReactions.execute`, `structures/link.js` e `labReport.classify`.
`labPolicyRuntime.activeLabs` já tem o próprio cache (0147) e fica como está.

## Acceptance criteria

1. `"0199: isActive is asked once per structure until the RCL, the type count or the method changes"`
2. Testes ARK-116/ARK-124/0127/0147 de lab ativos/inativos seguem verdes.
3. Live: `structures.lab` cai de ~1,0 para perto de ~0,3 CPU/tick na janela
   seguinte ao deploy.

## Constitution check

- **CPU:** um `structuresByType` (já em cache por tick) e uma leitura de Map
  por consulta, no lugar da varredura do motor.
- **Heap:** um registro por lab/link; limpo acima de 500 entradas.
