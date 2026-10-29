# 0215 — Tasks

## P0 — prova técnica
- [x] Validar WSL2, Node/npm e build tools; criar spec e escolher backend (AC1).
- [x] Revisar spec e plano tecnicamente sob autonomia; incorporar quatro achados do reviewer.
- [x] Instalar standalone oficial em diretório isolado; screeps4.3.0/engine4.3.0/driver5.3.0.
- [x] Criar cenário de duas salas e script fixture identificado; comando exactly-once observável e inválido rejeitado; 20 ticks completos com timeout (AC1–2,6).
- [x] Demonstrar travessia, reset e repetição; A/A física/Memory/intents iguais (AC2–3).
- [x] Salvar replay autossuficiente e gerar GIF em processo Windows novo após encerrar engine no WSL, sem bot/banco (AC4–5).
- [x] Revisão independente: três achados corrigidos e re-review PASS; contratos, smoke e build sem LOCALAPPDATA verdes. Documentação atualizada.
- [x] Commit somente dos arquivos da etapa, quando P0 validado (lead executa após revisão do índice).

## P1 — bot real e comparação
- [ ] Build de src/main.js sem cópia pública; registro/execução de comando real.
- [ ] A/B, primeira divergência e CLI reutilizável.
- [ ] Interface local de inspeção e exportação não interativa.

## P2 — cenários oficiais
- [ ] Matriz de campos/fontes e captura de um caso real delimitado.
- [ ] Proveniência por campo/tick, visibilidade e recorte; hostis explícitos.
- [ ] Reproduzir um bug real, antes/depois e mídia.

## Notes
Autonomia é autorização para avançar, não evidência de aceitação técnica. ARK-318 permanece aberta até entregas verificadas. Não publicar ou modificar o jogo oficial.

### P0 — evidências 28/10

- Runtime persistente em WSL `~/.local/share/screepsmuszbot-lab/runtime`; `setup.sh` fixa screeps4.3.0. O primeiro experimento em /tmp foi descartado por limpeza do WSL após shutdown.
- Inicialização limpa de ACTIVE_ROOMS é necessária: db.original traz salas ativas alheias ao recorte. Corrigido na seed; logs oficiais passaram sem erro.
- Runs frescos A/A com12,20e500ticks completos passaram. Mesmo probe/Memory/intents; travessia E0S0→E1S0; comando1vez.
- `check-lifecycle.cjs` confirmou término por SIGTERM e SIGKILL de filho que ignora SIGTERM.
- `artifacts/replay.json` e `artifacts/demo.gif` gerados e ignorados; GIF de20frames/5fps/duas salas inspecionado visualmente. Exportação em processo Windows após engine encerrada no WSL.
- Comparação canônica remove só metadados de storage nos objetos físicos; preserva até `Memory.objects[].meta/$loki`. Runtime.error reprova o gate.
- Graphify atualizado incrementalmente por AST dos9arquivos, sem rebuild/LLM;7499nodes.
- Workers CLI não puderam escrever/acessar WSL por sandbox; lead implementou. Reviewers read-only produziram os achados e a aprovação focada. Nenhuma mudança de produção ou API do jogo.
