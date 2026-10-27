# 0211 — energyReport persistence — Tasks

Ordenadas. Cada tarefa termina num check. `(AC#)` referencia `spec.md`.

- [x] 1. Config: bloco `energyReport.persist.*` em `src/utils/config.js`.
  - verify: `node --check src/utils/config.js`
- [x] 2. `src/utils/energyReportStore.js`: `encode`/`decode` (colunas, dicionários, versão), escada de tamanho, `poll`, `due`, `save`, `status`, `wipe`, `reset`. `(AC1, AC6, AC7)`
  - verify: `node --check src/utils/energyReportStore.js` · smoke `"0211 round trip: …"`, `"0211 size: …"`
- [x] 3. `energyReport.js`: `persist()` / `mergeRestored()` em `observe()` sob o span `energyReport.persist`; `resetHeap()`; `reset()` apaga o persistido. `(AC2–AC5, AC8)`
  - verify: `node --check src/utils/energyReport.js` · smoke `"0211 reset mid-window: …"`, `"0211 dedupe: …"`
- [x] 4. `planStore.activate()`: aloca o id da pseudo-chave, `bindSegment`, inclui no `setActiveSegments` só enquanto a restauração está pendente. `(AC9)`
  - verify: `node --check src/utils/planStore.js` · smoke `"0211 segments: …"`
- [x] 8. Revisão independente (defeitos 4 e 7) — escritos, execução pendente do lead `(AC10, AC11)`
  - `energyReportStore.save()` adia quando o segmento não cabe nas dez chaves (`deferred`, `writePending()`, `due()` verdadeiro); `planStore.activate()`: relatório só na restauração, um slot livre no tick após adiamento, planos já no heap e segmentos vazios conhecidos por último
  - verify: `node --check src/utils/energyReportStore.js src/utils/planStore.js` · smoke `"0211 segments: …"` (seção 6 de `test/energyReportPersistCases.js`)
- [x] 9. Segunda revisão independente (defeito residual do 7) — escrito, execução pendente do lead
  - `planStore.activate()` lembra no heap (`knownEmpty`: sala → id) os segmentos lidos sem conteúdo, mesmo depois de saírem do conjunto ativo; assim dois previews vazios não se revezam no slot livre e um terceiro, desejado, é ativado em 3 ticks · smoke `"0211 segments: two known-empty previews ..."`
  - verify: `node --check src/utils/planStore.js` · `node test/smoke.js "$(pwd)"` verde
- [ ] 5. `test/energyReportPersistCases.js` + registro em `test/smoke.js` (escritos; execução pendente). `(AC1–AC9)`
  - verify: `node --check` nos arquivos tocados · `node test/smoke.js "$(pwd)"` verde, 0 FAIL
- [ ] 6. `npx grunt` builda (feito pelo lead); `ROADMAP.md` 0211 → done; `ARCHITECTURE.md` (módulo novo + segmento do relatório).
- [ ] 7. Depois do deploy, conferir ao vivo (uma consulta): `energyReportPersistStatus()` (`outcome: "restored"`, `bytes`, `level`, `truncated: false`) e que `coverage >= 0.9` volta em poucos ticks após o próximo deploy.

## Notes

- Não existe id de segmento livre (0..9 do histórico de mercado, 10..99 dos planos);
  por isso a alocação passa pelo mapa de `planStore` em vez de uma constante em config.
- O ambiente de implementação não permitiu executar `node` (nem `--check` nem o
  smoke); a verificação feita foi por leitura. Rodar os checks da tarefa 5 antes de aceitar.
- Tamanho: os números medidos saem na linha `[0211] realistic 8 rooms x 151 blocks: …`
  do smoke.
