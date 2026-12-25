// The only module that talks to the mail server. Email is best effort: it is
// sent after the response, a failure is only logged and nothing is retried.

const nodemailer = require("nodemailer");

const DEFAULT_APP_URL = "http://localhost:5173";

let replacementTransport = null;

// Lets tests record messages instead of sending them.
function setTransport(transport) {
  replacementTransport = transport;
}

// Settings are read on every send, not cached at start.
function createTransport(auth) {
  if (replacementTransport) return replacementTransport;
  // Tests never reach a real mail server.
  if (process.env.NODE_ENV === "test") return null;
  // Port 587 with STARTTLS: some networks block 465, nodemailer's Gmail default.
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 587,
    secure: false,
    requireTLS: true,
    auth,
  });
}

// Addresses under .test are fictional (demo data), so only a redirect can
// deliver their mail.
function addressFor(recipient) {
  const redirect = process.env.EMAIL_REDIRECT_TO?.trim();
  if (redirect) return redirect;
  return recipient.toLowerCase().endsWith(".test") ? null : recipient;
}

// Error messages can quote what was sent to the server, so only codes are logged.
function logFailure(error) {
  console.error(
    "Email not sent:",
    error.code || error.name,
    error.responseCode || "",
  );
}

async function deliver(listRecipients, { subject, text }) {
  const user = process.env.EMAIL_USER?.trim();
  const pass = process.env.EMAIL_PASS?.trim();
  if (!user || !pass) return;

  const transport = createTransport({ user, pass });
  if (!transport) return;

  const siteUrl = process.env.APP_URL?.trim() || DEFAULT_APP_URL;
  const addresses = (await listRecipients()).map(addressFor).filter(Boolean);

  await Promise.all(
    addresses.map((to) =>
      transport
        .sendMail({
          from: `HCMS <${user}>`,
          to,
          subject,
          text: `${text}\n\nSign in to HCMS: ${siteUrl}\n`,
        })
        .catch(logFailure),
    ),
  );
}

// Call after the transaction commits. The caller does not wait and never sees
// an error. `message` must carry no patient data.
function sendInBackground(listRecipients, message) {
  deliver(listRecipients, message).catch(logFailure);
}

module.exports = { sendInBackground, setTransport };
