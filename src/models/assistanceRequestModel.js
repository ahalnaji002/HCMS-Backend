const db = require("../config/database");

const ASSISTANCE_REQUEST_COLUMNS = [
  "id",
  "patient_id",
  "doctor_id",
  "ngo_id",
  "request_type",
  "description",
  "status",
  "submitted_at",
  "reviewed_at",
  "created_at",
  "updated_at",
];

function findByIdAndPatientId(requestId, patientId, connection = db) {
  return connection("assistance_requests")
    .select(ASSISTANCE_REQUEST_COLUMNS)
    .where({
      id: requestId,
      patient_id: patientId,
    })
    .first();
}

function listByPatientId(patientId, connection = db) {
  return connection("assistance_requests")
    .select(ASSISTANCE_REQUEST_COLUMNS)
    .where({ patient_id: patientId })
    .orderBy("submitted_at", "desc")
    .orderBy("id", "desc");
}

function listAll(connection = db) {
  return connection("assistance_requests")
    .select(ASSISTANCE_REQUEST_COLUMNS)
    .orderBy("submitted_at", "desc")
    .orderBy("id", "desc");
}

// Admin view: request columns plus the patient, doctor and NGO names, so
// the admin can read a request without looking up ids.
function adminViewQuery(connection) {
  return connection("assistance_requests")
    .leftJoin("patients", "patients.id", "assistance_requests.patient_id")
    .leftJoin("users as patient_users", "patient_users.id", "patients.user_id")
    .leftJoin("doctors", "doctors.id", "assistance_requests.doctor_id")
    .leftJoin("users as doctor_users", "doctor_users.id", "doctors.user_id")
    .leftJoin("ngos", "ngos.id", "assistance_requests.ngo_id")
    .select(
      ...ASSISTANCE_REQUEST_COLUMNS.map((column) => `assistance_requests.${column}`),
      "patient_users.full_name as patient_name",
      "doctor_users.full_name as doctor_name",
      "ngos.organization_name as ngo_name",
    );
}

function listAllForAdmin(connection = db) {
  return adminViewQuery(connection)
    .orderBy("assistance_requests.submitted_at", "desc")
    .orderBy("assistance_requests.id", "desc");
}

function findByIdForAdmin(requestId, connection = db) {
  return adminViewQuery(connection)
    .where("assistance_requests.id", requestId)
    .first();
}

function findById(requestId, connection = db) {
  return connection("assistance_requests")
    .select(ASSISTANCE_REQUEST_COLUMNS)
    .where({ id: requestId })
    .first();
}

function findByIdForUpdate(requestId, connection) {
  return connection("assistance_requests")
    .select(ASSISTANCE_REQUEST_COLUMNS)
    .where({ id: requestId })
    .forUpdate()
    .first();
}

// BR-3: narrows a query on assistance_requests to the Patients the submitting
// Doctor is still assigned to.
function whereDoctorStillAssigned(query) {
  return query.whereExists((assignment) =>
    assignment
      .select("doctor_patient_assignments.id")
      .from("doctor_patient_assignments")
      .whereColumn("doctor_patient_assignments.doctor_id", "assistance_requests.doctor_id")
      .whereColumn("doctor_patient_assignments.patient_id", "assistance_requests.patient_id")
      .where("doctor_patient_assignments.status", "ACTIVE"),
  );
}

function listByDoctorId(doctorId, connection = db) {
  return whereDoctorStillAssigned(connection("assistance_requests"))
    .leftJoin("patients", "patients.id", "assistance_requests.patient_id")
    .leftJoin("users as patient_users", "patient_users.id", "patients.user_id")
    .leftJoin("ngos", "ngos.id", "assistance_requests.ngo_id")
    .select(
      ...ASSISTANCE_REQUEST_COLUMNS.map((column) => `assistance_requests.${column}`),
      "patient_users.full_name as patient_name",
      "ngos.organization_name as ngo_name",
    )
    .where("assistance_requests.doctor_id", doctorId)
    .orderBy("assistance_requests.submitted_at", "desc")
    .orderBy("assistance_requests.id", "desc");
}

function listByNgoId(ngoId, connection = db) {
  return connection("assistance_requests")
    .select(ASSISTANCE_REQUEST_COLUMNS)
    .where({ ngo_id: ngoId })
    .orderBy("submitted_at", "desc")
    .orderBy("id", "desc");
}

function findByIdAndNgoId(requestId, ngoId, connection = db) {
  return connection("assistance_requests")
    .select(ASSISTANCE_REQUEST_COLUMNS)
    .where({ id: requestId, ngo_id: ngoId })
    .first();
}

async function assignPendingToNgo(
  requestId,
  ngoId,
  connection = db,
) {
  const affectedRows = await connection("assistance_requests")
    .where({ id: requestId, status: "PENDING" })
    .whereNull("ngo_id")
    .update({
      ngo_id: ngoId,
      updated_at: connection.fn.now(),
    });

  if (affectedRows === 0) {
    return null;
  }

  return findById(requestId, connection);
}

async function updateStatusConditionally(
  requestId,
  ngoId,
  currentStatus,
  nextStatus,
  connection = db,
) {
  const updates = {
    status: nextStatus,
    updated_at: connection.fn.now(),
  };

  if (nextStatus === "APPROVED" || nextStatus === "REJECTED") {
    updates.reviewed_at = connection.fn.now();
  }

  const affectedRows = await connection("assistance_requests")
    .where({
      id: requestId,
      ngo_id: ngoId,
      status: currentStatus,
    })
    .update(updates);

  if (affectedRows === 0) {
    return null;
  }

  return findByIdAndNgoId(requestId, ngoId, connection);
}

async function hasResourceAllocation(requestId, connection = db) {
  const allocation = await connection("resource_allocations")
    .select("id")
    .where({ assistance_request_id: requestId })
    .forUpdate()
    .first();

  return Boolean(allocation);
}

async function create(request, connection = db) {
  const [id] = await connection("assistance_requests").insert({
    patient_id: request.patient_id,
    doctor_id: request.doctor_id,
    ngo_id: null,
    request_type: request.request_type,
    description: request.description,
    status: "PENDING",
  });

  return findByIdAndPatientId(id, request.patient_id, connection);
}

// Locks an NGO's unfinished requests and returns their ids.
function lockOpenByNgoId(ngoId, connection) {
  return connection("assistance_requests")
    .where({ ngo_id: ngoId })
    .whereIn("status", ["PENDING", "UNDER_REVIEW", "APPROVED"])
    .orderBy("id", "asc")
    .forUpdate()
    .pluck("id");
}

// Returns an NGO's unfinished requests to the assignment queue and returns their
// ids. Resource Allocations stay on the request. Call inside a transaction.
async function releaseByNgoId(ngoId, connection) {
  const ids = await lockOpenByNgoId(ngoId, connection);

  if (ids.length > 0) {
    await connection("assistance_requests").whereIn("id", ids).update({
      ngo_id: null,
      status: "PENDING",
      reviewed_at: null,
      updated_at: connection.fn.now(),
    });
  }

  return ids;
}

module.exports = {
  lockOpenByNgoId,
  releaseByNgoId,
  assignPendingToNgo,
  create,
  findById,
  findByIdAndNgoId,
  findByIdAndPatientId,
  findByIdForAdmin,
  findByIdForUpdate,
  hasResourceAllocation,
  listAll,
  listAllForAdmin,
  listByDoctorId,
  whereDoctorStillAssigned,
  listByNgoId,
  listByPatientId,
  updateStatusConditionally,
};
