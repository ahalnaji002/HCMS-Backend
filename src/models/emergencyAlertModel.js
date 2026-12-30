const db = require("../config/database");

const EMERGENCY_ALERT_COLUMNS = [
  "id",
  "patient_id",
  "phone",
  "location",
  "assigned_doctor_id",
  "assigned_by_admin_id",
  "description",
  "priority",
  "status",
  "sent_at",
  "assigned_at",
  "responded_at",
  "resolved_at",
  "created_at",
  "updated_at",
];

async function create(emergencyAlert, connection = db) {
  const [id] = await connection("emergency_alerts").insert({
    patient_id: emergencyAlert.patient_id ?? null,
    phone: emergencyAlert.phone,
    location: emergencyAlert.location ?? null,
    description: emergencyAlert.description ?? null,
    priority: emergencyAlert.priority,
    status: emergencyAlert.status,
  });

  return connection("emergency_alerts")
    .select(EMERGENCY_ALERT_COLUMNS)
    .where({ id })
    .first();
}

function listByPatientId(patientId, connection = db) {
  return connection("emergency_alerts")
    .select(EMERGENCY_ALERT_COLUMNS)
    .where({ patient_id: patientId })
    .orderBy("sent_at", "desc")
    .orderBy("id", "desc");
}

function findByIdAndPatientId(alertId, patientId, connection = db) {
  return connection("emergency_alerts")
    .select(EMERGENCY_ALERT_COLUMNS)
    .where({ id: alertId, patient_id: patientId })
    .first();
}

async function cancelPendingByIdAndPatientId(
  alertId,
  patientId,
  connection = db,
) {
  const affectedRows = await connection("emergency_alerts")
    .where({
      id: alertId,
      patient_id: patientId,
      status: "PENDING_ASSIGNMENT",
    })
    .update({
      status: "CANCELLED",
      updated_at: connection.fn.now(),
    });

  if (affectedRows === 0) {
    return null;
  }

  return findByIdAndPatientId(alertId, patientId, connection);
}

// Administrator view: alert columns plus the registered Patient's name and
// the assigned Doctor's name, so the admin card can say who sent the alert
// and who took it. Visitor alerts keep patient_name NULL; unassigned alerts
// keep assigned_doctor_name NULL.
function adminViewQuery(connection) {
  return connection("emergency_alerts")
    .leftJoin("patients", "patients.id", "emergency_alerts.patient_id")
    .leftJoin("users as patient_users", "patient_users.id", "patients.user_id")
    .leftJoin("doctors", "doctors.id", "emergency_alerts.assigned_doctor_id")
    .leftJoin("users as doctor_users", "doctor_users.id", "doctors.user_id")
    .select(
      ...EMERGENCY_ALERT_COLUMNS.map((column) => `emergency_alerts.${column}`),
      "patient_users.full_name as patient_name",
      "doctor_users.full_name as assigned_doctor_name",
    );
}

function listAll(connection = db) {
  return adminViewQuery(connection)
    .orderBy("emergency_alerts.sent_at", "desc")
    .orderBy("emergency_alerts.id", "desc");
}

function findByIdWithNames(alertId, connection = db) {
  return adminViewQuery(connection)
    .where("emergency_alerts.id", alertId)
    .first();
}

function findById(alertId, connection = db) {
  return connection("emergency_alerts")
    .select(EMERGENCY_ALERT_COLUMNS)
    .where({ id: alertId })
    .first();
}

// Doctor view: alert columns plus the registered Patient's name and account
// phone. Visitor alerts (patient_id NULL) keep both fields NULL.
function doctorViewQuery(doctorId, connection) {
  return connection("emergency_alerts")
    .leftJoin("patients", "patients.id", "emergency_alerts.patient_id")
    .leftJoin("users as patient_users", "patient_users.id", "patients.user_id")
    .select(
      ...EMERGENCY_ALERT_COLUMNS.map((column) => `emergency_alerts.${column}`),
      "patient_users.full_name as patient_name",
      "patient_users.phone as patient_phone",
    )
    .where("emergency_alerts.assigned_doctor_id", doctorId);
}

function listByAssignedDoctorId(doctorId, connection = db) {
  return doctorViewQuery(doctorId, connection)
    .orderBy("emergency_alerts.sent_at", "desc")
    .orderBy("emergency_alerts.id", "desc");
}

function findByIdAndAssignedDoctorId(alertId, doctorId, connection = db) {
  return doctorViewQuery(doctorId, connection)
    .where("emergency_alerts.id", alertId)
    .first();
}

function findByIdForUpdate(alertId, connection) {
  return connection("emergency_alerts")
    .select(EMERGENCY_ALERT_COLUMNS)
    .where({ id: alertId })
    .forUpdate()
    .first();
}

async function assignPendingToDoctor(
  alertId,
  doctorId,
  adminUserId,
  connection = db,
) {
  const affectedRows = await connection("emergency_alerts")
    .where({
      id: alertId,
      status: "PENDING_ASSIGNMENT",
    })
    .update({
      assigned_doctor_id: doctorId,
      assigned_by_admin_id: adminUserId,
      assigned_at: connection.fn.now(),
      status: "ASSIGNED",
      updated_at: connection.fn.now(),
    });

  if (affectedRows === 0) {
    return null;
  }

  return findById(alertId, connection);
}

async function transitionAssignedDoctorStatus(
  alertId,
  doctorId,
  currentStatus,
  nextStatus,
  connection = db,
) {
  const updates = {
    status: nextStatus,
    updated_at: connection.fn.now(),
  };

  if (nextStatus === "IN_PROGRESS") {
    updates.responded_at = connection.fn.now();
  }

  if (nextStatus === "RESOLVED") {
    updates.resolved_at = connection.fn.now();
  }

  const affectedRows = await connection("emergency_alerts")
    .where({
      id: alertId,
      assigned_doctor_id: doctorId,
      status: currentStatus,
    })
    .update(updates);

  if (affectedRows === 0) {
    return null;
  }

  return findById(alertId, connection);
}

// Locks a Doctor's unfinished alerts and returns their ids.
function lockOpenByDoctorId(doctorId, connection) {
  return connection("emergency_alerts")
    .where({ assigned_doctor_id: doctorId })
    .whereIn("status", ["ASSIGNED", "IN_PROGRESS"])
    .orderBy("id", "asc")
    .forUpdate()
    .pluck("id");
}

// Returns a Doctor's unfinished alerts to the assignment queue and returns their
// ids. Call inside a transaction.
async function releaseByDoctorId(doctorId, connection) {
  const ids = await lockOpenByDoctorId(doctorId, connection);

  if (ids.length > 0) {
    await connection("emergency_alerts").whereIn("id", ids).update({
      status: "PENDING_ASSIGNMENT",
      assigned_doctor_id: null,
      assigned_by_admin_id: null,
      assigned_at: null,
      responded_at: null,
      updated_at: connection.fn.now(),
    });
  }

  return ids;
}

module.exports = {
  lockOpenByDoctorId,
  releaseByDoctorId,
  create,
  findById,
  findByIdWithNames,
  findByIdForUpdate,
  findByIdAndPatientId,
  listAll,
  listByPatientId,
  listByAssignedDoctorId,
  findByIdAndAssignedDoctorId,
  cancelPendingByIdAndPatientId,
  assignPendingToDoctor,
  transitionAssignedDoctorStatus,
};
