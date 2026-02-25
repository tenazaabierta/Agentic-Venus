import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inferCardanoNetworkFromBlockfrost,
  isCardanoAddress,
  parseCardanoAddressNetwork,
} from "@/lib/cardanoAddress";

const MAINNET_ADDR =
  "addr1q8yafg7t3p0l79z4wh4ngzzh45ym0rq87yukl6ne62zmuc8ry6tj7xzwqsfwqnzyk4vfnql0wzl628zcq5vup9f6xkzs5dvzhn";
const TESTNET_ADDR =
  "addr_test1qpf3wxqaudntww2qf9g4f6k8a23c86fec75e5k2dsqnt2vw8nps9ytkpx27a7pu75ud2l6l3x04a3rrvxzv47acvrxzs9qkvlw";

test("parses cardano network by address prefix", () => {
  assert.equal(parseCardanoAddressNetwork(MAINNET_ADDR), "mainnet");
  assert.equal(parseCardanoAddressNetwork(TESTNET_ADDR), "testnet");
  assert.equal(parseCardanoAddressNetwork("not-an-address"), null);
  assert.equal(parseCardanoAddressNetwork(`${MAINNET_ADDR.slice(0, -1)}x`), null);
});

test("enforces expected cardano network", () => {
  assert.equal(isCardanoAddress(MAINNET_ADDR, "mainnet"), true);
  assert.equal(isCardanoAddress(TESTNET_ADDR, "mainnet"), false);
  assert.equal(isCardanoAddress(TESTNET_ADDR, "testnet"), true);
});

test("infers network from blockfrost base url", () => {
  assert.equal(inferCardanoNetworkFromBlockfrost("https://cardano-mainnet.blockfrost.io/api/v0"), "mainnet");
  assert.equal(inferCardanoNetworkFromBlockfrost("https://cardano-preprod.blockfrost.io/api/v0"), "testnet");
  assert.equal(inferCardanoNetworkFromBlockfrost("https://custom.invalid"), null);
});
