// Plan rules shared by both kinds of Treatment Item (medications and
// appointments). Item lookup and field validation stay with each kind.
const db = require("../config/database");
const doctorModel = require("../models/doctorModel");
const patientModel = require("../models/patientModel");
const doctorPatientAssignmentModel = require("../models/doctorPatientAssignmentModel");
const treatmentPlanModel = require("../models/treatmentPlanModel");
const { ForbiddenError, NotFoundError } = require("../utils/apiErrors");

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
  authorizeDoctorForPlan,
  authorizePatientForPlan,
  writeToPlan,
};
