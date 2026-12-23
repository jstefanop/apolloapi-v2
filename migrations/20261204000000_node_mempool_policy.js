/**
 * Mempool policy switches for the node settings page. Each one, while on, writes
 * its bitcoind options into api.conf (see NODE_POLICY_LINES in src/utils.js).
 *
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
  await knex.schema.table('settings', function (table) {
    table.boolean('node_limit_op_return').defaultTo(false);
    table.boolean('node_legacy_min_fees').defaultTo(false);
    table.boolean('node_reject_op_return').defaultTo(false);
    table.boolean('node_reject_bare_multisig').defaultTo(false);
  });
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function (knex) {
  await knex.schema.table('settings', function (table) {
    table.dropColumn('node_limit_op_return');
    table.dropColumn('node_legacy_min_fees');
    table.dropColumn('node_reject_op_return');
    table.dropColumn('node_reject_bare_multisig');
  });
};
