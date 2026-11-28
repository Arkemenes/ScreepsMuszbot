// ROADMAP 0188: offline checks for server/local-mods/token-page policy, routes, and UI invariants.
module.exports = function (project, assert) {
    const { execFileSync } = require("child_process");
    const fs = require("fs");
    const path = require("path");

    const modDir = path.join(project, "server/local-mods/token-page");
    const {
        profileEndpoints,
        tokenProfile,
        isSecureRequest,
        isPlayerSession,
    } = require(path.join(modDir, "policy"));

    assert(
        JSON.stringify(profileEndpoints("read")) ===
            JSON.stringify({
                "GET /api/user/memory": true,
                "GET /api/user/memory-segment": true,
            }),
        "0188: read profile enables Memory and segment GET routes"
    );
    assert(
        JSON.stringify(profileEndpoints("write")) ===
            JSON.stringify({
                "GET /api/user/memory": true,
                "GET /api/user/memory-segment": true,
                "POST /api/user/memory": true,
                "POST /api/user/memory-segment": true,
            }),
        "0188: write profile enables read and write Memory and segment routes"
    );
    assert(profileEndpoints("full") === null, "0188: full profile is rejected");
    assert(profileEndpoints("__proto__") === null, "0188: prototype key is rejected as profile");
    assert(
        tokenProfile({ full: true, endpoints: {} }) === "existing",
        "0188: full tokens map to existing profile"
    );
    assert(
        tokenProfile({
            full: false,
            endpoints: {
                "GET /api/user/memory": true,
                "GET /api/user/memory-segment": true,
            },
        }) === "read",
        "0188: read scopes map back to read profile"
    );
    assert(
        tokenProfile({
            full: false,
            endpoints: {
                "GET /api/user/memory": true,
                "GET /api/user/memory-segment": true,
                "POST /api/user/memory": true,
                "POST /api/user/memory-segment": true,
            },
        }) === "write",
        "0188: write scopes map back to write profile"
    );
    assert(
        tokenProfile({ full: false, endpoints: { "GET /api/user/memory": true } }) === "existing",
        "0188: partial custom scopes map to existing profile"
    );

    const makeReq = ({ encrypted = false, remoteAddress = "127.0.0.1", proto } = {}) => ({
        socket: { encrypted, remoteAddress },
        get(header) {
            return header.toLowerCase() === "x-forwarded-proto" ? proto : undefined;
        },
    });
    assert(isSecureRequest(makeReq({ encrypted: true }), "") === true,
        "0188: direct TLS request is accepted");
    assert(isSecureRequest(makeReq({ encrypted: false }), "") === false,
        "0188: plain HTTP without trusted proxy is rejected");
    assert(
        isSecureRequest(
            makeReq({ remoteAddress: "::ffff:127.0.0.1", proto: "https" }),
            "127.0.0.1"
        ) === true,
        "0188: trusted proxy with HTTPS forwarded proto is accepted"
    );
    assert(
        isSecureRequest(
            makeReq({ remoteAddress: "10.0.0.5", proto: "https" }),
            "127.0.0.1"
        ) === false,
        "0188: untrusted peer cannot spoof X-Forwarded-Proto"
    );
    assert(
        isSecureRequest(
            makeReq({ remoteAddress: "127.0.0.1", proto: "http" }),
            "127.0.0.1"
        ) === false,
        "0188: trusted proxy forwarding http is rejected"
    );
    assert(
        isPlayerSession({ user: { _id: "u1" } }) === true &&
            isPlayerSession({ user: { _id: "u1", banned: true } }) === false &&
            isPlayerSession({ user: { _id: "u1" }, apiToken: { full: false } }) === false &&
            isPlayerSession({}) === false,
        "0188: only active non-banned player sessions without apiToken pass"
    );

    // Static CSP / ephemeral session invariants on browser assets
    const html = fs.readFileSync(path.join(modDir, "public/index.html"), "utf8");
    const uiJs = fs.readFileSync(path.join(modDir, "public/ui.js"), "utf8");
    assert(
        html.includes('href="/account/tokens/ui.css"') &&
            html.includes('src="/account/tokens/ui.js"') &&
            !/<script\b[^>]*>[^<\s]/i.test(html) &&
            !/<style\b/i.test(html) &&
            !/\sstyle\s*=/i.test(html),
        "0188: index.html uses strict external assets without inline script or style"
    );
    assert(
        uiJs.includes("'/api/auth/signin'") &&
            uiJs.includes("'/account/tokens/api'") &&
            uiJs.includes("'/account/tokens/api/revoke'") &&
            uiJs.includes("'X-Token'") &&
            !/localStorage|sessionStorage|document\.cookie|innerHTML/.test(uiJs),
        "0188: ui.js keeps session ephemeral in memory and avoids unsafe DOM or storage sinks"
    );

    // Run async HTTP route/middleware checks synchronously in an isolated subprocess
    const routeHarness = `
        const assert = require("node:assert/strict");
        const { EventEmitter } = require("node:events");
        const Module = require("node:module");
        const path = require("node:path");

        const modDir = ${JSON.stringify(modDir)};
        const fakeAuthId = "__mock_screeps_backend_auth__";
        const origResolve = Module._resolveFilename;
        Module._resolveFilename = function (request, parent, isMain, options) {
            if (request === "@screeps/backend/lib/game/api/auth") return fakeAuthId;
            return origResolve.call(this, request, parent, isMain, options);
        };

        const users = {
            "session-a": { _id: "acc-a" },
            "session-b": { _id: "acc-b" },
            "banned-a": { _id: "acc-ban", banned: true },
            "api-tok": { _id: "acc-a", apiToken: { full: false } }
        };
        require.cache[fakeAuthId] = {
            id: fakeAuthId,
            filename: fakeAuthId,
            loaded: true,
            exports: {
                tokenAuth(req, res, next) {
                    const tok = req.get("X-Token");
                    const entry = users[tok];
                    if (!entry) return res.status(401).json({ error: "unauthorized" });
                    req.user = { _id: entry._id, banned: entry.banned };
                    if (entry.apiToken) req.apiToken = entry.apiToken;
                    return next();
                }
            }
        };

        const routes = [];
        const router = {
            use(prefix, fn) { routes.push({ method: "USE", path: prefix, handlers: [fn] }); },
            get(p, ...handlers) { routes.push({ method: "GET", path: p, handlers }); },
            post(p, ...handlers) { routes.push({ method: "POST", path: p, handlers }); }
        };
        const tokens = [];
        let seq = 1;
        const backend = new EventEmitter();
        const auth = {
            router,
            async getUserTokens(userId) {
                return tokens.filter((t) => t.user === userId);
            },
            async createToken(userId, opts) {
                const raw = "12345678-0000-0000-0000-00000000000" + seq;
                tokens.push({
                    _id: "id-" + seq++,
                    user: userId,
                    token: raw,
                    description: opts.description,
                    full: opts.full,
                    endpoints: opts.endpoints
                });
                return raw;
            },
            async deleteToken(userId, id) {
                const idx = tokens.findIndex((t) => t.user === userId && t._id === id);
                if (idx !== -1) tokens.splice(idx, 1);
            }
        };
        const mod = require(modDir);
        mod({ backend, auth });
        backend.emit("expressPreConfig");

        async function dispatch({ method, url, headers = {}, body, encrypted = true }) {
            const parsedUrl = new URL(url, "https://localhost");
            const query = Object.fromEntries(parsedUrl.searchParams.entries());
            const req = new EventEmitter();
            req.method = method;
            req.url = parsedUrl.pathname;
            req.query = query;
            req.socket = { encrypted, remoteAddress: "127.0.0.1" };
            const lowerHeaders = Object.fromEntries(
                Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
            );
            req.get = (name) => lowerHeaders[name.toLowerCase()];

            const resHeaders = {};
            const res = {
                statusCode: 200,
                body: null,
                sentFile: null,
                status(code) { this.statusCode = code; return this; },
                set(objOrName, val) {
                    if (typeof objOrName === "string") resHeaders[objOrName.toLowerCase()] = val;
                    else for (const [k, v] of Object.entries(objOrName)) resHeaders[k.toLowerCase()] = v;
                    return this;
                },
                json(payload) { this.body = payload; return this; },
                sendFile(file, opts) { this.sentFile = path.join(opts.root, file); return this; }
            };

            const stack = [];
            for (const layer of routes) {
                if (layer.method === "USE" && parsedUrl.pathname.startsWith(layer.path)) {
                    stack.push(...layer.handlers);
                } else if (layer.method === method && layer.path === parsedUrl.pathname) {
                    stack.push(...layer.handlers);
                }
            }

            let idx = 0;
            const runNext = () => {
                if (idx >= stack.length) return Promise.resolve();
                const fn = stack[idx++];
                if (fn.length === 3) {
                    return new Promise((resolve) => {
                        let advanced = false;
                        const ret = fn(req, res, () => {
                            advanced = true;
                            resolve(runNext());
                        });
                        if (ret && typeof ret.then === "function") {
                            ret.then(() => { if (!advanced) resolve(); });
                        } else if (!advanced) {
                            resolve();
                        }
                    });
                }
                return Promise.resolve(fn(req, res));
            };

            const done = runNext();
            if (body !== undefined) {
                const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
                queueMicrotask(() => {
                    req.emit("data", buf);
                    req.emit("end");
                });
            } else {
                queueMicrotask(() => req.emit("end"));
            }
            await done;
            return { status: res.statusCode, headers: resHeaders, body: res.body, sentFile: res.sentFile };
        }

        (async () => {
            const plain = await dispatch({ method: "GET", url: "/account/tokens", encrypted: false });
            assert.equal(plain.status, 426);
            assert.equal(plain.headers["cache-control"], "no-store");
            assert.match(plain.headers["content-security-policy"], /frame-ancestors 'none'/);

            const page = await dispatch({ method: "GET", url: "/account/tokens" });
            assert.equal(page.status, 200);
            assert.ok(page.sentFile.endsWith(path.join("public", "index.html")));

            const queryTok = await dispatch({
                method: "GET",
                url: "/account/tokens/api?_token=session-a",
                headers: { "X-Token": "session-a" }
            });
            assert.equal(queryTok.status, 401);

            const apiTok = await dispatch({
                method: "GET",
                url: "/account/tokens/api",
                headers: { "X-Token": "api-tok" }
            });
            assert.equal(apiTok.status, 403);

            const bannedTok = await dispatch({
                method: "GET",
                url: "/account/tokens/api",
                headers: { "X-Token": "banned-a" }
            });
            assert.equal(bannedTok.status, 403);

            const badMime = await dispatch({
                method: "POST",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a", "Content-Type": "text/plain" },
                body: JSON.stringify({ profile: "read" })
            });
            assert.equal(badMime.status, 415);

            const emptyBody = await dispatch({
                method: "POST",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a", "Content-Type": "application/json" }
            });
            assert.equal(emptyBody.status, 400);

            const malformedJson = await dispatch({
                method: "POST",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a", "Content-Type": "application/json" },
                body: "{bad"
            });
            assert.equal(malformedJson.status, 400);

            const tooLarge = await dispatch({
                method: "POST",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a", "Content-Type": "application/json" },
                body: "x".repeat(2050)
            });
            assert.equal(tooLarge.status, 413);

            const longDesc = await dispatch({
                method: "POST",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a", "Content-Type": "application/json" },
                body: JSON.stringify({ profile: "read", description: "a".repeat(81) })
            });
            assert.equal(longDesc.status, 400);

            const badProfile = await dispatch({
                method: "POST",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a", "Content-Type": "application/json" },
                body: JSON.stringify({ profile: "full" })
            });
            assert.equal(badProfile.status, 400);

            const issuedRead = await dispatch({
                method: "POST",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a", "Content-Type": "application/problem+json; charset=utf-8" },
                body: JSON.stringify({ profile: "read", description: "  reader  " })
            });
            assert.equal(issuedRead.status, 200);
            assert.equal(issuedRead.body.ok, 1);

            const listA = await dispatch({
                method: "GET",
                url: "/account/tokens/api",
                headers: { "X-Token": "session-a" }
            });
            assert.equal(listA.status, 200);
            assert.equal(listA.body.tokens.length, 1);
            assert.equal(listA.body.tokens[0].profile, "read");
            assert.equal(listA.body.tokens[0].description, "reader");
            assert.ok(listA.body.tokens[0].token.includes("-****-"));

            const crossRevoke = await dispatch({
                method: "POST",
                url: "/account/tokens/api/revoke",
                headers: { "X-Token": "session-b", "Content-Type": "application/json" },
                body: JSON.stringify({ id: listA.body.tokens[0].id })
            });
            assert.equal(crossRevoke.status, 404);

            const ownerRevoke = await dispatch({
                method: "POST",
                url: "/account/tokens/api/revoke",
                headers: { "X-Token": "session-a", "Content-Type": "application/json" },
                body: JSON.stringify({ id: listA.body.tokens[0].id })
            });
            assert.equal(ownerRevoke.status, 200);
            assert.equal(tokens.length, 0);
        })().catch((err) => {
            console.error(err.stack || err);
            process.exit(1);
        });
    `;

    execFileSync(process.execPath, ["-e", routeHarness], { stdio: "inherit" });
    assert(true, "0188: token-page route handlers enforce TLS, session, profiles, masking, and owner revocation");
};
