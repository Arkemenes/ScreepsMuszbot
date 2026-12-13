import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

with tempfile.TemporaryDirectory() as fixtures:
    with patch.dict(os.environ, {
        "DISCORD_TOKEN": "discardable-fixture",
        "DISCORD_GUILD_ID": "42",
        "ADMIN_USER_IDS": "1",
        "COOLDOWN_SECONDS": "0",
        "AUDIT_CHANNEL_ID": "",
        "LINKS_FILE": str(Path(fixtures) / "links.json"),
        "BOTS_FILE": str(Path(fixtures) / "bots.json"),
    }):
        import bot


FIXTURE_TOKEN = "12345678-0000-4000-8000-000000000000"
MASKED_TOKEN = "12345678-****-****-****-************"
GROUP = bot.User().get_command("token")


def player(user_id=2, guild_id=42):
    return SimpleNamespace(
        user=SimpleNamespace(id=user_id), guild_id=guild_id,
        response=SimpleNamespace(defer=AsyncMock()),
        followup=SimpleNamespace(send=AsyncMock()),
    )


async def invoke(command_name, interaction, /, **options):
    command = GROUP.get_command(command_name)
    return await command.callback(command.binding, interaction, **options)


class TokenCommandsTest(unittest.IsolatedAsyncioTestCase):
    async def test_command_registration_and_permissions(self):
        command = GROUP.get_command("create")
        self.assertEqual([choice.name for choice in command.parameters[0].choices], ["read", "write"])
        self.assertEqual([param.name for param in command.parameters], ["profile", "name"])
        self.assertTrue(await command._check_can_run(player()))
        self.assertFalse(await command._check_can_run(player(guild_id=43)))
        full = GROUP.get_command("full")
        with self.assertRaises(bot.NotAdmin):
            await full._check_can_run(player())
        self.assertTrue(await full._check_can_run(player(user_id=1)))
        self.assertFalse(await full._check_can_run(player(user_id=1, guild_id=43)))

    async def test_create_uses_verified_id_and_private_reply(self):
        who = player()
        with patch.object(bot.links, "entry", return_value={"id": "linked-1", "username": "One"}):
            with patch.object(bot.cli, "call", new_callable=AsyncMock) as cli:
                cli.side_effect = [
                    {"_id": "linked-1", "username": "One"},
                    {"ok": True, "token": FIXTURE_TOKEN},
                ]
                with patch.object(bot, "audit", new_callable=AsyncMock) as audit:
                    await invoke("create", who, profile="read", name='One "tool"')
        self.assertEqual(cli.await_args_list[1].args[0],
                         'tokenHelper.create("linked-1","read","One \\"tool\\"")')
        who.response.defer.assert_awaited_once_with(ephemeral=True, thinking=True)
        who.followup.send.assert_awaited_once()
        self.assertIn(FIXTURE_TOKEN, who.followup.send.await_args.args[0])
        self.assertTrue(who.followup.send.await_args.kwargs["ephemeral"])
        audit.assert_awaited_once_with(who, "user token create", ok=True)

    async def test_token_commands_have_no_user_parameter(self):
        group = GROUP
        for name in ("create", "list", "revoke"):
            params = {p.name for p in group.get_command(name).parameters}
            self.assertNotIn("user", params, name)
        self.assertIn("user", {p.name for p in group.get_command("full").parameters})

    async def test_list_stays_masked(self):
        who = player()
        with patch.object(bot, "linked_account_info", return_value={"_id": "linked-1"}):
            with patch.object(bot.cli, "call", new_callable=AsyncMock) as cli:
                cli.return_value = {"ok": True, "tokens": [
                    {"id": "id-1", "token": MASKED_TOKEN, "profile": "read", "name": "Fixture"}
                ]}
                with patch.object(bot, "audit", new_callable=AsyncMock):
                    await invoke("list", who)
                self.assertEqual(cli.await_args.args[0], 'tokenHelper.list("linked-1")')
                answer = who.followup.send.await_args
                self.assertIn(MASKED_TOKEN, answer.args[0])
                self.assertTrue(answer.kwargs["ephemeral"])
                cli.return_value["tokens"][0]["token"] = FIXTURE_TOKEN
                who.followup.send.reset_mock()
                with patch.object(bot, "audit", new_callable=AsyncMock):
                    with self.assertRaisesRegex(bot.InvalidInput, "Could not retrieve your token list"):
                        await invoke("list", who)
                who.followup.send.assert_not_awaited()

    async def test_revocation_and_cli_failure_responses(self):
        who = player()
        with patch.object(bot, "linked_account_info", return_value={"_id": "linked-1"}):
            with patch.object(bot.cli, "call", new_callable=AsyncMock) as cli:
                cli.return_value = {"ok": False, "error": "token_not_found"}
                with patch.object(bot, "audit", new_callable=AsyncMock) as audit:
                    with self.assertRaisesRegex(bot.InvalidInput, "No token with that ID"):
                        await invoke("revoke", who, id="foreign")
                    audit.assert_awaited_once_with(who, "user token revoke", ok=False)
                cli.return_value = {"ok": True}
                with patch.object(bot, "audit", new_callable=AsyncMock):
                    await invoke("revoke", who, id="id-1")
                self.assertEqual(cli.await_args.args[0], 'tokenHelper.revoke("linked-1","id-1")')
                who.followup.send.assert_awaited_once_with("Token revoked.", ephemeral=True)
                cli.side_effect = bot.CliError(FIXTURE_TOKEN)
                with patch.object(bot, "audit", new_callable=AsyncMock):
                    with self.assertRaises(bot.InvalidInput) as error:
                        await invoke("create", who, profile="write")
                self.assertNotIn(FIXTURE_TOKEN, str(error.exception))


if __name__ == "__main__":
    unittest.main()
