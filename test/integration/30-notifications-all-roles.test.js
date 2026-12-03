const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  createUser,
  tokenFor,
  doctorRegistration,
  ngoRegistration,
  patientIntakePayload,
  insertActiveAssignment,
  insertAssistanceRequest,
  getPrimaryNgoProfile,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// Every role now hears about work that reaches it: the NGO when it gets an
// assistance request, the Doctor when a patient is assigned, and every
// active Admin when something waits for the administration.
registerIntegrationHooks();

const bearer = (user) => `Bearer ${tokenFor(user)}`;

function notificationsFor(userId, event) {
  return db("notifications").where({ user_id: userId, event }).orderBy("id");
}

test("the NGO is told when the admin assigns it an assistance request", async () => {
  const pending = await insertAssistanceRequest();
  const ngo = await getPrimaryNgoProfile();

  const response = await request(app)
    .patch(`/api/admin/assistance-requests/${pending.id}/assign`)
    .set("Authorization", bearer(users.admin))
    .send({ ngo_id: ngo.id });
  assert.equal(response.status, 200);

  const [notification] = await notificationsFor(users.ngo.id, "ASSISTANCE_REQUEST_ASSIGNED_TO_NGO");
  assert.ok(notification);
  assert.equal(notification.reference_type, "ASSISTANCE_REQUEST");
  assert.equal(Number(notification.reference_id), pending.id);

  const count = await request(app).get("/api/notifications/unread-count").set("Authorization", bearer(users.ngo));
  assert.equal(count.body.data.unread_count, 1);
});

test("the doctor is told when a patient is assigned to her care", async () => {
  const response = await request(app)
    .post("/api/admin/doctor-patient-assignments")
    .set("Authorization", bearer(users.admin))
    .send({ doctor_id: users.doctorProfile.id, patient_id: users.patientProfile.id, assignment_reason: "Follow-up" });
  assert.equal(response.status, 201);

  const [notification] = await notificationsFor(users.doctor.id, "CARE_PATIENT_ASSIGNED");
  assert.equal(notification.reference_type, "DOCTOR_PATIENT_ASSIGNMENT");
  assert.equal(Number(notification.reference_id), response.body.data.assignment.id);
});

test("every active admin is told about a new emergency alert, from a patient or a visitor", async () => {
  const secondAdmin = await createUser({ fullName: "Second Admin", email: "second.admin@test.local", role: "ADMIN" });
  await createUser({ fullName: "Suspended Admin", email: "suspended.admin@test.local", role: "ADMIN", accountStatus: "SUSPENDED" });

  const fromPatient = await request(app)
    .post("/api/patient/emergency-alerts")
    .set("Authorization", bearer(users.patient))
    .send({ phone: "0591111111" });
  assert.equal(fromPatient.status, 201);

  const fromVisitor = await request(app).post("/api/emergency-alerts").send({ phone: "0592222222" });
  assert.equal(fromVisitor.status, 201);

  const rows = await db("notifications").where({ event: "ADMIN_EMERGENCY_ALERT_CREATED" }).orderBy("id");
  assert.deepEqual(
    rows.map((row) => [Number(row.user_id), Number(row.reference_id)]),
    [
      [users.admin.id, fromPatient.body.data.emergency_alert.id],
      [secondAdmin.id, fromPatient.body.data.emergency_alert.id],
      [users.admin.id, fromVisitor.body.data.emergency_alert.id],
      [secondAdmin.id, fromVisitor.body.data.emergency_alert.id],
    ].map(([user, alert]) => [Number(user), Number(alert)]),
  );
});

test("admins are told about a new health form, join request and assistance request", async () => {
  await db("patient_intakes").where({ patient_id: users.patientProfile.id }).del();
  const intake = await request(app)
    .post("/api/patient/intake")
    .set("Authorization", bearer(users.patient))
    .send(patientIntakePayload());
  assert.equal(intake.status, 201);

  const doctor = await request(app).post("/api/auth/register/doctor").send(doctorRegistration());
  assert.equal(doctor.status, 201);
  const ngo = await request(app).post("/api/auth/register/ngo").send(ngoRegistration());
  assert.equal(ngo.status, 201);

  await insertActiveAssignment();
  const assistance = await request(app)
    .post(`/api/doctor/patients/${users.patientProfile.id}/assistance-requests`)
    .set("Authorization", bearer(users.doctor))
    .send({ request_type: "Medical supplies", description: "Wheelchair" });
  assert.equal(assistance.status, 201);

  const events = await db("notifications").where({ user_id: users.admin.id }).orderBy("id");
  assert.deepEqual(
    events.map((row) => [row.event, row.reference_type, Number(row.reference_id)]),
    [
      ["ADMIN_PATIENT_INTAKE_SUBMITTED", "PATIENT_INTAKE", intake.body.data.intake.id],
      ["ADMIN_JOIN_REQUEST_CREATED", "JOIN_REQUEST", doctor.body.data.join_request.id],
      ["ADMIN_JOIN_REQUEST_CREATED", "JOIN_REQUEST", ngo.body.data.join_request.id],
      ["ADMIN_ASSISTANCE_REQUEST_CREATED", "ASSISTANCE_REQUEST", assistance.body.data.assistance_request.id],
    ],
  );

  const own = await request(app).get("/api/notifications").set("Authorization", bearer(users.admin));
  assert.equal(own.status, 200);
  assert.equal(own.body.data.notifications.length, 4);
});

test("a failed notification undoes the alert it belongs to", async (t) => {
  const notificationService = require("../../src/services/notificationService");
  t.mock.method(notificationService, "notifyAdmins", async () => {
    throw new Error("notification store unavailable");
  });

  const response = await request(app).post("/api/emergency-alerts").send({ phone: "0593333333" });
  assert.equal(response.status, 500);
  assert.equal((await db("emergency_alerts").where({ phone: "0593333333" })).length, 0);
});
