"use strict";
module.exports = function (project, assert) {
    require(require("path").join(project, "tools/simulation/contracts.cjs"))(assert);
};
