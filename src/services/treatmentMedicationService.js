const treatmentMedicationModel = require("../models/treatmentMedicationModel");
const {
  REFERENCE_TYPES,
  authorizeDoctorForPlan,
  authorizePatientForPlan,
  cancelPendingReminders,
  writeToPlan,
} = require("./treatmentItemRules");
const { NotFoundError } = require("../utils/apiErrors");

class TreatmentMedicationNotFoundError extends NotFoundError {
  constructor(message) {
    super(message);
    this.name = "TreatmentMedicationNotFoundError";
  }
}

async function getMedicationOrThrow(planId, medicationId, connection) {
  const medication = await treatmentMedicationModel.findByIdAndPlanId(
    medicationId,
    planId,
    connection,
  );

  if (!medication) {
    throw new TreatmentMedicationNotFoundError("Treatment Medication not found");
  }

  return medication;
}

async function createForPlan(user, planId, medicationData) {
  return writeToPlan(user, planId, (plan, trx) =>
    treatmentMedicationModel.create(
      { treatment_plan_id: planId, ...medicationData },
      trx,
    ),
  );
}

async function listForDoctor(user, planId) {
  await authorizeDoctorForPlan(user, planId);
  return treatmentMedicationModel.listByPlanId(planId);
}

async function getForDoctor(user, planId, medicationId) {
  await authorizeDoctorForPlan(user, planId);
  return getMedicationOrThrow(planId, medicationId);
}

async function updateForDoctor(user, planId, medicationId, updates) {
  return writeToPlan(user, planId, async (plan, trx) => {
    await getMedicationOrThrow(planId, medicationId, trx);

    return treatmentMedicationModel.updateByIdAndPlanId(
      medicationId,
      planId,
      updates,
      trx,
    );
  });
}

async function deleteForDoctor(user, planId, medicationId) {
  return writeToPlan(user, planId, async (plan, trx) => {
    const medication = await getMedicationOrThrow(planId, medicationId, trx);
    await treatmentMedicationModel.deleteByIdAndPlanId(medicationId, planId, trx);
    await cancelPendingReminders(REFERENCE_TYPES.MEDICATION, medication.id, trx);
    return medication;
  });
}

async function listForPatient(user, planId) {
  await authorizePatientForPlan(user, planId);
  return treatmentMedicationModel.listByPlanId(planId);
}

async function getForPatient(user, planId, medicationId) {
  await authorizePatientForPlan(user, planId);
  return getMedicationOrThrow(planId, medicationId);
}

module.exports = {
  TreatmentMedicationNotFoundError,
  createForPlan,
  deleteForDoctor,
  getForDoctor,
  getForPatient,
  listForDoctor,
  listForPatient,
  updateForDoctor,
};
