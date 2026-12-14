// One row per signed-in Session, keyed by the access token's jti. A protected
// request is accepted only while its row exists (ADR 0001, FR-1.6).
exports.up = function (knex) {
  return knex.schema.createTable("user_sessions", (table) => {
    table.string("id", 36).primary();
    table.bigInteger("user_id").unsigned().notNullable();
    table.timestamp("expires_at").notNullable();
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());

    table.foreign("user_id").references("id").inTable("users").onDelete("CASCADE");
  });
};

exports.down = function (knex) {
  return knex.schema.dropTableIfExists("user_sessions");
};
