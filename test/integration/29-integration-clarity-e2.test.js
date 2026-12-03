const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  tokenFor,
  insertActivityLog,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// Pre-release E2 (integration audit, clarity): names on the admin emergency
// card (INT-04), the actor on activity log entries (INT-05), and patient
// notifications when a doctor is assigned (INT-07).
registerIntegrationHooks();

const bearer = (user) => `Bearer ${tokenFor(user)}`;

async function insertPendingAlert(overrides = {}) {
  const [id] = await db("emergency_alerts").insert({
    patient_id: users.patientProfile.id,
    phone: "0591111111",
    priority: "HIGH",
    status: "PENDING_ASSIGNMENT",
    ...overrides,
  });
  return id;
}

test("the admin emergency list and detail name the patient and the assigned doctor (INT-04)", async () => {
  const registeredId = await insertPendingAlert();
  const visitorId = await insertPendingAlert({ patient_id: null, phone: "0592222222" });
  const admin = bearer(users.admin);

  const list = await request(app).get("/api/admin/emergency-alerts").set("Authorization", admin);
  assert.equal(list.status, 200);
  const alerts = list.body.data.emergency_alerts;
  const registered = alerts.find((item) => item.id === registeredId);
  const visitor = alerts.find((item) => item.id === visitorId);
  assert.equal(registered.patient_name, users.patient.full_name);
  assert.equal(registered.assigned_doctor_name, null);
  assert.equal(visitor.patient_name, null);

  const assigned = await request(app)
    .patch(`/api/admin/emergency-alerts/${registeredId}/assign`)
    .set("Authorization", admin)
    .send({ doctor_id: users.doctorProfile.id });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.body.data.emergency_alert.status, "ASSIGNED");
  assert.equal(assigned.body.data.emergency_alert.assigned_doctor_name, users.doctor.full_name);
  assert.equal(assigned.body.data.emergency_alert.patient_name, users.patient.full_name);

  const detail = await request(app)
    .get(`/api/admin/emergency-alerts/${registeredId}`)
    .set("Authorization", admin);
  assert.equal(detail.body.data.emergency_alert.assigned_doctor_name, users.doctor.full_name);

  const paged = await request(app)
    .get("/api/admin/emergency-alerts?page=1&limit=1")
    .set("Authorization", admin);
  assert.equal(paged.status, 200);
  assert.equal(paged.body.data.emergency_alerts.length, 1);
  assert.equal(paged.body.data.total, 2);
});

test("the patient is told when a doctor takes her emergency alert; visitors are skipped (INT-07)", async () => {
  const registeredId = await insertPendingAlert();
  const visitorId = await insertPendingAlert({ patient_id: null, phone: "0592222222" });
  const admin = bearer(users.admin);

  for (const alertId of [registeredId, visitorId]) {
    const response = await request(app)
      .patch(`/api/admin/emergency-alerts/${alertId}/assign`)
      .set("Authorization", admin)
      .send({ doctor_id: users.doctorProfile.id });
    assert.equal(response.status, 200);
  }

  const patientNotifications = await db("notifications").where({ user_id: users.patient.id });
  assert.equal(patientNotifications.length, 1);
  assert.equal(patientNotifications[0].event, "EMERGENCY_ALERT_DOCTOR_ASSIGNED");
  assert.equal(patientNotifications[0].reference_type, "EMERGENCY_ALERT");
  assert.equal(Number(patientNotifications[0].reference_id), registeredId);

  const doctorNotifications = await db("notifications").where({
    user_id: users.doctor.id,
    event: "EMERGENCY_ALERT_ASSIGNED",
  });
  assert.equal(doctorNotifications.length, 2);

  const own = await request(app).get("/api/notifications").set("Authorization", bearer(users.patient));
  assert.equal(own.status, 200);
  assert.equal(own.body.data.notifications[0].event, "EMERGENCY_ALERT_DOCTOR_ASSIGNED");
});

test("the patient is told when a doctor is assigned to her care (INT-07)", async () => {
  const response = await request(app)
    .post("/api/admin/doctor-patient-assignments")
    .set("Authorization", bearer(users.admin))
    .send({
      doctor_id: users.doctorProfile.id,
      patient_id: users.patientProfile.id,
      assignment_reason: "Primary care follow-up",
    });
  assert.equal(response.status, 201);

  const [notification] = await db("notifications").where({ user_id: users.patient.id });
  assert.equal(notification.event, "CARE_DOCTOR_ASSIGNED");
  assert.equal(notification.type, "DOCTOR_PATIENT_ASSIGNMENT");
  assert.equal(notification.reference_type, "DOCTOR_PATIENT_ASSIGNMENT");
  assert.equal(Number(notification.reference_id), response.body.data.assignment.id);
});

test("activity log list entries carry the actor's name and role (INT-05)", async () => {
  await insertActivityLog();
  await insertActivityLog({
    user_id: null,
    action: "LOGIN_FAILED",
    entity_type: null,
    entity_id: null,
    description: "Failed sign-in for an unknown email.",
  });
  const admin = bearer(users.admin);

  const list = await request(app).get("/api/admin/activity-logs").set("Authorization", admin);
  assert.equal(list.status, 200);
  const items = list.body.data.items;
  const named = items.find((item) => item.action === "APPROVE_JOIN_REQUEST");
  const anonymous = items.find((item) => item.action === "LOGIN_FAILED");
  assert.equal(named.user_name, users.admin.full_name);
  assert.equal(named.user_role, "ADMIN");
  assert.equal(anonymous.user_name, null);
  assert.equal(anonymous.user_role, null);

  // Filters still apply on the joined query (no ambiguous columns).
  const filtered = await request(app)
    .get(`/api/admin/activity-logs?user_id=${users.admin.id}&action=APPROVE_JOIN_REQUEST&date_from=2000-01-01T00:00:00`)
    .set("Authorization", admin);
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.data.total, 1);
  assert.equal(filtered.body.data.items[0].user_name, users.admin.full_name);
});
