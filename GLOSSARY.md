# HCMS

Healthcare coordination between patients, doctors, NGOs and administrators in a conflict setting.

## Language

**Treatment Item**:
A single medication or appointment that belongs to a treatment plan.
_Avoid_: Treatment Resource, resource (that word belongs to NGO resource allocation), plan child

**Overdue Appointment**:
A Treatment Item appointment that is still scheduled although its date and time have already passed. It is neither completed nor cancelled, so the Doctor has not recorded what happened.
_Avoid_: missed appointment, no-show (those claim the patient did not come, which HCMS does not know)

**Progress**:
How a patient is doing over time, as the assigned Doctor sees it: their Treatment Plans, appointments by outcome, current medications and recent Medical Notes, all taken from records HCMS already keeps. Progress is read, never recorded as its own entry.
_Avoid_: adherence (HCMS does not know whether the patient took a medication)

**Session**:
One signed-in use of an account on one browser or device, from login until it expires or is ended. A user may have several at once.
_Avoid_: login (that is the act that starts a Session)
