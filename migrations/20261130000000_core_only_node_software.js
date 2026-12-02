// Only Bitcoin Core 30.5, 31.3 and 32.1 ship. A stored node_software outside that
// list has no NodeSoftware enum value and makes the settings query return an
// error, so it moves to the default.
const SHIPPED = ['core-30.5', 'core-31.3', 'core-32.1'];
const DEFAULT = 'core-31.3';

exports.up = async function up(knex) {
  await knex('settings').whereNotIn('node_software', SHIPPED).update({ node_software: DEFAULT });
};

// The retired builds are no longer in the checkout, so there is nothing to restore.
exports.down = async function down() {};
