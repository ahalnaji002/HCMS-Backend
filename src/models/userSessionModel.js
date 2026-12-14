const db = require("../config/database");

// expiresAtSeconds is the token's `exp` claim (Unix time).
function create({ id, userId, expiresAtSeconds }, connection = db) {
  return connection("user_sessions").insert({
    id,
    user_id: userId,
    expires_at: connection.raw("FROM_UNIXTIME(?)", [expiresAtSeconds]),
  });
}

async function exists(id, userId, connection = db) {
  const row = await connection("user_sessions")
    .select("id")
    .where({ id, user_id: userId })
    .first();
  return Boolean(row);
}

function deleteById(id, connection = db) {
  return connection("user_sessions").where({ id }).del();
}

// Call it inside a READ COMMITTED transaction: under REPEATABLE READ this
// range delete also locks the gaps in the user_id index, which holds up and can
// deadlock other users' logins.
function deleteByUserId(userId, { exceptId } = {}, connection = db) {
  const query = connection("user_sessions").where({ user_id: userId });
  if (exceptId) query.whereNot({ id: exceptId });
  return query.del();
}

// Deletes by primary key after a plain read, so only the expired rows are
// locked. A range delete on user_id would also lock the gaps around them and
// could deadlock with another user's login.
async function deleteExpiredByUserId(userId, connection = db) {
  const ids = await connection("user_sessions")
    .where({ user_id: userId })
    .where("expires_at", "<=", connection.fn.now())
    .pluck("id");
  if (ids.length === 0) return 0;
  return connection("user_sessions").whereIn("id", ids).del();
}

module.exports = {
  create,
  exists,
  deleteById,
  deleteByUserId,
  deleteExpiredByUserId,
};
