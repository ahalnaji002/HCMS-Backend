const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  request,
  app,
  db,
  users,
  tokenFor,
  insertActiveAssignment,
  createSecondDoctor,
  insertMedicalNote,
  insertTreatmentPlan,
  insertTreatmentMedication,
  insertTreatmentAppointment,
  databaseDateTime,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

// FR-3.4 (issue #136): a Doctor reads a patient's Progress in one request.
registerIntegrationHooks();

const HOUR = 60 * 60 * 1000;

// Local wall-clock time, the same way appointments are stored.
function localTime(offsetMs) {
  return databaseDateTime(new Date(Date.now() + offsetMs));
}

function getProgress(patientId, token = tokenFor(users.doctor)) {
  return request(app)
    .get(`/api/doctor/patients/${patientId}/progress`)
    .set("Authorization", `Bearer ${token}`);
}

test("a Doctor reads a patient's Progress with every kind of data", async () => {
  await insertActiveAssignment();
  const active = await insertTreatmentPlan({ title: "Active plan", status: "ACTIVE" });
  const completed = await insertTreatmentPlan({ title: "Done plan", status: "COMPLETED" });
  const cancelled = await insertTreatmentPlan({ title: "Dropped plan", status: "CANCELLED" });

  await insertTreatmentMedication(active.id, { medication_name: "Metformin" });
  await insertTreatmentMedication(active.id, { medication_name: "Aspirin" });
  await insertTreatmentMedication(completed.id, { medication_name: "Old antibiotic" });
  await insertTreatmentMedication(cancelled.id, { medication_name: "Dropped drug" });

  // 7 scheduled appointments later on, 2 overdue, 1 completed, 1 cancelled, and
  // one completed visit on another plan that is the latest completed one.
  for (let day = 1; day <= 7; day += 1) {
    await insertTreatmentAppointment(active.id, {
      appointment_date: localTime(day * 24 * HOUR),
      purpose: `Future visit ${day}`,
    });
  }
  await insertTreatmentAppointment(active.id, {
    appointment_date: localTime(-1 * HOUR),
    purpose: "Overdue by an hour",
  });
  await insertTreatmentAppointment(active.id, {
    appointment_date: localTime(-10 * 24 * HOUR),
    purpose: "Overdue by days",
  });
  await insertTreatmentAppointment(active.id, {
    appointment_date: localTime(-5 * 24 * HOUR),
    purpose: "Early check",
    status: "COMPLETED",
  });
  await insertTreatmentAppointment(completed.id, {
    appointment_date: localTime(-2 * 24 * HOUR),
    purpose: "Final check",
    status: "COMPLETED",
  });
  await insertTreatmentAppointment(cancelled.id, {
    appointment_date: localTime(-3 * 24 * HOUR),
    purpose: "Cancelled visit",
    status: "CANCELLED",
  });
  // A cancelled future visit is neither upcoming nor overdue.
  await insertTreatmentAppointment(active.id, {
    appointment_date: localTime(2 * HOUR),
    purpose: "Cancelled future",
    status: "CANCELLED",
  });

  for (let index = 1; index <= 7; index += 1) {
    await insertMedicalNote({ note: `Note ${index}` });
  }

  const response = await getProgress(users.patientProfile.id);

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  const progress = response.body.data.progress;

  assert.deepEqual(progress.summary.treatment_plans, {
    total: 3,
    active: 1,
    completed: 1,
    cancelled: 1,
  });
  assert.deepEqual(progress.summary.appointments, {
    total: 13,
    completed: 2,
    cancelled: 2,
    overdue: 2,
    upcoming: 7,
  });
  assert.equal(
    progress.summary.last_completed_appointment_date,
    databaseDateTime(
      (await db("treatment_appointments").where({ purpose: "Final check" }).first())
        .appointment_date,
    ),
  );

  assert.equal(progress.plans.length, 3);
  const activePlan = progress.plans.find((plan) => plan.id === active.id);
  assert.equal(activePlan.title, "Active plan");
  assert.equal(activePlan.status, "ACTIVE");
  assert.match(activePlan.start_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(activePlan.appointment_counts, {
    total: 11,
    completed: 1,
    cancelled: 1,
    overdue: 2,
    upcoming: 7,
  });
  assert.deepEqual(
    activePlan.medications.map((medication) => medication.medication_name).sort(),
    ["Aspirin", "Metformin"],
  );
  const completedPlan = progress.plans.find((plan) => plan.id === completed.id);
  assert.equal(completedPlan.medications.length, 1);
  assert.equal(completedPlan.appointment_counts.completed, 1);

  assert.deepEqual(
    progress.current_medications.map((medication) => medication.medication_name).sort(),
    ["Aspirin", "Metformin"],
  );
  for (const medication of progress.current_medications) {
    assert.equal(medication.treatment_plan_id, active.id);
    assert.equal(medication.treatment_plan_title, "Active plan");
  }

  assert.equal(progress.upcoming_appointments.length, 5);
  assert.deepEqual(
    progress.upcoming_appointments.map((appointment) => appointment.purpose),
    [1, 2, 3, 4, 5].map((day) => `Future visit ${day}`),
  );
  assert.equal(progress.upcoming_appointments[0].treatment_plan_title, "Active plan");
  assert.ok(
    progress.upcoming_appointments.every(
      (appointment) => appointment.status === "SCHEDULED",
    ),
  );

  assert.equal(progress.recent_medical_notes.length, 5);
  assert.deepEqual(
    progress.recent_medical_notes.map((note) => note.note),
    ["Note 7", "Note 6", "Note 5", "Note 4", "Note 3"],
  );
  for (const note of progress.recent_medical_notes) {
    assert.equal(note.doctor_id, undefined);
    assert.equal(note.doctor_name, undefined);
  }
});

test("an appointment later today is upcoming and one earlier today is overdue", async () => {
  await insertActiveAssignment();
  const plan = await insertTreatmentPlan();
  await insertTreatmentAppointment(plan.id, {
    appointment_date: localTime(5 * 60 * 1000),
    purpose: "In five minutes",
  });
  await insertTreatmentAppointment(plan.id, {
    appointment_date: localTime(-5 * 60 * 1000),
    purpose: "Five minutes ago",
  });

  const response = await getProgress(users.patientProfile.id);

  assert.equal(response.status, 200);
  const { summary, upcoming_appointments: upcoming } = response.body.data.progress;
  assert.equal(summary.appointments.overdue, 1);
  assert.equal(summary.appointments.upcoming, 1);
  assert.deepEqual(
    upcoming.map((appointment) => appointment.purpose),
    ["In five minutes"],
  );
});

test("a newly assigned patient with no data returns empty Progress", async () => {
  await insertActiveAssignment();

  const response = await getProgress(users.patientProfile.id);

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.progress, {
    summary: {
      treatment_plans: { total: 0, active: 0, completed: 0, cancelled: 0 },
      appointments: { total: 0, completed: 0, cancelled: 0, overdue: 0, upcoming: 0 },
      last_completed_appointment_date: null,
    },
    plans: [],
    current_medications: [],
    upcoming_appointments: [],
    recent_medical_notes: [],
  });
});

test("Progress for a patient that does not exist is 404", async () => {
  const response = await getProgress(999999);

  assert.equal(response.status, 404);
  assert.equal(response.body.message, "Patient not found");
});

test("Progress needs a valid patient id", async () => {
  const response = await getProgress("abc");

  assert.equal(response.status, 400);
});

test("a Doctor without an active assignment cannot read Progress", async () => {
  await insertTreatmentPlan();

  const response = await getProgress(users.patientProfile.id);

  assert.equal(response.status, 403);
  assert.equal(response.body.message, "Active Doctor-Patient Assignment required");
});

test("a Doctor whose assignment ended can no longer read Progress", async () => {
  await db("doctor_patient_assignments").insert({
    doctor_id: users.doctorProfile.id,
    patient_id: users.patientProfile.id,
    status: "ACTIVE",
  });
  assert.equal((await getProgress(users.patientProfile.id)).status, 200);

  await db("doctor_patient_assignments")
    .where({ doctor_id: users.doctorProfile.id, patient_id: users.patientProfile.id })
    .update({ status: "INACTIVE", ended_at: db.fn.now() });

  const response = await getProgress(users.patientProfile.id);

  assert.equal(response.status, 403);
  assert.equal(response.body.message, "Active Doctor-Patient Assignment required");
});

test("other roles are refused and a missing token is 401", async () => {
  await insertActiveAssignment();

  for (const user of [users.patient, users.ngo, users.admin]) {
    const response = await getProgress(users.patientProfile.id, tokenFor(user));
    assert.equal(response.status, 403, user.role);
    assert.equal(response.body.message, "Forbidden");
  }

  const anonymous = await request(app).get(
    `/api/doctor/patients/${users.patientProfile.id}/progress`,
  );
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.message, "Authentication required");
});

test("Progress shows another Doctor's plans but not their medical notes", async () => {
  await insertActiveAssignment();
  const otherDoctor = await createSecondDoctor();
  await insertTreatmentPlan({ title: "My plan" });
  await insertTreatmentPlan({
    title: "Other Doctor plan",
    doctor_id: otherDoctor.profile.id,
  });
  await insertMedicalNote({ note: "Mine" });
  await insertMedicalNote({ note: "Theirs", doctor_id: otherDoctor.profile.id });

  const response = await getProgress(users.patientProfile.id);

  assert.equal(response.status, 200);
  const progress = response.body.data.progress;
  assert.deepEqual(
    progress.plans.map((plan) => plan.title).sort(),
    ["My plan", "Other Doctor plan"],
  );
  assert.deepEqual(
    progress.recent_medical_notes.map((note) => note.note),
    ["Mine"],
  );
});

test("Progress keeps other patients' data out", async () => {
  await insertActiveAssignment();
  const { createSecondPatient } = require("../helpers/integrationHarness");
  const other = await createSecondPatient();
  await insertTreatmentPlan({ title: "Other patient plan", patient_id: other.profile.id });

  const response = await getProgress(users.patientProfile.id);

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.progress.plans, []);
});
