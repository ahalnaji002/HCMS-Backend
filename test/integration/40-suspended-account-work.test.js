const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  tokenFor,
  insertAssistanceRequest,
  insertDoctorEmergencyAlert,
  insertResourceAllocation,
  createAssistanceNgo,
  createSecondDoctor,
  getPrimaryNgoProfile,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// Suspending a Doctor or an NGO returns their unfinished work to the queue.
registerIntegrationHooks();

const asAdmin = (method, url, body) =>
  request(app)
    [method](url)
    .set("Authorization", `Bearer ${tokenFor(users.admin)}`)
    .send(body);

const suspend = (user) =>
  asAdmin("patch", `/api/admin/users/${user.id}/status`, { account_status: "SUSPENDED" });

const stored = (table, row) => db(table).where({ id: row.id }).first();

const adminNotificationIds = async (event) =>
  (await db("notifications").where({ user_id: users.admin.id, event }).pluck("reference_id"))
    .map(Number)
    .sort((a, b) => a - b);

test("suspending a Doctor returns their open Emergency Alerts to assignment", async () => {
  const assigned = await insertDoctorEmergencyAlert();
  const inProgress = await insertDoctorEmergencyAlert({
    status: "IN_PROGRESS",
    responded_at: db.fn.now(),
  });
  const resolved = await insertDoctorEmergencyAlert({ status: "RESOLVED" });
  const { profile } = await createSecondDoctor();
  const others = await insertDoctorEmergencyAlert({ assigned_doctor_id: profile.id });

  assert.equal((await suspend(users.doctor)).status, 200);

  for (const alert of [assigned, inProgress]) {
    const row = await stored("emergency_alerts", alert);
    assert.equal(row.status, "PENDING_ASSIGNMENT");
    assert.equal(row.assigned_doctor_id, null);
    assert.equal(row.assigned_by_admin_id, null);
    assert.equal(row.assigned_at, null);
    assert.equal(row.responded_at, null);
  }
  assert.equal((await stored("emergency_alerts", resolved)).status, "RESOLVED");
  assert.equal((await stored("emergency_alerts", others)).status, "ASSIGNED");
  assert.deepEqual(
    await adminNotificationIds("ADMIN_EMERGENCY_ALERT_CREATED"),
    [assigned.id, inProgress.id].map(Number),
  );

  await db("doctors").where({ id: profile.id }).update({ specialization: "Emergency Medicine" });
  const reassigned = await asAdmin("patch", `/api/admin/emergency-alerts/${assigned.id}/assign`, {
    doctor_id: profile.id,
  });
  assert.equal(reassigned.status, 200, JSON.stringify(reassigned.body));
});

test("suspending an NGO returns their open Assistance Requests to assignment", async () => {
  const ngo = await getPrimaryNgoProfile();
  const open = [];
  for (const status of ["PENDING", "UNDER_REVIEW", "APPROVED"]) {
    open.push(await insertAssistanceRequest({ status, ngo_id: ngo.id }));
  }
  const allocation = await insertResourceAllocation(open[2].id);
  const closed = [];
  for (const status of ["REJECTED", "COMPLETED"]) {
    closed.push(await insertAssistanceRequest({ status, ngo_id: ngo.id }));
  }

  assert.equal((await suspend(users.ngo)).status, 200);

  for (const submitted of open) {
    const row = await stored("assistance_requests", submitted);
    assert.equal(row.status, "PENDING");
    assert.equal(row.ngo_id, null);
    assert.equal(row.reviewed_at, null);
  }
  for (const submitted of closed) {
    const row = await stored("assistance_requests", submitted);
    assert.equal(row.status, submitted.status);
    assert.equal(Number(row.ngo_id), Number(ngo.id));
  }
  assert.ok(await stored("resource_allocations", allocation));
  assert.deepEqual(
    await adminNotificationIds("ADMIN_ASSISTANCE_REQUEST_CREATED"),
    open.map((item) => Number(item.id)),
  );

  const other = await createAssistanceNgo({
    email: "second.ngo@test.local",
    registrationNumber: "NGO-SECOND",
  });
  const reassigned = await asAdmin("patch", `/api/admin/assistance-requests/${open[2].id}/assign`, {
    ngo_id: other.profile.id,
  });
  assert.equal(reassigned.status, 200, JSON.stringify(reassigned.body));
});

// A status update locks its item, then takes a shared lock on the actor's users
// row through the Activity Log foreign key. Suspension must lock in that order.
test("suspending waits for an update in progress on the Doctor's alert without deadlocking", async () => {
  const alert = await insertDoctorEmergencyAlert();
  let suspension;

  await db.transaction(async (trx) => {
    await trx("emergency_alerts").where({ id: alert.id }).forUpdate().first();
    suspension = suspend(users.doctor).then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await trx("activity_logs").insert({
      user_id: users.doctor.id,
      action: "UPDATE_EMERGENCY_STATUS",
      entity_type: "EMERGENCY_ALERT",
      entity_id: alert.id,
      description: "Concurrent update",
    });
  });

  assert.equal((await suspension).status, 200);
  assert.equal((await stored("emergency_alerts", alert)).status, "PENDING_ASSIGNMENT");
});
