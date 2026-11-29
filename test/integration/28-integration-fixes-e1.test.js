const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  users,
  tokenFor,
  insertActiveAssignment,
  insertAssistanceRequest,
  getPrimaryNgoProfile,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// Pre-release E1 (integration audit): what the screens need to finish the
// patient story — first messages (INT-03) and the admin assistance queue
// (INT-01). INT-02 is covered in 07-medical-notes-management.
registerIntegrationHooks();

const bearer = (user) => `Bearer ${tokenFor(user)}`;

test("each side gets the other's user id and can send the first message (INT-03)", async () => {
  await insertActiveAssignment();

  const patientView = await request(app)
    .get("/api/patient/doctor-assignments")
    .set("Authorization", bearer(users.patient));
  assert.equal(patientView.status, 200);
  const [doctorEntry] = patientView.body.data.assignments;
  assert.equal(doctorEntry.doctor_user_id, users.doctor.id);

  const doctorView = await request(app)
    .get("/api/doctor/patients")
    .set("Authorization", bearer(users.doctor));
  const [patientEntry] = doctorView.body.data.patients;
  assert.equal(patientEntry.user_id, users.patient.id);

  const first = await request(app)
    .post("/api/messages")
    .set("Authorization", bearer(users.patient))
    .send({ receiver_id: doctorEntry.doctor_user_id, message_text: "Hello doctor" });
  assert.equal(first.status, 201);

  const reply = await request(app)
    .post("/api/messages")
    .set("Authorization", bearer(users.doctor))
    .send({ receiver_id: patientEntry.user_id, message_text: "Hello, how are you?" });
  assert.equal(reply.status, 201);

  const conversations = await request(app)
    .get("/api/messages/conversations")
    .set("Authorization", bearer(users.patient));
  assert.equal(conversations.body.data.conversations.length, 1);
  assert.equal(conversations.body.data.conversations[0].last_message.message_text, "Hello, how are you?");
});

test("the admin assistance queue shows patient, doctor and NGO names (INT-01)", async () => {
  const pending = await insertAssistanceRequest({ request_type: "Food basket" });
  const admin = bearer(users.admin);

  const list = await request(app).get("/api/admin/assistance-requests").set("Authorization", admin);
  assert.equal(list.status, 200);
  const listed = list.body.data.assistance_requests.find((item) => item.id === pending.id);
  assert.equal(listed.patient_name, users.patient.full_name);
  assert.equal(listed.doctor_name, users.doctor.full_name);
  assert.equal(listed.ngo_name, null);
  assert.equal(listed.status, "PENDING");

  const ngo = await getPrimaryNgoProfile();
  const ngos = await request(app).get("/api/admin/ngos?account_status=ACTIVE").set("Authorization", admin);
  assert.ok(ngos.body.data.ngos.some((item) => item.id === ngo.id));

  const assigned = await request(app)
    .patch(`/api/admin/assistance-requests/${pending.id}/assign`)
    .set("Authorization", admin)
    .send({ ngo_id: ngo.id });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.body.data.assistance_request.ngo_id, ngo.id);
  assert.equal(assigned.body.data.assistance_request.ngo_name, ngo.organization_name);
  assert.equal(assigned.body.data.assistance_request.patient_name, users.patient.full_name);

  const detail = await request(app)
    .get(`/api/admin/assistance-requests/${pending.id}`)
    .set("Authorization", admin);
  assert.equal(detail.body.data.assistance_request.ngo_name, ngo.organization_name);

  // The NGO now sees it (still without patient or doctor ids).
  const ngoList = await request(app).get("/api/ngo/assistance-requests").set("Authorization", bearer(users.ngo));
  const seen = ngoList.body.data.assistance_requests.find((item) => item.id === pending.id);
  assert.ok(seen);
  assert.equal("patient_id" in seen, false);
  assert.equal("patient_name" in seen, false);
});
