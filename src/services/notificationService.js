const assistanceRequestModel = require("../models/assistanceRequestModel");
const doctorModel = require("../models/doctorModel");
const doctorPatientAssignmentModel = require("../models/doctorPatientAssignmentModel");
const emergencyAlertModel = require("../models/emergencyAlertModel");
const joinRequestModel = require("../models/joinRequestModel");
const ngoModel = require("../models/ngoModel");
const patientIntakeModel = require("../models/patientIntakeModel");
const userModel = require("../models/userModel");
const notificationModel = require("../models/notificationModel");
const patientModel = require("../models/patientModel");
const reminderModel = require("../models/reminderModel");
const treatmentPlanModel = require("../models/treatmentPlanModel");
const db = require("../config/database");
const { BadRequestError, NotFoundError } = require("../utils/apiErrors");
const { paginateQuery, paginationMeta } = require("../utils/pagination");

const UNSIGNED_BIGINT_MAX = 18446744073709551615n;
const ALLOWED_REFERENCE_TYPES = new Set([
  "ASSISTANCE_REQUEST",
  "CONVERSATION",
  "DOCTOR_PATIENT_ASSIGNMENT",
  "EMERGENCY_ALERT",
  "JOIN_REQUEST",
  "PATIENT_INTAKE",
  "REMINDER",
  "TREATMENT_PLAN",
]);
const ASSISTANCE_STATUS_TRANSITIONS = new Set([
  "PENDING:UNDER_REVIEW",
  "UNDER_REVIEW:APPROVED",
  "UNDER_REVIEW:REJECTED",
  "APPROVED:COMPLETED",
]);
// The statuses that end or decide a request, which the administration hears about.
const ADMIN_ASSISTANCE_OUTCOMES = new Set(["APPROVED", "REJECTED", "COMPLETED"]);
const EMERGENCY_STATUS_TRANSITIONS = new Set([
  "ASSIGNED:IN_PROGRESS",
  "IN_PROGRESS:RESOLVED",
]);
// Shared by the Patient, Doctor and Admin notifications about a status change.
const ASSISTANCE_STATUS_TITLE = "Assistance Request status updated";
const assistanceStatusMessage = (id, status) =>
  `Assistance Request #${id} is now ${status}.`;

class NotificationNotFoundError extends NotFoundError {
  constructor(message) {
    super(message);
    this.name = "NotificationNotFoundError";
  }
}

class NotificationValidationError extends BadRequestError {
  constructor(message) {
    super(message);
    this.name = "NotificationValidationError";
  }
}

function normalizePositiveId(value, fieldName) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new NotificationValidationError(
        `${fieldName} must be a positive integer`,
      );
    }

    return String(value);
  }

  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new NotificationValidationError(
      `${fieldName} must be a positive integer`,
    );
  }

  try {
    if (BigInt(value) > UNSIGNED_BIGINT_MAX) {
      throw new NotificationValidationError(
        `${fieldName} must be a positive integer`,
      );
    }
  } catch (error) {
    if (error instanceof NotificationValidationError) {
      throw error;
    }

    throw new NotificationValidationError(
      `${fieldName} must be a positive integer`,
    );
  }

  return value;
}

async function validateReference(referenceType, referenceId, connection = db) {
  if (!ALLOWED_REFERENCE_TYPES.has(referenceType)) {
    throw new NotificationValidationError(
      "Unsupported notification reference_type",
    );
  }

  const normalizedId = normalizePositiveId(referenceId, "reference_id");
  const modelByType = {
    ASSISTANCE_REQUEST: assistanceRequestModel,
    // A conversation is named by the other participant (the sender).
    CONVERSATION: userModel,
    DOCTOR_PATIENT_ASSIGNMENT: doctorPatientAssignmentModel,
    EMERGENCY_ALERT: emergencyAlertModel,
    JOIN_REQUEST: joinRequestModel,
    PATIENT_INTAKE: patientIntakeModel,
    REMINDER: reminderModel,
    TREATMENT_PLAN: treatmentPlanModel,
  };
  const referencedEntity = await modelByType[referenceType].findById(
    normalizedId,
    connection,
  );

  if (!referencedEntity) {
    throw new NotificationNotFoundError(
      "Notification reference not found",
    );
  }

  return referencedEntity;
}

function createInternalNotification(notification, connection) {
  const userId = normalizePositiveId(notification.user_id, "user_id");
  const referenceId = normalizePositiveId(
    notification.reference_id,
    "reference_id",
  );

  if (
    typeof notification.title !== "string" ||
    notification.title.length === 0 ||
    notification.title.length > 150
  ) {
    throw new NotificationValidationError(
      "Notification title must contain 1 to 150 characters",
    );
  }

  if (
    typeof notification.message !== "string" ||
    notification.message.length === 0 ||
    Buffer.byteLength(notification.message, "utf8") > 65535
  ) {
    throw new NotificationValidationError(
      "Notification message must contain 1 to 65535 bytes",
    );
  }

  if (
    !ALLOWED_REFERENCE_TYPES.has(notification.reference_type) ||
    notification.type !== notification.reference_type
  ) {
    throw new NotificationValidationError(
      "Notification type and reference_type must use an approved value",
    );
  }

  return notificationModel.create(
    {
      ...notification,
      user_id: userId,
      reference_id: referenceId,
    },
    connection,
  );
}

async function notifyEmergencyAlertAssigned(alertId, connection) {
  const alert = await validateReference(
    "EMERGENCY_ALERT",
    alertId,
    connection,
  );

  if (!alert.assigned_doctor_id || alert.status !== "ASSIGNED") {
    throw new NotificationValidationError(
      "Emergency Alert is not assigned to a Doctor",
    );
  }

  const doctor = await doctorModel.findById(
    alert.assigned_doctor_id,
    connection,
  );

  if (!doctor) {
    throw new NotificationNotFoundError("Assigned Doctor not found");
  }

  return createInternalNotification(
    {
      user_id: doctor.user_id,
      title: "Emergency Alert assigned",
      message: `Emergency Alert #${alert.id} has been assigned to you.`,
      type: "EMERGENCY_ALERT",
      event: "EMERGENCY_ALERT_ASSIGNED",
      reference_type: "EMERGENCY_ALERT",
      reference_id: alert.id,
    },
    connection,
  );
}

// Tells a registered Patient that a Doctor has taken her Emergency Alert.
// Visitor alerts (patient_id NULL) have nobody to notify.
async function notifyPatientEmergencyDoctorAssigned(alertId, connection) {
  const alert = await validateReference(
    "EMERGENCY_ALERT",
    alertId,
    connection,
  );

  if (!alert.assigned_doctor_id || alert.status !== "ASSIGNED") {
    throw new NotificationValidationError(
      "Emergency Alert is not assigned to a Doctor",
    );
  }

  if (alert.patient_id === null) {
    return null;
  }

  const patient = await patientModel.findById(alert.patient_id, connection);

  if (!patient) {
    throw new NotificationNotFoundError("Emergency Alert Patient not found");
  }

  return createInternalNotification(
    {
      user_id: patient.user_id,
      title: "Doctor assigned to your Emergency Alert",
      message: `A Doctor has been assigned to Emergency Alert #${alert.id}.`,
      type: "EMERGENCY_ALERT",
      event: "EMERGENCY_ALERT_DOCTOR_ASSIGNED",
      reference_type: "EMERGENCY_ALERT",
      reference_id: alert.id,
    },
    connection,
  );
}

// Tells the Doctor that a Patient was assigned to her care list.
async function notifyDoctorCarePatientAssigned(assignmentId, connection) {
  const assignment = await validateReference(
    "DOCTOR_PATIENT_ASSIGNMENT",
    assignmentId,
    connection,
  );
  const doctor = await doctorModel.findById(assignment.doctor_id, connection);

  if (!doctor) {
    throw new NotificationNotFoundError("Assignment Doctor not found");
  }

  return createInternalNotification(
    {
      user_id: doctor.user_id,
      title: "New patient assigned to you",
      message: `A new patient has been assigned to you (assignment #${assignment.id}).`,
      type: "DOCTOR_PATIENT_ASSIGNMENT",
      event: "CARE_PATIENT_ASSIGNED",
      reference_type: "DOCTOR_PATIENT_ASSIGNMENT",
      reference_id: assignment.id,
    },
    connection,
  );
}

// Tells the NGO that the administration handed it an Assistance Request.
async function notifyNgoAssistanceRequestAssigned(requestId, connection) {
  const assistanceRequest = await validateReference(
    "ASSISTANCE_REQUEST",
    requestId,
    connection,
  );

  if (!assistanceRequest.ngo_id) {
    throw new NotificationValidationError(
      "Assistance Request is not assigned to an NGO",
    );
  }

  const ngo = await ngoModel.findById(assistanceRequest.ngo_id, connection);

  if (!ngo) {
    throw new NotificationNotFoundError("Assigned NGO not found");
  }

  return createInternalNotification(
    {
      user_id: ngo.user_id,
      title: "Assistance Request assigned",
      message: `Assistance Request #${assistanceRequest.id} has been assigned to your organization.`,
      type: "ASSISTANCE_REQUEST",
      event: "ASSISTANCE_REQUEST_ASSIGNED_TO_NGO",
      reference_type: "ASSISTANCE_REQUEST",
      reference_id: assistanceRequest.id,
    },
    connection,
  );
}

// Work waiting for the administration, and how that work ended: one
// notification per active Admin.
const ADMIN_EVENTS = Object.freeze({
  ADMIN_EMERGENCY_ALERT_CREATED: {
    referenceType: "EMERGENCY_ALERT",
    title: "New Emergency Alert",
    message: (id) => `Emergency Alert #${id} is waiting for a Doctor.`,
  },
  ADMIN_PATIENT_INTAKE_SUBMITTED: {
    referenceType: "PATIENT_INTAKE",
    title: "New patient intake",
    message: (id) => `Patient intake #${id} is waiting for review.`,
  },
  ADMIN_JOIN_REQUEST_CREATED: {
    referenceType: "JOIN_REQUEST",
    title: "New Join Request",
    message: (id) => `Join Request #${id} is waiting for review.`,
  },
  ADMIN_ASSISTANCE_REQUEST_CREATED: {
    referenceType: "ASSISTANCE_REQUEST",
    title: "New Assistance Request",
    message: (id) => `Assistance Request #${id} is waiting for an NGO.`,
  },
  ADMIN_ASSISTANCE_REQUEST_STATUS_CHANGED: {
    referenceType: "ASSISTANCE_REQUEST",
    title: ASSISTANCE_STATUS_TITLE,
    message: assistanceStatusMessage,
  },
});

async function notifyAdmins(event, referenceId, connection, eventStatus = null) {
  const definition = ADMIN_EVENTS[event];

  if (!definition) {
    throw new NotificationValidationError("Unsupported administrator notification");
  }

  const reference = await validateReference(
    definition.referenceType,
    referenceId,
    connection,
  );
  const adminIds = await userModel.listActiveAdminIds(connection);
  const created = [];

  for (const adminId of adminIds) {
    created.push(
      await createInternalNotification(
        {
          user_id: adminId,
          title: definition.title,
          message: definition.message(reference.id, eventStatus),
          type: definition.referenceType,
          event,
          event_status: eventStatus,
          reference_type: definition.referenceType,
          reference_id: reference.id,
        },
        connection,
      ),
    );
  }

  return created;
}

// Tells a Patient that a Doctor now follows her care.
async function notifyPatientCareDoctorAssigned(assignmentId, connection) {
  const assignment = await validateReference(
    "DOCTOR_PATIENT_ASSIGNMENT",
    assignmentId,
    connection,
  );
  const patient = await patientModel.findById(
    assignment.patient_id,
    connection,
  );

  if (!patient) {
    throw new NotificationNotFoundError("Assignment Patient not found");
  }

  return createInternalNotification(
    {
      user_id: patient.user_id,
      title: "Doctor assigned to your care",
      message: `A Doctor has been assigned to your care (assignment #${assignment.id}).`,
      type: "DOCTOR_PATIENT_ASSIGNMENT",
      event: "CARE_DOCTOR_ASSIGNED",
      reference_type: "DOCTOR_PATIENT_ASSIGNMENT",
      reference_id: assignment.id,
    },
    connection,
  );
}

async function notifyEmergencyAlertStatusChanged(
  alertId,
  previousStatus,
  nextStatus,
  connection,
) {
  if (!EMERGENCY_STATUS_TRANSITIONS.has(`${previousStatus}:${nextStatus}`)) {
    throw new NotificationValidationError(
      "Unsupported Emergency Alert status notification",
    );
  }

  const alert = await validateReference(
    "EMERGENCY_ALERT",
    alertId,
    connection,
  );

  if (alert.status !== nextStatus) {
    throw new NotificationValidationError(
      "Emergency Alert status does not match notification event",
    );
  }

  if (alert.patient_id === null) {
    return null;
  }

  const patient = await patientModel.findById(alert.patient_id, connection);

  if (!patient) {
    throw new NotificationNotFoundError("Emergency Alert Patient not found");
  }

  return createInternalNotification(
    {
      user_id: patient.user_id,
      title: "Emergency Alert status updated",
      message: `Emergency Alert #${alert.id} is now ${nextStatus}.`,
      type: "EMERGENCY_ALERT",
      event: "EMERGENCY_ALERT_STATUS_CHANGED",
      event_status: nextStatus,
      reference_type: "EMERGENCY_ALERT",
      reference_id: alert.id,
    },
    connection,
  );
}

async function notifyTreatmentPlanUpdated(planId, connection) {
  const treatmentPlan = await validateReference(
    "TREATMENT_PLAN",
    planId,
    connection,
  );
  const patient = await patientModel.findById(
    treatmentPlan.patient_id,
    connection,
  );

  if (!patient) {
    throw new NotificationNotFoundError("Treatment Plan Patient not found");
  }

  return createInternalNotification(
    {
      user_id: patient.user_id,
      title: "Treatment Plan updated",
      message: `Treatment Plan #${treatmentPlan.id} has been updated.`,
      type: "TREATMENT_PLAN",
      event: "TREATMENT_PLAN_UPDATED",
      reference_type: "TREATMENT_PLAN",
      reference_id: treatmentPlan.id,
    },
    connection,
  );
}

async function notifyAssistanceRequestStatusChanged(
  requestId,
  previousStatus,
  nextStatus,
  connection,
) {
  if (!ASSISTANCE_STATUS_TRANSITIONS.has(`${previousStatus}:${nextStatus}`)) {
    throw new NotificationValidationError(
      "Unsupported Assistance Request status notification",
    );
  }

  const assistanceRequest = await validateReference(
    "ASSISTANCE_REQUEST",
    requestId,
    connection,
  );

  if (assistanceRequest.status !== nextStatus) {
    throw new NotificationValidationError(
      "Assistance Request status does not match notification event",
    );
  }

  const [patient, doctor] = await Promise.all([
    patientModel.findById(assistanceRequest.patient_id, connection),
    doctorModel.findById(assistanceRequest.doctor_id, connection),
  ]);

  if (!patient || !doctor) {
    throw new NotificationNotFoundError(
      "Assistance Request recipient profile not found",
    );
  }

  const notification = {
    title: ASSISTANCE_STATUS_TITLE,
    message: assistanceStatusMessage(assistanceRequest.id, nextStatus),
    type: "ASSISTANCE_REQUEST",
    event: "ASSISTANCE_REQUEST_STATUS_CHANGED",
    event_status: nextStatus,
    reference_type: "ASSISTANCE_REQUEST",
    reference_id: assistanceRequest.id,
  };

  const patientNotification = await createInternalNotification(
    { ...notification, user_id: patient.user_id },
    connection,
  );
  const doctorNotification = await createInternalNotification(
    { ...notification, user_id: doctor.user_id },
    connection,
  );

  if (ADMIN_ASSISTANCE_OUTCOMES.has(nextStatus)) {
    await notifyAdmins(
      "ADMIN_ASSISTANCE_REQUEST_STATUS_CHANGED",
      assistanceRequest.id,
      connection,
      nextStatus,
    );
  }

  return [patientNotification, doctorNotification];
}

async function notifyReminderDue(reminderId, userId, connection) {
  const reminder = await validateReference("REMINDER", reminderId, connection);

  if (String(reminder.user_id) !== String(userId)) {
    throw new NotificationValidationError(
      "Reminder notification recipient does not own the Reminder",
    );
  }

  if (reminder.status !== "PENDING") {
    throw new NotificationValidationError(
      "Reminder is not pending delivery",
    );
  }

  return createInternalNotification(
    {
      user_id: reminder.user_id,
      title: "Reminder due",
      message: `Reminder #${reminder.id} is due.`,
      type: "REMINDER",
      event: "REMINDER_DUE",
      reference_type: "REMINDER",
      reference_id: reminder.id,
    },
    connection,
  );
}

// Tells the receiver that a message arrived. One unread notification per
// conversation: while one is waiting, later messages from the same sender only
// move it back to the top. The message text is never copied into it.
async function notifyNewMessage(message, connection) {
  const sender = await validateReference(
    "CONVERSATION",
    message.sender_id,
    connection,
  );
  const waiting = await notificationModel.findUnreadByUserAndReference(
    message.receiver_id,
    "NEW_MESSAGE",
    "CONVERSATION",
    sender.id,
    connection,
  );

  if (waiting) {
    return notificationModel.touchByIdAndUserId(
      waiting.id,
      message.receiver_id,
      connection,
    );
  }

  return createInternalNotification(
    {
      user_id: message.receiver_id,
      title: "New message",
      message: `You have a new message from ${sender.full_name}.`,
      type: "CONVERSATION",
      event: "NEW_MESSAGE",
      reference_type: "CONVERSATION",
      reference_id: sender.id,
    },
    connection,
  );
}

// Once the receiver has read every message from a sender, the conversation's
// notification is read too.
async function markConversationNotificationsRead(receiverId, senderId, connection = db) {
  return notificationModel.markReadByUserAndReference(
    receiverId,
    "NEW_MESSAGE",
    "CONVERSATION",
    senderId,
    connection,
  );
}

async function listOwnNotifications(user, pagination) {
  const { items, total } = await paginateQuery(
    notificationModel.listByUserId(user.id),
    pagination,
  );

  return { notifications: items, ...paginationMeta(pagination, total) };
}

function getOwnUnreadCount(user, connection = db) {
  return notificationModel.countUnreadByUserId(user.id, connection);
}

async function markOwnNotificationRead(user, notificationId) {
  const notification = await notificationModel.findByIdAndUserId(
    notificationId,
    user.id,
  );

  if (!notification) {
    throw new NotificationNotFoundError("Notification not found");
  }

  if (notification.is_read) {
    return notification;
  }

  return notificationModel.markReadByIdAndUserId(notificationId, user.id);
}

function markAllOwnNotificationsRead(user) {
  return notificationModel.markAllReadByUserId(user.id);
}

module.exports = {
  NotificationNotFoundError,
  NotificationValidationError,
  getOwnUnreadCount,
  listOwnNotifications,
  markAllOwnNotificationsRead,
  markOwnNotificationRead,
  ADMIN_EVENTS,
  notifyAdmins,
  notifyAssistanceRequestStatusChanged,
  notifyDoctorCarePatientAssigned,
  notifyNgoAssistanceRequestAssigned,
  notifyEmergencyAlertAssigned,
  markConversationNotificationsRead,
  notifyNewMessage,
  notifyEmergencyAlertStatusChanged,
  notifyPatientCareDoctorAssigned,
  notifyPatientEmergencyDoctorAssigned,
  notifyReminderDue,
  notifyTreatmentPlanUpdated,
  validateReference,
};
