# 0204 — Plano

## Módulos tocados

- `src/prototypes/creep.js`: separar movimento da coleta, remover a intent duplicada de fonte e centralizar a liberação da reserva ao sair de `GetEnergy`.
- `test/creepEnergyStateCases.js`: regressões isoladas para movimento, fonte e remoção do alvo.
- `test/smoke.js`: registrar o módulo de casos e ajustar o cenário do link do upgrader para testar retirada adjacente, conforme o contrato de alcance.

## Dados e arquitetura

Sem novos campos persistentes nem módulos de runtime. `memory.loadTarget` continua sendo a reserva existente; `utils/reservations.release()` a limpa junto com o estado.

## Riscos

Um alvo inalcançável pode continuar selecionado durante a viagem; o caminho sem saída segue tratado pelo retorno de `moveTo()`. Alvos inválidos e erros de movimento encerram a tarefa e liberam a reserva. Não há deploy pela API.

## Validação

Rodar `node --check` nos arquivos JavaScript tocados, `node test/smoke.js "$(pwd)"` e `npx grunt`.
