const { test } = require("node:test");
const assert = require("node:assert/strict");

const patientIntakeModel = require("../../src/models/patientIntakeModel");
const notificationService = require("../../src/services/notificationService");
const {
  request,
  app,
  db,
  users,
  createDeferred,
  waitForBounded,
  createSecondDoctor,
  tokenFor,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");
const {
  PRIVATE_DETAILS,
  sent,
  registerMailHooks,
  useFakeTransport,
  settle,
} = require("../helpers/fakeMail");

registerIntegrationHooks();
registerMailHooks();

async function insertPendingAlert(overrides = {}) {
  const [id] = await db("emergency_alerts").insert({
    patient_id: users.patientProfile.id,
    ...PRIVATE_DETAILS,
    priority: "HIGH",
    status: "PENDING_ASSIGNMENT",
    ...overrides,
  });
  return id;
}

function assignAlert(alertId, doctorId = users.doctorProfile.id) {
  return request(app)
    .patch(`/api/admin/emergency-alerts/${alertId}/assign`)
    .set("Authorization", `Bearer ${tokenFor(users.admin)}`)
    .send({ doctor_id: doctorId });
}

function assignPatient(overrides = {}) {
  return request(app)
    .post("/api/admin/doctor-patient-assignments")
    .set("Authorization", `Bearer ${tokenFor(users.admin)}`)
    .send({
      doctor_id: users.doctorProfile.id,
      patient_id: users.patientProfile.id,
      assignment_reason: "Recurring chest pain",
      notes: "Allergic to penicillin",
      ...overrides,
    });
}

async function insertInactiveAssignment(doctorId = users.doctorProfile.id) {
  const [id] = await db("doctor_patient_assignments").insert({
    doctor_id: doctorId,
    patient_id: users.patientProfile.id,
    assignment_reason: "Recurring chest pain",
    notes: "Allergic to penicillin",
    status: "INACTIVE",
    ended_at: db.fn.now(),
  });
  return id;
}

function setAssignmentStatus(assignmentId, status) {
  return request(app)
    .patch(`/api/admin/doctor-patient-assignments/${assignmentId}/status`)
    .set("Authorization", `Bearer ${tokenFor(users.admin)}`)
    .send({ status });
}

function assertNamesTheEventWithoutPatientData(message, subjectPattern) {
  assert.match(message.subject, subjectPattern);
  assert.match(message.text, /https:\/\/hcms\.example\.org/);
  assert.equal(message.html, undefined);

  const content = `${message.subject}\n${message.text}`;
  const details = [
    ...Object.values(PRIVATE_DETAILS),
    "Recurring chest pain",
    "Allergic to penicillin",
    users.patient.full_name,
  ];
  for (const detail of details) {
    assert.ok(!content.includes(detail), `email must not contain "${detail}"`);
  }
}

const ASSIGNMENTS = [
  {
    name: "an Emergency Alert",
    subject: /emergency alert/i,
    successStatus: 200,
    lastWrite: [notificationService, "notifyPatientEmergencyDoctorAssigned"],
    prepare: async () => {
      const alertId = await insertPendingAlert();
      return (doctorId) => assignAlert(alertId, doctorId);
    },
  },
  {
    name: "a patient",
    subject: /patient/i,
    successStatus: 201,
    lastWrite: [notificationService, "notifyDoctorCarePatientAssigned"],
    prepare: async () => (doctorId) =>
      assignPatient(doctorId ? { doctor_id: doctorId } : {}),
  },
  {
    name: "a patient again by reactivation",
    subject: /patient/i,
    successStatus: 200,
    lastWrite: [patientIntakeModel, "markDoctorAssigned"],
    prepare: async () => async (doctorId) =>
      setAssignmentStatus(await insertInactiveAssignment(doctorId), "ACTIVE"),
  },
];

for (const assignment of ASSIGNMENTS) {
  test(`assigning ${assignment.name} emails the assigned Doctor only`, async () => {
    const other = await createSecondDoctor();
    await db("doctors")
      .where({ id: other.profile.id })
      .update({ specialization: "Emergency Medicine" });
    const send = await assignment.prepare();
    const emailArrived = useFakeTransport();

    const response = await send(other.profile.id);
    assert.equal(response.status, assignment.successStatus);
    await emailArrived();
    await settle();

    assert.deepEqual(
      sent.map((message) => message.to),
      [other.user.email],
    );
    assertNamesTheEventWithoutPatientData(sent[0], assignment.subject);
  });

  test(`a mail error does not change the response of assigning ${assignment.name}`, async (t) => {
    const logged = createDeferred();
    t.mock.method(console, "error", () => logged.resolve());
    const send = await assignment.prepare();
    useFakeTransport({
      outcome: async () => {
        throw Object.assign(new Error("Invalid login"), { code: "EAUTH" });
      },
    });

    const response = await send();

    assert.equal(response.status, assignment.successStatus);
    await waitForBounded(logged.promise, 3000, "the mail error log");
  });

  test(`a refused assignment of ${assignment.name} sends nothing`, async () => {
    const send = await assignment.prepare();
    await db("users")
      .where({ id: users.doctor.id })
      .update({ account_status: "INACTIVE" });
    useFakeTransport();

    const response = await send();
    await settle();

    assert.ok(response.status >= 400 && response.status < 500);
    assert.equal(sent.length, 0);
  });

  test(`a rolled-back assignment of ${assignment.name} sends nothing`, async (t) => {
    const send = await assignment.prepare();
    t.mock.method(...assignment.lastWrite, async () => {
      throw new Error("write failure");
    });
    t.mock.method(console, "error", () => {});
    useFakeTransport();

    const response = await send();
    await settle();

    assert.equal(response.status, 500);
    assert.equal(sent.length, 0);
  });
}

test("deactivating a patient assignment sends nothing", async () => {
  const assignmentId = await insertInactiveAssignment();
  await db("doctor_patient_assignments")
    .where({ id: assignmentId })
    .update({ status: "ACTIVE", ended_at: null });
  useFakeTransport();

  const response = await setAssignmentStatus(assignmentId, "INACTIVE");
  await settle();

  assert.equal(response.status, 200);
  assert.equal(sent.length, 0);
});
