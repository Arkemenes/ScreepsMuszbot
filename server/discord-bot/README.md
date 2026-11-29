# Operator token commands

Use these commands in the Screeps Discord server after a server administrator links your Discord account to your Screeps player account.

| Command | What it does |
| --- | --- |
| `/user token create profile:read` | Creates a token that reads your Memory and segments. |
| `/user token create profile:write name:My integration` | Creates a token that reads and writes your Memory and segments. The name is optional. |
| `/user token list` | Lists your tokens with masked values and the IDs used to revoke them. |
| `/user token revoke id:<token ID>` | Revokes one of your tokens. |

The Operator shows the new token in a private response. Save it when it appears. To rotate it, create a replacement, update your integration, and revoke the old token by ID.

## Runtime files

The Screeps service loads the companion `token-helper` mod. The Operator uses the existing internal CLI connection. The host supplies its existing local configuration and account links. `links.example.json` shows the shape of a fresh link store. Keep the live `links.json` in place when syncing the source.

`create`, `list` and `revoke` always act on the Screeps account linked to whoever sends the command; there is no `user` option. The legacy full-access operation is available to admins as `/user token full`. An administrator also manages Discord account links with `/link set`.
