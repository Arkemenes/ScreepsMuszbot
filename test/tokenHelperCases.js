// MUS-305: offline checks for server/local-mods/token-helper (CLI-only token self-service).
module.exports = async function (project, assert) {
    const path = require("path");
    const modDir = path.join(project, "server/local-mods/token-helper");
    const enable = require(modDir);
    const pkg = require(path.join(modDir, "package.json"));
    assert(pkg.name === "token-helper" && pkg.main === "index.js", "token-helper package metadata");

    // Graceful without CLI.
    enable({});
    enable({ cli: {} });

    function makeConfig(rows, failRemoval) {
        const listeners = [];
        const config = {
            cli: { on: (name, fn) => listeners.push([name, fn]) },
            auth: {
                async createToken(user, opts) {
                    config.created.push([user, opts]);
                    return "abcdef12-0000-0000-0000-000000000000";
                },
                async getUserTokens(user) {
                    return rows.filter((r) => r.user === user);
                },
            },
            common: { storage: { db: { "users.tokens": {
                async removeWhere(q) {
                    config.removals.push(q);
                    if (failRemoval) return;
                    for (let i = rows.length - 1; i >= 0; i--) {
                        if (rows[i]._id === q._id && rows[i].user === q.user) rows.splice(i, 1);
                    }
                },
            } } } },
            created: [],
            removals: [],
        };
        enable(config);
        const sandbox = {};
        listeners.forEach(([, fn]) => fn(sandbox));
        return { config, listeners, helper: sandbox.tokenHelper };
    }

    const readScopes = { "GET /api/user/memory": true, "GET /api/user/memory-segment": true };
    const writeScopes = Object.assign({}, readScopes, {
        "POST /api/user/memory": true,
        "POST /api/user/memory-segment": true,
    });
    const rows = [
        { _id: 42, user: "u1", token: "11111111-aaaa-bbbb-cccc-dddddddddddd", endpoints: readScopes, description: "bot" },
        { _id: "s1", user: "u2", token: "22222222-aaaa-bbbb-cccc-dddddddddddd", full: true },
    ];
    const { config, listeners, helper } = makeConfig(rows);
    assert(listeners.length === 1 && listeners[0][0] === "cliSandbox", "token-helper registers cliSandbox");

    let r = await helper.create("u1", "read", " reader ");
    assert(r.ok === true && typeof r.token === "string", "create read ok");
    assert(JSON.stringify(config.created[0][1]) === JSON.stringify({ full: false, endpoints: readScopes, description: "reader" }), "read scopes exact");
    r = await helper.create("u1", "write");
    assert(r.ok && JSON.stringify(config.created[1][1].endpoints) === JSON.stringify(writeScopes) && config.created[1][1].description === null, "write scopes exact");
    for (const bad of ["full", "admin", "", null, undefined, {}, "__proto__"]) {
        r = await helper.create("u1", bad, "x");
        assert(r.ok === false && r.error === "invalid_profile", "invalid profile rejected");
    }
    assert((await helper.create("", "read")).error === "invalid_user_id", "empty user rejected");
    assert((await helper.create({ a: 1 }, "read")).error === "invalid_user_id", "non-string user rejected");
    assert((await helper.create("u1", "read", "x".repeat(81))).error === "invalid_name", "long name rejected");
    assert((await helper.create("u1", "read", 5)).error === "invalid_name", "non-string name rejected");
    assert(config.created.length === 2, "invalid input never issued tokens");
    const { helper: legacyHelper } = makeConfig([{ _id: "s0", user: "u1", token: "12345678" }]);
    const malformed = await legacyHelper.list("u1");
    assert(!JSON.stringify(malformed).includes("12345678"), "unexpected token formats are fully masked");

    r = await helper.list("u1");
    assert(r.ok && r.tokens.length === 1, "list scoped to owner");
    assert(JSON.stringify(r.tokens[0]) === JSON.stringify({
        id: "42", token: "11111111-****-****-****-************", profile: "read", name: "bot",
    }), "list masks token");
    assert(!JSON.stringify(r).includes("aaaa-bbbb"), "list has no plaintext token");
    r = await helper.list("u2");
    assert(r.tokens[0].profile === "existing" && r.tokens[0].name === null, "full token reported as existing");

    // Owner-only removal.
    assert((await helper.revoke("u2", "42")).error === "token_not_found", "other owner cannot revoke");
    assert(config.removals.length === 0 && rows.length === 2, "no removal for foreign token");
    assert((await helper.revoke("u1", 42)).error === "invalid_token_id", "numeric id input rejected");
    r = await helper.revoke("u1", "42");
    assert(r.ok === true && Object.keys(r).length === 1, "revoke ok");
    assert(config.removals.length === 1 && config.removals[0]._id === 42 && config.removals[0].user === "u1", "removal keeps stored id type");
    assert(rows.length === 1, "record removed");

    // Failed removal and infrastructure errors.
    const failing = makeConfig([{ _id: 7, user: "u1", token: "t", endpoints: readScopes }], true);
    r = await failing.helper.revoke("u1", "7");
    assert(r.ok === false && r.error === "token_operation_failed", "failed removal reported");
    failing.config.auth.getUserTokens = async () => { throw new Error("db secret /path"); };
    r = await failing.helper.list("u1");
    assert(r.ok === false && r.error === "token_operation_failed" && !JSON.stringify(r).includes("secret"), "infra error generic");
};
