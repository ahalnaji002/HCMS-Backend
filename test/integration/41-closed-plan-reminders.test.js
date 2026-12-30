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
  localDateTimeString,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");
const reminderService = require("../../src/services/reminderService");

// Reminders stop when their Treatment Plan is cancelled or completed.
registerIntegrationHooks();

async function arrangePlan(overrides = {}) {
  await insertActiveAssignment();
  const plan = await insertTreatmentPlan(overrides);
  const medication = await insertTreatmentMedication(plan.id);
  const appointment = await insertTreatmentAppointment(plan.id);
  return { plan, medication, appointment };
}

const remindBoth = async ({ plan, medication, appointment }, overrides = {}) => [
  await insertReminder({ plan, reference: medication, ...overrides }),
  await insertReminder({
    plan,
    reference: appointment,
    type: "APPOINTMENT",
    reference_type: "TREATMENT_APPOINTMENT",
    ...overrides,
  }),
];

const updatePlan = (plan, body) =>
  request(app)
    .patch(`/api/doctor/patients/${plan.patient_id}/treatment-plans/${plan.id}`)
    .set("Authorization", `Bearer ${tokenFor(users.doctor)}`)
    .send(body);

const status = async (reminder) =>
  (await db("reminders").where({ id: reminder.id }).first()).status;

for (const planStatus of ["CANCELLED", "COMPLETED"]) {
  test(`Marking a plan ${planStatus} cancels the pending Reminders of its items only`, async () => {
    const items = await arrangePlan();
    const reminders = await remindBoth(items);
    const otherPlan = await insertTreatmentPlan();
    const other = await insertReminder({
      plan: otherPlan,
      reference: await insertTreatmentMedication(otherPlan.id),
    });

    const response = await updatePlan(items.plan, { status: planStatus });
    assert.equal(response.status, 200, JSON.stringify(response.body));

    for (const reminder of reminders) assert.equal(await status(reminder), "CANCELLED");
    assert.equal(await status(other), "PENDING");
  });
}

test("Other plan edits keep the pending Reminders", async () => {
  const items = await arrangePlan();
  const reminders = await remindBoth(items);

  assert.equal((await updatePlan(items.plan, { title: "Renamed" })).status, 200);

  for (const reminder of reminders) assert.equal(await status(reminder), "PENDING");
});

test("No Reminder can be created for an item of a closed plan", async () => {
  const { medication } = await arrangePlan({ status: "CANCELLED" });

  const response = await request(app)
    .post("/api/patient/reminders")
    .set("Authorization", `Bearer ${tokenFor(users.patient)}`)
    .send({
      type: "MEDICATION",
      reference_id: medication.id,
      remind_at: localDateTimeString(3600),
    });

  assert.equal(response.status, 409, JSON.stringify(response.body));
});

test("A due Reminder of a plan closed earlier is cancelled instead of delivered", async () => {
  const items = await arrangePlan({ status: "CANCELLED" });
  const reminders = await remindBoth(items, {
    remind_at: localDateTimeString(-60).replace("T", " "),
  });

  assert.deepEqual(await reminderService.deliverDueReminders(), []);

  for (const reminder of reminders) assert.equal(await status(reminder), "CANCELLED");
  assert.equal((await db("notifications").where({ user_id: users.patient.id })).length, 0);
});
