// ROADMAP 0150 T1 (ARK-137): process power into GPL while the payback of the next milestone stays
// within power.maxPaybackDays (90), from live prices and the labReport's observed reactions.
module.exports = function (project, assert) {
    const path = require("path");
    const src = (n) => path.join(project, "src/utils", n);
    const saved = { game: global.Game, memory: global.Memory };
    const market = require(src("market")), labReport = require(src("labReport")), labReactions = require(src("labReactions"));
    const tiers = require(src("resourceTiers"));
    const original = { snapshot: market.snapshot, summary: labReport.summary, list: labReactions.list, shortfall: tiers.supplyShortfall,
        products: labReport.products, reactions: global.REACTIONS };
    try {
        global.Memory = { settings: {}, rooms: {} };
        const room = { name: "PW" };
        global.Game = Object.assign({}, saved.game, { time: 100000, myRooms: [room], gpl: { level: 0, progress: 0, progressTotal: 1000 } });
        let prices = { power: { fairPrice: 2350, buyPrice: 2300 }, energy: { fairPrice: 33 }, XLH2O: { fairPrice: 1540 }, LH2O: { fairPrice: 888 }, X: { fairPrice: 252 } };
        market.snapshot = () => (prices ? { resources: prices } : null);
        let lab = { outputLabs: 6.5, confirmedPerTick: 1.14, amountPerTick: 1.14 };
        labReport.summary = () => lab;
        labReactions.list = () => [{ a: "X", b: "LH2O", product: "XLH2O" }];
        let shortfall = null;
        tiers.supplyShortfall = () => shortfall;
        delete require.cache[require.resolve(src("powerEconomics"))];
        const pe = require(src("powerEconomics"));

        let v = pe.evaluate();
        const reactionsPerLab = 1.14 / 5 / 6.5, benefit = 2 * 2 * (1540 - 888 - 252) * reactionsPerLab * 25000;
        assert(v.status === "process" && v.target === 3 && v.points === 9000 && v.pointCost === 2300 + 50 * 33 &&
            Math.abs(v.benefitPerDay - benefit) < 1e-6 && Math.abs(v.paybackDays - 9000 * 3950 / benefit) < 1e-6,
            "0150 dynamic target: GPL 0 -> 3 costs 9000 power at bid + 50 energy each, paid back by OPERATE_LAB on 2 labs at the best live margin (got " + JSON.stringify(v) + ")");
        prices.XLH2O.fairPrice = 1200; // margin 60
        v = pe.evaluate();
        assert(v.status === "hold" && v.reason === "payback-too-long" && v.paybackDays > 90,
            "0150 dynamic target: a thinner reaction margin pushes the payback past 90 days and processing holds");
        prices.XLH2O.fairPrice = 1540;
        Game.gpl = { level: 3, progress: 2000, progressTotal: 7000 };
        v = pe.evaluate();
        assert(v.target === 4 && v.points === 16000 - (9000 + 2000) && v.status === "process",
            "0150 hysteresis: past the milestone the next level is judged on its own, no fixed GPL cap (got " + JSON.stringify(v) + ")");
        Game.gpl = { level: 20, progress: 0, progressTotal: 41000 };
        assert(pe.evaluate().status === "hold", "0150 dynamic target: quadratic GPL cost makes processing stop by itself at high levels");
        Game.gpl = { level: 0, progress: 0, progressTotal: 1000 };

        // --- 0210 history: idle labs are valued from what they produced over the labReport window ---
        // XLH2O = X + LH2O (margin 1540 - 252 - 888 = 400); LH2O = LH + OH (margin 888 - 400 - 300 = 188)
        global.REACTIONS = { X: { LH2O: "XLH2O" }, LH2O: { X: "XLH2O" }, LH: { OH: "LH2O" }, OH: { LH: "LH2O" } };
        Object.assign(prices, { LH: { fairPrice: 400 }, OH: { fairPrice: 300 } });
        let made = null;
        labReport.products = () => made;
        const registered = [{ a: "X", b: "LH2O", product: "XLH2O" }];
        labReactions.list = () => []; // labs between two chain steps: nothing registered right now
        const perLab = (amount) => amount / 1000 / 5 / 6.5; // reactions per output lab per tick, 1000-tick window
        const daily = (margin, amount) => 2 * 2 * margin * perLab(amount) * 25000;
        pe.reset();
        v = pe.evaluate();
        assert(v.status === "unknown" && v.reason === "no-reaction" && v.source === null,
            "0210 history: neither production history nor a registered reaction stays unknown/no-reaction (got " + JSON.stringify(v) + ")");
        made = { ticks: 1000, amount: 1140, byProduct: { XLH2O: 1140 } };
        v = pe.evaluate();
        assert(v.status === "process" && v.source === "history" && v.best === "XLH2O@PW" && v.excluded === null &&
            Math.abs(v.benefitPerDay - daily(400, 1140)) < 1e-6,
            "0210 history: idle labs with production on record are valued from it (no registered reaction needed) (got " + JSON.stringify(v) + ")");
        made = { ticks: 1000, amount: 400, byProduct: { XLH2O: 300, LH2O: 100 } };
        v = pe.evaluate();
        const weighted = (300 * 400 + 100 * 188) / 400;
        assert(v.status === "process" && Math.abs(v.margin - weighted) < 1e-9 && Math.abs(v.benefitPerDay - daily(weighted, 400)) < 1e-6 && v.best === "XLH2O@PW",
            "0210 history: mixed products are valued by their production-weighted average margin (" + weighted + ") x the observed throughput (got " + JSON.stringify(v) + ")");
        delete prices.OH; // LH2O can no longer be priced (reagent OH), XLH2O still can
        v = pe.evaluate();
        // XLH2O (+400) with LH2O unpriced: the unpriced product may carry a loss, so the partly priced history is no floor
        assert(v.status === "unknown" && v.reason === "price-unknown:OH" && v.source === "history" && v.benefitPerDay === undefined &&
            v.excluded && v.excluded.length === 1 && v.excluded[0] === "LH2O",
            "0210 review 15.3: partially priced history (P +400, Q unpriced) is unknown/price-unknown and never authorizes a buy (got " + JSON.stringify(v) + ")");
        made = { ticks: 1000, amount: 100, byProduct: { LH2O: 100 } };
        v = pe.evaluate();
        assert(v.status === "unknown" && v.reason === "price-unknown:OH" && v.excluded && v.excluded[0] === "LH2O",
            "0210 history: every product excluded is unknown/price-unknown, never hold (got " + JSON.stringify(v) + ")");
        labReactions.list = () => registered; // a profitable reaction (XLH2O +400) is registered right now
        v = pe.evaluate();
        assert(v.status === "unknown" && v.reason === "price-unknown:OH" && v.source === "history" && v.best === undefined && v.excluded && v.excluded[0] === "LH2O",
            "0210 review 15.1: history fully excluded does not fall back to the registered reaction (Q-only unpriced, P registered) (got " + JSON.stringify(v) + ")");
        labReactions.list = () => [];
        prices.OH = { fairPrice: 300 };
        // 6 output labs assigned 20 of 1000 ticks, 30 units: 0.12 output labs on average, 6 while running
        lab = { outputLabs: 0.12, outputLabsRunning: 6, confirmedPerTick: 0.03, amountPerTick: 0.03 };
        made = { ticks: 1000, amount: 30, byProduct: { XLH2O: 30 } };
        v = pe.evaluate();
        const windowWide = 2 * 2 * 400 * (30 / 1000 / 5 / 6) * 25000; // 0.001 reactions/lab/tick -> 40000 cr/day
        assert(v.source === "history" && Math.abs(v.benefitPerDay - windowWide) < 1e-6 && Math.abs(v.benefitPerDay - 40000) < 1e-6,
            "0210 review 15.2: history benefit uses the window-wide rate (0.001 reactions/lab/tick), not the rate per assigned lab-tick (got " + JSON.stringify(v) + ")");
        made = null;
        labReactions.list = () => registered;
        v = pe.evaluate();
        assert(v.source === "registered" && Math.abs(v.benefitPerDay - windowWide) < 1e-6,
            "0210 review 15.2: the registered-reaction path uses the same window-wide denominator (got " + JSON.stringify(v) + ")");
        labReactions.list = () => [];
        lab = { outputLabs: 6.5, confirmedPerTick: 1.14, amountPerTick: 1.14 };
        prices.XLH2O.fairPrice = 1000; // margin -140
        made = { ticks: 1000, amount: 1140, byProduct: { XLH2O: 1140 } };
        labReactions.list = () => registered;
        v = pe.evaluate();
        assert(v.status === "hold" && v.reason === "no-profitable-reaction" && v.source === "history",
            "0210 history: a non-positive history margin is a hold even when a registered reaction exists (the history rules) (got " + JSON.stringify(v) + ")");
        prices.XLH2O.fairPrice = 1540;
        made = null;
        v = pe.evaluate();
        assert(v.status === "process" && v.source === "registered" && Math.abs(v.benefitPerDay - daily(400, 1140)) < 1e-6,
            "0210 history: with no history the currently registered reaction is still used (source registered)");
        made = { ticks: 1000, amount: 1140, byProduct: { XLH2O: 1140 } };
        labReactions.list = () => [];
        pe.reset();
        assert(pe.verdict().status === "process" && pe.summary().source === "history" && pe.allows(room) === true,
            "0210 history: the cached verdict and summary() carry the evidence source");
        // the real accessor over Memory.labReport: final and intermediate tallies merge, zero entries drop
        labReport.products = original.products;
        Memory.labReport = { PW: { ticks: 1000, products: { "f:XLH2O": 300, "i:LH2O": 100, "f:LH2O": 20, "i:Z": 0 } }, EMPTY: { ticks: 10, products: {} } };
        const real = labReport.products("PW");
        assert(real && real.ticks === 1000 && real.amount === 420 && real.byProduct.XLH2O === 300 && real.byProduct.LH2O === 120 && !("Z" in real.byProduct) &&
            labReport.products("EMPTY") === null && labReport.products("NOPE") === null,
            "0210 history: labReport.products merges the f:/i: tallies per product (got " + JSON.stringify(real) + ")");
        pe.reset();
        v = pe.evaluate();
        assert(v.source === "history" && v.status === "process",
            "0210 history: evaluate() reads the real labReport product tally end to end (got " + JSON.stringify(v) + ")");
        delete Memory.labReport;
        global.REACTIONS = original.reactions;
        labReactions.list = () => registered;
        delete prices.LH; delete prices.OH;

        prices = null;
        pe.reset();
        assert(pe.verdict().status === "unknown" && pe.allows(room) === true,
            "0150 dynamic target: without prices the verdict is unknown and processing continues (user decision)");
        shortfall = "reserve";
        assert(pe.allows(room) === false, "0150 off stocked spawn: a supply shortfall pauses feeding and processPower");
        shortfall = null;
        prices = { power: { fairPrice: 2350, buyPrice: 2300 }, energy: { fairPrice: 33 }, XLH2O: { fairPrice: 1000 }, LH2O: { fairPrice: 888 }, X: { fairPrice: 252 } };
        Game.time += 10;
        assert(pe.verdict().status === "unknown", "0150 dynamic target: the verdict is cached for power.checkTicks");
        Game.time += 600;
        assert(pe.verdict().status === "hold" && pe.verdict().reason === "no-profitable-reaction" && pe.allows(room) === false,
            "0210 reason split: a proven non-positive margin is a hold (no-profitable-reaction), not unknown");
        prices.XLH2O.fairPrice = 1200; Game.time += 600;
        assert(pe.allows(room) === false && pe.summary().status === "hold", "0150 dynamic target: a hold verdict stops feeding and processing");
        Memory.settings.power = { economicGate: false };
        assert(pe.allows(room) === true, "0150 dynamic target: power.economicGate false restores unconditional processing");
    } finally {
        market.snapshot = original.snapshot; labReport.summary = original.summary; labReactions.list = original.list;
        labReport.products = original.products; global.REACTIONS = original.reactions;
        tiers.supplyShortfall = original.shortfall;
        global.Game = saved.game; global.Memory = saved.memory;
    }
};
