const db = require("../config/database");

const MEDICAL_NOTE_COLUMNS = [
  "id",
  "medical_record_id",
  "doctor_id",
  "note",
  "created_at",
  "updated_at",
];

async function create(medicalNote, connection = db) {
  const [id] = await connection("medical_notes").insert({
    medical_record_id: medicalNote.medical_record_id,
    doctor_id: medicalNote.doctor_id,
    note: medicalNote.note,
  });

  return connection("medical_notes")
    .select(MEDICAL_NOTE_COLUMNS)
    .where({ id })
    .first();
}

function listByMedicalRecordAndDoctor(
  medicalRecordId,
  doctorId,
  connection = db,
) {
  return connection("medical_notes")
    .select(MEDICAL_NOTE_COLUMNS)
    .where({
      medical_record_id: medicalRecordId,
      doctor_id: doctorId,
    })
    .orderBy("id", "asc");
}

// Newest first; the id breaks ties between notes written in the same second.
function listLatestByMedicalRecordAndDoctor(
  medicalRecordId,
  doctorId,
  limit,
  connection = db,
) {
  return connection("medical_notes")
    .select(MEDICAL_NOTE_COLUMNS)
    .where({
      medical_record_id: medicalRecordId,
      doctor_id: doctorId,
    })
    .orderBy([
      { column: "created_at", order: "desc" },
      { column: "id", order: "desc" },
    ])
    .limit(limit);
}

module.exports = {
  create,
  listLatestByMedicalRecordAndDoctor,
  listByMedicalRecordAndDoctor,
};
