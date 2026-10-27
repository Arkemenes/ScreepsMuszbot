# 0203 — Usar energia de storage estrangeiro em sala própria — Plan

## Modules

- `src/roles/hauler.js` (`pickLoadNow`): enquanto não existe `room.storage` próprio, considerar storages `!my` como fonte local somente depois dos alvos de maior prioridade e quando um consumidor próprio tem demanda livre. Escolher candidato acessível e protegido por nenhuma rampart hostil.
- `src/rooms/needs.js` usa `energyPiles(room)` para estimar energia que o builder realmente consegue coletar; isso alinha o pedido de população às fontes existentes, incluindo salvage estrangeiro acessível.
- Reutilizar `roomCache.structuresByType`, `reservations.available` e `reservations.availableDeliver`; limitar carga à demanda e à capacidade livre do creep e fixar o consumidor como destino.
- Não atribuir a estrutura a `room.storage`, nem permitir que o fluxo de depósito escolha esse storage.
- `test/smoke.js`: cenários para demanda, rampart e repetição com reservas.

## Data

Sem estado persistente novo. `forcedDeliver` e as reservas existentes mantêm o trajeto durante a carga; o ID do storage só é usado como alvo do intent atual.

## Risks

- O engine retorna erro se o tile estiver protegido por rampart hostil; o filtro evita essa chamada e deixa o hauler procurar as fontes normais.
- Estoque e demanda mudam durante o tick; o valor transferível é limitado pela reserva atual e o intent continua sujeito às regras do engine.
- A estrutura estrangeira não pode ser tratada como destino: o caminho fica restrito à retirada e à entrega a um consumidor próprio.
