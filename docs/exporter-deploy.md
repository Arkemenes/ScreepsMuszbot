# Trocar o exporter no servidor

Procedimento para publicar uma nova versão de `exporter.py`. Rode a partir da raiz do
repositório, com `ssh` configurado para o alias `server-do-lagarto-2`.

O exporter roda no serviço `screeps-exporter` do compose em `~/screeps-server`, que monta
só o arquivo `./screeps-exporter/exporter.py`. Cada início do container reinstala as
dependências com `pip`, então a volta leva cerca de 30 a 60 segundos.

## Passos

1. Valide a sintaxe local sem gerar `.pyc`:

   ```bash
   python -c "import ast,sys; ast.parse(open('exporter.py',encoding='utf-8').read())"
   ```

2. Faça o backup e publique. Use `cp` para sobrescrever o arquivo: ele mantém o mesmo
   inode, necessário porque o container monta o arquivo, e não a pasta.

   ```bash
   scp exporter.py server-do-lagarto-2:/tmp/exporter.py.new
   ssh server-do-lagarto-2 'cd ~/screeps-server/screeps-exporter && \
     cp exporter.py exporter.py.bak-$(date +%Y%m%d-%H%M) && \
     cp /tmp/exporter.py.new exporter.py && rm /tmp/exporter.py.new'
   ```

3. Reinicie só esse container:

   ```bash
   ssh server-do-lagarto-2 'cd ~/screeps-server && docker compose restart screeps-exporter'
   ```

4. Confirme, depois de cerca de 1 minuto:

   ```bash
   ssh server-do-lagarto-2 'cd ~/screeps-server && docker compose logs --tail=20 screeps-exporter'
   ssh server-do-lagarto-2 'curl -s localhost:9101/metrics | grep -E "^screeps_cpu_(bucket|used) "'
   ```

   Os dois valores devem aparecer. Nos logs, não pode haver traceback, HTTP 429 nem erro
   repetido.

## Reverter

```bash
ssh server-do-lagarto-2 'ls -t ~/screeps-server/screeps-exporter/exporter.py.bak-*'
ssh server-do-lagarto-2 'cd ~/screeps-server/screeps-exporter && cp exporter.py.bak-AAAAMMDD-HHMM exporter.py'
ssh server-do-lagarto-2 'cd ~/screeps-server && docker compose restart screeps-exporter'
```

## De onde vêm os dados (0223)

O bot publica `Memory.stats` no segmento 99, cerca de 1x por minuto. O exporter lê
`/api/user/memory-segment` e só cai em `/api/user/memory?path=stats` se o segmento vier
vazio ou inválido. Publique o exporter antes de um bot que mude esse formato: o fallback
cobre a transição.

Para devolver os stats à Memory no jogo, use o comando abaixo. O bot esvazia o segmento
sozinho, e o exporter volta a ler a Memory:

```js
Memory.settings.stats = Object.assign(Memory.settings.stats || {}, { segment: { enabled: false } });
```
