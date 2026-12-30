// Rules shared by both kinds of Treatment Item (medications and appointments):
// plan ownership, the plan lock, and what removing or closing an item means for
// its Reminders. Item lookup and field validation stay with each kind.
const db = require("../config/database");
const doctorModel = require("../models/doctorModel");
const patientModel = require("../models/patientModel");
const reminderModel = require("../models/reminderModel");
const doctorPatientAssignmentModel = require("../models/doctorPatientAssignmentModel");
const treatmentPlanModel = require("../models/treatmentPlanModel");
const { ForbiddenError, NotFoundError } = require("../utils/apiErrors");

// reminders.reference_type values that point at a Treatment Item.
const REFERENCE_TYPES = {
  MEDICATION: "TREATMENT_MEDICATION",
  APPOINTMENT: "TREATMENT_APPOINTMENT",
};

// Only appointments can be closed: a medication is either there or deleted.
function isClosedItem(referenceType, item) {
  return (
    referenceType === REFERENCE_TYPES.APPOINTMENT && item.status !== "SCHEDULED"
  );
}

// Reminders are only for items of a plan that is still being followed.
function isActivePlan(plan) {
  return plan.status === "ACTIVE";
}

// Call inside `writeToPlan`, so the item change and its Reminders commit or roll
// back together. The ids are read without locking and updated by primary key:
// an update filtered by reference would lock every pending Reminder (there is no
// index on the reference) and could deadlock with delivery. A Reminder created
// in between is cancelled when it becomes due.
async function cancelPendingReminders(referenceType, itemId, trx) {
  const reminderIds = await reminderModel.listPendingIdsByReference(
    referenceType,
    itemId,
    trx,
  );

  if (reminderIds.length > 0) {
    await reminderModel.cancelPendingByIds(reminderIds, trx);
  }
}

async function authorizeDoctorForPlan(user, planId) {
  const plan = await treatmentPlanModel.findById(planId);

  if (!plan) {
    throw new NotFoundError("Treatment Plan not found");
  }

  const doctor = await doctorModel.findByUserId(user.id);

  if (!doctor) {
    throw new NotFoundError("Doctor profile not found");
  }

  const assignment =
    await doctorPatientAssignmentModel.findActiveByDoctorAndPatient(
      doctor.id,
      plan.patient_id,
    );

  if (!assignment) {
    throw new ForbiddenError("Active Doctor-Patient Assignment required");
  }
}

async function authorizePatientForPlan(user, planId) {
  const patient = await patientModel.findByUserId(user.id);

  if (!patient) {
    throw new NotFoundError("Patient profile not found");
  }

  const plan = await treatmentPlanModel.findByIdAndPatientId(
    planId,
    patient.id,
  );

  if (!plan) {
    throw new NotFoundError("Treatment Plan not found");
  }
}

// Every change to a Treatment Item goes through here: the doctor is authorized,
// then `write(plan, trx)` runs in a transaction that holds the plan's row lock.
async function writeToPlan(user, planId, write) {
  await authorizeDoctorForPlan(user, planId);

  return db.transaction(async (trx) => {
    const plan = await treatmentPlanModel.findByIdForUpdate(planId, trx);

    if (!plan) {
      throw new NotFoundError("Treatment Plan not found");
    }

    return write(plan, trx);
  });
}

module.exports = {
  REFERENCE_TYPES,
  authorizeDoctorForPlan,
  authorizePatientForPlan,
  cancelPendingReminders,
  isActivePlan,
  isClosedItem,
  writeToPlan,
};
