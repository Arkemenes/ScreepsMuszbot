"use strict";
const path = require("path");
const fs = require("fs");
async function build(output) {
    const root = path.resolve(__dirname,"../..");
    fs.mkdirSync(path.dirname(output), { recursive:true });
    const concat = require(path.join(root,"node_modules/module-concat"));
    await new Promise((resolve,reject) => concat(path.join(root,"src/main.js"),output,
        { compilers:{ ".version": () => "module.exports=" + JSON.stringify({ raw:"local-simulation",hash:"local",dirty:true }) } },
        error => error ? reject(error) : resolve()));
    return output;
}
module.exports = { build };
