# Plan

1. Montar `server/local-mods/token-page` no backend do Screeps junto com `screepsmod-auth` 2.9.0. As rotas de conta usam a autenticação e o armazenamento existentes. Os perfis fixam método e rota no servidor.
2. Servir uma página no mesmo host da API. O navegador mantém a sessão apenas em memória e envia `X-Token` nas operações de conta. A resposta de emissão recebe `Cache-Control: no-store`.
3. Ensaiar HTTPS, sessões e separação de contas em laboratório. Com Sol, conferir o stack arm64, a origem HTTPS e a reversão do mod e da configuração. Confirmar a escrita persistida pelo engine.
4. Fazer conferência independente sobre a branch remota antes do Gate 2. Após aceite, Sol aplica o candidato e valida o fluxo na instância.
