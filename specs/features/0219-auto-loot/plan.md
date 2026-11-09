# 0219 — Plan

Wayfinder avaliado: feature delimitada, decisões resolvidas no briefing e na
spec; cabe nesta sessão e dispensa mapa de tickets. Execução direta nesta
unidade, sem workers ou CLI da Alethe pelo contrato explícito.

1. `rooms/autoLoot.js`: discovery de intel existente, roster compacto,
   amostragem de visão, estimativa econômica e início de missões. Expor
   diagnóstico de console e agregado de stats. Limitar também caches no heap.
2. `rooms/looting.js`: nomear/exportar o caminho de criação existente, expor
   seleção da mãe e gate de vida; cancelar missão automática em alvo próprio
   ou aliado antes de spawn/ação, preservando missões manuais.
3. `structures/observer.js`: encaixar uma candidata vencida na coordenação
   existente, após pedidos explícitos e antes de highway/exploração.
4. `main.js`: tick sob guard depois do intel. `utils/config.js`: defaults e
   off switch em `autoLoot`. Sem alteração de cadência/preços do mercado.
5. Smoke com mundo isolado, visão, stores, rotas e preços controlados;
   restaurar mocks. Validar checks e atualizar spec/tasks/ROADMAP/arquitetura.

Riscos: amostragem pode não ver atividade entre visitas; ROI é estimativa,
não garantia. Falta de cobertura dos observers mantém alvo sem autorização.
Reservas de custo de drainers são conservadoras e podem rejeitar lucro real.
