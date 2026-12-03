const { db: defaultDb } = require("./db");
const defaultWilayah = require("./wilayah");
const { createRouter: createCoreRouter } = require("./router-core");

function createRouter(deps = {}) {
  return createCoreRouter({
    db: deps.db || defaultDb,
    wilayah: deps.wilayah || defaultWilayah,
    verifyTurnstile: deps.verifyTurnstile
  });
}

const handleApi = createRouter();

module.exports = { handleApi, createRouter };
