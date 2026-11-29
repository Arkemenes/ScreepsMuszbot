# Plan

1. Versionar `server/discord-bot/bot.py`, `requirements.txt` e um `links.example.json` vazio. A configuração local fornece `links.json` e as credenciais do bot.
2. Montar `server/local-mods/token-helper` no Screeps. O helper usa `config.auth` por ID de conta e, para revogação, `removeWhere` com filtro de token e proprietário.
3. Manter a autorização do Operator por vínculo validado ou administração. Expor `create`, `list` e `revoke` em inglês, com respostas efêmeras e auditoria de metadados.
4. Ensaiar o candidato remoto em stack arm64 descartável com duas contas. Conferir escopos, revogação, preservação de `links.json` e rollback.
5. Solicitar o Gate 2 com uma conferência independente do commit remoto. Sol aplica e verifica o deploy após o aceite.
