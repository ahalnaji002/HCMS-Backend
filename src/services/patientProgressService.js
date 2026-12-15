// Progress (FR-3.4): how a patient is doing over time, as the assigned Doctor
// sees it. It is read from records HCMS already keeps and is never stored.
const patientModel = require("../models/patientModel");
const doctorModel = require("../models/doctorModel");
const doctorPatientAssignmentModel = require("../models/doctorPatientAssignmentModel");
const medicalRecordModel = require("../models/medicalRecordModel");
const medicalNoteModel = require("../models/medicalNoteModel");
const treatmentPlanModel = require("../models/treatmentPlanModel");
const treatmentMedicationModel = require("../models/treatmentMedicationModel");
const treatmentAppointmentModel = require("../models/treatmentAppointmentModel");
const { formatLocalDateTime } = require("./reminderService");
const { ForbiddenError, NotFoundError } = require("../utils/apiErrors");

const UPCOMING_LIMIT = 5;
const RECENT_NOTES_LIMIT = 5;

function emptyAppointmentCounts() {
  return { total: 0, completed: 0, cancelled: 0, overdue: 0, upcoming: 0 };
}

// Overdue Appointment: still SCHEDULED although its date and time have passed.
// Appointment dates are local wall-clock strings (YYYY-MM-DD HH:mm:ss), the
// same as the local `now`, so the comparison is a plain string comparison.
function classifyAppointment(appointment, now) {
  if (appointment.status === "COMPLETED") return "completed";
  if (appointment.status === "CANCELLED") return "cancelled";
  return appointment.appointment_date < now ? "overdue" : "upcoming";
}

function addToCounts(counts, kind) {
  counts.total += 1;
  counts[kind] += 1;
}

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[key])) groups.set(row[key], []);
    groups.get(row[key]).push(row);
  }
  return groups;
}

async function getForAssignedPatient(user, patientId, currentTime = new Date()) {
  const patient = await patientModel.findById(patientId);
  if (!patient) throw new NotFoundError("Patient not found");

  const doctor = await doctorModel.findByUserId(user.id);
  if (!doctor) throw new NotFoundError("Doctor profile not found");

  const assignment =
    await doctorPatientAssignmentModel.findActiveByDoctorAndPatient(
      doctor.id,
      patientId,
    );
  if (!assignment) {
    throw new ForbiddenError("Active Doctor-Patient Assignment required");
  }

  const now = formatLocalDateTime(currentTime);
  const plans = await treatmentPlanModel.listByPatientId(patientId);
  const planIds = plans.map((plan) => plan.id);
  const [medications, appointments, medicalRecord] = await Promise.all([
    planIds.length > 0 ? treatmentMedicationModel.listByPlanIds(planIds) : [],
    planIds.length > 0 ? treatmentAppointmentModel.listByPlanIds(planIds) : [],
    medicalRecordModel.findByPatientId(patientId),
  ]);
  // A patient without a medical record has no notes, which is a normal case.
  const notes = medicalRecord
    ? await medicalNoteModel.listLatestByMedicalRecordAndDoctor(
        medicalRecord.id,
        doctor.id,
        RECENT_NOTES_LIMIT,
      )
    : [];

  const medicationsByPlan = groupBy(medications, "treatment_plan_id");
  const appointmentsByPlan = groupBy(appointments, "treatment_plan_id");
  const planTitles = new Map(plans.map((plan) => [plan.id, plan.title]));

  const planCounts = { total: 0, active: 0, completed: 0, cancelled: 0 };
  const appointmentCounts = emptyAppointmentCounts();
  let lastCompleted = null;

  const planSummaries = plans.map((plan) => {
    planCounts.total += 1;
    planCounts[plan.status.toLowerCase()] += 1;

    const counts = emptyAppointmentCounts();
    for (const appointment of appointmentsByPlan.get(plan.id) || []) {
      const kind = classifyAppointment(appointment, now);
      addToCounts(counts, kind);
      addToCounts(appointmentCounts, kind);
      if (
        kind === "completed" &&
        (lastCompleted === null || appointment.appointment_date > lastCompleted)
      ) {
        lastCompleted = appointment.appointment_date;
      }
    }

    return {
      id: plan.id,
      doctor_id: plan.doctor_id,
      title: plan.title,
      general_instructions: plan.general_instructions,
      status: plan.status,
      start_date: plan.start_date,
      end_date: plan.end_date,
      appointment_counts: counts,
      medications: medicationsByPlan.get(plan.id) || [],
    };
  });

  const withPlanTitle = (row) => ({
    ...row,
    treatment_plan_title: planTitles.get(row.treatment_plan_id),
  });

  return {
    summary: {
      treatment_plans: planCounts,
      appointments: appointmentCounts,
      last_completed_appointment_date: lastCompleted,
    },
    plans: planSummaries,
    current_medications: plans
      .filter((plan) => plan.status === "ACTIVE")
      .flatMap((plan) => medicationsByPlan.get(plan.id) || [])
      .map(withPlanTitle),
    upcoming_appointments: appointments
      .filter((appointment) => classifyAppointment(appointment, now) === "upcoming")
      .slice(0, UPCOMING_LIMIT)
      .map(withPlanTitle),
    recent_medical_notes: notes.map((note) => ({
      id: note.id,
      note: note.note,
      created_at: note.created_at,
      updated_at: note.updated_at,
    })),
  };
}

module.exports = { getForAssignedPatient };
