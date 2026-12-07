// The row fetchStatistics writes for the overview charts, against the in-memory
// tables from setup.js. Uses the real scheduler, not the global mock.
jest.unmock('../src/app/scheduler');

jest.mock('../src/services', () => ({
  miner: { getStats: jest.fn() },
  serviceMonitor: null,
}));

const { knex } = require('../src/db');
const services = require('../src/services');
const scheduler = require('../src/app/scheduler');

const board = ({ uuid, version, temperature, rpm, hashrate }) => ({
  uuid,
  version,
  master: {
    boardsI: 10,
    boardsW: 100,
    intervals: {
      int_3600: { chipSpeed: 50 },
      int_30: { bySol: hashrate, byPool: hashrate },
    },
  },
  slots: { int_0: { temperature, errorRate: 1 } },
  pool: { intervals: { int_0: { sharesRejected: 0, sharesAccepted: 1, sharesSent: 1 } } },
  fans: { int_0: { rpm: [rpm] } },
});

const totals = () => knex('time_series_data').where({ uuid: 'totals' }).first();

describe('fetchStatistics totals row', () => {
  beforeEach(async () => {
    await knex('time_series_data').del();
    await knex('service_status').where({ service_name: 'miner' }).del();
    await knex('service_status').insert({
      service_name: 'miner',
      status: 'online',
      last_checked: new Date(),
    });
  });

  it('Apollo III with USB boards: temperature and fan speed are the internal miner alone', async () => {
    services.miner.getStats.mockResolvedValue({
      stats: [
        board({ uuid: '3', version: 'v3', temperature: 60, rpm: 1400, hashrate: 10000 }),
        board({ uuid: 'a1', version: 'v2', temperature: 40, rpm: 4000, hashrate: 2000 }),
      ],
    });

    await scheduler.fetchStatistics();

    const row = await totals();
    expect(row.temperature).toBe(60);
    expect(row.fanRpm).toBe(1400);
    // Totals still add up every board.
    expect(row.hashrateInGh).toBe(12000);
  });

  it('USB boards only: temperature and fan speed average every board', async () => {
    services.miner.getStats.mockResolvedValue({
      stats: [
        board({ uuid: 'a1', version: 'v2', temperature: 40, rpm: 4000, hashrate: 2000 }),
        board({ uuid: 'b2', version: 'v1', temperature: 50, rpm: 3000, hashrate: 1000 }),
      ],
    });

    await scheduler.fetchStatistics();

    const row = await totals();
    expect(row.temperature).toBe(45);
    expect(row.fanRpm).toBe(3500);
  });
});
