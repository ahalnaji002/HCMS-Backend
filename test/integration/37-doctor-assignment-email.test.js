const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const mailService = require("../../src/services/mailService");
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

registerIntegrationHooks();

const MAIL_SETTINGS = ["EMAIL_USER", "EMAIL_PASS", "EMAIL_REDIRECT_TO", "APP_URL"];
const PRIVATE_DETAILS = {
  phone: "0598765432",
  location: "Rimal Street shelter",
  description: "Severe bleeding after a fall",
};

let previousSettings;
let sent;

// Records every message; `outcome` decides how the fake server answers.
function useFakeTransport({ outcome = async () => {} } = {}) {
  const arrived = createDeferred();
  mailService.setTransport({
    sendMail(message) {
      sent.push(message);
      arrived.resolve();
      return outcome(message);
    },
  });
  return () => waitForBounded(arrived.promise, 3000, "an email");
}

// Sending runs after the response, so give it time before asserting silence.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 200));
}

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
    lastWrite: "notifyPatientEmergencyDoctorAssigned",
    prepare: async () => {
      const alertId = await insertPendingAlert();
      return (doctorId) => assignAlert(alertId, doctorId);
    },
  },
  {
    name: "a patient",
    subject: /patient/i,
    successStatus: 201,
    lastWrite: "notifyDoctorCarePatientAssigned",
    prepare: async () => (doctorId) =>
      assignPatient(doctorId ? { doctor_id: doctorId } : {}),
  },
];

beforeEach(() => {
  previousSettings = Object.fromEntries(
    MAIL_SETTINGS.map((name) => [name, process.env[name]]),
  );
  process.env.EMAIL_USER = "sender@example.org";
  process.env.EMAIL_PASS = "app-password-secret";
  process.env.EMAIL_REDIRECT_TO = "";
  process.env.APP_URL = "https://hcms.example.org";
  sent = [];
});

afterEach(() => {
  mailService.setTransport(null);
  for (const [name, value] of Object.entries(previousSettings)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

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
    t.mock.method(notificationService, assignment.lastWrite, async () => {
      throw new Error("notification failure");
    });
    t.mock.method(console, "error", () => {});
    useFakeTransport();

    const response = await send();
    await settle();

    assert.equal(response.status, 500);
    assert.equal(sent.length, 0);
  });
}
