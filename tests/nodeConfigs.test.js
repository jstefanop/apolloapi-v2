// The node keeps the config it started with after its first sync ends, so every
// one of them has to work for solo mining: transactions for the block template,
// and the new-block signal ckpool listens for.
const fs = jest.requireActual('fs');
const path = require('path');

const dir = path.join(__dirname, '../backend/default-configs');
const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
const { zmqblock } = JSON.parse(read('ckpool.conf'));

describe.each(['bitcoin.conf', 'bitcoin-ibd.conf', 'bitcoin-ibd-8gb.conf', 'bitcoin-ibd-16gb.conf'])(
  '%s',
  (file) => {
    const lines = read(file).split('\n').map((line) => line.trim());

    it('publishes new blocks where ckpool listens', () => {
      expect(lines).toContain(`zmqpubhashblock=${zmqblock}`);
    });

    it('accepts transactions', () => {
      expect(lines.filter((line) => line.startsWith('blocksonly'))).toEqual([]);
    });
  }
);
