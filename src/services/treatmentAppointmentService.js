const treatmentAppointmentModel = require("../models/treatmentAppointmentModel");
const {
  REFERENCE_TYPES,
  authorizeDoctorForPlan,
  authorizePatientForPlan,
  cancelPendingReminders,
  isClosedItem,
  writeToPlan,
} = require("./treatmentItemRules");
const { BadRequestError, NotFoundError } = require("../utils/apiErrors");

class TreatmentAppointmentNotFoundError extends NotFoundError {
  constructor(message) {
    super(message);
    this.name = "TreatmentAppointmentNotFoundError";
  }
}

class TreatmentAppointmentValidationError extends BadRequestError {
  constructor(errors) {
    super("Validation failed");
    this.name = "TreatmentAppointmentValidationError";
    this.errors = errors;
  }
}

async function getAppointmentOrThrow(planId, appointmentId, connection) {
  const appointment = await treatmentAppointmentModel.findByIdAndPlanId(
    appointmentId,
    planId,
    connection,
  );

  if (!appointment) {
    throw new TreatmentAppointmentNotFoundError(
      "Treatment Appointment not found",
    );
  }

  return appointment;
}

function dateOnly(value) {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  return String(value).slice(0, 10);
}

function validateAppointmentWithinPlan(appointmentDate, plan) {
  const appointmentDay = dateOnly(appointmentDate);
  const startDay = dateOnly(plan.start_date);
  const endDay = plan.end_date === null ? null : dateOnly(plan.end_date);

  if (appointmentDay < startDay || (endDay && appointmentDay > endDay)) {
    throw new TreatmentAppointmentValidationError({
      appointment_date:
        "appointment_date must fall within the Treatment Plan date range",
    });
  }
}

async function createForPlan(user, planId, appointmentData) {
  return writeToPlan(user, planId, (plan, trx) => {
    validateAppointmentWithinPlan(appointmentData.appointment_date, plan);
    return treatmentAppointmentModel.create({ treatment_plan_id: planId, ...appointmentData }, trx);
  });
}

async function listForDoctor(user, planId) {
  await authorizeDoctorForPlan(user, planId);
  return treatmentAppointmentModel.listByPlanId(planId);
}

async function getForDoctor(user, planId, appointmentId) {
  await authorizeDoctorForPlan(user, planId);
  return getAppointmentOrThrow(planId, appointmentId);
}

async function updateForDoctor(user, planId, appointmentId, updates) {
  return writeToPlan(user, planId, async (plan, trx) => {
    await getAppointmentOrThrow(planId, appointmentId, trx);
    if (updates.appointment_date !== undefined) validateAppointmentWithinPlan(updates.appointment_date, plan);
    const appointment = await treatmentAppointmentModel.updateByIdAndPlanId(appointmentId, planId, updates, trx);
    if (updates.status !== undefined && isClosedItem(REFERENCE_TYPES.APPOINTMENT, appointment)) {
      await cancelPendingReminders(REFERENCE_TYPES.APPOINTMENT, appointment.id, trx);
    }
    return appointment;
  });
}

async function deleteForDoctor(user, planId, appointmentId) {
  return writeToPlan(user, planId, async (plan, trx) => {
    const appointment = await getAppointmentOrThrow(planId, appointmentId, trx);
    await treatmentAppointmentModel.deleteByIdAndPlanId(appointmentId, planId, trx);
    await cancelPendingReminders(REFERENCE_TYPES.APPOINTMENT, appointment.id, trx);
    return appointment;
  });
}

async function listForPatient(user, planId) {
  await authorizePatientForPlan(user, planId);
  return treatmentAppointmentModel.listByPlanId(planId);
}

async function getForPatient(user, planId, appointmentId) {
  await authorizePatientForPlan(user, planId);
  return getAppointmentOrThrow(planId, appointmentId);
}

module.exports = {
  TreatmentAppointmentNotFoundError,
  TreatmentAppointmentValidationError,
  createForPlan,
  deleteForDoctor,
  getForDoctor,
  getForPatient,
  listForDoctor,
  listForPatient,
  updateForDoctor,
};
