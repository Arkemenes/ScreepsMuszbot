# 0209 — Upgrader sob demanda com evidência atribuída

- **Status:** planned; primeira tranche de observação, cap ainda não autorizado pelos dados.
- **Issue:** ARK-204.
- **Created:** 2026-10-26.

## Problem

A utilização atual conta WORK de creeps que emitiram ação, inclusive efeito zero. `spend.upgrade` e progresso do controller misturam upgrader, builder e helper. Throttle, transporte e falta de energia podem parecer ociosidade. Além disso, reduzir `needs.upgrader` converte os vivos em builders. Portanto, utilização média baixa não demonstra capacidade dispensável.

## Desired outcome

Reduzir somente reposição de capacidade marginal comprovadamente ociosa, preservando progresso útil e os controles existentes. Antes de qualquer cap, produzir evidência por role e diagnóstico explícito das lacunas. A primeira tranche não altera spawn, roles, corpos, prioridades ou política de upgrade.

## Acceptance — tranche de observação

1. `0209 role attribution`: resolver WORK agrega energia/efeito estimados de upgrade por role, limites de energia, ações e unknown, sem materializar/copiar events ou varrer creeps novamente.
2. `0209 mixed contributors`: builder/helper/upgrader continuam separados; concorrência/efeito zero preservam incerteza. Estimativa nunca é chamada de produção confirmada.
3. `0209 report evidence`: energyReport agrega esses dados nos blocos existentes, com cobertura/gaps/reset; delta observado do controller fica separado, nunca atribuído artificialmente a um role.
4. `0209 observe only`: diagnóstico mantém legacyTarget=spawnTarget, incluindo quando há evidência. Dados ausentes, threat, shortfall, override e RCL8 têm motivos; nenhuma conversão/reciclagem ou redução é emitida.
5. WORK do relatório existente é nominal; execução/throttle e capacidade marginal individual continuam não comprovados e bloqueiam cap. Dados derivados ficam no heap; stats compactas, nenhuma série persistente nova.

### Precisões da revisão Alethe

Ledger off, falha de resolução, hooks incompletos e dados ausentes não são zero observado. Role ausente tem bucket unknown próprio. Conservar ações desconhecidas e motivos. Bounds finitos satisfazem `energyLower <= gasto possível <= energyUpper`; unknown tem inferior0, superior não demonstrável tem flag explícita de indisponibilidade, sem serializar Infinity como número nulo aparentemente válido. Efeito zero isolado não prova ociosidade nem exige unknown.

Accessor compartilhado não cria eventos nem copia a view; resolução posterior com events não duplica totais. Cobertura temporal e completude da atribuição são diferentes. Delta do controller inclui intervalo real e fica indisponível com mudança de RCL/reset/snapshots incompatíveis. Diagnóstico não modifica nenhuma propriedade do objeto wanted nem invalida caches. T5/T6 são etapas posteriores à revisão da nova evidência; não usar média por role como prova marginal.

## Etapa seguinte — gates obrigatórios antes de cap

Separar legacyTarget pós-autoscale/override/conversões/helpers do spawnTarget experimental; conversão continua lendo legado. Reduzir no máximo um slot, piso1 quando legado>0, RCL8 legado, override vence, helpers só após chegada. Provar contribuição marginal dispensável, capacidade restante sob throttle e reposição antes de risco de downgrade. Guardas de progresso/cobertura/regime/economia e recuperação medida até primeiro trabalho útil. Uma sala, uma vida completa após ausência efetiva, sem outras intervenções. Sem prova, nenhum caso elegível é resultado válido.

## Constitution check

Reusar o resolver WORK e os blocos do energyReport. Nenhum scan adicional, sem hooks novos, sem objetos de jogo em Memory, subsistemas sob guards existentes. Defaults da observação habilitados; piloto sem cap até cumprir gates.
