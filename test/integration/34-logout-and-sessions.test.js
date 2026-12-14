const { test } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");

const {
  request,
  app,
  db,
  users,
  jwt,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");
const activityLogService = require("../../src/services/activityLogService");

// FR-1.6 (issue #126): a Session is recorded server-side and can be ended.
registerIntegrationHooks();

const PASSWORD = "Known@2026";

async function setPassword(user, password = PASSWORD) {
  await db("users")
    .where({ id: user.id })
    .update({ password_hash: bcrypt.hashSync(password, 4) });
}

function login(user, password = PASSWORD) {
  return request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password });
}

// Signs in through the API, so each call is its own Session.
async function signIn(user, password = PASSWORD) {
  const response = await login(user, password);
  assert.equal(response.status, 200);
  return response.body.data.token;
}

function me(token) {
  return request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
}

function logout(token) {
  return request(app)
    .post("/api/auth/logout")
    .set("Authorization", `Bearer ${token}`);
}

test("every role can log out, and the same token is refused afterwards", async () => {
  for (const user of [users.patient, users.doctor, users.ngo, users.admin]) {
    await setPassword(user);
    const token = await signIn(user);

    const response = await logout(token);
    assert.equal(response.status, 200, user.role);
    assert.deepEqual(response.body, {
      success: true,
      message: "Logged out successfully",
    });

    const after = await me(token);
    assert.equal(after.status, 401, user.role);
    assert.equal(after.body.message, "Authentication required");
    assert.equal((await logout(token)).status, 401, user.role);
  }
});

function changePassword(token, currentPassword, newPassword) {
  return request(app)
    .patch("/api/profile/password")
    .set("Authorization", `Bearer ${token}`)
    .send({
      current_password: currentPassword,
      new_password: newPassword,
      new_password_confirmation: newPassword,
    });
}

function setAccountStatus(adminToken, user, accountStatus) {
  return request(app)
    .patch(`/api/admin/users/${user.id}/status`)
    .set("Authorization", `Bearer ${adminToken}`)
    .send({ account_status: accountStatus });
}

test("logout ends only the current Session", async () => {
  await setPassword(users.patient);
  const phone = await signIn(users.patient);
  const laptop = await signIn(users.patient);
  assert.notEqual(phone, laptop);

  assert.equal((await logout(phone)).status, 200);

  assert.equal((await me(phone)).status, 401);
  assert.equal((await me(laptop)).status, 200);
});

test("logout needs a valid token and an active account", async () => {
  assert.equal((await request(app).post("/api/auth/logout")).status, 401);
  assert.equal((await logout("not-a-jwt")).status, 401);

  await setPassword(users.patient);
  const token = await signIn(users.patient);
  await db("users").where({ id: users.patient.id }).update({ account_status: "SUSPENDED" });

  const response = await logout(token);
  assert.equal(response.status, 403);
  assert.equal(response.body.message, "Account is not active");
});

test("logout is recorded in the activity log", async () => {
  await setPassword(users.patient);
  await logout(await signIn(users.patient));

  await setPassword(users.admin);
  const admin = await signIn(users.admin);
  const listed = await request(app)
    .get("/api/admin/activity-logs?action=LOGOUT")
    .set("Authorization", `Bearer ${admin}`);

  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.items.length, 1);
  const [entry] = listed.body.data.items;
  assert.equal(String(entry.user_id), String(users.patient.id));
  assert.equal(entry.entity_type, "USER");
  assert.equal(String(entry.entity_id), String(users.patient.id));
  assert.equal(entry.description, `User #${users.patient.id} signed out.`);
});

test("changing the password ends every other Session and keeps the current one", async () => {
  await setPassword(users.patient);
  await setPassword(users.doctor);
  const current = await signIn(users.patient);
  const other = await signIn(users.patient);
  const bystander = await signIn(users.doctor);

  assert.equal((await changePassword(current, PASSWORD, "Changed@2027")).status, 200);

  assert.equal((await me(current)).status, 200);
  assert.equal((await me(other)).status, 401);
  assert.equal((await me(bystander)).status, 200);
});

test("a refused password change ends no Session", async () => {
  await setPassword(users.patient);
  const current = await signIn(users.patient);
  const other = await signIn(users.patient);

  assert.equal((await changePassword(current, "Wrong@2026", "Changed@2027")).status, 400);

  assert.equal((await me(other)).status, 200);
});

test("suspending an account ends all of its Sessions for good", async () => {
  await setPassword(users.patient);
  await setPassword(users.doctor);
  await setPassword(users.admin);
  const phone = await signIn(users.patient);
  const laptop = await signIn(users.patient);
  const bystander = await signIn(users.doctor);
  const admin = await signIn(users.admin);

  assert.equal((await setAccountStatus(admin, users.patient, "SUSPENDED")).status, 200);
  assert.equal((await me(phone)).status, 403);
  assert.equal((await setAccountStatus(admin, users.patient, "ACTIVE")).status, 200);

  assert.equal((await me(phone)).status, 401);
  assert.equal((await me(laptop)).status, 401);
  assert.equal((await me(bystander)).status, 200);
  assert.equal((await me(admin)).status, 200);
  assert.equal((await me(await signIn(users.patient))).status, 200);
});

test("a signed token with no Session is refused", async () => {
  const claims = { user_id: users.patient.id, role: users.patient.role };
  const options = { algorithm: "HS256", expiresIn: "1h" };

  // A token issued before Sessions existed (no jti), and one whose jti has no row.
  for (const token of [
    jwt.sign(claims, process.env.JWT_SECRET, options),
    jwt.sign(claims, process.env.JWT_SECRET, { ...options, jwtid: "no-such-session" }),
  ]) {
    assert.equal((await me(token)).status, 401);
  }
});

test("a user's expired Sessions are deleted at their next login", async () => {
  await setPassword(users.patient);
  await setPassword(users.doctor);
  const stale = await signIn(users.patient);
  const live = await signIn(users.patient);
  const bystander = await signIn(users.doctor);
  // The token itself is still valid; only its row is marked expired, so a
  // refusal afterwards means the row was deleted.
  await db("user_sessions")
    .whereIn("id", [stale, bystander].map((token) => jwt.decode(token).jti))
    .update({ expires_at: db.raw("CURRENT_TIMESTAMP - INTERVAL 1 MINUTE") });

  await signIn(users.patient);

  assert.equal((await me(stale)).status, 401);
  assert.equal((await me(live)).status, 200);
  assert.equal((await me(bystander)).status, 200);
});

test("a Session expires when its token does", async () => {
  await setPassword(users.patient);
  const token = await signIn(users.patient);
  const { jti, exp } = jwt.decode(token);

  const row = await db("user_sessions")
    .select(db.raw("UNIX_TIMESTAMP(expires_at) AS expires_at"))
    .where({ id: jti })
    .first();

  assert.equal(Number(row.expires_at), exp);
});

// Holds the login's password check open, so another request can commit
// between it and the creation of the Session.
async function loginDuring(t, user, change) {
  const compare = bcrypt.compare;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let checked;
  const passwordChecked = new Promise((resolve) => { checked = resolve; });
  let held = false;
  t.mock.method(bcrypt, "compare", async (...args) => {
    const matches = await compare(...args);
    if (!held) {
      held = true;
      checked();
      await gate;
    }
    return matches;
  });

  const pendingLogin = login(user).then((response) => response);
  await passwordChecked;
  try {
    await change();
  } finally {
    release();
  }
  return pendingLogin;
}

test("a login with the old password that overlaps a password change leaves no Session", async (t) => {
  await setPassword(users.patient);
  const current = await signIn(users.patient);

  const response = await loginDuring(t, users.patient, async () => {
    assert.equal((await changePassword(current, PASSWORD, "Changed@2027")).status, 200);
  });

  assert.equal(response.status, 401);
  assert.equal(response.body.message, "Invalid email or password");
  const sessions = await db("user_sessions").where({ user_id: users.patient.id });
  // The harness fixture's Session was ended by the change too.
  assert.deepEqual(sessions.map((row) => row.id), [jwt.decode(current).jti]);
});

test("a login that overlaps a suspension leaves no Session", async (t) => {
  await setPassword(users.patient);
  await setPassword(users.admin);
  const admin = await signIn(users.admin);

  const response = await loginDuring(t, users.patient, async () => {
    assert.equal((await setAccountStatus(admin, users.patient, "SUSPENDED")).status, 200);
  });

  assert.equal(response.status, 403);
  assert.equal(response.body.message, "Account is not active");
  assert.equal((await db("user_sessions").where({ user_id: users.patient.id })).length, 0);
});

test("a suspension in progress does not hold up another user's login", async (t) => {
  await setPassword(users.doctor);
  await setPassword(users.admin);
  const admin = await signIn(users.admin);

  // Pause the suspension after it has ended the Sessions, before it commits.
  const recordEvent = activityLogService.recordEvent;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let reached;
  const paused = new Promise((resolve) => { reached = resolve; });
  t.mock.method(activityLogService, "recordEvent", async (event, connection) => {
    if (event.action === "DEACTIVATE_USER") {
      reached();
      await gate;
    }
    return recordEvent(event, connection);
  });

  const suspension = setAccountStatus(admin, users.patient, "SUSPENDED").then((response) => response);
  await paused;
  try {
    const response = await login(users.doctor).timeout(5000);
    assert.equal(response.status, 200);
  } finally {
    release();
    await suspension;
  }
});
