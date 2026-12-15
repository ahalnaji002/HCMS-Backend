const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorizeRoles = require("../middleware/authorizeRoles");
const medicalRecordController = require("../controllers/medicalRecordController");
const medicalNoteController = require("../controllers/medicalNoteController");
const treatmentPlanController = require("../controllers/treatmentPlanController");
const treatmentMedicationController = require("../controllers/treatmentMedicationController");
const treatmentAppointmentController = require("../controllers/treatmentAppointmentController");
const doctorAssignedPatientController = require("../controllers/doctorAssignedPatientController");
const assistanceRequestController = require("../controllers/assistanceRequestController");
const resourceAllocationController = require("../controllers/resourceAllocationController");
const emergencyAlertController = require("../controllers/emergencyAlertController");
const dashboardReportController = require("../controllers/dashboardReportController");
const patientIntakeController = require("../controllers/patientIntakeController");
const doctorPatientProgressController = require("../controllers/doctorPatientProgressController");
const doctorDiagnosisController = require("../controllers/doctorDiagnosisController");
const { validateCreateDoctorDiagnosis } = require("../middleware/validateDoctorDiagnosis");

const {
  validateCreateAssistanceRequest,
  validatePatientId: validateAssistanceRequestPatientId,
} = require("../middleware/validateAssistanceRequest");
const {
  validateRequestId: validateResourceRequestId,
} = require("../middleware/validateResourceAllocation");
const {
  validateAlertId,
  validateEmergencyAlertStatusUpdate,
} = require("../middleware/validateEmergencyAlert");

const {
  validateCreateMedicalRecord,
  validatePatientId,
  validateUpdateMedicalRecord,
} = require("../middleware/validateMedicalRecord");

const {
  validateCreateMedicalNote,
} = require("../middleware/validateMedicalNote");

const {
  validatePatientId: validateTreatmentPlanPatientId,
  validatePlanId,
  validateCreateTreatmentPlan,
  validateUpdateTreatmentPlan,
} = require("../middleware/validateTreatmentPlan");
const {
  validateCreateTreatmentMedication,
  validateMedicationId,
  validatePlanId: validateMedicationPlanId,
  validateUpdateTreatmentMedication,
} = require("../middleware/validateTreatmentMedication");
const {
  validateAppointmentId,
  validateCreateTreatmentAppointment,
  validatePlanId: validateAppointmentPlanId,
  validateUpdateTreatmentAppointment,
} = require("../middleware/validateTreatmentAppointment");

const router = express.Router();

router.use(authenticate, authorizeRoles("DOCTOR"));

router.get("/dashboard", dashboardReportController.getDoctorDashboard);

router.get("/patients", doctorAssignedPatientController.list);

router.get(
  "/patients/:patientId",
  validatePatientId,
  doctorAssignedPatientController.show,
);

router.get(
  "/patients/:patientId/intake",
  validatePatientId,
  patientIntakeController.getForAssignedDoctor,
);
router.get(
  "/patients/:patientId/diagnoses",
  validatePatientId,
  doctorDiagnosisController.listForAssignedPatient,
);
router.post(
  "/patients/:patientId/diagnoses",
  validatePatientId,
  validateCreateDoctorDiagnosis,
  doctorDiagnosisController.createForAssignedPatient,
);

router.get(
  "/patients/:patientId/progress",
  validatePatientId,
  doctorPatientProgressController.showForAssignedPatient,
);

router.post(
  "/patients/:patientId/assistance-requests",
  validateAssistanceRequestPatientId,
  validateCreateAssistanceRequest,
  assistanceRequestController.createForAssignedPatient,
);

router.get("/assistance-requests", assistanceRequestController.listForDoctor);

router.get(
  "/assistance-requests/:requestId/resources",
  validateResourceRequestId,
  resourceAllocationController.listForDoctor,
);

router.get("/emergency-alerts", emergencyAlertController.listForDoctor);

router.get(
  "/emergency-alerts/:alertId",
  validateAlertId,
  emergencyAlertController.getForDoctor,
);

router.patch(
  "/emergency-alerts/:alertId/status",
  validateAlertId,
  validateEmergencyAlertStatusUpdate,
  emergencyAlertController.updateStatusForDoctor,
);

router.post(
  "/patients/:patientId/medical-record",
  validatePatientId,
  validateCreateMedicalRecord,
  medicalRecordController.createForAssignedPatient,
);

router.get(
  "/patients/:patientId/medical-record",
  validatePatientId,
  medicalRecordController.getForAssignedPatient,
);

router.patch(
  "/patients/:patientId/medical-record",
  validatePatientId,
  validateUpdateMedicalRecord,
  medicalRecordController.updateForAssignedPatient,
);

router.post(
  "/patients/:patientId/medical-notes",
  validatePatientId,
  validateCreateMedicalNote,
  medicalNoteController.createForAssignedPatient,
);

router.get(
  "/patients/:patientId/medical-notes",
  validatePatientId,
  medicalNoteController.listForAssignedPatient,
);

router.post(
  "/patients/:patientId/treatment-plans",
  validateTreatmentPlanPatientId,
  validateCreateTreatmentPlan,
  treatmentPlanController.createForAssignedPatient,
);

router.get(
  "/patients/:patientId/treatment-plans",
  validateTreatmentPlanPatientId,
  treatmentPlanController.listForAssignedPatient,
);

router.get(
  "/patients/:patientId/treatment-plans/:planId",
  validateTreatmentPlanPatientId,
  validatePlanId,
  treatmentPlanController.getForAssignedPatient,
);

router.patch(
  "/patients/:patientId/treatment-plans/:planId",
  validateTreatmentPlanPatientId,
  validatePlanId,
  validateUpdateTreatmentPlan,
  treatmentPlanController.updateForAssignedPatient,
);

router.post(
  "/treatment-plans/:planId/medications",
  validateMedicationPlanId,
  validateCreateTreatmentMedication,
  treatmentMedicationController.create,
);

router.get(
  "/treatment-plans/:planId/medications",
  validateMedicationPlanId,
  treatmentMedicationController.listForDoctor,
);

router.get(
  "/treatment-plans/:planId/medications/:medicationId",
  validateMedicationPlanId,
  validateMedicationId,
  treatmentMedicationController.getForDoctor,
);

router.patch(
  "/treatment-plans/:planId/medications/:medicationId",
  validateMedicationPlanId,
  validateMedicationId,
  validateUpdateTreatmentMedication,
  treatmentMedicationController.updateForDoctor,
);

router.delete(
  "/treatment-plans/:planId/medications/:medicationId",
  validateMedicationPlanId,
  validateMedicationId,
  treatmentMedicationController.deleteForDoctor,
);

router.post(
  "/treatment-plans/:planId/appointments",
  validateAppointmentPlanId,
  validateCreateTreatmentAppointment,
  treatmentAppointmentController.create,
);

router.get(
  "/treatment-plans/:planId/appointments",
  validateAppointmentPlanId,
  treatmentAppointmentController.listForDoctor,
);

router.get(
  "/treatment-plans/:planId/appointments/:appointmentId",
  validateAppointmentPlanId,
  validateAppointmentId,
  treatmentAppointmentController.getForDoctor,
);

router.patch(
  "/treatment-plans/:planId/appointments/:appointmentId",
  validateAppointmentPlanId,
  validateAppointmentId,
  validateUpdateTreatmentAppointment,
  treatmentAppointmentController.updateForDoctor,
);

router.delete(
  "/treatment-plans/:planId/appointments/:appointmentId",
  validateAppointmentPlanId,
  validateAppointmentId,
  treatmentAppointmentController.deleteForDoctor,
);

module.exports = router;
