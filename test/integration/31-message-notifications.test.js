const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  tokenFor,
  insertActiveAssignment,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// A new message tells its receiver, one notification per conversation, and
// the notification is read once every message from that sender is read.
registerIntegrationHooks();

const bearer = (user) => `Bearer ${tokenFor(user)}`;

function send(from, to, text) {
  return request(app)
    .post("/api/messages")
    .set("Authorization", bearer(from))
    .send({ receiver_id: to.id, message_text: text });
}

function messageNotifications(userId) {
  return db("notifications").where({ user_id: userId, event: "NEW_MESSAGE" }).orderBy("id");
}

test("the receiver is told about a new message, without its text", async () => {
  await insertActiveAssignment();

  const sent = await send(users.doctor, users.patient, "Please take the second dose tonight.");
  assert.equal(sent.status, 201);

  const [notification] = await messageNotifications(users.patient.id);
  assert.ok(notification);
  assert.equal(notification.type, "CONVERSATION");
  assert.equal(notification.reference_type, "CONVERSATION");
  assert.equal(Number(notification.reference_id), users.doctor.id);
  assert.equal(Boolean(notification.is_read), false);
  assert.ok(!notification.message.includes("second dose"));

  // The sender gets nothing.
  assert.equal((await messageNotifications(users.doctor.id)).length, 0);

  const count = await request(app).get("/api/notifications/unread-count").set("Authorization", bearer(users.patient));
  assert.equal(count.body.data.unread_count, 1);
});

test("more messages in the same conversation keep a single unread notification", async () => {
  await insertActiveAssignment();

  for (const text of ["One", "Two", "Three"]) {
    assert.equal((await send(users.doctor, users.patient, text)).status, 201);
  }
  assert.equal((await messageNotifications(users.patient.id)).length, 1);

  // The patient answers: the doctor gets his own single notification.
  assert.equal((await send(users.patient, users.doctor, "Thank you")).status, 201);
  assert.equal((await send(users.patient, users.doctor, "Will do")).status, 201);
  const doctorSide = await messageNotifications(users.doctor.id);
  assert.equal(doctorSide.length, 1);
  assert.equal(Number(doctorSide[0].reference_id), users.patient.id);
});

test("reading every message from the sender reads the notification; a later message starts a new one", async () => {
  await insertActiveAssignment();
  const first = await send(users.doctor, users.patient, "First");
  const second = await send(users.doctor, users.patient, "Second");

  const readOne = await request(app)
    .patch(`/api/messages/${first.body.data.message.id}/read`)
    .set("Authorization", bearer(users.patient))
    .send({});
  assert.equal(readOne.status, 200);
  // One message is still unread: the notification stays.
  assert.equal(Boolean((await messageNotifications(users.patient.id))[0].is_read), false);

  await request(app)
    .patch(`/api/messages/${second.body.data.message.id}/read`)
    .set("Authorization", bearer(users.patient))
    .send({});
  const [read] = await messageNotifications(users.patient.id);
  assert.equal(Boolean(read.is_read), true);
  assert.ok(read.read_at);

  await send(users.doctor, users.patient, "Third");
  const rows = await messageNotifications(users.patient.id);
  assert.equal(rows.length, 2);
  assert.equal(Boolean(rows[1].is_read), false);
});

test("a message that cannot be sent leaves no notification", async () => {
  // No active assignment: messaging is refused.
  const refused = await send(users.doctor, users.patient, "Hello");
  assert.equal(refused.status, 403);
  assert.equal((await messageNotifications(users.patient.id)).length, 0);
});

test("a failed notification undoes the message", async (t) => {
  await insertActiveAssignment();
  const notificationService = require("../../src/services/notificationService");
  t.mock.method(notificationService, "notifyNewMessage", async () => {
    throw new Error("notification store unavailable");
  });

  const response = await send(users.doctor, users.patient, "Lost");
  assert.equal(response.status, 500);
  assert.equal((await db("messages").where({ message_text: "Lost" })).length, 0);
});
