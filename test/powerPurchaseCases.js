// ROADMAP 0210: buy power on the market while it pays back at the REAL cost, and the split of the
// "no-lab-evidence" reason into missing data (unknown) vs a proven non-positive margin (hold).
module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => path.join(project, "src/utils", n);
    const saved = { game: global.Game, memory: global.Memory };
    const market = require(src("market")), labReport = require(src("labReport")), labReactions = require(src("labReactions"));
    const orderBook = require(src("orderBook")), accounting = require(src("marketAccounting"));
    const tiers = require(src("resourceTiers"));
    const original = { snapshot: market.snapshot, summary: labReport.summary, list: labReactions.list, shortfall: tiers.supplyShortfall,
        query: orderBook.query, available: accounting.available };
    try {
        global.Memory = { settings: {}, rooms: {}, terminalOps: { nextId: 1, operations: {} } };
        const terminal = { store: { getFreeCapacity: () => 100000 } };
        const room = { name: "PB", terminal, storage: { store: {} } };
        global.Game = Object.assign({}, saved.game, { time: 200000, myRooms: [room], gpl: { level: 0, progress: 0, progressTotal: 1000 },
            market: { credits: 5000000, orders: {}, calcTransactionCost: (q) => Math.ceil(q * 0.1) } });
        let prices = { power: { fairPrice: 2350, buyPrice: 2300 }, energy: { fairPrice: 33 }, XLH2O: { fairPrice: 1540 }, LH2O: { fairPrice: 888 }, X: { fairPrice: 252 } };
        market.snapshot = () => (prices ? { resources: prices } : null);
        let lab = { outputLabs: 6.5, confirmedPerTick: 1.14, amountPerTick: 1.14 };
        labReport.summary = () => lab;
        let reactions = [{ a: "X", b: "LH2O", product: "XLH2O" }];
        labReactions.list = () => reactions;
        tiers.supplyShortfall = () => null;
        let book = [];
        orderBook.query = () => ({ orders: book, covered: true });
        accounting.available = () => 1e12;
        delete require.cache[require.resolve(src("powerEconomics"))];
        delete require.cache[require.resolve(src("powerPurchase"))];
        const pe = require(src("powerEconomics")), pp = require(src("powerPurchase"));
        const calls = [], cancels = [];
        let conflict = false;
        pp.deps.terminalOps = () => ({
            lockConflict: () => conflict,
            buy: (roomName, resource, quantity, limit, listing, skip, options) => {
                calls.push({ roomName, resource, quantity, limit, listing, skip, options });
                const id = "terminal-" + calls.length;
                Memory.terminalOps.operations[id] = { id, kind: "buy", resourceType: resource, sourceRoom: roomName, remaining: quantity,
                    amount: quantity, limit, state: "queued", automaticPurchase: true };
                return { ok: true, id };
            },
            cancel: (id) => { cancels.push(id); Memory.terminalOps.operations[id].state = "cancelled"; return { ok: true, id }; },
        });
        pp.deps.powerSpawns = () => [{ store: { power: 0 } }];
        const fresh = () => { pe.reset(); pp.reset(); calls.length = 0; cancels.length = 0; Memory.terminalOps.operations = {}; delete Memory.powerPurchase; Game.time += 1000; };
        const sellBook = () => [
            { id: "a", type: "sell", resourceType: "power", price: 2400, remainingAmount: 60, roomName: "E2N2" },
            { id: "b", type: "sell", resourceType: "power", price: 2500, amount: 500, roomName: "E3N3" },
            { id: "c", type: "sell", resourceType: "power", price: 9000, amount: 1000, roomName: "E4N4" },
        ];

        // --- Part A: reason split -------------------------------------------------------------
        lab = null;
        let v = pe.evaluate();
        assert(v.status === "unknown" && v.reason === "no-lab-data", "0210 reason split: no output lab / labReport is no-lab-data (unknown) (got " + JSON.stringify(v) + ")");
        lab = { outputLabs: 6.5, confirmedPerTick: 1.14, amountPerTick: 1.14 };
        reactions = [];
        v = pe.evaluate();
        assert(v.status === "unknown" && v.reason === "no-reaction", "0210 reason split: labs without a registered reaction is no-reaction (unknown)");
        reactions = [{ a: "X", b: "LH2O", product: "XLH2O" }];
        delete prices.XLH2O;
        v = pe.evaluate();
        assert(v.status === "unknown" && v.reason === "price-unknown:XLH2O", "0210 reason split: a missing product/reagent price is price-unknown:<resource> (got " + v.reason + ")");
        prices.XLH2O = { fairPrice: 1000 }; // margin -140
        v = pe.evaluate();
        assert(v.status === "hold" && v.reason === "no-profitable-reaction" && v.points === 9000,
            "0210 reason split: every priced margin <= 0 is a hold (no-profitable-reaction), not unknown");
        prices.XLH2O = { fairPrice: 1540 };
        lab = { outputLabs: 6.5, confirmedPerTick: 0, amountPerTick: 0 };
        v = pe.evaluate();
        assert(v.status === "unknown" && v.reason === "no-lab-throughput", "0210 reason split: positive margin with no observed throughput is unknown (no-lab-throughput)");
        lab = { outputLabs: 6.5, confirmedPerTick: 1.14, amountPerTick: 1.14 };
        v = pe.evaluate();
        assert(v.status === "process", "0210 reason split: a profitable reaction is still process");

        pe.reset(); lab = null;
        assert(pe.verdict().status === "unknown", "0210 unknown verdict cached");
        lab = { outputLabs: 6.5, confirmedPerTick: 1.14, amountPerTick: 1.14 };
        Game.time += 50;
        assert(pe.verdict().status === "unknown", "0210 an unknown verdict is not re-evaluated before power.unknownRecheckTicks");
        Game.time += 60;
        assert(pe.verdict().status === "process", "0210 an unknown verdict is re-checked after power.unknownRecheckTicks (100), not checkTicks (500)");
        assert(pe.summary().reason === "pays-back", "0210 summary carries the reason");

        // --- payback at the real ask vs the bid ------------------------------------------------
        const bidPayback = pe.evaluate().paybackDays, askPayback = pe.evaluate({ powerPrice: 2600 }).paybackDays;
        assert(Math.abs(askPayback / bidPayback - (2600 + 50 * 33) / (2300 + 50 * 33)) < 1e-9 && askPayback > bidPayback,
            "0210 payback with the real unit cost (ask + freight) replaces the bid: dearer lot, longer payback");
        prices.XLH2O = { fairPrice: 1300 }; // margin 160: bid payback ~63 days
        assert(pe.evaluate().status === "process" && pe.evaluate({ powerPrice: 4000 }).status === "hold",
            "0210 the bid says process (63 days) while the real ask of 4000 + energy pushes the payback past 90 days");
        prices.XLH2O = { fairPrice: 1540 };

        // --- Part B: purchase -----------------------------------------------------------------
        fresh(); book = sellBook();
        let r = pp.decide();
        assert(r.status === "bought" && calls.length === 1 && calls[0].roomName === "PB" && calls[0].resource === "power" &&
            calls[0].quantity === 100 && calls[0].listing === false && calls[0].options.automaticPurchase === true,
            "0210 buys one bounded lot (lotSize 100) by dealing on existing SELL orders only (got " + JSON.stringify(r) + ")");
        assert(Math.abs(r.ask - (60 * 2400 + 40 * 2500) / 100) < 1e-9 && Math.abs(r.unit - (r.ask + 10 * 33 / 100)) < 1e-9,
            "0210 the lot is priced with the ask of the orders actually taken + freight energy at fair price (ask " + r.ask + ", unit " + r.unit + ")");
        assert(calls[0].limit >= 2500 + 4 * 33 / 40 && calls[0].limit <= 2500 * 1.1,
            "0210 the deal limit is the planned worst effective unit price + slack (got " + calls[0].limit + ")");

        fresh(); book = sellBook(); Game.market.credits = 5000000;
        Memory.settings.power = { buy: { maxPriceRatio: 3 } };
        prices.XLH2O = { fairPrice: 1300 }; // break-even unit ~3962
        book = [{ id: "x", type: "sell", resourceType: "power", price: 4000, amount: 500, roomName: "E2N2" }];
        r = pp.decide();
        assert(r.status === "blocked" && r.reason === "no-orders-within-limit" && calls.length === 0,
            "0210 an ask above the payback break-even is never bought, although the bid verdict is process (got " + JSON.stringify(r) + ")");
        prices.XLH2O = { fairPrice: 1540 }; delete Memory.settings.power;

        fresh(); book = sellBook(); prices.XLH2O = { fairPrice: 1000 };
        r = pp.decide();
        assert(r.status === "blocked" && r.reason === "verdict:hold:no-profitable-reaction" && calls.length === 0, "0210 no buy while the verdict is hold");
        fresh(); book = sellBook(); prices.XLH2O = { fairPrice: 1540 }; lab = null;
        r = pp.decide();
        assert(r.status === "blocked" && r.reason === "verdict:unknown:no-lab-data" && calls.length === 0, "0210 no buy while the verdict is unknown (missing data)");
        lab = { outputLabs: 6.5, confirmedPerTick: 1.14, amountPerTick: 1.14 };

        fresh(); book = sellBook(); Game.market.credits = 400000; // reserve 200000 -> 200000 usable
        r = pp.decide();
        assert(r.status === "bought" && calls[0].quantity === 81 && r.cost <= 200000 + 81 * 33 && Game.market.credits - r.ask * r.quantity >= 200000,
            "0210 the lot shrinks so power.buy.creditReserve stays in the bank (got " + (calls[0] && calls[0].quantity) + ")");
        fresh(); book = sellBook(); Game.market.credits = 150000;
        r = pp.decide();
        assert(r.status === "blocked" && r.reason === "credit-reserve" && calls.length === 0, "0210 no buy when even one unit would breach the credit reserve");
        fresh(); book = sellBook(); Game.market.credits = 5000000;
        accounting.available = () => 100000;
        r = pp.decide();
        assert(r.status === "bought" && calls[0].quantity < 100 && r.ask * calls[0].quantity <= 100000,
            "0210 the shared marketAccounting floor also caps the lot");
        accounting.available = () => 1e12;
        fresh(); book = sellBook(); Memory.settings.power = { buy: { maxLotCredits: 100000 } };
        r = pp.decide();
        assert(r.status === "bought" && calls[0].quantity < 100 && r.cost <= 100000 + 1, "0210 power.buy.maxLotCredits caps the credits of one lot (qty " + calls[0].quantity + ")");
        delete Memory.settings.power;

        // one deal per tick, one operation at a time
        fresh(); book = sellBook(); Game.market.credits = 5000000;
        pp.tick(); pp.tick();
        assert(calls.length === 1 && Memory.powerPurchase.opId === "terminal-1", "0210 at most one purchase is opened per tick");
        Game.time += 30; pp.tick();
        assert(calls.length === 1, "0210 no second purchase while the first operation is still open");
        const op = Memory.terminalOps.operations["terminal-1"];
        op.state = "completed"; op.remaining = 0; op.dealtAmount = 100; op.receivedAmount = 100; op.buyCredits = 244000; op.transactionCost = 10;
        Game.time += 30; pp.tick();
        assert(calls.length === 2 && Memory.powerPurchase.total.power === 100 && Memory.powerPurchase.total.credits === 244000 && Memory.powerPurchase.total.lots === 1,
            "0210 a finished operation is folded into the totals once, then the next lot may open");
        const s = pp.summary();
        assert(s.status === "bought" && s.power === 100 && s.credits === 244000 && s.opId === "terminal-2" && s.paybackDays > 0,
            "0210 summary (stats.power.buy) shows the last purchase and the totals");

        // free power (stock + in flight + in spawns) suppresses the buy
        fresh(); book = sellBook();
        terminal.store.power = 100;
        r = pp.decide();
        assert(r.status === "idle" && r.reason === "stocked" && calls.length === 0, "0210 no buy while free power covers the next chunk");
        terminal.store.power = 0;
        pp.deps.powerSpawns = () => [{ store: { power: 30 } }];
        Memory.terminalOps.operations.t = { id: "t", kind: "transfer", resourceType: "power", state: "sending", sentAmount: 40, receivedAmount: 0 };
        Memory.terminalOps.operations.b = { id: "b", kind: "buy", resourceType: "power", state: "queued", remaining: 10, dealtAmount: 20, receivedAmount: 0 };
        assert(pp.freePower() === 30 + 40 + 10 + 20, "0210 free power = stock + spawns + transfers in flight + open buys (got " + pp.freePower() + ")");
        pp.deps.powerSpawns = () => [{ store: { power: 0 } }];

        // target level reached / flag off
        fresh(); book = sellBook(); Game.gpl.level = 3;
        r = pp.decide();
        assert(r.status === "idle" && r.reason === "target-reached" && calls.length === 0, "0210 no buy once GPL reaches power.targetLevel");
        Game.gpl.level = 0;
        fresh(); book = sellBook(); Game.market.credits = 5000000;
        pp.tick();
        assert(calls.length === 1, "0210 open operation (setup)");
        Game.gpl.level = 3; Game.time += 1; pp.tick();
        assert(cancels.length === 1 && cancels[0] === "terminal-1" && pp.summary().reason === "cancelled:target-reached",
            "0210 an open purchase is cancelled when the target level is reached");
        Game.gpl.level = 0;
        fresh(); book = sellBook(); Memory.settings.power = { buy: { enabled: false } };
        pp.tick();
        assert(calls.length === 0 && !Memory.powerPurchase, "0210 power.buy.enabled false: nothing is evaluated or bought");
        delete Memory.settings.power;

        // no power spawn / busy terminal
        fresh(); book = sellBook(); pp.deps.powerSpawns = () => [];
        r = pp.decide();
        assert(r.status === "idle" && r.reason === "no-power-spawn" && calls.length === 0, "0210 the target room is the one with the power spawn");
        pp.deps.powerSpawns = () => [{ store: { power: 0 } }];
        fresh(); book = sellBook(); conflict = true;
        r = pp.decide();
        assert(r.status === "blocked" && r.reason === "terminal-busy" && calls.length === 0, "0210 a conflicting terminal operation blocks the buy");
        conflict = false;

        // --- independent review 2026-10-27: seven defects --------------------------------------
        const purchaseCost = require(src("purchaseCost")), policy = require(src("resourcePolicy")), census = require(src("census"));
        const fs = require("fs");
        const baseGpl = Game.gpl;

        // 1. the lot cap and the credit reserve travel with the operation and hold deal by deal
        fresh(); book = sellBook(); Game.market.credits = 5000000;
        r = pp.decide();
        assert(r.status === "bought" && calls[0].options.creditFloor === 200000 && calls[0].options.maxCredits <= 300000 &&
            calls[0].options.maxCredits >= r.ask * r.quantity - 1e-6,
            "0210 review 1: the operation carries maxCredits (<= maxLotCredits, >= the planned credits) and creditFloor (got " + JSON.stringify(calls[0] && calls[0].options) + ")");
        const lotOp = { maxCredits: 300000, creditFloor: 200000, buyCredits: 0 };
        assert(purchaseCost.capReason(lotOp, 306000, 500000) === "lot-cap",
            "0210 review 1: 100 x 3060 (limit slack over a 100 x 3000 lot) breaks maxLotCredits and is refused at execution");
        assert(purchaseCost.capReason({ maxCredits: 400000, creditFloor: 200000, buyCredits: 0 }, 306000, 500000) === "credit-reserve",
            "0210 review 1: a deal that would leave 194000 of 500000 breaks the 200000 reserve and is refused");
        assert(purchaseCost.capReason(lotOp, 300000, 500000) === null,
            "0210 review 1: the planned lot itself (300000, leaving exactly the reserve) is still allowed");
        assert(purchaseCost.capReason({ maxCredits: 300000, buyCredits: 250000 }, 60000, 1e9) === "lot-cap",
            "0210 review 1: credits the operation already spent count against the lot cap");
        assert(purchaseCost.capReason({}, 1e9, 0) === null, "0210 review 1: operations without caps are unaffected");

        // 2. an open operation is cancelled when the flag goes off (the early return used to skip it)
        fresh(); book = sellBook(); Game.market.credits = 5000000;
        pp.tick();
        assert(calls.length === 1 && Memory.powerPurchase.opId === "terminal-1", "0210 review 2 (setup): an operation is open");
        Memory.settings.power = { buy: { enabled: false } };
        Game.time += 1; pp.tick();
        assert(cancels.length === 1 && cancels[0] === "terminal-1" && pp.summary().reason === "cancelled:disabled",
            "0210 review 2: turning power.buy.enabled off cancels the open operation (cancels " + cancels.length + ")");
        Game.time += 1; pp.tick();
        assert(!Memory.powerPurchase.opId && calls.length === 1, "0210 review 2: the cancelled operation is settled and nothing new opens while disabled");
        delete Memory.settings.power;

        // an operation terminalOps refused for the lot cap / reserve would only wait: it is ended
        fresh(); book = sellBook(); Game.market.credits = 5000000;
        pp.tick();
        Memory.terminalOps.operations["terminal-1"].capBlock = "lot-cap";
        Game.time += 1; pp.tick();
        assert(cancels.length === 1 && pp.summary().reason === "cancelled:lot-cap", "0210 review 1: an operation blocked by its own cap is cancelled");

        // 3. the purchase maintenance runs before terminalOps.tick(), not from the structure dispatch
        const mainSrc = fs.readFileSync(path.join(project, "src/main.js"), "utf8");
        const atPurchase = mainSrc.indexOf('guard("powerPurchase"'), atTerminal = mainSrc.indexOf('guard("terminalOps"');
        assert(atPurchase > 0 && atTerminal > 0 && atPurchase < atTerminal,
            "0210 review 3: main.js runs guard(\"powerPurchase\") before guard(\"terminalOps\"), so a cancel lands before another deal");
        const spawnSrc = fs.readFileSync(path.join(project, "src/structures/powerSpawn.js"), "utf8").replace(/\/\/.*$/gm, "");
        assert(spawnSrc.indexOf("powerPurchase") === -1, "0210 review 3: structures/powerSpawn.js no longer ticks the purchase (it ran after terminalOps)");

        // 5. the lot is sized from the live points, not from the cached verdict
        fresh(); book = sellBook(); Game.market.credits = 5000000;
        assert(pe.verdict().points === 9000, "0210 review 5 (setup): the cached verdict carries 9000 points");
        Game.gpl = { level: 2, progress: 4940, progressTotal: 5000 }; // 60 points left to GPL 3
        r = pp.decide();
        assert(r.status === "bought" && calls[0].quantity === 60,
            "0210 review 5: a stale cached verdict (9000 points) cannot buy past the 60 points really left (bought " + (calls[0] && calls[0].quantity) + ")");
        Game.gpl = baseGpl;

        // 6. power destined to the GPL is a commitment, so no seller treats it as surplus
        const spawnStructure = { structureType: STRUCTURE_POWER_SPAWN, store: { power: 0 } };
        const powerRoom = { name: "PR", controller: { my: true }, find: () => [spawnStructure],
            storage: { id: "pr-storage", store: { power: 100 } }, terminal: { id: "pr-terminal", store: { power: 0 } } };
        const roomsBefore = Game.myRooms, creepsBefore = Game.creeps;
        Game.myRooms = [powerRoom]; Game.creeps = {};
        Game.time += 1; census.build();
        assert(pe.reserved(powerRoom) === 9000 && policy.commitments(powerRoom).power === 9000 && policy.available(powerRoom, "power") === 0,
            "0210 review 6: the 100 power just bought are committed to the GPL, none is available to swing/flip/listings (available " +
            policy.available(powerRoom, "power") + ")");
        spawnStructure.store.power = 40;
        assert(pe.reserved(powerRoom) === 8960, "0210 review 6: power already in the spawn is deducted from the reservation");
        Game.gpl = { level: 3, progress: 0, progressTotal: 12000 };
        assert(pe.reserved(powerRoom) === 0 && policy.available(powerRoom, "power") === 100,
            "0210 review 6: at power.targetLevel nothing is reserved any more and the stock is ordinary surplus");
        Game.gpl = baseGpl;
        Memory.settings.powerSpawn = { enabled: false };
        assert(pe.reserved(powerRoom) === 0, "0210 review 6: with powerSpawn.enabled off nothing is destined to the GPL");
        delete Memory.settings.powerSpawn;
        // PB still holds the buy operations of the earlier steps, so a room with no ops is used here
        assert(pe.reserved({ name: "NoFind" }) === 0 && !("power" in policy.commitments({ name: "NoFind" })),
            "0210 review 6: rooms without a power spawn reserve nothing and add no key to the commitments");
        Game.myRooms = roomsBefore; Game.creeps = creepsBefore;

        // --- second independent review 2026-10-27: four residual defects ----------------------------
        // 1. the credit reserve is checked against the balance net of the deals already accepted this tick
        fresh(); Game.market.credits = 500000;
        accounting.debit(60000, 500000); // another terminal's deal, accepted earlier in this tick (intent not applied yet)
        const netBalance = Game.market.credits - accounting.pending();
        const reserveOp = { maxCredits: 400000, creditFloor: 200000, buyCredits: 0 };
        assert(accounting.pending() === 60000 && netBalance === 440000,
            "0210 review2 1: marketAccounting.pending() reports the credits of deals accepted this tick (got " + accounting.pending() + ")");
        assert(purchaseCost.capReason(reserveOp, 250000, Game.market.credits) === null &&
            purchaseCost.capReason(reserveOp, 250000, netBalance) === "credit-reserve",
            "0210 review2 1: 250000 on top of 60000 already accepted leaves 190000 < 200000: refused on the net balance, passed on the raw one");
        const opsSrc = fs.readFileSync(path.join(project, "src/utils/terminalOps.js"), "utf8");
        assert((opsSrc.match(/capReason\([^)]*purchaseBalance\(op\)/g) || []).length === 2 && /function purchaseBalance[^}]*marketAccounting\.pending\(\)/.test(opsSrc),
            "0210 review2 1: both terminalOps cap checks (deal and canExecutePurchase) use the balance net of pending debits");
        Game.time += 1; accounting.pending(); // leave the intent ledger on a fresh tick for the other suites

        // 2. the REAL freight (paid + this deal's) is priced into maxLotCredits, not only the planned one
        fresh(); Game.market.credits = 5000000;
        Memory.settings.power = { buy: { maxLotCredits: 240400 } };
        book = [{ id: "solo", type: "sell", resourceType: "power", price: 2400, amount: 100, roomName: "E2N2" }]; // planned freight 10 energy
        r = pp.decide();
        const lotOpts = calls[0] && calls[0].options;
        assert(r.status === "bought" && calls[0].quantity === 100 && lotOpts.maxCredits === 240400 && lotOpts.capEnergyPrice === 33,
            "0210 review2 2: the operation carries the whole lot cap and the energy price of the freight (got " + JSON.stringify(lotOpts) + ")");
        const freightOp = Object.assign({ buyCredits: 0, transactionCost: 0 }, lotOpts);
        assert(purchaseCost.capReason(freightOp, 240000, 5e6, 10) === null,
            "0210 review2 2: the planned freight (10 energy: 240000 + 330 <= 240400) is allowed");
        assert(purchaseCost.capReason(freightOp, 240000, 5e6, 20) === "lot-cap",
            "0210 review2 2: a real freight of 20 energy (240000 + 660 > 240400) breaks the lot cap and is refused");
        freightOp.buyCredits = 120000; freightOp.transactionCost = 10;
        assert(purchaseCost.capReason(freightOp, 120000, 5e6, 10) === "lot-cap" && purchaseCost.capReason(freightOp, 120000, 5e6, 0) === null,
            "0210 review2 2: freight already paid by earlier deals of the operation counts against the cap");
        assert(purchaseCost.capReason({ maxCredits: 1000, buyCredits: 0, transactionCost: 0 }, 1000, 5e6, 500) === null,
            "0210 review2 2: an operation without capEnergyPrice ignores freight (energy buys, swing and boosts are unchanged)");
        delete Memory.settings.power;

        // 4. the GPL deficit is reserved once across the power-spawn rooms, not once per room
        const spawnRoom = (name, stockPower, loadedPower) => {
            const spawn = { structureType: STRUCTURE_POWER_SPAWN, store: { power: loadedPower } };
            return { name, controller: { my: true }, find: () => [spawn], storage: { id: name + "-s", store: { power: stockPower } },
                terminal: { id: name + "-t", store: { power: 0 } } };
        };
        const roomX = spawnRoom("PX", 100, 0), roomY = spawnRoom("PY", 100, 0);
        Game.myRooms = [roomY, roomX]; Game.creeps = {};
        Game.gpl = { level: 2, progress: 4900, progressTotal: 5000 }; // 100 points to go
        Game.time += 1; census.build();
        assert(pe.reserved(roomX) === 100 && pe.reserved(roomY) === 0 && policy.available(roomX, "power") === 0 && policy.available(roomY, "power") === 100,
            "0210 review2 4: 100 points missing with 100 power in each of two rooms protect 100, not 200: the other room's stock stays sellable (got " +
            pe.reserved(roomX) + "/" + pe.reserved(roomY) + ")");
        Game.gpl = { level: 2, progress: 4850, progressTotal: 5000 }; // 150 points to go
        assert(pe.reserved(roomX) === 100 && pe.reserved(roomY) === 50, "0210 review2 4: a deficit above one room's stock spills to the next room (got " +
            pe.reserved(roomX) + "/" + pe.reserved(roomY) + ")");
        roomX.find()[0].store.power = 30; // 30 already in a spawn: the deficit shrinks globally
        Game.gpl = { level: 2, progress: 4900, progressTotal: 5000 };
        assert(pe.reserved(roomX) === 70 && pe.reserved(roomY) === 0, "0210 review2 4: power loaded in any spawn is deducted from the single deficit (got " +
            pe.reserved(roomX) + "/" + pe.reserved(roomY) + ")");
        Game.gpl = { level: 2, progress: 0, progressTotal: 5000 };
        roomX.storage.store.power = 0; roomY.storage.store.power = 0;
        assert(pe.reserved(roomX) > 1000 && pe.reserved(roomY) === 0,
            "0210 review2 4: what no room holds yet (still to buy) is reserved once, in the first room (got " + pe.reserved(roomX) + "/" + pe.reserved(roomY) + ")");
        Game.gpl = baseGpl; Game.myRooms = roomsBefore; Game.creeps = creepsBefore;
    } finally {
        market.snapshot = original.snapshot; labReport.summary = original.summary; labReactions.list = original.list;
        tiers.supplyShortfall = original.shortfall; orderBook.query = original.query; accounting.available = original.available;
        global.Game = saved.game; global.Memory = saved.memory;
        delete require.cache[require.resolve(src("powerPurchase"))];
        delete require.cache[require.resolve(src("powerEconomics"))];
    }
};
