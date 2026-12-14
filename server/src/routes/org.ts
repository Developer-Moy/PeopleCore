import { Router } from 'express';
import { z } from 'zod';
import { OrgUnit, Setting, DEFAULT_SETTINGS, getSetting, type SettingKey, type Settings } from '../models/Org.js';
import { fullName, type NamedRef, type PersonRef } from '../types/refs.js';

const EDITABLE_SETTINGS: SettingKey[] = ['company', 'workweek', 'attendance', 'payroll'];
import Employee from '../models/Employee.js';
import { authorize, employeeScope } from '../middleware/auth.js';
import { asyncHandler, validate, notFound, conflict } from '../utils/http.js';
import { audit } from '../utils/audit.js';

const router = Router();

router.get(
  '/summary',
  authorize('org.read'),
  asyncHandler(async (req, res) => {
    const counts = await OrgUnit.aggregate([{ $match: { active: true } }, { $group: { _id: '$type', n: { $sum: 1 } } }]);
    const by = Object.fromEntries(counts.map((c) => [c._id, c.n]));
    const company = await getSetting('company');
    const payroll = await getSetting('payroll');
    res.json({
      branches: by.branch || 0,
      departments: by.department || 0,
      grades: by.grade || 0,
      designations: by.designation || 0,
      total: counts.reduce((s, c) => s + c.n, 0),
      company,
      policyVersion: payroll.version,
    });
  })
);

router.get(
  '/units',
  authorize('org.read'),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = { active: true };
    if (req.query.type) filter.type = req.query.type;
    const units = await OrgUnit.find(filter).populate<{ head: PersonRef | null }>('head', 'firstName lastName').populate<{ parent: NamedRef | null }>('parent', 'name').sort({ type: 1, name: 1 }).lean();
    type Count = { _id: unknown; n: number };
    const headcounts = await Employee.aggregate<{ department: Count[]; branch: Count[] }>([
      { $match: { status: { $in: ['probation', 'active', 'notice'] } } },
      { $facet: { department: [{ $group: { _id: '$department', n: { $sum: 1 } } }], branch: [{ $group: { _id: '$branch', n: { $sum: 1 } } }] } },
    ]);
    const hc = new Map([...(headcounts[0]?.department ?? []), ...(headcounts[0]?.branch ?? [])].map((x) => [String(x._id), x.n]));
    res.json(
      units.map((u) => ({
        id: u._id,
        type: u.type,
        code: u.code,
        name: u.name,
        description: u.description,
        timezone: u.timezone,
        parent: u.parent?.name,
        head: u.head ? fullName(u.head) : null,
        headcount: hc.get(String(u._id)) || 0,
      }))
    );
  })
);

const unitSchema = z.object({
  type: z.enum(['branch', 'department', 'grade', 'designation']),
  code: z.string().min(1, 'Required').max(20),
  name: z.string().min(1, 'Required').max(120),
  description: z.string().max(500).optional(),
  timezone: z.string().optional(),
  parent: z.string().optional().nullable(),
  head: z.string().optional().nullable(),
});

router.post(
  '/units',
  authorize('org.write'),
  asyncHandler(async (req, res) => {
    const body = validate(unitSchema, req.body);
    if (await OrgUnit.exists({ type: body.type, code: body.code })) throw conflict(`A ${body.type} with code ${body.code} already exists`);
    const unit = await OrgUnit.create({ ...body, parent: body.parent || undefined, head: body.head || undefined });
    await audit(req, { action: 'org.unit_created', category: 'org', entity: 'OrgUnit', entityId: unit._id, after: body });
    res.status(201).json(unit);
  })
);

router.patch(
  '/units/:id',
  authorize('org.write'),
  asyncHandler(async (req, res) => {
    const body = validate(unitSchema.partial().extend({ active: z.boolean().optional() }), req.body);
    const unit = await OrgUnit.findById(req.params.id);
    if (!unit) throw notFound();
    const before = unit.toObject();
    unit.set(body);
    await unit.save();
    await audit(req, { action: body.active === false ? 'org.unit_disabled' : 'org.unit_updated', category: 'org', entity: 'OrgUnit', entityId: unit._id, before, after: body });
    res.json(unit);
  })
);

/**
 * Org chart restricted to the viewer's scope (FR-ORG-03) and hierarchy validation (FR-ORG-02).
 */
router.get(
  '/chart',
  authorize('org.read'),
  asyncHandler(async (req, res) => {
    const scope = await employeeScope(req.user);
    const filter: Record<string, unknown> = { status: { $in: ['preboarding', 'probation', 'active', 'notice'] } };
    if (scope) filter._id = { $in: scope };
    const emps = await Employee.find(filter, 'firstName lastName designation manager department branch employeeId').populate<{ department: NamedRef | null; branch: NamedRef | null }>('department branch', 'name code').lean();
    type ChartEmp = (typeof emps)[number];
    const byManager = new Map<string, ChartEmp[]>();
    for (const e of emps) {
      const k = e.manager ? String(e.manager) : 'root';
      if (!byManager.has(k)) byManager.set(k, []);
      byManager.get(k)!.push(e);
    }
    const countReports = (id: string, seen = new Set<string>()): number => {
      if (seen.has(id)) return 0;
      seen.add(id);
      return (byManager.get(id) || []).reduce((s, c) => s + 1 + countReports(String(c._id), seen), 0);
    };
    const ids = new Set(emps.map((e) => String(e._id)));
    const roots = emps.filter((e) => !e.manager || !ids.has(String(e.manager)));
    interface ChartNode {
      id: unknown;
      name: string;
      employeeId: string;
      designation?: string | null;
      department?: string;
      departmentCode?: string;
      branch?: string;
      directReports: number;
      totalReports: number;
      children: ChartNode[];
    }
    const node = (e: ChartEmp, depth: number): ChartNode => ({
      id: e._id,
      name: `${e.firstName} ${e.lastName}`,
      employeeId: e.employeeId,
      designation: e.designation,
      department: e.department?.name,
      departmentCode: e.department?.code,
      branch: e.branch?.name,
      directReports: (byManager.get(String(e._id)) || []).length,
      totalReports: countReports(String(e._id)),
      children: depth < 2 ? (byManager.get(String(e._id)) || []).map((c) => node(c, depth + 1)) : [],
    });

    const selfReports = emps.filter((e) => e.manager && String(e.manager) === String(e._id)).length;
    // Anyone not reachable from a root sits in a reporting cycle.
    const reachable = new Set<string>();
    const walk = (id: string): void => {
      if (reachable.has(id)) return;
      reachable.add(id);
      for (const c of byManager.get(id) || []) walk(String(c._id));
    };
    roots.forEach((r) => walk(String(r._id)));
    const cycles = emps.length - reachable.size;
    res.json({ roots: roots.map((r) => node(r, 0)), validation: { selfReports, cycles, passed: selfReports === 0 && cycles === 0 }, scope: scope ? 'team' : 'company' });
  })
);

router.get(
  '/settings',
  authorize('org.read'),
  asyncHandler(async (req, res) => {
    const out: Partial<Settings> = {};
    for (const key of EDITABLE_SETTINGS) Object.assign(out, { [key]: await getSetting(key) });
    res.json(out);
  })
);

// Policy changes are versioned and audited; they never alter locked history (BR-10).
router.put(
  '/settings/:key',
  authorize('org.write', 'admin.manage'),
  asyncHandler(async (req, res) => {
    const key = req.params.key as SettingKey;
    if (!EDITABLE_SETTINGS.includes(key)) throw notFound('Unknown setting');
    const before: Record<string, unknown> = await getSetting(key);
    const value = { ...DEFAULT_SETTINGS[key], ...before, ...req.body };
    const doc = await Setting.findOneAndUpdate(
      { key },
      { value, effectiveFrom: new Date(), updatedBy: req.user._id, version: req.body.version || (before.version as string | undefined) || 'v1' },
      { upsert: true, new: true }
    );
    await audit(req, { action: 'org.policy_updated', category: 'org', entity: 'Setting', entityId: key, before, after: value });
    res.json(doc?.value);
  })
);

export default router;
