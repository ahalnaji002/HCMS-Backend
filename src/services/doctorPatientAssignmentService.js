const db = require("../config/database");
const doctorModel = require("../models/doctorModel");
const patientModel = require("../models/patientModel");
const userModel = require("../models/userModel");
const doctorPatientAssignmentModel = require("../models/doctorPatientAssignmentModel");
const patientIntakeModel = require("../models/patientIntakeModel");
const { ConflictError, NotFoundError } = require("../utils/apiErrors");
const { listWithOptionalPagination } = require("../utils/pagination");
const { recordActorEvent } = require("./activityLogService");
const notificationService = require("./notificationService");
const mailService = require("./mailService");

class DoctorNotFoundError extends NotFoundError {
  constructor() {
    super("Doctor not found");
    this.name = "DoctorNotFoundError";
  }
}

class PatientNotFoundError extends NotFoundError {
  constructor() {
    super("Patient not found");
    this.name = "PatientNotFoundError";
  }
}

class DoctorNotActiveError extends ConflictError {
  constructor() {
    super("Doctor account is not active");
    this.name = "DoctorNotActiveError";
  }
}

class PatientNotActiveError extends ConflictError {
  constructor() {
    super("Patient account is not active");
    this.name = "PatientNotActiveError";
  }
}

class ActiveAssignmentExistsError extends ConflictError {
  constructor() {
    super("An active assignment already exists for this doctor and patient");
    this.name = "ActiveAssignmentExistsError";
  }
}

class AssignmentNotFoundError extends NotFoundError {
  constructor() {
    super("Doctor-patient assignment not found");
    this.name = "AssignmentNotFoundError";
  }
}

class AssignmentStatusConflictError extends ConflictError {
  constructor(status) {
    super(`Doctor-patient assignment is already ${status}`);
    this.name = "AssignmentStatusConflictError";
  }
}

class PatientIntakeRequiredError extends ConflictError {
  constructor(message = "Patient intake must be under review before assignment") {
    super(message);
    this.name = "PatientIntakeRequiredError";
  }
}

class DoctorUnavailableError extends ConflictError {
  constructor() {
    super("Unavailable doctors cannot receive routine assignments");
    this.name = "DoctorUnavailableError";
  }
}

class AssignmentReasonRequiredError extends ConflictError {
  constructor() {
    super("A non-empty internal assignment reason is required");
    this.name = "AssignmentReasonRequiredError";
  }
}

async function requireAssignableIntake(patientId, connection) {
  const intake = await patientIntakeModel.findByPatientIdForUpdate(
    patientId,
    connection,
  );
  if (!intake || !["UNDER_REVIEW", "DOCTOR_ASSIGNED"].includes(intake.status)) {
    throw new PatientIntakeRequiredError();
  }
  return intake;
}

function listDoctorPatientAssignments(pagination = null) {
  return listWithOptionalPagination(
    doctorPatientAssignmentModel.listAllWithNames(),
    pagination,
  );
}

async function getDoctorPatientAssignment(id) {
  const assignment = await doctorPatientAssignmentModel.findByIdWithNames(id);

  if (!assignment) {
    throw new AssignmentNotFoundError();
  }

  return assignment;
}

// The email carries no patient data, so it takes nothing from the assignment.
const PATIENT_ASSIGNED_EMAIL = Object.freeze({
  subject: "HCMS: New patient assigned to you",
  text: "A patient has been assigned to you.",
});

// Reactivating assigns the patient again, so it emails the Doctor after commit.
async function updateDoctorPatientAssignmentStatus(id, status, actor = null) {
  const existingAssignment = await doctorPatientAssignmentModel.findById(id);

  if (!existingAssignment) {
    throw new AssignmentNotFoundError();
  }

  let doctorEmail;
  const changed = await db.transaction(async (trx) => {
    // Match the create workflow's doctor -> patient lock order so all
    // operations for the same pair serialize before checking ACTIVE state.
    await doctorModel.findByIdForUpdate(existingAssignment.doctor_id, trx);
    await patientModel.findByIdForUpdate(existingAssignment.patient_id, trx);

    const assignment =
      await doctorPatientAssignmentModel.findByIdForUpdate(id, trx);

    if (!assignment) {
      throw new AssignmentNotFoundError();
    }

    if (assignment.status === status) {
      throw new AssignmentStatusConflictError(status);
    }

    if (status === "ACTIVE") {
      if (
        typeof assignment.assignment_reason !== "string" ||
        assignment.assignment_reason.trim().length === 0
      ) {
        throw new AssignmentReasonRequiredError();
      }
      const doctor = await doctorModel.findByIdForUpdate(
        assignment.doctor_id,
        trx,
      );
      const doctorUser = doctor && await userModel.findById(doctor.user_id, trx);
      if (!doctorUser || doctorUser.role !== "DOCTOR" || doctorUser.account_status !== "ACTIVE") {
        throw new DoctorNotActiveError();
      }
      doctorEmail = doctorUser.email;
      if (doctor.availability === "UNAVAILABLE") {
        throw new DoctorUnavailableError();
      }
      const patient = await patientModel.findByIdForUpdate(assignment.patient_id, trx);
      const patientUser = patient && await userModel.findById(patient.user_id, trx);
      if (!patientUser || patientUser.role !== "PATIENT" || patientUser.account_status !== "ACTIVE") {
        throw new PatientNotActiveError();
      }
      await requireAssignableIntake(assignment.patient_id, trx);

      const activeAssignment =
        await doctorPatientAssignmentModel.findActiveByDoctorAndPatient(
          assignment.doctor_id,
          assignment.patient_id,
          trx,
        );

      if (activeAssignment) {
        throw new ActiveAssignmentExistsError();
      }
    }

    const updated = await doctorPatientAssignmentModel.updateStatus(
      assignment.id,
      status,
      status === "INACTIVE" ? trx.fn.now() : null,
      trx,
    );
    if (status === "ACTIVE") {
      await patientIntakeModel.markDoctorAssigned(assignment.patient_id, trx);
      await notificationService.notifyDoctorCarePatientAssigned(updated.id, trx);
    }
    await recordActorEvent(
      actor,
      "UPDATE_DOCTOR_PATIENT_ASSIGNMENT_STATUS",
      updated.id,
      trx,
    );
    return updated;
  });

  // Set only when the status changed to ACTIVE.
  if (doctorEmail) {
    mailService.sendInBackground(() => [doctorEmail], PATIENT_ASSIGNED_EMAIL);
  }
  return changed;
}

// The Doctor is emailed only once the assignment has committed.
async function createDoctorPatientAssignment(input, actor = null) {
  if (
    typeof input.assignment_reason !== "string" ||
    input.assignment_reason.trim().length === 0
  ) {
    throw new AssignmentReasonRequiredError();
  }

  let doctorEmail;
  const created = await db.transaction(async (trx) => {
    /*
     * Lock the doctor and patient rows before checking for an existing
     * ACTIVE assignment.
     *
     * Requests for the same doctor-patient pair will therefore serialize:
     * the second request waits for the first transaction to finish before
     * performing the duplicate check.
     */
    const doctor = await doctorModel.findByIdForUpdate(input.doctor_id, trx);

    if (!doctor) {
      throw new DoctorNotFoundError();
    }

    const patient = await patientModel.findByIdForUpdate(input.patient_id, trx);

    if (!patient) {
      throw new PatientNotFoundError();
    }

    const doctorUser = await userModel.findById(doctor.user_id, trx);

    if (
      !doctorUser ||
      doctorUser.role !== "DOCTOR" ||
      doctorUser.account_status !== "ACTIVE"
    ) {
      throw new DoctorNotActiveError();
    }
    doctorEmail = doctorUser.email;

    if (doctor.availability === "UNAVAILABLE") {
      throw new DoctorUnavailableError();
    }

    const patientUser = await userModel.findById(patient.user_id, trx);

    if (
      !patientUser ||
      patientUser.role !== "PATIENT" ||
      patientUser.account_status !== "ACTIVE"
    ) {
      throw new PatientNotActiveError();
    }

    const intake = await requireAssignableIntake(patient.id, trx);

    const activeAssignment =
      await doctorPatientAssignmentModel.findActiveByDoctorAndPatient(
        doctor.id,
        patient.id,
        trx,
      );

    if (activeAssignment) {
      throw new ActiveAssignmentExistsError();
    }

    const assignment = await doctorPatientAssignmentModel.create(
      {
        doctor_id: doctor.id,
        patient_id: patient.id,
        assignment_reason: input.assignment_reason,
        notes: input.notes,
      },
      trx,
    );
    if (intake.status !== "DOCTOR_ASSIGNED") {
      await patientIntakeModel.markDoctorAssigned(patient.id, trx);
    }
    await notificationService.notifyPatientCareDoctorAssigned(
      assignment.id,
      trx,
    );
    await notificationService.notifyDoctorCarePatientAssigned(
      assignment.id,
      trx,
    );
    await recordActorEvent(
      actor,
      "CREATE_DOCTOR_PATIENT_ASSIGNMENT",
      assignment.id,
      trx,
    );
    return assignment;
  });

  mailService.sendInBackground(() => [doctorEmail], PATIENT_ASSIGNED_EMAIL);
  return created;
}

module.exports = {
  ActiveAssignmentExistsError,
  AssignmentNotFoundError,
  AssignmentStatusConflictError,
  AssignmentReasonRequiredError,
  DoctorUnavailableError,
  DoctorNotActiveError,
  DoctorNotFoundError,
  PatientNotActiveError,
  PatientNotFoundError,
  PatientIntakeRequiredError,
  createDoctorPatientAssignment,
  getDoctorPatientAssignment,
  listDoctorPatientAssignments,
  updateDoctorPatientAssignmentStatus,
};
