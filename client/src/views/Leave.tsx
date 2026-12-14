'use client';

import { Plane, BriefcaseMedical, ClipboardClock, CalendarCheck } from 'lucide-react';
import type { BalanceRow } from '@/lib/types';

interface LeaveSummary {
  all: number;
  pending: number;
  approved: number;
  holidays: number;
  nextHoliday: { name: string; date: string; scope?: string } | null;
  myBalances: BalanceRow[];
}
import { useApi } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { ModuleCard, PageHeader } from '@/components/ui';

export default function Leave() {
  const summary = useApi<LeaveSummary>('/leave/summary');
  const s = summary.data;
  const bal = (code: string) => s?.myBalances?.find((b) => b.leaveType.code === code);

  return (
    <>
      <PageHeader title="Leave & Holiday Management" subtitle="Accrual balances, full/half-day/hourly leave applications, team calendar & holiday policies (FR-LEV-01 – FR-LEV-12)" />
      <div className="cards">
        <ModuleCard iconNode={<Plane size={20} />} color="blue" title="Annual Leave" subtitle="Accrual Balance" footLabel="Available" value={bal('ANNUAL') ? `${bal('ANNUAL')!.available.toFixed(1)} d` : '–'} />
        <ModuleCard iconNode={<BriefcaseMedical size={20} />} color="green" title="Sick Leave" subtitle="Medical & Wellness" footLabel="Available" value={bal('SICK') ? `${bal('SICK')!.available.toFixed(1)} d` : '–'} />
        <ModuleCard iconNode={<ClipboardClock size={20} />} color="amber" title="Open Requests" subtitle="Awaiting Sign-Off" footLabel="Pending" value={s?.pending} valueClass="c-blue" />
        <ModuleCard iconNode={<CalendarCheck size={20} />} color="navy" title="Public Holidays" subtitle="2026–2027 Calendar" footLabel="Listed" value={s?.holidays} />
      </div>
      <div className="stats">
        {['ANNUAL', 'SICK', 'CASUAL'].map((code) => {
          const b = bal(code);
          const note = code === 'ANNUAL' ? `Carry-forward max: ${b?.leaveType.carryForwardMax ?? 0}d` : code === 'SICK' ? `Doc required > ${b?.leaveType.docRequiredAfterDays ?? '–'} days` : b?.leaveType.allowHourly ? 'Hourly permitted' : '';
          return (
            <div className="stat" key={code}>
              <div className="stat-label">{b?.leaveType.name || code}</div>
              <div className="stat-value">{b ? `${b.available.toFixed(1)} days` : '–'}</div>
              <div className="stat-note">{note}</div>
            </div>
          );
        })}
        <div className="stat">
          <div className="stat-label">Next Holiday</div>
          <div className="stat-value c-blue" style={{ fontSize: 18 }}>{s?.nextHoliday ? fmtDate(s.nextHoliday.date) : '–'}</div>
          <div className="stat-note">{s?.nextHoliday ? `${s.nextHoliday.name}${s.nextHoliday.scope ? ` (${s.nextHoliday.scope})` : ''}` : ''}</div>
        </div>
      </div>
    </>
  );
}
