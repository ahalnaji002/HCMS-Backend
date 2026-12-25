const patientModel = require("../models/patientModel");
const emergencyAlertModel = require("../models/emergencyAlertModel");
const db = require("../config/database");
const doctorModel = require("../models/doctorModel");
const userModel = require("../models/userModel");
const notificationService = require("./notificationService");
const activityLogService = require("./activityLogService");
const mailService = require("./mailService");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/apiErrors");
const { isEmergencyEligibleSpecialization } = require("../utils/specializations");
const { listWithOptionalPagination } = require("../utils/pagination");

class EmergencyAlertNotFoundError extends NotFoundError {
  constructor(message) {
    super(message);
    this.name = "EmergencyAlertNotFoundError";
  }
}

class EmergencyAlertValidationError extends BadRequestError {
  constructor(message) {
    super(message);
    this.name = "EmergencyAlertValidationError";
  }
}

class EmergencyAlertConflictError extends ConflictError {
  constructor(message) {
    super(message);
    this.name = "EmergencyAlertConflictError";
  }
}

class EmergencyAlertDoctorNotFoundError extends NotFoundError {
  constructor(message) {
    super(message);
    this.name = "EmergencyAlertDoctorNotFoundError";
  }
}

class EmergencyAlertDoctorNotEligibleError extends BadRequestError {
  constructor(message) {
    super(message);
    this.name = "EmergencyAlertDoctorNotEligibleError";
  }
}

async function getPatientProfileOrThrow(userId) {
  const patient = await patientModel.findByUserId(userId);

  if (!patient) {
    throw new EmergencyAlertNotFoundError("Patient profile not found");
  }

  return patient;
}

// The email carries no patient data, so it takes nothing from the alert.
const NEW_ALERT_EMAIL = Object.freeze({
  subject: "HCMS: New Emergency Alert",
  text: "A new Emergency Alert is waiting for a Doctor.",
});

// The alert and the administrators' notifications are saved together; they are
// emailed only once that has committed.
async function createAlertAndNotifyAdmins(alert) {
  const createdAlert = await db.transaction(async (trx) => {
    const created = await emergencyAlertModel.create(alert, trx);
    await notificationService.notifyAdmins(
      "ADMIN_EMERGENCY_ALERT_CREATED",
      created.id,
      trx,
    );
    return created;
  });

  mailService.sendInBackground(
    () => userModel.listActiveAdminEmails(),
    NEW_ALERT_EMAIL,
  );
  return createdAlert;
}

async function createPublicAlert(alertData) {
  return createAlertAndNotifyAdmins({
    patient_id: null,
    phone: alertData.phone,
    location: alertData.location ?? null,
    description: alertData.description ?? null,
    priority: "HIGH",
    status: "PENDING_ASSIGNMENT",
  });
}

async function createPatientAlert(user, alertData) {
  const patient = await getPatientProfileOrThrow(user.id);

  return createAlertAndNotifyAdmins({
    patient_id: patient.id,
    phone: alertData.phone,
    location: alertData.location ?? null,
    description: alertData.description ?? null,
    priority: "HIGH",
    status: "PENDING_ASSIGNMENT",
  });
}

async function listOwnAlerts(user) {
  const patient = await getPatientProfileOrThrow(user.id);

  return emergencyAlertModel.listByPatientId(patient.id);
}

async function getOwnAlert(user, alertId) {
  const patient = await getPatientProfileOrThrow(user.id);

  const alert = await emergencyAlertModel.findByIdAndPatientId(
    alertId,
    patient.id,
  );

  if (!alert) {
    throw new EmergencyAlertNotFoundError("Emergency Alert not found");
  }

  return alert;
}

async function cancelOwnAlert(user, alertId) {
  const patient = await getPatientProfileOrThrow(user.id);

  const existingAlert = await emergencyAlertModel.findByIdAndPatientId(
    alertId,
    patient.id,
  );

  if (!existingAlert) {
    throw new EmergencyAlertNotFoundError("Emergency Alert not found");
  }

  if (existingAlert.status !== "PENDING_ASSIGNMENT") {
    throw new EmergencyAlertValidationError(
      "Only Emergency Alerts pending assignment can be cancelled",
    );
  }

  const cancelledAlert =
    await emergencyAlertModel.cancelPendingByIdAndPatientId(
      alertId,
      patient.id,
    );

  if (!cancelledAlert) {
    throw new EmergencyAlertValidationError(
      "Emergency Alert can no longer be cancelled",
    );
  }

  return cancelledAlert;
}

function listAlertsForAdmin(pagination = null) {
  return listWithOptionalPagination(emergencyAlertModel.listAll(), pagination);
}

async function getAlertForAdmin(alertId) {
  const alert = await emergencyAlertModel.findByIdWithNames(alertId);

  if (!alert) {
    throw new EmergencyAlertNotFoundError("Emergency Alert not found");
  }

  return alert;
}

const ALERT_ASSIGNED_EMAIL = Object.freeze({
  subject: "HCMS: Emergency Alert assigned to you",
  text: "An Emergency Alert has been assigned to you.",
});

// The Doctor is emailed only once the assignment has committed.
async function assignDoctorToAlert(user, alertId, doctorId, ipAddress) {
  let doctorEmail;
  const assigned = await db.transaction(async (trx) => {
    const alert = await emergencyAlertModel.findByIdForUpdate(alertId, trx);

    if (!alert) {
      throw new EmergencyAlertNotFoundError("Emergency Alert not found");
    }

    if (alert.status !== "PENDING_ASSIGNMENT") {
      throw new EmergencyAlertConflictError(
        "Emergency Alert is not pending assignment",
      );
    }

    const doctor = await doctorModel.findByIdForUpdate(doctorId, trx);

    if (!doctor) {
      throw new EmergencyAlertDoctorNotFoundError("Doctor not found");
    }

    const doctorUser = await userModel.findByIdForUpdate(doctor.user_id, trx);

    if (
      !doctorUser ||
      doctorUser.role !== "DOCTOR" ||
      doctorUser.account_status !== "ACTIVE"
    ) {
      throw new EmergencyAlertDoctorNotEligibleError(
        "Doctor account is not active",
      );
    }
    doctorEmail = doctorUser.email;

    if (!isEmergencyEligibleSpecialization(doctor.specialization)) {
      throw new EmergencyAlertDoctorNotEligibleError(
        "Doctor specialization is not eligible for Emergency Alert assignment",
      );
    }

    const assignedAlert = await emergencyAlertModel.assignPendingToDoctor(
      alert.id,
      doctor.id,
      user.id,
      trx,
    );

    if (!assignedAlert) {
      throw new EmergencyAlertConflictError(
        "Emergency Alert can no longer be assigned",
      );
    }

    await notificationService.notifyEmergencyAlertAssigned(
      assignedAlert.id,
      trx,
    );
    await notificationService.notifyPatientEmergencyDoctorAssigned(
      assignedAlert.id,
      trx,
    );
    await activityLogService.recordEvent(
      {
        action: "ASSIGN_EMERGENCY_ALERT",
        actorUserId: user.id,
        entityId: assignedAlert.id,
        ipAddress,
      },
      trx,
    );

    return emergencyAlertModel.findByIdWithNames(assignedAlert.id, trx);
  });

  mailService.sendInBackground(() => [doctorEmail], ALERT_ASSIGNED_EMAIL);
  return assigned;
}

async function getDoctorProfileOrThrow(userId) {
  const doctor = await doctorModel.findByUserId(userId);

  if (!doctor) {
    throw new EmergencyAlertNotFoundError("Doctor profile not found");
  }

  return doctor;
}

async function listAlertsForAssignedDoctor(user) {
  const doctor = await getDoctorProfileOrThrow(user.id);

  return emergencyAlertModel.listByAssignedDoctorId(doctor.id);
}

async function getAlertForAssignedDoctor(user, alertId) {
  const doctor = await getDoctorProfileOrThrow(user.id);

  const alert = await emergencyAlertModel.findByIdAndAssignedDoctorId(
    alertId,
    doctor.id,
  );

  if (!alert) {
    throw new EmergencyAlertNotFoundError("Emergency Alert not found");
  }

  return alert;
}

const DOCTOR_STATUS_TRANSITIONS = {
  ASSIGNED: "IN_PROGRESS",
  IN_PROGRESS: "RESOLVED",
};

async function updateStatusForAssignedDoctor(
  user,
  alertId,
  nextStatus,
  ipAddress,
) {
  return db.transaction(async (trx) => {
    const doctor = await doctorModel.findByUserId(user.id, trx);

    if (!doctor) {
      throw new EmergencyAlertNotFoundError("Doctor profile not found");
    }

    const alert = await emergencyAlertModel.findByIdForUpdate(alertId, trx);

    if (
      !alert ||
      String(alert.assigned_doctor_id) !== String(doctor.id)
    ) {
      throw new EmergencyAlertNotFoundError("Emergency Alert not found");
    }

    if (DOCTOR_STATUS_TRANSITIONS[alert.status] !== nextStatus) {
      throw new EmergencyAlertConflictError(
        "Invalid Emergency Alert status transition",
      );
    }

    const updatedAlert =
      await emergencyAlertModel.transitionAssignedDoctorStatus(
        alert.id,
        doctor.id,
        alert.status,
        nextStatus,
        trx,
      );

    if (!updatedAlert) {
      throw new EmergencyAlertConflictError(
        "Emergency Alert status changed concurrently",
      );
    }

    await notificationService.notifyEmergencyAlertStatusChanged(
      updatedAlert.id,
      alert.status,
      nextStatus,
      trx,
    );
    await activityLogService.recordEvent(
      {
        action: "UPDATE_EMERGENCY_STATUS",
        actorUserId: user.id,
        entityId: updatedAlert.id,
        ipAddress,
      },
      trx,
    );

    return updatedAlert;
  });
}

module.exports = {
  EmergencyAlertNotFoundError,
  EmergencyAlertValidationError,
  EmergencyAlertConflictError,
  EmergencyAlertDoctorNotFoundError,
  EmergencyAlertDoctorNotEligibleError,
  createPublicAlert,
  createPatientAlert,
  listOwnAlerts,
  getOwnAlert,
  cancelOwnAlert,
  listAlertsForAdmin,
  getAlertForAdmin,
  assignDoctorToAlert,
  listAlertsForAssignedDoctor,
  getAlertForAssignedDoctor,
  updateStatusForAssignedDoctor,
};
