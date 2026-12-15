const patientProgressService = require("../services/patientProgressService");

async function showForAssignedPatient(req, res) {
  const progress = await patientProgressService.getForAssignedPatient(
    req.user,
    req.validatedPatientId,
  );

  return res.status(200).json({
    success: true,
    message: "Patient Progress retrieved successfully",
    data: { progress },
  });
}

module.exports = { showForAssignedPatient };
