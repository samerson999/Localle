// Indicadores de manutenção. Com Supabase, vêm da função fn_maintenance_kpis (backend);
// sem banco, o mesmo cálculo roda aqui sobre os dados da simulação.
import { operatedIn, opHours } from './assetStatus';
import { DAY, HOUR, monthKey, Period } from './utils';

export interface Kpis {
  from: string; to: string;
  vehicles: number; hours: number; downtime_h: number; availability: number | null; failures: number; mtbf_h: number | null;
  km: number; mkbf: number | null; mttr_h: number; cost_total: number; cost_prev: number; cost_corr: number; n_prev: number; n_corr: number;
  cost_per_km: number | null; overdue_critical: number | null; plan_done: number | null; late_done: number | null; avg_delay_days: number | null;
  by_asset: { asset_id: string; name: string; cost_prev: number; cost_corr: number; cost: number; failures: number; downtime_h: number; km: number }[];
  monthly: { month: string; cost_prev: number; cost_corr: number; failures: number }[];
  top_failures: { title: string; qty: number; cost: number }[];
  overdue_list: { number: number; asset: string; title: string; due_date: string; due_km: number; since: string; status: string }[];
}

function localKpis(s: any, from: number, to: number, assetIds: string[]): Kpis {
  const now = Date.now(); const t = Math.min(to, now); const hours = Math.max(0, (t - from) / HOUR);
  // vendido/baixado conta só até sair da frota (capacidade proporcional às horas em que operou)
  const veh = s.assets.filter((a: any) => a.kind === 'veiculo' && assetIds.includes(a.id) && operatedIn(a, from));
  const fleetH = veh.reduce((m: number, a: any) => m + opHours(a, from, t), 0);
  const ids = veh.map((a: any) => a.id);
  const wo = s.workOrders.filter((w: any) => ids.includes(w.assetId) && w.status !== 'cancelada').map((w: any) => ({ ...w, isFailure: w.type === 'corretiva' && w.unplanned }));
  const downBy: Record<string, number> = {};
  for (const w of wo) if (w.shopInAt && w.shopInAt < t && (w.releasedAt || now) > from) downBy[w.assetId] = (downBy[w.assetId] || 0) + Math.max(0, (Math.min(w.releasedAt || now, t) - Math.max(w.shopInAt, from)) / HOUR);
  const kmBy: Record<string, number> = {};
  for (const id of ids) {
    const vals = [...s.fuelings.filter((f: any) => f.assetId === id && f.ts >= from && f.ts <= t).map((f: any) => f.odometer), ...(s.odometerReadings || []).filter((r: any) => r.assetId === id && r.ts >= from && r.ts <= t).map((r: any) => r.km)];
    kmBy[id] = vals.length > 1 ? Math.max(...vals) - Math.min(...vals) : 0;
  }
  const done = wo.filter((w: any) => w.status === 'concluida' && w.releasedAt >= from && w.releasedAt <= t);
  const fails = done.filter((w: any) => w.isFailure);
  const sum = (a: number[]) => a.reduce((x, y) => x + (y || 0), 0);
  const nVeh = veh.length, down = sum(Object.values(downBy)), km = sum(Object.values(kmBy));
  const cPrev = sum(done.filter((w: any) => w.type === 'preventiva').map((w: any) => w.cost)), cCorr = sum(done.filter((w: any) => w.type === 'corretiva').map((w: any) => w.cost));
  const rep = fails.filter((w: any) => w.shopInAt);
  const months: Record<string, any> = {};
  for (const w of done) { const k = monthKey(w.releasedAt); months[k] ||= { month: k, cost_prev: 0, cost_corr: 0, failures: 0 }; months[k][w.type === 'preventiva' ? 'cost_prev' : 'cost_corr'] += w.cost || 0; if (w.isFailure) months[k].failures++; }
  const tf: Record<string, any> = {};
  for (const w of fails) { tf[w.title] ||= { title: w.title, qty: 0, cost: 0 }; tf[w.title].qty++; tf[w.title].cost += w.cost || 0; }
  return {
    from: new Date(from).toISOString(), to: new Date(t).toISOString(),
    vehicles: nVeh, hours, downtime_h: down, availability: fleetH > 0 ? 1 - down / fleetH : null, failures: fails.length,
    mtbf_h: fails.length ? (fleetH - down) / fails.length : null, km, mkbf: fails.length ? km / fails.length : null,
    mttr_h: rep.length ? sum(rep.map((w: any) => (w.releasedAt - w.shopInAt) / HOUR)) / rep.length : 0,
    cost_total: cPrev + cCorr, cost_prev: cPrev, cost_corr: cCorr, n_prev: done.filter((w: any) => w.type === 'preventiva').length, n_corr: done.filter((w: any) => w.type === 'corretiva').length,
    cost_per_km: km > 0 ? (cPrev + cCorr) / km : null, overdue_critical: null, plan_done: null, late_done: null, avg_delay_days: null,
    by_asset: veh.map((a: any) => { const d = done.filter((w: any) => w.assetId === a.id); return { asset_id: a.id, name: a.name, cost_prev: sum(d.filter((w: any) => w.type === 'preventiva').map((w: any) => w.cost)), cost_corr: sum(d.filter((w: any) => w.type === 'corretiva').map((w: any) => w.cost)), cost: sum(d.map((w: any) => w.cost)), failures: d.filter((w: any) => w.isFailure).length, downtime_h: downBy[a.id] || 0, km: kmBy[a.id] || 0 }; }).sort((x: any, y: any) => y.cost - x.cost),
    monthly: Object.values(months).sort((x: any, y: any) => x.month.localeCompare(y.month)),
    top_failures: Object.values(tf).sort((x: any, y: any) => y.qty - x.qty).slice(0, 8) as any,
    ...localOverdue(s, from, t, ids),
  };
}

// Preventivas por marco (08/12/2026): feitas no período = OS preventiva concluída ligada a um marco; atrasada = concluída
// com km acima do km do marco. Críticas = situação atual do servidor (`s.maintStatus`), quando o período inclui hoje.
function localOverdue(s: any, from: number, to: number, ids: string[]) {
  const now = Date.now();
  const name = (id: string) => s.assets.find((a: any) => a.id === id)?.name || id;
  const marcoKm = new Map<string, number>((s.plans || []).flatMap((p: any) => (p.milestones || []).map((m: any) => [m.id, m.km])));
  const list: Kpis['overdue_list'] = [];
  let planDone = 0, lateDone = 0;
  for (const w of s.workOrders) {
    if (!ids.includes(w.assetId) || w.type !== 'preventiva' || w.status !== 'concluida' || !w.milestoneId || !w.releasedAt || w.releasedAt < from || w.releasedAt > to) continue;
    planDone++;
    const km = marcoKm.get(w.milestoneId);
    if (km != null && w.odometerAt > km) lateDone++;
  }
  if (to >= now - DAY) for (const st of s.maintStatus || []) {
    if (!ids.includes(st.assetId) || st.level !== 'crit') continue;
    list.push({ number: st.openNum ?? 0, asset: name(st.assetId), title: `${st.planName} · ${st.milestoneName || `${st.milestoneKm} km`}`, due_date: st.nextDate ? new Date(st.nextDate).toISOString().slice(0, 10) : '', due_km: st.milestoneKm ?? 0, since: new Date(st.critSince || now).toISOString(), status: 'aberta' });
  }
  return { overdue_critical: list.length, plan_done: planDone, late_done: lateDone, avg_delay_days: 0, overdue_list: list.sort((a, b) => b.since.localeCompare(a.since)) };
}

// No produto real este cálculo é do backend: fn_maintenance_kpis em docs/especificacao-sql/20261017120000_bi_manutencao.sql
export async function fetchKpis(s: any, from: number, to: number, assetIds: string[]): Promise<Kpis> {
  return localKpis(s, from, to, assetIds);
}

// Período de comparação: anterior equivalente ou o mesmo período do ano anterior
export function previousPeriod(p: Period, mode: 'anterior' | 'ano_anterior'): Period {
  if (mode === 'ano_anterior') {
    if (p.kind === 'custom') return { ...p, from: shiftYear(p.from!), to: shiftYear(p.to!) };
    return { ...p, year: p.year - 1 };
  }
  const count = { mes: 12, trimestre: 4, semestre: 2, ano: 1 } as any;
  if (p.kind === 'ano') return { ...p, year: p.year - 1 };
  if (p.kind === 'custom') {
    const f = new Date(p.from + 'T00:00').getTime(), t = new Date(p.to + 'T00:00').getTime(); const span = t - f + 86400000;
    const iso = (x: number) => new Date(x).toISOString().slice(0, 10);
    return { ...p, from: iso(f - span), to: iso(t - span) };
  }
  return p.idx > 0 ? { ...p, idx: p.idx - 1 } : { ...p, idx: count[p.kind] - 1, year: p.year - 1 };
}
const shiftYear = (d: string) => `${+d.slice(0, 4) - 1}${d.slice(4)}`;
