# 0208 — Operador: um poder por tick e motivo de ociosidade

- **Status:** done (local); auditoria/revisão Alethe jobs-07/08, aceite live na ARK-203.
- **Issue:** ARK-203 (limite de issues).
- **Created:** 2026-10-26.

## Problem

Em W7N49 o operador tem nível0/powers vazio, GPL1 sem nível livre e power0 nos depósitos/spawn. O estado `active` não explica a falta de capacidade. Separadamente, `run()` chama GENERATE_OPS antes do gate safe e pode chamar OPERATE_LAB no mesmo tick. A [API oficial](https://docs.screeps.com/api/#PowerCreep.usePower) define que a última chamada sobrescreve o poder anterior.

## Acceptance criteria

1. `0208 one power intent`: no máximo uma chamada de usePower por execução do operador. Operação pronta ao alcance tem prioridade; geração continua possível enquanto caminha/retira ops e quando não há operação executável.
2. `0208 safe means no power`: off/bucket baixo/ameaça impedem qualquer poder, preservando retorno/renew.
3. `0208 waiting for levels`: operador sem poderes informa waiting:levels; nenhum nível ou recurso é fabricado. Não alterar contabilidade de GPL nem comprar power.
4. `0208 truthful diagnostics`: powerStatus reconhece que lifecycle automático existe; expõe motivo e poderes reais, sem afirmar investimento/CPU/produção comprovados.

## Scope

Correção de seleção de intents e diagnóstico. Economia de GPL, compra de power, gate48h, plano de evolução e demais poderes permanecem sob seus contratos existentes. Criar operador nível0 é permitido; falta power físico para alcançar níveis úteis no snapshot, não travamento do upgrade.
