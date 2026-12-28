const { test } = require("node:test");
const assert = require("node:assert/strict");

const cleanupIntegrationTestAccounts = require("../../scripts/cleanupIntegrationTestAccounts");
const {
  request,
  app,
  db,
  users,
  patientRegistration,
  doctorRegistration,
  ngoRegistration,
  registerPatient,
  registerDoctor,
  registerNgo,
  registerIntegrationHooks,
} = require("../helpers/integrationHarness");

registerIntegrationHooks();

// The script only accepts hcms_test_db, and the suite runs on a disposable
// database. Its checks get a passing environment, config and connection here,
// while the queries and the transaction run on the disposable database.
function runCleanup(emails) {
  const database = (table) => db(table);
  database.transaction = (callback) => db.transaction(callback);
  database.destroy = async () => {};
  database.client = {
    acquireConnection: async () => ({
      stream: { remoteAddress: "127.0.0.1" },
      query(sql, callback) {
        callback(null, [
          { database_name: "hcms_test_db", server_hostname: "test", server_port: "3306" },
        ]);
      },
    }),
    releaseConnection: async () => {},
  };

  return cleanupIntegrationTestAccounts(
    { emails },
    {
      environment: {
        NODE_ENV: "test",
        DB_NAME: "hcms_development_db",
        TEST_DB_NAME: "hcms_test_db",
        HCMS_ALLOW_INTEGRATION_ACCOUNT_CLEANUP: "I_CONFIRM_LOCAL_HCMS_TEST_DB_CLEANUP",
      },
      config: {
        client: "mysql2",
        connection: { host: "127.0.0.1", port: 3306, user: "test", database: "hcms_test_db" },
      },
      createDatabase: () => database,
    },
  );
}

test("cleanup removes integration accounts that have activity logs", async () => {
  const emails = ["patient", "doctor", "ngo"].map((role) => `integration.${role}.123@hcms.test`);
  const [patientEmail, doctorEmail, ngoEmail] = emails;
  const patient = patientRegistration({ email: patientEmail });
  await registerPatient(patient);
  await registerDoctor(doctorRegistration({ email: doctorEmail }));
  await registerNgo(ngoRegistration({ email: ngoEmail }));

  const login = await request(app)
    .post("/api/auth/login")
    .send({ email: patient.email, password: patient.password });
  assert.equal(login.status, 200);
  const logout = await request(app)
    .post("/api/auth/logout")
    .set("Authorization", `Bearer ${login.body.data.token}`);
  assert.equal(logout.status, 200);

  await db("activity_logs").insert({
    user_id: users.admin.id,
    action: "LOGIN_SUCCESS",
    entity_type: "USER",
    entity_id: users.admin.id,
    description: "Unrelated log",
  });

  const ids = await db("users").whereIn("email", emails).pluck("id");
  assert.equal((await db("activity_logs").whereIn("user_id", ids)).length, 2);

  assert.equal(await runCleanup(emails), 3);

  assert.deepEqual(await db("users").whereIn("id", ids), []);
  assert.deepEqual(await db("activity_logs").whereIn("user_id", ids), []);
  assert.equal((await db("activity_logs").where({ user_id: users.admin.id })).length, 1);
});
