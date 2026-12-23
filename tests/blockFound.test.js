// tests/blockFound.test.js
jest.mock('child_process', () => ({ exec: jest.fn() }));

const fs = jest.requireActual('fs');
const os = require('os');
const path = require('path');
const blockFound = require('../src/services/blockFound');
const minerResolver = require('../src/graphql/resolvers/miner');
const { knex } = require('../src/db');

// tests/setup.js mocks fs for every suite; the log is read from real files here.
let create;
jest.isolateModules(() => {
  jest.unmock('fs');
  ({ create } = require('../src/services/blockFound'));
});

const ACCEPTED = '[2026-01-01 10:00:00.000] BLOCK ACCEPTED!\n';
const CONFIRMED = '[2026-01-01 10:00:00.000] Solved and confirmed block 100 by tb1qexample.rig\n';
const SHARE = '[2026-01-01 10:00:01.000] {"runtime": 60}\n';

describe('block found', () => {
  let dir;
  let log;
  let flag;
  let found;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blockfound-'));
    log = path.join(dir, 'ckpool.log');
    flag = path.join(dir, 'BLOCKFOUND.log');
    found = create(dir);
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // What ckpool_start.sh does before each run.
  const restartCkpool = (contents) => {
    fs.renameSync(log, `${log}.1`);
    fs.writeFileSync(log, contents);
  };

  it.each([
    ['accepted outright', ACCEPTED],
    ['confirmed afterwards', CONFIRMED],
  ])('reports a block %s', async (_name, line) => {
    fs.writeFileSync(log, SHARE);
    expect(await found.check()).toBe(false);

    fs.appendFileSync(log, line);
    expect(await found.check()).toBe(true);
    expect(fs.existsSync(flag)).toBe(true);
  });

  it('does not report a rejected block', async () => {
    fs.writeFileSync(log, 'SUBMIT BLOCK RETURNED: high-hash\nconfirms block was REJECTED\n');
    expect(await found.check()).toBe(false);
  });

  it('keeps reporting the block after ckpool starts a new log', async () => {
    fs.writeFileSync(log, ACCEPTED);
    await found.check();

    restartCkpool(SHARE);
    expect(await found.check()).toBe(true);
  });

  it('stays dismissed while the block is still in the log', async () => {
    fs.writeFileSync(log, ACCEPTED + CONFIRMED);
    await found.check();

    await found.clear();
    expect(await found.check()).toBe(false);

    fs.appendFileSync(log, SHARE);
    expect(await found.check()).toBe(false);
  });

  // The API started with the flag already there, so it never read the log.
  it('stays dismissed when the log had not been read yet', async () => {
    fs.writeFileSync(log, ACCEPTED);
    fs.writeFileSync(flag, '');

    await found.clear();
    expect(await found.check()).toBe(false);
  });

  it('reports the next block after a dismissal, in the same log or a new one', async () => {
    fs.writeFileSync(log, ACCEPTED);
    await found.check();
    await found.clear();

    fs.appendFileSync(log, CONFIRMED);
    expect(await found.check()).toBe(true);
    await found.clear();

    // Longer than what was read of the old one.
    restartCkpool(ACCEPTED + SHARE.repeat(20));
    expect(await found.check()).toBe(true);
  });

  it('reads a line only once it is complete', async () => {
    fs.writeFileSync(log, SHARE + ACCEPTED.slice(0, 32));
    expect(await found.check()).toBe(false);

    fs.appendFileSync(log, ACCEPTED.slice(32));
    expect(await found.check()).toBe(true);
  });

  it('reads only what was added since the last check', async () => {
    fs.writeFileSync(log, SHARE.repeat(1000));
    await found.check();

    const alloc = jest.spyOn(Buffer, 'alloc');
    await found.check();
    fs.appendFileSync(log, SHARE);
    await found.check();

    expect(alloc.mock.calls.map(([size]) => size)).toEqual([0, SHARE.length]);
  });

  it('tries again when the flag could not be written', async () => {
    fs.writeFileSync(log, ACCEPTED);
    jest.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(new Error('disk full'));

    expect(await found.check()).toBe(false);
    expect(await found.check()).toBe(true);
  });

  it('copes with no log at all', async () => {
    expect(await found.check()).toBe(false);
    await expect(found.clear()).resolves.toBeUndefined();
  });
});

describe('dismissing the banner', () => {
  const solo = require('../src/services/solo')(knex, {});
  const dismiss = () =>
    minerResolver.MinerActions.resetBlockFoundFlag(null, {}, { services: { solo } });

  let clear;
  let restart;

  beforeEach(() => {
    clear = jest.spyOn(blockFound, 'clear').mockResolvedValue();
    restart = jest.spyOn(solo, 'restart').mockResolvedValue();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it('restarts a running pool without waiting for it', async () => {
    jest.spyOn(solo, 'getStatus').mockResolvedValue('active');
    restart.mockReturnValue(new Promise(() => {}));

    expect(await dismiss()).toEqual({ error: null });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('does not start a stopped pool', async () => {
    jest.spyOn(solo, 'getStatus').mockResolvedValue('inactive');

    expect(await dismiss()).toEqual({ error: null });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(restart).not.toHaveBeenCalled();
  });

  it('still dismisses when the restart fails', async () => {
    jest.spyOn(solo, 'getStatus').mockResolvedValue('active');
    restart.mockRejectedValue(new Error('refused'));

    expect(await dismiss()).toEqual({ error: null });
  });

  it('reports a flag that could not be removed and leaves the pool alone', async () => {
    clear.mockRejectedValue(new Error('read-only'));

    const { error } = await dismiss();
    expect(error.message).toContain('read-only');
    expect(restart).not.toHaveBeenCalled();
  });
});
