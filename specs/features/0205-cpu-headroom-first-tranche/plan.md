# 0205 — Plano

## Módulos

- `src/utils/config.js`: reduzir a frequência padrão do preview na faixa normal para 1 em 3 ticks.
- `src/utils/energy.js`: classificar links próprios uma vez por sala/tick e compartilhar o resultado entre `hasLinkNetwork()` e `receivingLink()`.
- `src/roles/hauler.js`: selecionar diretamente o único container elegível já adjacente; preservar `findClosestByPath()` nos demais casos.
- `test/cpuHeadroomCases.js` e `test/smoke.js`: regressões offline para os três caminhos.

## Dados e arquitetura

O cache de links vive apenas no heap, com chave `Game.time` e `room.name`. Ele guarda IDs? Não precisa persistir nem resolver objetos: os objetos vivos da lista `roomCache.myStructures(room)` permanecem na heap durante o tick. Nenhum novo campo vai para `Memory`.

O caminho rápido do hauler só substitui a busca quando a lista filtrada contém exatamente um container e o creep já está a distância de retirada 1. A regra mantém a mesma disponibilidade por reserva e o mesmo threshold de energia.

## Riscos e mitigação

- Preview pisca na faixa normal porque `RoomVisual` dura um tick; isso é o custo aceito do intervalo 3 e `planVisual(50)` continua disponível.
- O cache precisa invalidar no tick seguinte e preservar filtro de perigo/controlador por chamada.
- O caminho rápido não decide entre candidatos concorrentes; se houver mais de um elegível, mantém a busca nativa.
- A tranche deve reduzir custo, mas pode ser menor que o déficit de 1,348 CPU/tick. Reavaliar por janela live antes de escolher mudanças de roteamento.

## Validação

`node --check` em cada JavaScript tocado, `node test/smoke.js "$(pwd)"`, `npx grunt`. Após sincronização/publicação pelo operador, medir uma janela completa de pelo menos 60 ticks sem reset e comparar script, warm balance, bucket, throughput e os spans `plan.visualize` / `hauler.pickLoad.containerPath`.
