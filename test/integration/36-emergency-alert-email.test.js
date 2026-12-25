const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const mailService = require("../../src/services/mailService");
const notificationService = require("../../src/services/notificationService");
const {
  request,
  app,
  db,
  users,
  createUser,
  createDeferred,
  waitForBounded,
  tokenFor,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

registerIntegrationHooks();

const MAIL_SETTINGS = ["EMAIL_USER", "EMAIL_PASS", "EMAIL_REDIRECT_TO", "APP_URL"];
const PRIVATE_DETAILS = {
  phone: "0598765432",
  location: "Rimal Street shelter",
  description: "Severe bleeding after a fall",
};

let previousSettings;
let sent;

// Records every message; `outcome` decides how the fake server answers.
function useFakeTransport({ outcome = async () => {} } = {}) {
  const arrived = createDeferred();
  mailService.setTransport({
    sendMail(message) {
      sent.push(message);
      arrived.resolve();
      return outcome(message);
    },
  });
  return () => waitForBounded(arrived.promise, 3000, "an email");
}

// Sending runs after the response, so give it time before asserting silence.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 200));
}

function createSecondAdmin(overrides = {}) {
  return createUser({
    fullName: "Second Admin",
    email: "second.admin@example.org",
    role: "ADMIN",
    ...overrides,
  });
}

function postPublicAlert(body = PRIVATE_DETAILS) {
  return request(app).post("/api/emergency-alerts").send(body);
}

function recipients() {
  return sent.map((message) => message.to).sort();
}

beforeEach(() => {
  previousSettings = Object.fromEntries(
    MAIL_SETTINGS.map((name) => [name, process.env[name]]),
  );
  process.env.EMAIL_USER = "sender@example.org";
  process.env.EMAIL_PASS = "app-password-secret";
  process.env.EMAIL_REDIRECT_TO = "";
  process.env.APP_URL = "https://hcms.example.org";
  sent = [];
});

afterEach(() => {
  mailService.setTransport(null);
  for (const [name, value] of Object.entries(previousSettings)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("a public alert emails each ACTIVE administrator and nobody else", async () => {
  await createSecondAdmin();
  await createSecondAdmin({
    email: "inactive.admin@example.org",
    accountStatus: "INACTIVE",
  });
  const emailArrived = useFakeTransport();

  const response = await postPublicAlert();
  assert.equal(response.status, 201);
  await emailArrived();

  assert.deepEqual(recipients(), [users.admin.email, "second.admin@example.org"]);
});

test("a patient alert emails each ACTIVE administrator", async () => {
  const emailArrived = useFakeTransport();

  const response = await request(app)
    .post("/api/patient/emergency-alerts")
    .set("Authorization", `Bearer ${tokenFor(users.patient)}`)
    .send(PRIVATE_DETAILS);
  assert.equal(response.status, 201);
  await emailArrived();

  assert.deepEqual(recipients(), [users.admin.email]);
});

test("the email names the event, links to the site and carries no patient data", async () => {
  const emailArrived = useFakeTransport();

  await request(app)
    .post("/api/patient/emergency-alerts")
    .set("Authorization", `Bearer ${tokenFor(users.patient)}`)
    .send(PRIVATE_DETAILS);
  await emailArrived();

  const [message] = sent;
  assert.match(message.subject, /emergency alert/i);
  assert.match(message.text, /https:\/\/hcms\.example\.org/);
  assert.equal(message.html, undefined);

  const content = `${message.subject}\n${message.text}`;
  for (const detail of [...Object.values(PRIVATE_DETAILS), users.patient.full_name]) {
    assert.ok(!content.includes(detail), `email must not contain "${detail}"`);
  }
});

test("a mail error keeps the response and is logged without credentials", async (t) => {
  const logged = createDeferred();
  const errorLog = t.mock.method(console, "error", () => logged.resolve());
  useFakeTransport({
    outcome: async () => {
      throw Object.assign(new Error("Invalid login: app-password-secret"), {
        code: "EAUTH",
      });
    },
  });

  const response = await postPublicAlert();
  assert.equal(response.status, 201);
  await waitForBounded(logged.promise, 3000, "the mail error log");

  const output = errorLog.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
  assert.match(output, /EAUTH/);
  assert.ok(!output.includes("app-password-secret"));
});

test("the response does not wait for the mail server", async () => {
  useFakeTransport({ outcome: () => new Promise(() => {}) });

  const response = await waitForBounded(
    postPublicAlert().then((result) => result),
    3000,
    "the response",
  );

  assert.equal(response.status, 201);
});

test("a rolled-back alert sends nothing", async (t) => {
  t.mock.method(notificationService, "notifyAdmins", async () => {
    throw new Error("notification failure");
  });
  t.mock.method(console, "error", () => {});
  useFakeTransport();

  const response = await postPublicAlert();
  await settle();

  assert.equal(response.status, 500);
  assert.equal((await db("emergency_alerts").select("id")).length, 0);
  assert.equal(sent.length, 0);
});

test("nothing is sent without credentials", async () => {
  process.env.EMAIL_USER = "";
  process.env.EMAIL_PASS = "";
  useFakeTransport();

  const response = await postPublicAlert();
  await settle();

  assert.equal(response.status, 201);
  assert.equal(sent.length, 0);
});

test("the redirect setting receives every email, .test recipients included", async () => {
  process.env.EMAIL_REDIRECT_TO = "demo.inbox@example.org";
  await createSecondAdmin({ email: "admin@demo.hcms.test" });
  const emailArrived = useFakeTransport();

  await postPublicAlert();
  await emailArrived();

  assert.deepEqual(recipients(), [
    "demo.inbox@example.org",
    "demo.inbox@example.org",
  ]);
});

test("without a redirect, .test addresses are skipped", async () => {
  await createSecondAdmin({ email: "admin@demo.hcms.TEST" });
  const emailArrived = useFakeTransport();

  await postPublicAlert();
  await emailArrived();

  assert.deepEqual(recipients(), [users.admin.email]);
});
