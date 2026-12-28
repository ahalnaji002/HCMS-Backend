const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  tokenFor,
  insertAssignment,
  insertAssistanceRequest,
  insertResourceAllocation,
  createSecondDoctor,
  getPrimaryNgoProfile,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// BR-3 after a Doctor-Patient Assignment ends, and the Doctor's in-app
// notification when an Administrator reactivates one.
registerIntegrationHooks();

const getAsDoctor = (path, user = users.doctor) =>
  request(app).get(path).set("Authorization", `Bearer ${tokenFor(user)}`);

const listRequests = (user) => getAsDoctor("/api/doctor/assistance-requests", user);

const listResources = (requestId, user) =>
  getAsDoctor(`/api/doctor/assistance-requests/${requestId}/resources`, user);

const setStatus = (assignmentId, status) =>
  request(app)
    .patch(`/api/admin/doctor-patient-assignments/${assignmentId}/status`)
    .set("Authorization", `Bearer ${tokenFor(users.admin)}`)
    .send({ status });

const doctorNotifications = () =>
  db("notifications").where({ user_id: users.doctor.id, event: "CARE_PATIENT_ASSIGNED" });

async function insertEndedAssignment() {
  const { id } = await insertAssignment({ status: "INACTIVE", ended_at: "2026-09-19 10:00:00" });
  return id;
}

async function insertRequestWithResource() {
  const ngo = await getPrimaryNgoProfile();
  const submitted = await insertAssistanceRequest({ status: "APPROVED", ngo_id: ngo.id });
  await insertResourceAllocation(submitted.id);
  return submitted;
}

async function assertHidden(submitted, user) {
  const list = await listRequests(user);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.data.assistance_requests, []);

  const resources = await listResources(submitted.id, user);
  assert.equal(resources.status, 403);

  const dashboard = await getAsDoctor("/api/doctor/dashboard", user);
  assert.equal(dashboard.body.data.submitted_assistance_requests, 0);
}

test("a Doctor loses an Assistance Request and its resources when the assignment ends", async () => {
  const submitted = await insertRequestWithResource();
  await insertEndedAssignment();

  await assertHidden(submitted, users.doctor);
});

test("another Doctor's active assignment to the Patient opens nothing to the submitter", async () => {
  const submitted = await insertRequestWithResource();
  await insertEndedAssignment();
  const { profile } = await createSecondDoctor();
  await insertAssignment({ doctor_id: profile.id });

  await assertHidden(submitted, users.doctor);
});

test("reactivating the assignment restores access and notifies the Doctor once", async () => {
  const submitted = await insertRequestWithResource();
  const assignmentId = await insertEndedAssignment();

  const response = await setStatus(assignmentId, "ACTIVE");
  assert.equal(response.status, 200);

  const list = await listRequests();
  assert.deepEqual(list.body.data.assistance_requests.map((item) => item.id), [submitted.id]);
  assert.equal((await listResources(submitted.id)).status, 200);
  const dashboard = await getAsDoctor("/api/doctor/dashboard");
  assert.equal(dashboard.body.data.submitted_assistance_requests, 1);

  const notifications = await doctorNotifications();
  assert.equal(notifications.length, 1);
  assert.equal(Number(notifications[0].reference_id), Number(assignmentId));
});

test("deactivating or a refused reactivation creates no notification", async () => {
  const assignmentId = await insertEndedAssignment();
  await db("users").where({ id: users.patient.id }).update({ account_status: "INACTIVE" });
  assert.notEqual((await setStatus(assignmentId, "ACTIVE")).status, 200);

  await db("users").where({ id: users.patient.id }).update({ account_status: "ACTIVE" });
  await db("doctor_patient_assignments").where({ id: assignmentId }).update({ status: "ACTIVE", ended_at: null });
  assert.equal((await setStatus(assignmentId, "INACTIVE")).status, 200);

  assert.equal((await doctorNotifications()).length, 0);
});
