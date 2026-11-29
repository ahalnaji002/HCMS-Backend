const db = require("../config/database");

const ASSIGNMENT_COLUMNS = [
  "id",
  "doctor_id",
  "patient_id",
  "status",
  "assignment_reason",
  "notes",
  "assigned_at",
  "ended_at",
  "created_at",
  "updated_at",
];

function findById(id, connection = db) {
  return connection("doctor_patient_assignments")
    .select(ASSIGNMENT_COLUMNS)
    .where({ id })
    .first();
}

function findByIdForUpdate(id, connection) {
  return connection("doctor_patient_assignments")
    .select(ASSIGNMENT_COLUMNS)
    .where({ id })
    .forUpdate()
    .first();
}

// Administrator view: assignment columns plus display names, so the admin
// interface can show who is assigned to whom without extra requests.
function adminViewQuery(connection) {
  return connection("doctor_patient_assignments as assignments")
    .join("patients", "patients.id", "assignments.patient_id")
    .join("users as patient_users", "patient_users.id", "patients.user_id")
    .join("doctors", "doctors.id", "assignments.doctor_id")
    .join("users as doctor_users", "doctor_users.id", "doctors.user_id")
    .select(
      ...ASSIGNMENT_COLUMNS.map((column) => `assignments.${column}`),
      "patient_users.full_name as patient_name",
      "doctor_users.full_name as doctor_name",
      "doctors.specialization as specialization",
    );
}

function listAllWithNames(connection = db) {
  return adminViewQuery(connection)
    .orderBy("assignments.assigned_at", "desc")
    .orderBy("assignments.id", "desc");
}

function findByIdWithNames(id, connection = db) {
  return adminViewQuery(connection).where("assignments.id", id).first();
}

function listAll(connection = db) {
  return connection("doctor_patient_assignments")
    .select(ASSIGNMENT_COLUMNS)
    .orderBy("assigned_at", "desc")
    .orderBy("id", "desc");
}

function listActivePatientsByDoctorId(doctorId, connection = db) {
  return connection("doctor_patient_assignments as assignments")
    .join("patients", "patients.id", "assignments.patient_id")
    .join("users", "users.id", "patients.user_id")
    .select(
      "patients.id",
      // The patient's user account, used as receiver_id for messages.
      "users.id as user_id",
      "users.full_name",
      "users.email",
      "users.phone",
      "users.role",
      "users.account_status",
      "patients.date_of_birth",
      "patients.gender",
      "patients.address",
    )
    .where({
      "assignments.doctor_id": doctorId,
      "assignments.status": "ACTIVE",
    })
    .orderBy("users.full_name", "asc")
    .orderBy("patients.id", "asc");
}

function listActiveForPatient(patientId, connection = db) {
  return connection("doctor_patient_assignments as assignments")
    .join("doctors", "doctors.id", "assignments.doctor_id")
    .join("users", "users.id", "doctors.user_id")
    .select(
      "assignments.id",
      "assignments.status",
      "assignments.assigned_at",
      "doctors.id as doctor_id",
      // The doctor's user account, used as receiver_id for messages.
      "users.id as doctor_user_id",
      "users.full_name as doctor_name",
      "doctors.specialization",
    )
    .where({
      "assignments.patient_id": patientId,
      "assignments.status": "ACTIVE",
    })
    .orderBy("assignments.assigned_at", "desc")
    .orderBy("assignments.id", "desc");
}

function findActiveByDoctorAndPatient(doctorId, patientId, connection = db) {
  return connection("doctor_patient_assignments")
    .where({
      doctor_id: doctorId,
      patient_id: patientId,
      status: "ACTIVE",
    })
    .first();
}

function findActiveByDoctorAndPatientForUpdate(doctorId, patientId, connection) {
  return connection("doctor_patient_assignments")
    .where({
      doctor_id: doctorId,
      patient_id: patientId,
      status: "ACTIVE",
    })
    .forUpdate()
    .first();
}

async function create(assignment, connection = db) {
  const payload = {
    doctor_id: assignment.doctor_id,
    patient_id: assignment.patient_id,
    status: "ACTIVE",
  };

  if (assignment.assignment_reason !== undefined) {
    payload.assignment_reason = assignment.assignment_reason;
  }

  if (assignment.notes !== undefined) {
    payload.notes = assignment.notes;
  }

  const [id] = await connection("doctor_patient_assignments").insert(payload);

  return findById(id, connection);
}

async function updateStatus(id, status, endedAt, connection = db) {
  await connection("doctor_patient_assignments").where({ id }).update({
    status,
    ended_at: endedAt,
    updated_at: connection.fn.now(),
  });

  return findById(id, connection);
}

module.exports = {
  findByIdWithNames,
  listAllWithNames,
  create,
  findActiveByDoctorAndPatient,
  findActiveByDoctorAndPatientForUpdate,
  findById,
  findByIdForUpdate,
  listActivePatientsByDoctorId,
  listActiveForPatient,
  listAll,
  updateStatus,
};
