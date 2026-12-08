import { fmtD, num } from '@localle/shared/utils';
import { useStoreData } from '../../lib/store';
import { AssetName, KpiTile, Num, StatusDot } from '../story';
import { Badge, Button, Card, EmptyState, Grid, Stack, Table, cx } from '../ui';

// Situação plano × ativo calculada no servidor (marcos × odômetro, 08/12/2026): próximo marco, quanto falta e OS aberta.
export const SITUACAO: Record<string, { label: string; tone: string }> = {
  vencida: { label: 'Vencida', tone: 'red' }, proxima: { label: 'Próxima', tone: 'orange' }, os_aberta: { label: 'OS aberta', tone: 'tag' },
  em_dia: { label: 'Em dia', tone: 'green' }, sem_odometro: { label: 'Sem odômetro', tone: 'gray' }, concluido: { label: 'Plano concluído', tone: 'gray' },
};

export function PreventivasMarcos({ openOs, goTab }: { openOs: (w: any) => void; goTab: (t: string) => void }) {
  const s = useStoreData();
  const rows = (s.maintStatus || []).map((r: any) => ({ ...r, asset: s.assets.find((a: any) => a.id === r.assetId) }));
  const c = (k: string) => rows.filter((r: any) => r.status === k).length;
  const semOdo = c('sem_odometro');
  return (
    <Stack gap="grid">
      <Grid cols={4} equal>
        <KpiTile label="Vencidas" value={c('vencida')} status={c('vencida') ? 'crit' : undefined} />
        <KpiTile label="Próximas" value={c('proxima')} status={c('proxima') ? 'parado' : undefined} />
        <KpiTile label="Com OS aberta" value={c('os_aberta')} />
        <KpiTile label="Em dia" value={c('em_dia')} />
      </Grid>
      <Card title="Próximo marco por ativo">
        <p className="text-small text-ink-2 mb-4 max-w-[80ch]">
          O ativo segue o plano do modelo dele. O km vem do odômetro calculado: km inicial informado no cadastro, somado ao que o rastreador andou; uma OS com km acerta a base.
          {semOdo > 0 && <> {semOdo} {semOdo === 1 ? 'ativo está' : 'ativos estão'} sem odômetro — informe o km inicial na instalação do rastreador ou numa OS.</>}
        </p>
        <Table minWidth={960}
          emptyState={<EmptyState illustration="ilu-manutencao" layout="row" title="Nenhum ativo em plano" detail="Crie um plano, ligue a ele os modelos de veículo e os ativos desses modelos aparecem aqui." action={<Button variant="ghost" onClick={() => goTab('planos')}>Ver planos</Button>} />}
          head={['Ativo', 'Plano', 'Próximo marco', 'Odômetro', 'Faltam', 'Situação', '']}
          rows={rows.map((r: any) => [
            <AssetName name={r.asset?.name || '—'} />,
            r.planName,
            r.milestoneKm != null ? <span className="whitespace-nowrap">{r.milestoneName ? `${r.milestoneName} · ` : ''}<span className="num">{num(r.milestoneKm)} km</span>{r.nextDate && <span className="text-ink-2"> ou {fmtD(r.nextDate)}</span>}</span> : '—',
            <Num value={r.km} unit="km" size="body" />,
            <span className={cx('num whitespace-nowrap', ((r.leftKm ?? 1) < 0 || (r.leftDays ?? 1) < 0) && 'text-loss-ink')}>{[r.leftKm != null && `${num(r.leftKm)} km`, r.leftDays != null && `${r.leftDays} dias`].filter(Boolean).join(' / ') || '—'}</span>,
            r.status === 'vencida' ? <StatusDot kind={r.level === 'crit' ? 'crit' : 'parado'} label={r.level === 'crit' ? 'Vencida · crítica' : 'Vencida · alerta'} /> : <Badge tone={SITUACAO[r.status]?.tone || 'gray'}>{SITUACAO[r.status]?.label || r.status}</Badge>,
            r.openId ? <Button variant="link" size="sm" onClick={() => openOs(s.workOrders.find((w: any) => w.id === r.openId))}>Abrir OS #{r.openNum}</Button> : null,
          ])} />
      </Card>
    </Stack>
  );
}
