# DataPollex PeopleCore HRMS

Single-company Human Resource Management System implementing **DP-PC-SRS-001 v1.0** (`MongoDB · Express 5 · Next.js 16 · TypeScript`).

- `server/` — Node.js + Express 5 + Mongoose REST API (strict ESM TypeScript)
- `client/` — Next.js 16 App Router + TypeScript web application

---

## Quick Start

For local development, the server automatically starts an embedded MongoDB replica set (`mongodb-memory-server`) whenever `MONGO_URI` in `server/.env` is empty. Transactions for bulk employee import and payroll runs work out of the box.

### Prerequisites
- **Node.js 20.9+** (required by Next.js 16)
- Optional (for persistent storage): **MongoDB Atlas** or a native **MongoDB 7+ replica set (`rs0`)**

### 1. Start the API server (`http://localhost:5000`)

```bash
cd server
cp .env.example .env   # Already pre-configured for embedded DB + auto-seed on start
npm install
npm run dev
```

When `MONGO_URI` is empty and `SEED_ON_START=true`, the server boots an embedded replica set, seeds all demo records, and listens on `http://localhost:5000`.

### 2. Start the web client (`http://localhost:5173`)

```bash
cd client
npm install
npm run dev
```

Open **`http://localhost:5173`**. Next.js proxies `/api/*` requests to `API_ORIGIN` (default `http://localhost:5000`).

---

## Persistent Database Mode (Optional: MongoDB Atlas or Native `mongod`)

To persist data across restarts instead of using the embedded in-memory replica set, set `MONGO_URI` in `server/.env` to a MongoDB Atlas cluster or a local `mongod --replSet rs0` instance:

```env
MONGO_URI=mongodb://localhost:27017/peoplecore?replicaSet=rs0&directConnection=true
JWT_SECRET=<64-char-hex>
ENCRYPTION_KEY=<64-char-hex>
```

Generate secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

To seed an empty persistent database manually:

```bash
npm --prefix server run seed
```

---

## Seeded Accounts

All seeded accounts use `SEED_PASSWORD` from `server/.env` (default in `.env.example`: `PeopleCore#2026`). Public self-registration and Google SSO are disabled (`FR-AUTH-01`, `FR-AUTH-07`); new accounts are provisioned by administrators and activated via single-use `/activate?token=...` links.

| Email | Role(s) | Primary Use |
|---|---|---|
| `masteradmin@datapollex.com` | Master Admin (all 7 RBAC roles) | Full system access across all modules |
| `hr@datapollex.com` | HR Admin, Manager, Employee | HR master data, org, leave, attendance, letters |
| `nadia.rahman@datapollex.com` | HR Admin, Payroll Officer, Manager, Employee | Payroll preparation & HR operations |
| `meera.sen@datapollex.com` | Finance Approver, Manager, Employee | Independent payroll approval & locking |
| `tariq.hassan@datapollex.com` | Department Manager, Employee | Scoped team approvals & records |
| `zayed.chowdhury@datapollex.com` | Department Manager, Employee | Executive org root |
| `farah.chowdhury@datapollex.com` | Employee | Employee self-service (probation, missing bank flag) |
| `imran.kabir@datapollex.com` | Employee | Employee self-service (overnight shift) |
| `admin@datapollex.com` | System Administrator | RBAC, user provisioning, system health (no salary edit) |
| `auditor@datapollex.com` | Management / Auditor | Read-only reports & immutable audit log |

> **Segregation of Duties (`FR-PAY-14`, `BR-06`):** `PR-2026-12` is prepared by Nadia and cannot be approved or locked by the preparer. Sign in as **Meera** (`meera.sen@datapollex.com`) to approve and lock it.

---

## Architecture & Module Map

```text
peoplecore-next/
├── client/src/
│   ├── app/(auth)/        # Public auth routes (/login, /activate, /forgot-password, /reset-password)
│   ├── app/(app)/         # Authenticated workspace routes
│   ├── views/             # Page views (Dashboard, Organization, Employees, Attendance, Leave, Payroll, Approvals, Reports, Release2)
│   ├── components/        # Layout shell, AuthFrame, EmployeeDocs, shared UI primitives
│   └── lib/               # API client (CSRF header + cookie session), auth context, Asia/Dhaka formatters
├── server/src/
│   ├── config/            # DB connection (URI or embedded rs0), RBAC matrix, notification catalog
│   ├── middleware/        # Sliding JWT cookie auth, CSRF custom-header guard, RBAC & record-scope enforcement
│   ├── models/            # Mongoose schemas (Employee, Attendance, Leave, Payroll, Workflow, AuditLog, Org, Letter, User, Release2)
│   ├── routes/            # Express 5 routers per module
│   ├── services/          # Business logic (payroll, leave, attendance, approvals, letters, alerts, private file storage)
│   └── utils/             # Audit logger, AES-256-GCM field encryption, company-timezone dates, CSV/HTML helpers
└── server/test/           # Integration & security test suite (node:test + supertest)
```

---

## SRS Coverage (`DP-PC-SRS-001 v1.0`)

### Release 1
- **Authentication & Access Control (`AUTH`):** Argon2id password hashing, sliding `httpOnly` `SameSite=Strict` session cookies, `X-Requested-With` CSRF guard, per-IP rate limiting + account lockout, single-use reset/activation tokens, `logout-all` session revocation, server-side RBAC matrix + record scoping, self-approval prevention (`FR-AUTH-09`), and admin user provisioning/role assignment/suspension/deactivation (`FR-AUTH-04`, `FR-AUTH-07`).
- **Organization (`ORG`):** Branches, departments, grades, designations, scoped org chart with cycle/self-report validation, and versioned company policy settings (`Asia/Dhaka` / `UTC+6`).
- **Employee Lifecycle & Documents (`EMP`):** Directory search/filter/export, bulk CSV import with preview, row validation and transactional commit, lifecycle transitions (`preboarding → probation → active → notice → exited → archived`), effective-dated job history, encrypted + masked bank/TIN fields, private file storage (`PDF`, `PNG`, `JPG`, `DOCX` ≤ 10 MB with magic-byte inspection & `setScanner()` AV hook), onboarding/exit clearance checklists with evidence & final settlement tracking, and versioned HR letters (`DP-LTR-YYYY-NNNN`).
- **Attendance & Shifts (`ATT`):** Server-timestamp web check-in/out, biometric CSV import with deduplication, fixed/flexible/overnight shifts, grace/half-day/overtime derivation, and missed-punch correction workflow.
- **Leave & Holidays (`LEV`):** Ledger-backed balances, full-day/half-day/hourly applications, working-day calculation excluding weekends & scoped holidays, multi-step manager → HR routing, cancellation with balance restoration, team calendar, and idempotent accrual & year-end carry-forward reconciliation.
- **Payroll & Payslips (`PAY`):** Controlled states (`draft → calculated → review → pending_approval → approved → locked` + `cancelled`), strict preparer/approver segregation of duties, proration, approved overtime, unpaid leave, loans/advances management, exception flags, bank file & accounting journal CSV exports with checksums, and employee payslips.
- **Approvals, Notifications, Reporting & Audit (`APR`, `NOT`, `REP`, `AUD`, `ADM`):** Consolidated inbox with 24h SLA tracking and delegation, policy announcement acknowledgments, per-user notification preferences (mandatory notices enforced), versioned templates, email retry worker, 6-hour milestone alert scheduler, scoped reports (`headcount`, `payroll_register`, `attendance_leave`, `approval_status`) exported as CSV or printable HTML, append-only audit log, RBAC matrix, and system health.

### Release 2 (Outside Release 1 Acceptance)
- Recruitment pipeline with candidate-to-employee conversion (`FR-REC-01`)
- Appraisal cycles (`FR-PER-01`)
- Training courses & enrollments (`FR-TRN-01`)
- Asset inventory, assignment, returns & exit clearance (`FR-AST-01`)

---

## Verification Commands

```bash
# Type-check & production build
npm --prefix server run typecheck
npm --prefix server run build
npm --prefix client run typecheck
npm --prefix client run build

# Automated test suite (50 tests; uses embedded replica set by default, or MONGO_URI_TEST if set)
npm --prefix server test
```

---

## File Storage & Security Notes
- Uploaded documents are stored outside web root under `UPLOAD_DIR` (default `server/uploads`) with random keys and streamed only through permission-checked, audited endpoints (`X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`).
- `server/src/services/storage.ts` exposes `setScanner()` for integrating ClamAV or an equivalent AV engine (the default scanner checks for the EICAR signature).
- In production, set `NODE_ENV=production`, strong `JWT_SECRET` and `ENCRYPTION_KEY`, HTTPS/TLS termination, and volume-level encryption on MongoDB and `UPLOAD_DIR`.

---

## Pending Stakeholder Decisions (`OD-01` – `OD-14`)
- **MFA & Enterprise SSO (`OD-10`):** MFA UI placeholder is in place; method and mandatory role list await security sign-off.
- **Jurisdiction Tax Rules, Bank Layout & Accounting Mapping (`OD-01`, `OD-07`, `IF-ACCT-01`):** Placeholder salary-structure tax component and generic CSV formats are used until bank/accounting specs are finalized.
- **XLSX & Native PDF (`FR-EMP-06`, `FR-REP-02`):** CSV and CSP-hardened printable HTML (`window.print()`) are currently implemented.
- **Transactional Email & Malware Scanner (`IF-EMAIL-01`, `OD-14`):** Dev mode logs links to the server console and uses the built-in `setScanner()` hook.
