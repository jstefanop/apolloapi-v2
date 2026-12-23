const fs = require('fs');
const os = require('os');
const path = require('path');
const Knex = require('knex');

const migration = require('../migrations/20261130000000_core_only_node_software');

describe('migration: node_software moves to a shipped Core build', () => {
  let knex;
  let file;

  beforeEach(async () => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'apollo-mig-')), 'test.sqlite');
    knex = Knex({ client: 'sqlite3', connection: { filename: file }, useNullAsDefault: true });
    await knex.schema.createTable('settings', (table) => {
      table.increments('id');
      table.string('node_software').defaultTo('core-28.1').notNullable();
    });
  });

  afterEach(async () => {
    await knex.destroy();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  const stored = async () =>
    (await knex('settings').select('node_software').orderBy('id')).map((r) => r.node_software);

  it('rewrites every retired build to core-31.3', async () => {
    const retired = ['core-25.1', 'core-28.1', 'core-29.2', 'core-31.0', 'knots-29.2', 'knots-29.3', 'core_28_1'];
    await knex('settings').insert(retired.map((node_software) => ({ node_software })));
    await migration.up(knex);
    expect(await stored()).toEqual(retired.map(() => 'core-31.3'));
  });

  it('keeps a shipped build', async () => {
    await knex('settings').insert([
      { node_software: 'core-30.5' },
      { node_software: 'core-31.3' },
      { node_software: 'core-32.1' },
    ]);
    await migration.up(knex);
    expect(await stored()).toEqual(['core-30.5', 'core-31.3', 'core-32.1']);
  });

  it('ships the binary it moves devices to', () => {
    const bin = path.join(__dirname, '../backend/node/bin/core-31.3');
    for (const arch of ['aarch64', 'x86_64']) {
      expect(fs.existsSync(path.join(bin, arch, 'bitcoind'))).toBe(true);
    }
  });

  it('leaves the stored value alone when rolled back', async () => {
    await knex('settings').insert({ node_software: 'core-28.1' });
    await migration.up(knex);
    await migration.down(knex);
    expect(await stored()).toEqual(['core-31.3']);
  });
});
