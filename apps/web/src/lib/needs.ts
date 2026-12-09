// "Precisa de você" da sidebar: só itens CRÍTICOS de toda a plataforma (veículos, manutenção, pneus).
// NO PRODUTO REAL estas regras vão para o backend (referência: v_critical_alerts em docs/especificacao-sql/);
// o cálculo local abaixo é o fallback no navegador.
import { opAssets, isOut } from '@localle/shared/assetStatus';
import { useMemo } from 'react';
import { useStoreData } from './store';
import { tireStats } from '@localle/shared/pneus';
import { useCriticalMap, type CritReason } from './critical';
import type { IconName } from '../components/icons';
import { maintNeeds } from '@localle/shared/insights';
import { indicationState, indicationDue, notifiedEstimated } from '@localle/shared/fines';
import { docState, docLabel, docWhen, DRIVER_DOC_PARAMS } from '@localle/shared/assetDocs';

export interface NeedItem {
  id: string; kind: 'os' | 'pneu' | 'veiculo' | 'multa' | 'documento' | 'odometro'; title: string; detail?: string; since?: number; to: string;
  /** Ocorrência de veículo: abre o detalhe na central (encerrar com desfecho), não outra tela. */
  occ?: { assetId: string; reason: CritReason };
}

export const occId = (assetId: string, r: CritReason) => `v${assetId}|${r.key}`;

export function useNeedsYou(): NeedItem[] {
  const s = useStoreData(10000); // km e posição contam a cada 10 s; o resto (OS, pneus, multas) na hora
  const crit = useCriticalMap();
  // ocorrências de veículo (alerta que exige tratamento, bloqueio pendente), uma por ativo × tipo: repetições do mesmo
  // alerta enquanto aberta entram na mesma ocorrência (lib/critical.criticalMap)
  const vehicles = useMemo(() => [...crit.entries()].flatMap(([aid, rs]) => {
    const name = s.assets.find((a: any) => a.id === aid)?.name || aid;
    return rs.map((r): NeedItem => {
      const id = occId(aid, r);
      return { id, kind: 'veiculo', title: `${r.title} · ${name}`, detail: r.detail, since: r.since, to: `/precisa-de-voce?ocorrencia=${encodeURIComponent(id)}`, occ: { assetId: aid, reason: r } };
    });
  }), [crit, s.assets]);
  const rest = useMemo((): NeedItem[] => {
    const out: NeedItem[] = [];
    // manutenção: só o nível Crítico (mesma regra da tela de Manutenção, lib/insights.maintNeeds)
    if (s.revenda.modules.manutencao) for (const n of maintNeeds(s)) if (n.level === 'crit') out.push({ id: n.id, kind: 'os', title: n.title, detail: n.context, since: n.since, to: n.woId ? `/manutencao?os=${n.woId}` : '/manutencao?aba=preventivas' });
    if (s.revenda.modules.pneus) for (const t of s.tires || []) if (t.status === 'montado' && !isOut(s.assets.find((a: any) => a.id === t.assetId)) && tireStats(s, t).level === 'ilegal') out.push({ id: t.id, kind: 'pneu', title: `Pneu ${t.fireNumber} abaixo do mínimo legal`, detail: s.assets.find((a: any) => a.id === t.assetId)?.name, to: `/pneus?pneu=${t.id}` });
    // multas: indicação do condutor nos últimos dias do prazo (FINE_PARAMS.indicationCriticalDays)
    if (s.revenda.modules.multas) for (const f of s.fines || []) if (indicationState(f) === 'critica') out.push({ id: 'mu' + f.id, kind: 'multa', title: `Indicar condutor · ${s.assets.find((a: any) => a.id === f.assetId)?.name || ''}`, detail: `Prazo até ${new Date(indicationDue(f)).toLocaleDateString('pt-BR')}${notifiedEstimated(f) ? ' (estimado)' : ''} · auto ${f.auto}`, to: `/multas?multa=${f.id}` });
    // documentos do ativo vencidos ou nos últimos DOC_PARAMS.criticalDays (lib/assetDocs)
    if (s.revenda.modules.ativos) for (const a of opAssets(s, false)) for (const d of a.documents || []) { const st = docState(d); if (st === 'vencido' || st === 'critico') out.push({ id: 'doc' + d.id, kind: 'documento', title: `${docLabel(d)} ${st === 'vencido' ? 'vencido' : 'vencendo'} · ${a.name}`, detail: `${docWhen(d)} (${new Date(d.due + 'T12:00').toLocaleDateString('pt-BR')})`, to: `/ativos?ativo=${a.id}` }); }
    // motoristas: CNH e exame toxicológico (C, D, E) vencidos ou nos últimos dias
    if (s.revenda.modules.ativos) for (const m of s.drivers) for (const [k, label, fem] of [['cnhDue', 'CNH', true], ['toxDue', 'Exame toxicológico', false]] as const) { if (!m[k] || (k === 'toxDue' && !/^[CDE]/.test(m.cnhCat))) continue; const d = { due: m[k] }, st = docState(d, Date.now(), DRIVER_DOC_PARAMS); if (st === 'vencido' || st === 'critico') out.push({ id: `dr${k}${m.id}`, kind: 'documento', title: `${label} ${st === 'vencido' ? (fem ? 'vencida' : 'vencido') : 'vencendo'} · ${m.name}`, detail: docWhen(d), to: '/ativos?aba=motoristas' }); }
    // odômetro único: km informado que fugiu do odômetro (salto ou km voltando) espera o gestor aceitar ou descartar
    if (s.revenda.modules.ativos) for (const l of s.odometerPending || []) { const a = s.assets.find((x: any) => x.id === l.assetId); if (a) out.push({ id: 'od' + l.id, kind: 'odometro', title: `Conferir km · ${a.name}`, detail: `${l.km.toLocaleString('pt-BR')} km informado · ${l.reason || ''}`.replace(/ · $/, ''), since: l.at, to: `/ativos?ativo=${a.id}&ficha=operacao` }); }
    return out;
  }, [s.maintStatus, s.workOrders, s.tires, s.vehicles, s.fines, s.assets, s.drivers, s.odometerPending]);
  return useMemo(() => [...vehicles, ...rest], [vehicles, rest]);
}

// Tipos de "Precisa de você": rótulo e ícone (mesmos no painel do topo e na central)
export const NEED_KINDS: { kind: NeedItem['kind']; label: string; icon: IconName }[] = [
  { kind: 'veiculo', label: 'Ocorrências', icon: 'alerta' },
  { kind: 'os', label: 'Manutenção', icon: 'manutencao' },
  { kind: 'pneu', label: 'Pneus', icon: 'pneus' },
  { kind: 'multa', label: 'Multas', icon: 'multas' },
  { kind: 'documento', label: 'Documentos', icon: 'calendario' },
  { kind: 'odometro', label: 'Odômetro', icon: 'odometro' },
];
export const needIcon = (k: NeedItem['kind']) => NEED_KINDS.find((x) => x.kind === k)?.icon || 'alerta';

/** há quanto tempo o item espera: "há 12 min", "há 5 h", "há 3 dias" (sem `since`, vazio) */
export function needAge(since?: number, now = Date.now()) {
  if (since == null || !isFinite(since)) return '';
  const min = Math.max(0, Math.floor((now - since) / 60000));
  if (min < 60) return `há ${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.floor(h / 24)} dias`;
}
