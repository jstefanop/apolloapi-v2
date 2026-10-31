const path = require('path');
const fs = require('fs').promises;
const Knex = require('knex');
const utils = require('../src/utils');
const { resetDatabase, writeStockNodeConf } = require('../backend/utils/demo_reset');

const ADDRESS = 'bc1q06aw53gxtg2wce0ravj42dusev9x7hgqlasn80';

describe('demo reset', () => {
  let db;
  let rpcPassword;

  // Real migrations rather than the schema in tests/setup.js: everything the reset
  // leaves out comes from the migrated column defaults.
  beforeEach(async () => {
    db = Knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.migrate.latest({ directory: path.join(__dirname, '../migrations') });

    await db('setup').insert({ password: 'customer-hash' });
    await db('settings').insert({
      miner_mode: 'custom',
      voltage: 40,
      frequency: 30,
      miner_hashrate: 18,
      fan_temp: 70,
      fan_pwm: 80,
      fan_low: 50,
      fan_high: 70,
      left_sidebar_visibility: false,
      left_sidebar_extended: false,
      right_sidebar_visibility: true,
      temperature_unit: 'f',
      api_allow: true,
      power_led_off: true,
      node_rpc_password: 'rpc-secret',
      node_enable_tor: true,
      node_user_conf: 'dbcache=4000',
      node_enable_solo_mining: false,
      node_max_connections: 8,
      node_allow_lan: true,
      btcsig: 'customer sig',
      node_software: 'knots-29.2',
      startdiff: 4096,
      mindiff: 512,
    });
    await db('pools').insert([
      { enabled: true, url: 'stratum+tcp://pool.example.com:3333', username: 'customer.1', password: 'x', index: 1 },
      { enabled: true, url: 'stratum+tcp://backup.example.com:3333', username: 'customer.2', password: 'x', index: 2 },
    ]);

    rpcPassword = await resetDatabase(db, 'demo-hash', ADDRESS);
  });

  afterEach(() => db.destroy());

  it('should replace the web account', async () => {
    expect(await db('setup').select('password')).toEqual([{ password: 'demo-hash' }]);
  });

  it('should leave a single settings row in eco and solo mode with the rest at defaults', async () => {
    const rows = await db('settings').select();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      miner_mode: 'eco',
      voltage: 30,
      frequency: 25,
      miner_hashrate: null,
      fan_temp: null,
      fan_pwm: null,
      fan: null,
      fan_low: 40,
      fan_high: 60,
      left_sidebar_visibility: 1,
      left_sidebar_extended: 1,
      right_sidebar_visibility: 0,
      temperature_unit: 'c',
      api_allow: 0,
      custom_approval: 0,
      power_led_off: 0,
      node_enable_tor: 0,
      node_user_conf: null,
      node_enable_solo_mining: 1,
      node_max_connections: 64,
      node_allow_lan: 0,
      btcsig: 'mined by Solo Apollo',
      node_software: 'core-28.1',
      startdiff: 1024,
      mindiff: 1,
    });
  });

  it('should keep the RPC password bitcoind and ckpool already use', async () => {
    expect(rpcPassword).toBe('rpc-secret');
    expect(await db('settings').select('node_rpc_password')).toEqual([{ node_rpc_password: 'rpc-secret' }]);
  });

  it('should mine solo to the demo address through the local pool', async () => {
    expect(await db('pools').select('enabled', 'url', 'username', 'password', 'index')).toEqual([
      { enabled: 1, url: 'stratum+tcp://127.0.0.1:3333', username: ADDRESS, password: 'x', index: 1 },
    ]);
  });

  it('should write the same node config the API writes for the reset settings', async () => {
    const written = () =>
      Object.fromEntries(fs.writeFile.mock.calls.map(([file, content]) => [path.basename(file), content]));

    const [settings] = await db('settings').select([
      'node_rpc_password as nodeRpcPassword',
      'node_enable_tor as nodeEnableTor',
      'node_user_conf as nodeUserConf',
      'node_enable_solo_mining as nodeEnableSoloMining',
      'node_max_connections as nodeMaxConnections',
      'node_allow_lan as nodeAllowLan',
      'btcsig',
      'startdiff',
      'mindiff',
      'node_software as nodeSoftware',
    ]);
    await utils.auth.manageBitcoinConf(settings);
    const fromApi = written();

    fs.writeFile.mockClear();
    await writeStockNodeConf(rpcPassword);

    expect(fromApi).toEqual(
      expect.objectContaining({ 'api.conf': expect.any(String), 'user.conf': expect.any(String) })
    );
    expect(written()).toEqual({ 'api.conf': fromApi['api.conf'], 'user.conf': fromApi['user.conf'] });
  });
});
