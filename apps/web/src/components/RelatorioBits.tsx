// Peças repetidas nas telas de relatório (Posições, Uso da frota, Velocidade, Cercas, Passou por aqui).
import { Button, Card } from './ui';
import { DAY, toInputDT } from '@localle/shared/utils';
import { Icon, type IconName } from './icons';

export function StatTile({ icon, value, label, sub }: { icon: IconName; value: React.ReactNode; label: string; sub: string }) {
  return (
    <Card dense>
      <div className="flex items-center gap-stack">
        <span className="w-10 h-10 rounded-ctl bg-brand-soft flex items-center justify-center shrink-0 text-brand-ink"><Icon name={icon} size={20} /></span>
        <div className="min-w-0">
          <p className="text-h3 font-semibold num"><span>{value}</span> <span className="text-small font-normal text-ink-2">{label}</span></p>
          <p className="text-caption text-ink-2 truncate">{sub}</p>
        </div>
      </div>
    </Card>
  );
}

/** Busca do relatório, aplicada a todo o relatório (números, tabelas, mapa e arquivo exportado). */
export function BuscaChip({ busca }: { busca: string }) {
  const b = busca.trim();
  return b ? <span className="flex items-center gap-tight text-small text-ink"><Icon name="busca" size={16} className="text-ink-2" />“{b}”</span> : null;
}

/** Atalhos do período: Hoje, Ontem (dia fechado, 00:00 → 00:00 de hoje), 24 h e 7 dias (até agora). */
export function AtalhosPeriodo({ setFrom, setTo }: { setFrom: (v: string) => void; setTo: (v: string) => void }) {
  const ir = (de: number, ate: number) => { setFrom(toInputDT(de)); setTo(toInputDT(ate)); };
  const hoje = () => new Date().setHours(0, 0, 0, 0);
  const ontem = () => { const d = new Date(hoje()); d.setDate(d.getDate() - 1); return d.getTime(); };
  const atalhos: [string, () => void][] = [
    ['Hoje', () => ir(hoje(), Date.now())],
    ['Ontem', () => ir(ontem(), hoje())],
    ['24 h', () => ir(Date.now() - DAY, Date.now())],
    ['7 dias', () => ir(Date.now() - 7 * DAY, Date.now())],
  ];
  return <div className="flex flex-wrap gap-tight">{atalhos.map(([rotulo, fn]) => <Button key={rotulo} variant="secondary" size="sm" onClick={fn}>{rotulo}</Button>)}</div>;
}
