import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { authenticate, requireCsrfHeader } from './middleware/auth.js';
import { HttpError } from './utils/http.js';
import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import orgRoutes from './routes/org.js';
import employeeRoutes from './routes/employees.js';
import attendanceRoutes from './routes/attendance.js';
import leaveRoutes from './routes/leave.js';
import payrollRoutes from './routes/payroll.js';
import approvalRoutes from './routes/approvals.js';
import reportRoutes from './routes/reports.js';
import adminRoutes from './routes/admin.js';
import release2Routes from './routes/release2.js';
import letterRoutes from './routes/letters.js';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:5173', credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use('/api', requireCsrfHeader);

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);

// Everything below requires a session; each route enforces its own permissions.
app.use('/api', authenticate);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/org', orgRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/leave', leaveRoutes);
app.use('/api/payroll', payrollRoutes);
app.use('/api/approvals', approvalRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/r2', release2Routes);
app.use('/api/letters', letterRoutes);

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Express recognises error middleware by its four parameters.
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, fields: err.details });
  const e = err as { code?: string | number; name?: string } | null;
  if (e?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File is larger than the 10 MB limit' });
  if (e?.code === 11000) return res.status(409).json({ error: 'A record with these details already exists' });
  if (e?.name === 'CastError') return res.status(400).json({ error: 'Invalid identifier' });
  console.error('[error]', err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

export default app;
