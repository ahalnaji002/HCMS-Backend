const { randomUUID } = require("node:crypto");

const db = require("../config/database");
const userModel = require("../models/userModel");
const userSessionModel = require("../models/userSessionModel");
const { recordActorEvent } = require("./activityLogService");
const { getTokenExpiry, signToken } = require("./tokenService");

/** Records a new Session for the user and returns its access token. */
async function startSession(user, connection = db) {
  const sessionId = randomUUID();
  const token = signToken(user, sessionId);
  await userSessionModel.create(
    { id: sessionId, userId: user.id, expiresAtSeconds: getTokenExpiry(token) },
    connection,
  );
  return token;
}

/** Ends one Session and records the logout. */
async function logout(userId, sessionId, actor) {
  await db.transaction(async (trx) => {
    // Same lock order as login and password change: the user row first.
    await userModel.findByIdForUpdate(userId, trx);
    if (await userSessionModel.deleteById(sessionId, trx)) {
      await recordActorEvent(actor, "LOGOUT", userId, trx);
    }
  });
}

module.exports = {
  logout,
  startSession,
};
