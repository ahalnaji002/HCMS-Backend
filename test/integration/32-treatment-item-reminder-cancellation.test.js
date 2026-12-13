const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  tokenFor,
  insertActiveAssignment,
  insertTreatmentPlan,
  insertTreatmentMedication,
  insertTreatmentAppointment,
  insertReminder,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");
const reminderModel = require("../../src/models/reminderModel");

// Removing or closing a Treatment Item cancels its pending Reminders
registerIntegrationHooks();

const KINDS = {
  medication: {
    type: "MEDICATION",
    referenceType: "TREATMENT_MEDICATION",
    path: "medications",
    table: "treatment_medications",
    insert: insertTreatmentMedication,
  },
  appointment: {
    type: "APPOINTMENT",
    referenceType: "TREATMENT_APPOINTMENT",
    path: "appointments",
    table: "treatment_appointments",
    insert: insertTreatmentAppointment,
  },
};

async function arrangeItem(kindName) {
  const kind = KINDS[kindName];
  await insertActiveAssignment();
  const plan = await insertTreatmentPlan();
  const item = await kind.insert(plan.id);

  return {
    kind,
    plan,
    item,
    url: `/api/doctor/treatment-plans/${plan.id}/${kind.path}/${item.id}`,
  };
}

function remind(kind, plan, item, overrides = {}) {
  return insertReminder({
    plan,
    reference: item,
    type: kind.type,
    reference_type: kind.referenceType,
    ...overrides,
  });
}

function asDoctor(method, url, body) {
  return request(app)
    [method](url)
    .set("Authorization", `Bearer ${tokenFor(users.doctor)}`)
    .send(body);
}

function stored(reminder) {
  return db("reminders").where({ id: reminder.id }).first();
}

async function assertStatus(reminder, status) {
  assert.equal((await stored(reminder)).status, status);
}

async function notificationCount() {
  const row = await db("notifications").count("id as count").first();
  return Number(row.count);
}

for (const kindName of Object.keys(KINDS)) {
  test(`Deleting a ${kindName} cancels only its own pending Reminders`, async () => {
    const { kind, plan, item, url } = await arrangeItem(kindName);
    const other = await kind.insert(plan.id);
    const otherKind =
      KINDS[kindName === "medication" ? "appointment" : "medication"];
    const pending = await remind(kind, plan, item);
    const secondPending = await remind(kind, plan, item);
    const sent = await remind(kind, plan, item, {
      status: "SENT",
      sent_at: "2026-10-01 08:00:00",
    });
    const cancelled = await remind(kind, plan, item, { status: "CANCELLED" });
    const forOtherItem = await remind(kind, plan, other);
    // Same numeric id, different reference_type.
    const forOtherKind = await remind(otherKind, plan, { id: item.id });
    const untouched = [await stored(sent), await stored(cancelled)];

    const response = await asDoctor("delete", url);

    assert.equal(response.status, 200);
    await assertStatus(pending, "CANCELLED");
    await assertStatus(secondPending, "CANCELLED");
    await assertStatus(forOtherItem, "PENDING");
    await assertStatus(forOtherKind, "PENDING");
    assert.deepEqual([await stored(sent), await stored(cancelled)], untouched);
    assert.equal(await notificationCount(), 0);
  });

  test(`A failed ${kindName} delete leaves the item and its Reminders unchanged`, async (t) => {
    const { kind, plan, item, url } = await arrangeItem(kindName);
    const pending = await remind(kind, plan, item);
    const original = reminderModel.cancelPendingByIds;
    t.after(() => {
      reminderModel.cancelPendingByIds = original;
    });
    reminderModel.cancelPendingByIds = async (...args) => {
      await original(...args);
      throw new Error("Injected failure after cancelling Reminders");
    };
    t.mock.method(console, "error", () => {});

    const response = await asDoctor("delete", url);

    assert.equal(response.status, 500);
    assert.ok(await db(kind.table).where({ id: item.id }).first());
    await assertStatus(pending, "PENDING");
  });
}

for (const status of ["CANCELLED", "COMPLETED"]) {
  test(`Marking an appointment ${status} cancels its pending Reminders for good`, async () => {
    const { kind, plan, item, url } = await arrangeItem("appointment");
    const pending = await remind(kind, plan, item);
    const sent = await remind(kind, plan, item, {
      status: "SENT",
      sent_at: "2026-10-01 08:00:00",
    });
    const forOtherItem = await remind(kind, plan, await kind.insert(plan.id));

    const closed = await asDoctor("patch", url, { status });

    assert.equal(closed.status, 200);
    await assertStatus(pending, "CANCELLED");
    await assertStatus(sent, "SENT");
    await assertStatus(forOtherItem, "PENDING");
    assert.equal(await notificationCount(), 0);

    const reopened = await asDoctor("patch", url, { status: "SCHEDULED" });

    assert.equal(reopened.status, 200);
    await assertStatus(pending, "CANCELLED");
  });
}

test("Editing other appointment fields leaves Reminders pending", async () => {
  const { kind, plan, item, url } = await arrangeItem("appointment");
  const pending = await remind(kind, plan, item);

  for (const body of [
    { appointment_date: "2026-10-20 09:00:00" },
    { purpose: "Updated purpose" },
    { status: "SCHEDULED" },
  ]) {
    const response = await asDoctor("patch", url, body);
    assert.equal(response.status, 200);
  }

  await assertStatus(pending, "PENDING");
});

test("Editing a medication leaves Reminders pending", async () => {
  const { kind, plan, item, url } = await arrangeItem("medication");
  const pending = await remind(kind, plan, item);

  const response = await asDoctor("patch", url, { dosage: "850 mg" });

  assert.equal(response.status, 200);
  await assertStatus(pending, "PENDING");
});

test("A failed appointment status change keeps the status and the Reminders", async (t) => {
  const { kind, plan, item, url } = await arrangeItem("appointment");
  const pending = await remind(kind, plan, item);
  const original = reminderModel.cancelPendingByIds;
  t.after(() => {
    reminderModel.cancelPendingByIds = original;
  });
  reminderModel.cancelPendingByIds = async (...args) => {
    await original(...args);
    throw new Error("Injected failure after cancelling Reminders");
  };
  t.mock.method(console, "error", () => {});

  const response = await asDoctor("patch", url, { status: "CANCELLED" });

  assert.equal(response.status, 500);
  const appointment = await db(kind.table).where({ id: item.id }).first();
  assert.equal(appointment.status, "SCHEDULED");
  await assertStatus(pending, "PENDING");
});
