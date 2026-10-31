// Restores a retail demo unit to its showroom state on every boot. Installed by
// demo_store as apollo-demo-reset.service, ordered before the API and the miner:
// nothing else has the database open yet, and both read what this writes when
// they start.
//
// Never start or restart a service from here. node and ckpool are ordered after
// multi-user.target, which waits for this unit, so a systemctl restart issued
// from inside it would hang the boot. The API already enables ckpool, turns Tor
// off and switches bitcoind back to the default build from the settings written
// here, every time it starts.
const fsPromises = require('fs').promises;
const path = require('path');
const { knex } = require('../../src/db');
const utils = require('../../src/utils');
const generateConf = require('../../src/configurator');

const DEMO_PASSWORD = 'futurebit123';
const DEMO_PAYOUT_ADDRESS = 'bc1q06aw53gxtg2wce0ravj42dusev9x7hgqlasn80';
const SOLO_POOL_URL = 'stratum+tcp://127.0.0.1:3333';

const NODE_CONF_DIR = path.resolve(__dirname, '../node');

async function resetDatabase(db, passwordHash, payoutAddress) {
  const latest = await db('settings')
    .select('node_rpc_password')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .first();
  // bitcoind and ckpool already authenticate with this password.
  const rpcPassword = latest ? latest.node_rpc_password : null;

  await db.transaction(async (trx) => {
    await trx('setup').del();
    await trx('setup').insert({ password: passwordHash });

    // Replaced rather than appended to: the API reads the row with the newest
    // created_at, and this early in boot the clock may not be synced yet.
    // Columns left out take their schema defaults.
    await trx('settings').del();
    await trx('settings').insert({
      miner_mode: 'eco',
      voltage: 30,
      frequency: 25,
      left_sidebar_visibility: true,
      left_sidebar_extended: true,
      right_sidebar_visibility: false,
      temperature_unit: 'c',
      // The column default predates btcsig holding only the user part of the
      // signature, and would compose to /FutureBit-/mined by Solo FutureBit Apollo//.
      btcsig: 'mined by Solo Apollo',
      node_enable_solo_mining: true,
      node_rpc_password: rpcPassword,
    });

    await trx('pools').del();
    await trx('pools').insert({
      enabled: true,
      url: SOLO_POOL_URL,
      username: payoutAddress,
      password: 'x',
      index: 1,
    });
  });

  return rpcPassword;
}

// In solo mode bitcoind starts before the API gets round to rewriting these
// (the API waits on ckpool, which waits on the node), so a customer's Tor, LAN or
// custom node settings would otherwise stay in effect until the next nightly
// reboot. Must match what manageBitcoinConf writes for the default settings;
// tests/demoReset.test.js holds the two together.
async function writeStockNodeConf(rpcPassword) {
  await fsPromises.writeFile(
    path.join(NODE_CONF_DIR, 'api.conf'),
    '# API managed Bitcoin configuration\n' +
      `rpcpassword=${rpcPassword || 'default_password'}\n` +
      'maxconnections=64\n',
    'utf8'
  );
  await fsPromises.writeFile(
    path.join(NODE_CONF_DIR, 'user.conf'),
    '# User custom Bitcoin configuration\n',
    'utf8'
  );
}

async function main() {
  await knex.migrate.latest();

  const passwordHash = await utils.auth.hashPassword(DEMO_PASSWORD);
  const rpcPassword = await resetDatabase(knex, passwordHash, DEMO_PAYOUT_ADDRESS);

  await writeStockNodeConf(rpcPassword);
  await generateConf();
  // The web password doubles as the futurebit login, which the API changes along
  // with it.
  await utils.auth.changeSystemPassword(DEMO_PASSWORD);

  console.log('Demo state restored');
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('Demo reset failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => knex.destroy());
}

module.exports = { resetDatabase, writeStockNodeConf };
