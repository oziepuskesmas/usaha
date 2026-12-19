const { db: defaultDb } = require("./db");
const defaultWilayah = require("./wilayah");
const { createIpaymuGateway } = require("./ipaymu");
const { createRouter: createCoreRouter } = require("./router-core");

function createRouter(deps = {}) {
  return createCoreRouter({
    db: deps.db || defaultDb,
    wilayah: deps.wilayah || defaultWilayah,
    verifyTurnstile: deps.verifyTurnstile,
    paymentGateway: deps.paymentGateway || createIpaymuGateway({
      va: process.env.IPAYMU_VA,
      apiKey: process.env.IPAYMU_API_KEY,
      isSandbox: process.env.IPAYMU_SANDBOX,
      relayUrl: process.env.IPAYMU_RELAY_URL,
      relaySecret: process.env.IPAYMU_RELAY_SECRET
    })
  });
}

const handleApi = createRouter();

module.exports = { handleApi, createRouter };
