<div align="center">

# 🛡️ PeopleCore — DataPollex Enterprise HRMS

> **Single-Company Human Resource Management System (`DP-PC-SRS-001 v1.0`)**  
> Built for end-to-end HR operations across **Employee Lifecycle, Biometric Attendance, Leave Ledger, Segregated Payroll, Approvals Inbox, Audit Logs, and Release 2 Talent Modules** — localized for **Bangladesh (`Asia/Dhaka` · `UTC+6`)**.

[![Next.js 16](https://img.shields.io/badge/Next.js-16.5-0051d5?style=for-the-badge&logo=next.js)](https://nextjs.org/)
[![React 19](https://img.shields.io/badge/React-19.3-0b1c30?style=for-the-badge&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-0051d5?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org/)
[![Express 5](https://img.shields.io/badge/Express-5.3-0b1c30?style=for-the-badge&logo=express)](https://expressjs.com/)
[![MongoDB Atlas](https://img.shields.io/badge/MongoDB-Mongoose_9.13-15803d?style=for-the-badge&logo=mongodb)](https://mongoosejs.com/)

<img src="./docs/peoplecore.jpg" alt="PeopleCore Preview" width="100%" style="border-radius: 12px; margin: 20px 0;" />

[🔑 **Login Credentials**](#-demo-login-credentials) • [⚡ **Quickstart**](#-quickstart-local-development) • [☁️ **Production Deploy**](#%EF%B8%8F-production-deployment-vercel--render--atlas) • [🏗️ **Architecture**](#%EF%B8%8F-technical-stack--architecture) • [📋 **SRS Coverage**](#-srs-coverage-dp-pc-srs-001-v10)

</div>

---

## 💡 Why PeopleCore? (Operational & Security Impact)

Spreadsheets and fragmented HR tools break down on payroll compliance, auditability, and role privacy. PeopleCore unifies daily HR operations with strict enterprise controls.

### 👥 For Employees & Managers (Self-Service & Speed)
- **Server-Time Attendance (`UTC+6`):** Tamper-resistant web check-in/out using server timestamps, flexible/fixed/overnight shift awareness, and missed-punch correction workflows.
- **Ledger-Backed Leave:** Real-time balances for Annual, Sick, Casual, and Unpaid leave with full-day, half-day, and hourly requests excluding weekends and scoped holidays.
- **Instant Payslips & HR Letters:** Self-service access to published payslips and verified official letters (`DP-LTR-YYYY-NNNN`).
- **24h SLA Approvals Inbox:** Unified manager and HR review queue with active delegation support.

### 🏢 For HR, Payroll & Governance (Compliance & Zero Trust)
- **Strict Segregation of Duties (`FR-PAY-14`, `BR-06`):** Payroll preparers cannot approve or lock their own payroll runs—independent Finance sign-off is enforced server-side.
- **Zero-Trust Access & Privacy:** Argon2id password hashing, sliding `httpOnly` `SameSite=Strict` session cookies, `X-Requested-With` CSRF protection, RBAC + record-level scoping, and AES-256-GCM encryption for bank accounts & TINs.
- **Secure Private Document Vault:** `PDF`, `PNG`, `JPG`, `DOCX` uploads (≤ 10 MB) validated via magic bytes, stored outside web root, and streamed only through permission-checked endpoints.
- **Immutable Audit Trail:** Append-only logging across authentication, role changes, employee lifecycle, payroll state transitions, and access denials.

---

## 🔑 Demo Login Credentials

> **Security Policy (`FR-AUTH-01`, `FR-AUTH-07`):** Public self-signup and Google SSO are disabled. Accounts are provisioned by administrators and activated via single-use `/activate?token=...` links.

**Default Password for all seeded accounts:** `PeopleCore#2026` *(configured via `SEED_PASSWORD` in `server/.env`)*

| Role / Persona | Email | Password | Access Scope & Best Used For |
| --- | --- | --- | --- |
| **Master Admin** | `masteradmin@datapollex.com` | `PeopleCore#2026` | All 7 RBAC roles — full access across every module |
| **HR Admin** | `hr@datapollex.com` | `PeopleCore#2026` | HR master data, org chart, attendance, leave, letters |
| **HR + Payroll Officer** | `nadia.rahman@datapollex.com` | `PeopleCore#2026` | Payroll preparation, HR operations & manager inbox |
| **Finance Approver** | `meera.sen@datapollex.com` | `PeopleCore#2026` | Independent payroll approval, locking & finance sign-off |
| **Engineering Manager** | `tariq.hassan@datapollex.com` | `PeopleCore#2026` | Scoped team approvals & department records |
| **Executive Manager** | `zayed.chowdhury@datapollex.com` | `PeopleCore#2026` | Executive org root & leadership approvals |
| **Employee (Probation)** | `farah.chowdhury@datapollex.com` | `PeopleCore#2026` | Employee self-service (probation, missing bank exception) |
| **Employee (Night Shift)** | `imran.kabir@datapollex.com` | `PeopleCore#2026` | Employee self-service (overnight shift & overtime) |
| **System Admin** | `admin@datapollex.com` | `PeopleCore#2026` | RBAC matrix, user provisioning, system health (no salary edits) |
| **Auditor** | `auditor@datapollex.com` | `PeopleCore#2026` | Read-only reports & immutable audit log inspection |

> 📌 **Payroll Testing Tip (`FR-PAY-14`):** `PR-2026-12` is prepared by **Nadia** (`nadia.rahman@datapollex.com`) and cannot be self-approved. Sign in as **Meera** (`meera.sen@datapollex.com`) to approve and lock the run.

---

## 🏗️ Technical Stack & Architecture

| Layer | Technologies & Tools |
| --- | --- |
| **Frontend Client** | Next.js 16.5 (App Router), React 19.3, TypeScript 7.0, Lucide Icons, Custom CSS Design System |
| **Backend Server** | Node.js 20.9+, Express 5.3 (ESM TypeScript), Argon2id, JWT (`httpOnly` cookies), Zod, Helmet |
| **Database & Storage** | MongoDB Atlas / Mongoose 9.13 (Replica Set transactions), AES-256-GCM field encryption, Local Private File Vault |

### 📁 Repository Structure

```text
PeopleCore/
├── client/src/
│   ├── app/(auth)/        # Public auth routes (/login, /activate, /forgot-password, /reset-password)
│   ├── app/(app)/         # Authenticated workspace routes (/, /organization, /employees, /attendance, /leave, /payroll, /approvals, /reports, /recruitment, /performance, /training, /assets)
│   ├── views/             # Feature page modules mapped 1-to-1 with Figma & SRS
│   ├── components/        # Responsive shell Layout, AuthFrame, EmployeeDocs, shared UI primitives
│   └── lib/               # Fetch API wrapper (CSRF header + cookies), Auth context, Asia/Dhaka formatters
├── server/src/
│   ├── config/            # DB connector (Atlas URI or embedded rs0), RBAC permissions, notification catalog
│   ├── middleware/        # Sliding JWT cookie auth, CSRF custom-header guard, RBAC & record scoping
│   ├── models/            # Mongoose schemas (Employee, Attendance, Leave, Payroll, Workflow, AuditLog, Org, Letter, User, Release2)
│   ├── routes/            # Modular Express 5 REST routers
│   ├── services/          # Business engines (payroll, leave, attendance, approvals, letters, alerts, storage)
│   └── utils/             # Audit logger, AES-256-GCM crypto, company-timezone dates, CSV/HTML helpers
└── server/test/           # Automated integration & security test suite (node:test + supertest)
```

---

## ⚡ Quickstart (Local Development)

For local development, if `MONGO_URI` in `server/.env` is left empty, the server automatically starts an embedded MongoDB replica set (`mongodb-memory-server`) with transactions and demo seed data ready out of the box.

### Prerequisites
- **Node.js 20.9+**
- Optional (for persistent storage): **MongoDB Atlas** or a native **MongoDB 7+ replica set (`rs0`)**

### 1. Start the Backend API (`http://localhost:5000`)

```bash
cd server
cp .env.example .env
npm install
npm run dev
```

When `MONGO_URI` is empty and `SEED_ON_START=true`, the server boots an embedded replica set, seeds all 10 accounts and demo data, and listens on `http://localhost:5000`.

### 2. Start the Frontend Client (`http://localhost:5173`)

```bash
cd client
npm install
npm run dev
```

Open **`http://localhost:5173`** — Next.js proxies all `/api/*` requests to `API_ORIGIN` (default `http://localhost:5000`).

### 3. Persistent Database Mode (Optional)

Set `MONGO_URI` in `server/.env` to your MongoDB Atlas URI or local replica-set URI, generate strong secrets, and seed manually if needed:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
npm --prefix server run seed
```

---

## ☁️ Production Deployment (Vercel + Render + Atlas)

### Backend (`server/` on Render)
- **Root Directory:** `server`
- **Build Command:** `npm install --include=dev && npm run build`
- **Start Command:** `npm start`
- **Health Check:** `/api/health` (`https://peoplecore-iwl9.onrender.com/api/health`)
- **Required Environment Variables:**
  - `NODE_ENV=production`
  - `MONGO_URI=<your-mongodb-atlas-uri-with-db-name>`
  - `CLIENT_URL=<your-vercel-url-without-trailing-slash>`
  - `JWT_SECRET=<64-char-hex>`
  - `ENCRYPTION_KEY=<64-char-hex>`
  - `COMPANY_TZ=Asia/Dhaka`
  - `COMPANY_UTC_OFFSET=+06:00`
  - `SEED_ON_START=true` *(set to `false` after initial seed)*
  - `SEED_PASSWORD=PeopleCore#2026` *(no surrounding quotes)*

### Frontend (`client/` on Vercel)
- **Root Directory:** `client`
- **Framework Preset:** `Next.js`
- **Required Environment Variable:**
  - `API_ORIGIN=https://peoplecore-iwl9.onrender.com` *(no trailing slash; **redeploy** after adding/updating so Next.js `rewrites()` picks it up at build time)*

---

## 📋 SRS Coverage (`DP-PC-SRS-001 v1.0`)

### Release 1 (Core HRMS)
- **Authentication & Access Control (`AUTH`):** Argon2id hashing, sliding `httpOnly` `SameSite=Strict` cookies, `X-Requested-With` CSRF guard, IP rate limiting + lockout, single-use reset/activation tokens, `logout-all`, RBAC matrix + record scoping, self-approval prevention (`FR-AUTH-09`), and admin provisioning (`FR-AUTH-04`, `FR-AUTH-07`).
- **Organization (`ORG`):** Branches, departments, grades, designations, cycle-validated org chart, and versioned company policy settings (`Asia/Dhaka` / `UTC+6`).
- **Employee Lifecycle & Documents (`EMP`):** Directory search/filter/export, transactional CSV import with preview, lifecycle transitions (`preboarding → probation → active → notice → exited → archived`), effective-dated job history, AES-256-GCM encrypted + masked bank/TIN fields, private file storage with AV hook, onboarding/exit clearance, and versioned HR letters (`DP-LTR-YYYY-NNNN`).
- **Attendance & Shifts (`ATT`):** Server-timestamp check-in/out, biometric CSV import with deduplication, fixed/flexible/overnight shifts, grace/half-day/overtime derivation, and missed-punch correction workflow.
- **Leave & Holidays (`LEV`):** Ledger-backed balances, full-day/half-day/hourly applications, working-day calculation excluding weekends & scoped holidays, multi-step Manager → HR routing, balance-restoring cancellations, team calendar, and accrual/carry-forward reconciliation.
- **Payroll & Payslips (`PAY`):** Controlled workflow (`draft → calculated → review → pending_approval → approved → locked` / `cancelled`), preparer/approver segregation, proration, approved overtime, unpaid leave, loans/advances, exception flags, bank & journal CSV exports with checksums, and employee payslips.
- **Approvals, Notifications, Reports & Audit (`APR`, `NOT`, `REP`, `AUD`, `ADM`):** Consolidated inbox with 24h SLA & delegation, policy acknowledgments, notification preferences, versioned templates, email retry worker, 6h milestone alert scheduler, scoped CSV/HTML reports, append-only audit log, and system health.

### Release 2 (Extended Modules)
- **Recruitment (ATS):** Job requisitions, candidate pipeline, and one-click conversion to employee (`FR-REC-01`).
- **Performance:** Appraisal cycles & employee reviews (`FR-PER-01`).
- **Training:** Training courses & enrollment tracking (`FR-TRN-01`).
- **Assets:** Asset inventory, assignments, returns & exit clearance tracking (`FR-AST-01`).

---

## 🧪 Verification & Security Notes

```bash
# Type-check & production build
npm --prefix server run typecheck
npm --prefix server run build
npm --prefix client run typecheck
npm --prefix client run build

# Automated test suite (uses embedded replica set by default, or MONGO_URI_TEST)
npm --prefix server test
```

- **Private Uploads (`UPLOAD_DIR`):** Defaults to `server/uploads` with randomized keys and `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`. `server/src/services/storage.ts` exposes `setScanner()` for ClamAV/AV integration (default checks EICAR signature).
- **Pending Stakeholder Decisions (`OD-01` – `OD-14`):** MFA provider (`OD-10`), final bank/accounting CSV column specs (`OD-01`, `OD-07`, `IF-ACCT-01`), native PDF/XLSX export (`FR-EMP-06`, `FR-REP-02`), and transactional SMTP/AV provider (`IF-EMAIL-01`, `OD-14`).

---

<div align="center">
  <p>Built by <a href="https://github.com/Developer-Moy"><b>Developer-Moy</b></a> &amp; Team PeopleCore</p>
  <p>DataPollex Human Resource Management System · <b>DP-PC-SRS-001 v1.0</b></p>
</div>
