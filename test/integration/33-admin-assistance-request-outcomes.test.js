const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  createUser,
  tokenFor,
  insertAssistanceRequest,
  insertResourceAllocation,
  getPrimaryNgoProfile,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// Every active Admin hears how an Assistance Request ended.
registerIntegrationHooks();

const EVENT = "ADMIN_ASSISTANCE_REQUEST_STATUS_CHANGED";

async function changeStatus(currentStatus, nextStatus) {
  const ngo = await getPrimaryNgoProfile();
  const assistanceRequest = await insertAssistanceRequest({
    ngo_id: ngo.id,
    status: currentStatus,
  });

  if (nextStatus === "COMPLETED") {
    await insertResourceAllocation(assistanceRequest.id);
  }

  const response = await request(app)
    .patch(`/api/ngo/assistance-requests/${assistanceRequest.id}/status`)
    .set("Authorization", `Bearer ${tokenFor(users.ngo)}`)
    .send({ status: nextStatus });
  assert.equal(response.status, 200);

  return assistanceRequest;
}

async function createOtherAdmins() {
  const second = await createUser({ fullName: "Second Admin", email: "second.admin@test.local", role: "ADMIN" });
  await createUser({ fullName: "Suspended Admin", email: "suspended.admin@test.local", role: "ADMIN", accountStatus: "SUSPENDED" });
  return second;
}

for (const [currentStatus, nextStatus] of [
  ["UNDER_REVIEW", "APPROVED"],
  ["UNDER_REVIEW", "REJECTED"],
  ["APPROVED", "COMPLETED"],
]) {
  test(`each active admin is told once when a request becomes ${nextStatus}`, async () => {
    const secondAdmin = await createOtherAdmins();

    const assistanceRequest = await changeStatus(currentStatus, nextStatus);

    const rows = await db("notifications").where({ event: EVENT }).orderBy("user_id");
    assert.deepEqual(
      rows.map((row) => [row.user_id, row.event_status, row.type, row.reference_type, row.reference_id]),
      [users.admin.id, secondAdmin.id].map((adminId) => [
        adminId,
        nextStatus,
        "ASSISTANCE_REQUEST",
        "ASSISTANCE_REQUEST",
        assistanceRequest.id,
      ]),
    );
    assert.equal(rows[0].message, `Assistance Request #${assistanceRequest.id} is now ${nextStatus}.`);
  });
}

test("admins are not told when a request is taken under review", async () => {
  await createOtherAdmins();

  await changeStatus("PENDING", "UNDER_REVIEW");

  assert.deepEqual(await db("notifications").where({ event: EVENT }), []);
});
