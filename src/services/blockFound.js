const fs = require('fs').promises;
const path = require('path');

// ckpool logs the first when the node accepts the block outright, and only the
// second when it takes a check of the chain to confirm it.
const SOLVED = ['BLOCK ACCEPTED', 'Solved and confirmed block'];

const create = (logsDir) => {
  const logFile = path.join(logsDir, 'ckpool.log');
  const flagFile = path.join(logsDir, 'BLOCKFOUND.log');

  // How far the log has been searched. ckpool_start.sh moves the log aside, so
  // each run writes a new file (a new inode).
  let position = { ino: null, offset: 0 };

  // Search the complete lines written since `position`.
  const searchNewLines = async () => {
    const file = await fs.open(logFile, 'r');
    try {
      const { ino, size } = await file.stat();
      const from = ino === position.ino && size >= position.offset ? position.offset : 0;
      const buffer = Buffer.alloc(size - from);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, from);
      const read = buffer.subarray(0, bytesRead);
      const lines = read.subarray(0, read.lastIndexOf('\n') + 1);
      return {
        solved: SOLVED.some((text) => lines.includes(text)),
        end: { ino, offset: from + lines.length },
      };
    } finally {
      await file.close();
    }
  };

  return {
    // Has a block been found that the user has not dismissed yet?
    async check() {
      try {
        await fs.access(flagFile);
        return true;
      } catch (_) {}

      try {
        const { solved, end } = await searchNewLines();
        if (solved) await fs.writeFile(flagFile, new Date().toISOString());
        else position = end;
        return solved;
      } catch (error) {
        console.error('Error reading solo log:', error.message);
        return false;
      }
    },

    // Dismiss every block found so far.
    async clear() {
      try {
        position = (await searchNewLines()).end;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await fs.rm(flagFile, { force: true });
    },
  };
};

module.exports = create(path.resolve(__dirname, '../../backend/ckpool/logs'));
module.exports.create = create;
