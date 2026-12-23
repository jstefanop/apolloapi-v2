// Switching the build only installs it. The save that changed it restarts the
// node once, so the switch itself must never stop, start or restart the node.
const mockExeced = [];
jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const exec = (cmd, opts, cb) => {
    if (typeof opts === 'function') cb = opts;
    mockExeced.push(cmd);
    if (typeof cb !== 'function') return;
    if (/^sudo cmp /.test(cmd) && !global.__sameBuild) return cb(new Error('differ'));
    if (/^sudo install /.test(cmd) && global.__fail === 'install') return cb(new Error('install: error writing'));
    if (/^sudo mv /.test(cmd) && global.__fail === 'mv') return cb(new Error('mv: cannot move'));
    return cb(null, { stdout: '', stderr: '' });
  };
  return { ...actual, exec };
});

const utils = require('../src/utils');

const SOURCE = (v) => `".*/backend/node/bin/core-${v.replace('.', '\\.')}/[^/]+/bitcoind"`;
const DEST = '"/opt/apolloapi/backend/node/bitcoind"';
const TMP = '"/opt/apolloapi/backend/node/bitcoind\\.new"';

describe('switchBitcoinSoftware on a device', () => {
  let origEnv;

  beforeEach(() => {
    origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    mockExeced.length = 0;
    global.__sameBuild = false;
    global.__fail = null;
  });

  afterEach(() => {
    process.env.NODE_ENV = origEnv;
  });

  it('installs the new build beside the live one, renames it in and leaves the node alone', async () => {
    const result = await utils.auth.switchBitcoinSoftware('core-32.1');

    expect(result).toEqual({ success: true, message: 'Switched to core-32.1' });
    expect(mockExeced).toEqual([
      expect.stringMatching(new RegExp(`^sudo cmp -s ${SOURCE('32.1')} ${DEST}$`)),
      expect.stringMatching(new RegExp(`^sudo install -o futurebit -m 755 ${SOURCE('32.1')} ${TMP}$`)),
      expect.stringMatching(new RegExp(`^sudo mv -f ${TMP} ${DEST}$`)),
    ]);
  });

  it('runs nothing more when the build is already in place', async () => {
    global.__sameBuild = true;

    const result = await utils.auth.switchBitcoinSoftware('core-31.3');

    expect(result).toEqual({ success: true, message: 'Already on core-31.3' });
    expect(mockExeced).toHaveLength(1);
  });

  it('keeps the live build when the install fails partway', async () => {
    global.__fail = 'install';

    const result = await utils.auth.switchBitcoinSoftware('core-30.5');

    expect(result.success).toBe(false);
    expect(mockExeced.some((cmd) => /^sudo mv /.test(cmd))).toBe(false);
    expect(mockExeced[mockExeced.length - 1]).toMatch(new RegExp(`^sudo rm -f ${TMP}$`));
    expect(mockExeced.some((cmd) => /systemctl/.test(cmd))).toBe(false);
  });

  it('removes the new copy when the rename fails', async () => {
    global.__fail = 'mv';

    const result = await utils.auth.switchBitcoinSoftware('core-30.5');

    expect(result.success).toBe(false);
    expect(mockExeced[mockExeced.length - 1]).toMatch(new RegExp(`^sudo rm -f ${TMP}$`));
  });
});
