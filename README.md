# Healthcare Conflict Management System — Backend

[![Backend CI](https://github.com/ahalnaji002/HCMS-Backend/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/ahalnaji002/HCMS-Backend/actions/workflows/ci.yml)

REST API for the **Healthcare Conflict Management System (HCMS)**, a healthcare coordination platform connecting patients, doctors, non-governmental organizations (NGOs), and administrators.

Built with **Node.js, Express.js, MySQL, and Knex.js**, this repository contains the backend application, database migrations, automated tests, and API documentation.

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [System Architecture](#system-architecture)
- [API Documentation](#api-documentation)
- [Getting Started](#getting-started)
- [Email Notifications](#email-notifications)
- [Production Deployment](#production-deployment)
- [Demo Data](#demo-data)
- [Testing & Quality](#testing--quality)
- [Project Structure](#project-structure)
- [Related Repository](#related-repository)

## Overview

HCMS coordinates healthcare workflows across four application roles:

| Role | Main responsibilities |
| --- | --- |
| Patient | Submit and review health intake, access authorized medical information, and follow care and assistance requests |
| Doctor | Work with assigned patients, maintain medical records and treatment plans, and request assistance |
| NGO | Review assigned assistance requests and manage resource allocations |
| Admin | Review applications and patient intakes, coordinate doctor assignments, and oversee administrative workflows |

Access is controlled through authentication, role-based permissions, and resource-specific authorization rules.

## Features

- **Identity and access:** Patient, Doctor, and NGO registration; JWT login and server-side logout; role-based authorization; join-request approval and rejection; role-specific profiles.
- **Patient intake and coordination:** Self-reported intake, administrative review and correction requests, doctor availability and workload information, doctor–patient assignments, and per-doctor diagnoses.
- **Clinical workflows:** Medical records, doctor-owned medical notes, treatment plans, medications, and appointments with role-appropriate access.
- **Assistance and emergencies:** Emergency alerts, NGO assistance requests, and resource allocations.
- **Communication:** Patient–Doctor messaging, notifications, patient reminders, and [email notifications](#email-notifications) to administrators and Doctors.
- **Administration:** Dashboards, basic reports, activity logs, and system settings.
- **Security and reliability:** Rate limiting on the public emergency alert, login, and registration endpoints; helmet security headers; CORS restricted to configured frontend origins; centralized error handling; startup stops with a clear message when the database is unreachable.

Detailed behavior, validation rules, and authorization constraints are documented in the [API reference](docs/api/README.md) and relevant [requirements](docs/requirements/PATIENT_INTAKE_AND_CARE_COORDINATION.md).

## Tech Stack

| Area | Technology |
| --- | --- |
| Runtime | Node.js |
| HTTP framework | Express.js 5 |
| Database | MySQL |
| Query builder and migrations | Knex.js, mysql2 |
| Authentication | JSON Web Tokens (JWT), bcryptjs |
| Email | Nodemailer (Gmail over SMTP, port 587 with STARTTLS) |
| API documentation | OpenAPI 3, Swagger UI |
| Security | helmet, express-rate-limit, CORS |
| Automated testing | Node.js test runner, Supertest, built-in coverage |
| Continuous integration | GitHub Actions (tests, coverage, dependency audit) |
| Development | Nodemon, dotenv |

## System Architecture

The backend uses a **layered Express application structure**. Routes and middleware handle request routing, authentication, authorization, and validation. Controllers handle HTTP input and output; services coordinate business workflows where applicable; models and data-access modules use Knex to work with MySQL.

```text
Client
  |
  v
Express app (src/app.js)
  |
  v
Routes and middleware
  |
  v
Controllers
  |
  +--> Services (where applicable)
  |       |
  |       v
  +----> Models / data access
              |
              v
          Knex.js
              |
              v
            MySQL
```

This is a **general responsibility map**, not a requirement that every endpoint passes through every layer. Selected multi-step workflows use Knex transactions to maintain consistency. A reminder worker is also started by the server outside the ordinary HTTP request flow.

Key security mechanisms include password hashing, JWT verification, role checks, resource ownership checks, and active doctor–patient assignment requirements for protected clinical operations.

Errors are handled centrally: service errors extend `ApiError` subclasses in `src/utils/apiErrors.js` and carry their HTTP status, and `apiErrorHandler` turns them into the standard `{ success: false, message }` response. Controllers contain only the success path (Express 5 forwards async errors).

## API Documentation

- **Interactive Swagger UI:** [http://localhost:3000/api-docs](http://localhost:3000/api-docs) (when the backend is running locally)
- **Detailed endpoint and workflow reference:** [docs/api/README.md](docs/api/README.md)
- **Postman collection:** [docs/api/postman/](docs/api/postman/) — import `HCMS.postman_collection.json` with `HCMS.postman_environment.json`, set `adminPassword` and `demoPassword`, run the **0. Sign in** folder, then any request. Every endpoint is grouped by role and checks its documented success status.
- **Frontend integration guide:** [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md)
- **Patient intake and care coordination requirements:** [docs/requirements/PATIENT_INTAKE_AND_CARE_COORDINATION.md](docs/requirements/PATIENT_INTAKE_AND_CARE_COORDINATION.md)

The OpenAPI document is written as JSDoc in `src/docs/swagger/` and built into `src/docs/openapi.json`; the Postman files are built from that JSON. After changing the docs run `npm run docs:build` and commit the result. `npm run docs:check`, a contract test, and CI fail while the generated files are out of date.

### Main API Groups

| Area | Base path |
| --- | --- |
| Authentication | `/api/auth` |
| Profiles | `/api/profile` |
| Administration | `/api/admin` |
| Patients | `/api/patient` |
| Doctors | `/api/doctor` |
| NGOs | `/api/ngo` |
| Emergency alerts | `/api/emergency-alerts` |
| Messaging | `/api/messages` |
| Notifications | `/api/notifications` |

Consult the detailed API reference for request bodies, responses, access rules, and endpoint-specific restrictions.

## Getting Started

### Prerequisites

- Node.js and npm
- MySQL
- Git

### 1. Clone and select the development branch

```bash
git clone https://github.com/ahalnaji002/HCMS-Backend.git
cd HCMS-Backend
git checkout develop
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure the environment

Create a local `.env` file using [`.env.example`](.env.example) as a reference. Typical development values include:

```dotenv
PORT=3000

DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=hcms_db

JWT_SECRET=replace_with_a_strong_private_secret
JWT_EXPIRES_IN=1h

ADMIN_EMAIL=admin@hcms.local
ADMIN_PASSWORD=replace_with_a_private_password

# Comma-separated frontend origins allowed by CORS (empty = local dev origins)
CORS_ORIGIN=
# Reverse-proxy hop count in production, so rate limits use the client IP
TRUST_PROXY=

# Email notifications (empty = send nothing), see "Email Notifications"
EMAIL_USER=
EMAIL_PASS=
APP_URL=
EMAIL_REDIRECT_TO=
```

Configure the additional `TEST_DB_*` values from `.env.example` before running tests. Rate limits can be tuned with the optional `RATE_LIMIT_*` variables (see the [API reference](docs/api/README.md#rate-limiting-and-http-security)). Do not commit real secrets, passwords, tokens, or your local `.env` file.

### 4. Prepare the development database

Create the configured development database if it does not exist:

```sql
CREATE DATABASE hcms_db;
```

Apply migrations:

```bash
npm run migrate
```

Run seeds when required by your local setup (creates the administrator and system settings):

```bash
npm run seed
```

For realistic demo data, see [Demo Data](#demo-data).

**Database safety:** Check your `DB_*` connection settings before running migrations or seeds. These commands operate on the configured development database.

### 5. Start the server

```bash
npm run dev
```

Or use:

```bash
npm start
```

The API listens on `http://localhost:3000` by default.

## Email Notifications

HCMS sends an email for these events only:

| Event | Recipients |
| --- | --- |
| A new emergency alert (public or patient) | Every active administrator |
| An administrator assigns an emergency alert | The assigned Doctor |
| An administrator assigns a patient to a Doctor, or reactivates the assignment | That Doctor |

The emails are in English, name the event and link to the site. They carry no patient data. They are sent after the change is saved; the request does not wait for the mail server, and a failure is only logged (no retry).

| Setting | Notes |
| --- | --- |
| `EMAIL_USER`, `EMAIL_PASS` | The sending Gmail account and its [app password](https://support.google.com/accounts/answer/185833) (needs 2-Step Verification). Leave either one empty to send nothing. |
| `APP_URL` | Address of the site the emails link to. Defaults to `http://localhost:5173`. |
| `EMAIL_REDIRECT_TO` | Optional, for demos: every email goes to this address instead of its recipient. |

Addresses ending in `.test` (the demo accounts) receive nothing unless `EMAIL_REDIRECT_TO` is set. To show the emails in a demo, set it to an inbox you can open and restart the server. With a redirect, an event with several recipients, such as a new alert with several administrators, delivers one copy per recipient to that inbox.

`npm test` blanks the mail settings, so tests never send.

## Production Deployment

Run with `NODE_ENV=production`, install with `npm ci --omit=dev`, and start with `npm start` (Node 22, see `engines`). The server refuses to start, and lists what is wrong, when any of these is missing:

| Setting | Notes |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Production database. |
| `DB_SSL_CA` or `DB_SSL=true` | TLS to managed MySQL. `DB_SSL_CA` is the provider's CA certificate as PEM text (`
` escapes allowed). |
| `JWT_SECRET` | At least 32 characters. Generate a new one for each deployment. |
| `JWT_EXPIRES_IN` | e.g. `1h`. |
| `CORS_ORIGIN` | The deployed frontend origin(s). |
| `TZ` | `Asia/Gaza`. Reminder times are wall-clock times in this zone, and every database session is set to the same UTC offset, so the host's own zone does not matter. |

Optional: `DB_POOL_MAX` (default 5), `TRUST_PROXY` (e.g. `1` behind the host's proxy), `API_PUBLIC_URL` (listed in Swagger UI), `ACCESS_LOG=off` (turns off the one-line request log: method, path without query, status, duration, user id).

To send [email notifications](#email-notifications), set `EMAIL_USER`, `EMAIL_PASS` and `APP_URL` (the deployed frontend address). Some hosts block outgoing SMTP, so check that a real email arrives after deploying.

Run `npx knex migrate:latest --env production` before the first start and after each release. The host's health check should use `GET /api/health`, which returns 503 when the database is unreachable. On `SIGTERM` the server stops the reminder worker, finishes in-flight requests and closes the database pool.

## Demo Data

For presentations, the demo video, and local manual testing, load realistic demo data after the administrator seed:

```bash
npm run seed
npm run seed:demo
```

If `EMAIL_USER` and `EMAIL_PASS` are set, set `EMAIL_REDIRECT_TO` before running `seed:demo`. The script creates emergency alerts, and the administrator's address (`admin@hcms.local` by default) is not under `.test`, so it would be emailed for real. See [Email Notifications](#email-notifications).

The script creates every record **through the real API** (running in-process on a local port), so all validation, authorization, and business rules apply, and notifications and activity logs are produced by the services. Dates are relative to the day the script runs, so appointments always include past and upcoming ones.

All demo accounts use the password `Demo@2026` and the `@demo.hcms.test` email domain:

| Role | Accounts | What they show |
| --- | --- | --- |
| Doctor | `dr.khaled`, `dr.sara`, `dr.mohammad`, `dr.reem`, `dr.yousef` | General, Emergency, Orthopedics, Rehabilitation; Dr. Khaled at capacity, Dr. Yousef unavailable |
| Doctor applicants | `dr.ahmad` (pending), `dr.nour` (rejected with reason) | Join-request review and applicant status on login |
| NGO | `ngo.amal`, `ngo.shifa`; `ngo.sanad` (pending) | Assistance review, approval, and resource allocation |
| Patient | `mahmoud`, `fatima`, `layla`, `omar`, `heba`, `sami`, `asmaa`, `rami` | Intakes in every state, multi-doctor care, treatment plans, reminders, messages |

Covered states: emergency alerts (pending, assigned, in progress, resolved, cancelled; public and patient), assistance requests (pending, under review, approved, rejected, completed), intakes (submitted, under review, doctor assigned), and intake correction requests (open and resolved).

The script refuses to run twice on the same database and refuses `NODE_ENV=production` unless `HCMS_ALLOW_DEMO_SEED=1` is set. To start again, recreate the database, then run `npm run migrate`, `npm run seed`, and `npm run seed:demo`.

## Testing & Quality

The automated suite is started with:

```bash
npm test
```

The `test` script runs `scripts/runIsolatedTests.js`, which creates a uniquely named **temporary MySQL schema**, applies migrations, executes tests, and removes only that temporary schema afterward.

Important safeguards:

- `TEST_DB_NAME` must be `hcms_test_db` and must differ from `DB_NAME`.
- The isolated test runner permits only a local test database host.
- The test MySQL account needs permissions to create and drop the temporary schema.
- Do not point test settings at a shared or development database.

Test layout:

- `test/integration/*.test.js` — API integration tests, one file per module (assignments, treatment plans, emergency alerts, assistance requests, messaging, and so on). Files run one at a time because they share the temporary schema.
- `test/helpers/integrationHarness.js` — shared fixtures, database safety checks, and the per-file lifecycle hooks (`registerIntegrationHooks()`).
- `test/*.test.js` — unit and contract tests that need no database (validators, Swagger contract, error handling, security middleware).

Run one file with `npm test -- test/integration/12-emergency-alerts.test.js`.

Coverage: `npm run test:coverage` prints line, branch, and function coverage for `src/` using the Node.js built-in test coverage, and fails below 90% lines, 85% branches, or 90% functions.

Continuous integration: every push and pull request to `develop` or `main` runs the full suite with coverage against a MySQL service container, plus a generated-docs check and a production dependency audit (`.github/workflows/ci.yml`).

Dependencies: `npm audit --omit=dev` reports no vulnerabilities. `swagger-jsdoc` (which pulls in older `glob`/`minimatch`) is a dev dependency used only by `npm run docs:build`, and the remaining moderate advisories (`swagger-jsdoc`'s chain, `nodemon`) are in dev tools that never run in production.

Backend automated tests do not, by themselves, establish that complete frontend user journeys have been tested end to end.

## Project Structure

A concise view of the main directories and entry points:

```text
HCMS-Backend/
├── .github/
│   └── workflows/ci.yml
├── database/
│   ├── migrations/
│   └── seeds/
├── docs/
│   ├── api/
│   └── requirements/
├── scripts/
│   ├── runIsolatedTests.js
│   └── seedDemoData.js
├── src/
│   ├── config/
│   ├── controllers/
│   ├── middleware/
│   ├── models/
│   ├── routes/
│   ├── services/
│   ├── utils/
│   ├── workers/
│   │   └── reminderWorker.js
│   ├── app.js
│   └── server.js
├── test/
│   ├── helpers/
│   └── integration/
├── .env.example
├── knexfile.js
├── package.json
├── FRONTEND_INTEGRATION.md
└── README.md
```

This tree highlights the main components; it is not an exhaustive file listing.

## Related Repository

The React-based client is maintained separately:

**[HCMS Frontend](https://github.com/ahalnaji002/HCMS-Frontend)**

---

Developed collaboratively as a Computer Engineering graduation project.
