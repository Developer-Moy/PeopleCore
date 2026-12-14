import { Router } from 'express';
import { z } from 'zod';
import { Requisition, Candidate, AppraisalCycle, Course, Asset } from '../models/Release2.js';
import Employee from '../models/Employee.js';
import { authorize } from '../middleware/auth.js';
import { asyncHandler, validate, notFound, badRequest } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { fullName, type PersonRef, type TitledRef } from '../types/refs.js';

// Release 2 modules (outside Release 1 acceptance).
const router = Router();

router.get(
  '/recruitment',
  authorize('r2.read'),
  asyncHandler(async (req, res) => {
    const [requisitions, candidates] = await Promise.all([Requisition.find().lean(), Candidate.find({ stage: { $ne: 'rejected' } }).populate<{ requisition: TitledRef | null }>('requisition', 'title').lean()]);
    const stage = (s: string) => candidates.filter((c) => c.stage === s);
    res.json({
      counts: { all: candidates.length, screening: stage('screening').length, interviews: stage('interview').length, offers: stage('offer').length, ready: stage('ready_to_convert').length, openRoles: requisitions.filter((r) => r.status !== 'closed').reduce((s, r) => s + r.headcount, 0) },
      requisitions,
      pipeline: ['screening', 'interview', 'offer', 'ready_to_convert'].map((s) => ({ stage: s, candidates: stage(s).map((c) => ({ id: c._id, name: c.name, role: c.requisition?.title, fitScore: c.fitScore, interviewAt: c.interviewAt, offerVersion: c.offerVersion, offerAcceptedOn: c.offerAcceptedOn })) })),
    });
  })
);

router.post(
  '/recruitment/requisitions',
  authorize('r2.manage'),
  asyncHandler(async (req, res) => {
    const b = validate(z.object({ title: z.string().min(2, 'Required'), headcount: z.number().int().min(1).default(1), department: z.string().optional() }), req.body);
    const r = await Requisition.create({ ...b, requestedBy: req.user.email });
    await audit(req, { action: 'r2.requisition_created', category: 'r2', entity: 'Requisition', entityId: r._id, after: b });
    res.status(201).json(r);
  })
);

// Candidate-to-employee conversion creates a preboarding record (FR-REC-01).
router.post(
  '/recruitment/candidates/:id/convert',
  authorize('r2.manage', 'employee.write'),
  asyncHandler(async (req, res) => {
    const c = await Candidate.findById(req.params.id).populate<{ requisition: TitledRef | null }>('requisition');
    if (!c) throw notFound();
    if (c.stage !== 'ready_to_convert') throw badRequest('Only candidates who accepted an offer can be converted');
    const last = await Employee.findOne({}, 'employeeId').sort({ employeeId: -1 }).lean();
    const nextId = `DP-EMP-${String(Number(last?.employeeId?.slice(7) || 0) + 1).padStart(4, '0')}`;
    const [first = c.name, ...rest] = c.name.split(' ');
    const joinDate = c.offerAcceptedOn || new Date();
    const emp = await Employee.create({
      employeeId: nextId,
      firstName: first,
      lastName: rest.join(' ') || '-',
      email: c.email || `${first.toLowerCase()}.${nextId.toLowerCase()}@datapollex.com`,
      designation: c.requisition?.title,
      department: c.requisition?.department,
      status: 'preboarding',
      joinDate,
      jobHistory: [{ event: 'hire', title: c.requisition?.title, designation: c.requisition?.title, effectiveFrom: joinDate, approvedBy: req.user.email, note: 'Converted from ATS' }],
    });
    c.stage = 'hired';
    c.convertedEmployee = emp._id;
    await c.save();
    await audit(req, { action: 'r2.candidate_converted', category: 'r2', entity: 'Employee', entityId: emp._id, after: { candidate: c.name, employeeId: nextId } });
    res.json({ employeeId: emp._id, code: nextId });
  })
);

router.get(
  '/performance',
  authorize('r2.read'),
  asyncHandler(async (req, res) => {
    const [cycles, courses, assets] = await Promise.all([AppraisalCycle.find().sort({ year: -1 }).lean(), Course.find().lean(), Asset.find().lean()]);
    const current = cycles.find((c) => c.status !== 'locked');
    res.json({
      counts: { appraisals: cycles.reduce((s, c) => s + (c.completedReviews || 0), 0), training: courses.length, assets: assets.length },
      completion: current?.managerReviewPct ?? 0,
      activeCourses: courses.filter((c) => c.status !== 'completed').length,
      assignedAssets: assets.filter((a) => a.status === 'assigned').length,
      pendingClearances: assets.filter((a) => a.status === 'return_pending').length,
      cycles,
    });
  })
);

router.get(
  '/training',
  authorize('r2.read'),
  asyncHandler(async (req, res) => {
    const courses = await Course.find().sort({ scheduledAt: 1 }).lean();
    const now = new Date();
    const seats = courses.reduce((s, c) => s + (c.enrollments?.length || c.targetCount || 0), 0);
    const completed = courses.reduce((s, c) => s + (c.enrollments?.filter((e) => e.completed).length || 0), 0);
    res.json({
      counts: { all: courses.length, mandatory: courses.filter((c) => c.mandatory).length, upcoming: courses.filter((c) => !!c.scheduledAt && c.scheduledAt > now).length, completed: courses.filter((c) => c.status === 'completed').length },
      seats,
      completionRate: seats ? Math.round((completed / seats) * 100) : 0,
      overdue: courses.filter((c) => c.mandatory && c.status !== 'completed' && !!c.scheduledAt && c.scheduledAt < now).reduce((s, c) => s + (c.enrollments?.filter((e) => !e.completed).length || 0), 0),
      courses: courses.map((c) => ({ id: c._id, title: c.title, mandatory: c.mandatory, scheduledAt: c.scheduledAt, status: c.status, enrolled: c.enrollments?.length || c.targetCount || 0, completed: c.enrollments?.filter((e) => e.completed).length || 0, attended: c.enrollments?.filter((e) => e.attended).length || 0 })),
    });
  })
);

router.post(
  '/training/courses',
  authorize('r2.manage'),
  asyncHandler(async (req, res) => {
    const b = validate(z.object({ title: z.string().min(2, 'Required'), scheduledAt: z.string().min(1, 'Required'), mandatory: z.boolean().default(false), targetCount: z.number().int().min(0).optional() }), req.body);
    const c = await Course.create({ ...b, scheduledAt: new Date(b.scheduledAt) });
    await audit(req, { action: 'r2.course_scheduled', category: 'r2', entity: 'Course', entityId: c._id, after: b });
    res.status(201).json(c);
  })
);

router.get(
  '/assets',
  authorize('r2.read'),
  asyncHandler(async (req, res) => {
    const assets = await Asset.find().populate<{ assignedTo: PersonRef | null }>('assignedTo', 'firstName lastName status').sort({ tag: 1 }).lean();
    const count = (s: string) => assets.filter((a) => a.status === s).length;
    res.json({
      counts: { all: assets.length, assigned: count('assigned'), inStock: count('in_stock'), maintenance: count('maintenance'), clearance: count('return_pending') },
      assets: assets.map((a) => ({ id: a._id, tag: a.tag, item: a.item, status: a.status, location: a.location, assignedTo: a.assignedTo && { id: a.assignedTo._id, name: fullName(a.assignedTo), status: a.assignedTo.status } })),
    });
  })
);

router.post(
  '/assets/:id/:action',
  authorize('r2.manage'),
  asyncHandler(async (req, res) => {
    const asset = await Asset.findById(req.params.id);
    if (!asset) throw notFound();
    const { action } = req.params;
    if (action === 'assign') {
      const { employee } = validate(z.object({ employee: z.string().min(1, 'Select an employee') }), req.body);
      if (asset.status !== 'in_stock') throw badRequest('Only in-stock assets can be assigned');
      asset.set('assignedTo', employee);
      asset.status = 'assigned';
    } else if (action === 'return') {
      if (!['assigned', 'return_pending'].includes(asset.status)) throw badRequest('Asset is not assigned');
      asset.history.push({ at: new Date(), action: 'returned', employee: asset.assignedTo });
      asset.assignedTo = undefined;
      asset.status = 'in_stock';
    } else if (action === 'maintenance') {
      asset.status = 'maintenance';
    } else throw notFound('Unknown action');
    if (action !== 'return') asset.history.push({ at: new Date(), action, employee: asset.assignedTo });
    await asset.save();
    await audit(req, { action: `r2.asset_${action}`, category: 'r2', entity: 'Asset', entityId: asset._id });
    res.json(asset);
  })
);

export default router;
