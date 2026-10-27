# 0205 — Tasks

- [x] T1 reduzir o preview normal para um tick em três, preservando overrides.
  - verify: assertions de configuração default, override `1` e `0`.
- [x] T2 compartilhar classificação de links por sala/tick.
  - verify: cinco consultas classificam 300 estruturas uma vez; tick seguinte reclassifica; seleção/filtros equivalentes.
- [x] T3 evitar busca de caminho para o único container adjacente elegível.
  - verify: chamada de `findClosestByPath` é zero no caso único adjacente e permanece para casos gerais.
- [x] T4 validar sintaxe, smoke, build e atualizar grafo/docs.
  - verify: comandos da definição de pronto do projeto.
- [x] T5 registrar validação live pós-sincronização quando a janela de 60 ticks estiver disponível.
  - 26/10: janela83891352–83891411 sem reset, script15,469/max32,96; accountingwarm18,992, bucket2949/limite20. Bundle misto: sem ganho causal isolado nem estabilidade prolongada demonstrados; acompanhamento na ARK-203.
