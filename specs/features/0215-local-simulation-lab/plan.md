# 0215 — Plan

## Approach
Wayfinder já mapeou as decisões. A autonomia permite escolher standalone + WSL2 e cenários sintéticos primeiro. Execução em estágios: P0 prova técnica, P1 produto mínimo, P2 importação. Nenhuma etapa se declara completa por resultado de outra.

P0 mantém dependências oficiais em instalação Linux separada. Criar ferramentas em tools/simulation/ sem imports pelo src/main.js. Controlar o servidor pelos ganchos oficiais de config/driver, sem fork de regras. Coordenar fim de tick completo antes de registrar frame. Reset usa nova execução e estado inicial, sem reutilizar VM.

A prova inicial pode usar bot fixture mínimo para isolar ambiente, mas deve ser rotulada fixture. Depois testar bundle real por build separado; não chamar grunt em workers. Cenário e replay são arquivos JSON versionados; renderer consome somente replay e gera clipe multi-sala. Viewer interativo e importação oficial não bloqueiam a prova.

## Modules
tools/simulation/: runner/prova, cenário piloto, renderer e scripts auxiliares estritamente necessários. Novas dependências em package próprio, não no package.json raiz.
specs/features/0215-local-simulation-lab/: spec/plan/tasks.
Nenhuma alteração de src/ nesta fase. Lead integra documentação e regressões de contratos no smoke se aplicável.

## Data shapes
Cenário: schemaVersion, source/provenance, shard, initialTick, rooms[], users, objects, memory, segments, command{name,args,tick,phase}, limits, assumptions.
Replay: schemaVersion, engine/package versions, scenario hash, bot hash/fixture label, frames[{tick, rooms, objects, logs/errors}], command result, summary, coverage.
Usar JSON sem segredos. Preservar IDs e registrar qualquer remapeamento. Não prometer suporte a campos ainda não importados.

Comando fixture é executado exactly-once e produz evidência no estado; comando inválido falha explicitamente. Replay inclui terreno e estados para renderização independente em processo novo. Igualdade canônica ordena chaves/IDs e exclui somente tempo de parede, CPU e paths voláteis: qualquer divergência física/Memory relevante falha o controle A/A e impede atribuição causal em A/B.

## Risks & mitigations
Dependências nativas: validar instalação real WSL. Tick incompleto: sincronizar na fronteira de commit global e conferir exatamente N. Reset: processos próprios isolados e novo banco; nunca tocar servidor existente. Mídia: renderer offline com limite de frames/resolução. Dados externos incompletos: P2 exige relatório, não inferência silenciosa.

## Validation
Checks sintáticos e smoke do repo. Prova real deve registrar versões, ticks, travessia, replay e divergências em repetição. Mídia reexportada sem engine. Build público de verificação com cópia suprimida por ambiente isolado. Diff de terceiros preservado.
