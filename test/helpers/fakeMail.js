// Mail setup shared by the email integration tests: test settings and a fake
// transport that records messages.

const { beforeEach, afterEach } = require("node:test");

const mailService = require("../../src/services/mailService");
const {
  createDeferred,
  waitForBounded,
} = require("./integrationHarness");

const MAIL_SETTINGS = ["EMAIL_USER", "EMAIL_PASS", "EMAIL_REDIRECT_TO", "APP_URL"];

// Personal details an Emergency Alert carries; no email may repeat them.
const PRIVATE_DETAILS = {
  phone: "0598765432",
  location: "Rimal Street shelter",
  description: "Severe bleeding after a fall",
};

// Refilled in place before every test so importing files keep one reference.
const sent = [];

let previousSettings;

function registerMailHooks() {
  beforeEach(() => {
    previousSettings = Object.fromEntries(
      MAIL_SETTINGS.map((name) => [name, process.env[name]]),
    );
    process.env.EMAIL_USER = "sender@example.org";
    process.env.EMAIL_PASS = "app-password-secret";
    process.env.EMAIL_REDIRECT_TO = "";
    process.env.APP_URL = "https://hcms.example.org";
    sent.length = 0;
  });

  afterEach(() => {
    mailService.setTransport(null);
    for (const [name, value] of Object.entries(previousSettings)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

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

module.exports = {
  PRIVATE_DETAILS,
  sent,
  registerMailHooks,
  useFakeTransport,
  settle,
};
