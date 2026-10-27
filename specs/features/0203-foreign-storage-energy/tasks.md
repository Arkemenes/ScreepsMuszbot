# 0203 — Usar energia de storage estrangeiro em sala própria — Tasks

- [x] T1 tratar `room.storage` como armazenamento oficial independentemente do dono.
  - verify: smoke `0203: hauler withdraws energy from an accessible foreign storage for a hungry room consumer`.
- [x] T2 respeitar ramparts privados e validar reserva/demanda no mesmo ciclo de seleção.
  - verify: smoke `0203: hauler skips foreign storage protected by a hostile rampart` e `0203: foreign storage load respects remaining consumer demand`.
- [x] T3 incluir storage da sala em estoque, reservas e destinos, sem filtrar pelo dono.
  - verify: smoke `0203: foreign room.storage participates in reserves, stock, and destinations`.
- [x] T4 alinhar o cálculo de builder com as fontes elegíveis de `energyPiles`.
  - verify: smoke `0203: accessible foreign storage energy makes a builder wanted`.
- [x] T5 validar checks, smoke, build e atualizar ROADMAP/ARCHITECTURE.
- [x] T6 follow-up ARK-236: população não conta room.storage sob rampart privado; público mantém admissão. Regressão falhou antes e passou depois, revisão Alethe job-10 aprovada. Smoke13.520/check2JS/grunt161 verdes; bundle copiado ao cliente.

Live26/10: W4N48 controller5560→6266, builder/upgraders com energia, build90/upgrade100 na janela; storage estrangeiro922044 incluído no estoque oficial. Sem rampart no cenário live; ramificações privado/público cobertas offline. Snapshot não atribui individualmente cada retirada.
