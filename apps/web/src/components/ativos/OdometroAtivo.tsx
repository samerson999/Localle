import { useEffect, useState } from 'react';
import { fmtDT, num } from '@localle/shared/utils';
import { ajustarOdometro, decidirLeitura, leiturasDoAtivo, ORIGEM_ODOMETRO, type LeituraOdometro } from '../../lib/odometroApi';
import { usePode } from '../../lib/permissoes';
import { useStore } from '../../lib/store';
import { Num } from '../story';
import { Badge, Button, Callout, Field, Input, Table, toast } from '../ui';

const SITUACAO: Record<LeituraOdometro['situation'], { label: string; tone: string }> = {
  aceita: { label: 'Aceita', tone: 'green' }, pendente: { label: 'Conferir', tone: 'orange' }, descartada: { label: 'Descartada', tone: 'gray' },
};

/**
 * Odômetro único do veículo na ficha (decisões de 08/12/2026): o valor atual e de onde ele parte, as leituras que cada
 * módulo mandou (com as que esperam o gestor) e a correção do gestor. Substitui a escolha "Origem da quilometragem".
 */
export function OdometroAtivo({ assetId }: { assetId: string }) {
  const odo = useStore((s) => s.odometers?.[assetId]);
  const session = useStore((s) => s.session);
  const podeEditar = usePode('ativos.editar');
  const [leituras, setLeituras] = useState<LeituraOdometro[] | null>(null);
  const [km, setKm] = useState('');
  const [motivo, setMotivo] = useState('');
  const [busy, setBusy] = useState(false);
  const can = odo?.origin === 'can';

  const carregar = () => leiturasDoAtivo(assetId).then(setLeituras).catch((e: any) => { setLeituras([]); toast('Histórico do odômetro não carregou: ' + (e.message || e), { tone: 'crit' }); });
  useEffect(() => { carregar(); }, [assetId]);

  const corrigir = async () => {
    setBusy(true);
    try {
      await ajustarOdometro(assetId, +km, motivo.trim(), session?.name || 'Gestor');
      toast(`Odômetro corrigido para ${num(+km)} km.`);
      setKm(''); setMotivo('');
      await carregar();
    } catch (e: any) { toast(e.message || String(e), { tone: 'crit' }); } finally { setBusy(false); }
  };
  const decidir = async (l: LeituraOdometro, acao: 'aceitar' | 'descartar') => {
    try { await decidirLeitura(l.id, acao); toast(acao === 'aceitar' ? `Leitura de ${num(l.km)} km aceita.` : 'Leitura descartada.'); await carregar(); }
    catch (e: any) { toast(e.message || String(e), { tone: 'crit' }); }
  };
  const pendentes = (leituras || []).filter((l) => l.situation === 'pendente');

  return (
    <div className="flex flex-col gap-group" data-testid="odometro-ativo">
      <div className="flex flex-col gap-2">
        <span className="text-small font-semibold">Odômetro</span>
        {odo ? <>
          <Num value={odo.km} digits={1} unit="km" size="lg" />
          <span className="text-small text-ink-2">
            {can ? `Segue o painel do veículo (CAN), lido em ${fmtDT(odo.baseAt)}${odo.trackedKm ? ` + ${num(odo.trackedKm)} km do rastreador desde então` : ''}.`
              : `${ORIGEM_ODOMETRO[odo.origin]} em ${fmtDT(odo.baseAt)} com ${num(odo.baseKm)} km + ${num(odo.trackedKm)} km do rastreador desde então.`}
          </span>
        </> : <Callout>Sem odômetro: informe o km do painel para a plataforma começar a contar. Depois, OS, abastecimentos, checklists e portaria atualizam o mesmo número.</Callout>}
        <span className="text-small text-ink-2">É o mesmo número em todas as telas e alimenta manutenção, metas de combustível e relatórios.</span>
      </div>

      {podeEditar && !can && (
        <div className="flex flex-col gap-2">
          <span className="text-small font-semibold">{odo ? 'Corrigir o km' : 'Informar o km'}</span>
          <div className="grid md:grid-cols-[10rem_1fr_auto] gap-field items-end">
            <Field label="Km do painel"><Input type="number" inputMode="numeric" min={0} aria-label="Km do painel" value={km} onChange={(e) => setKm(e.target.value)} /></Field>
            <Field label="Motivo" hint="Fica no histórico do odômetro"><Input aria-label="Motivo da correção" placeholder="Ex.: conferido no painel" value={motivo} onChange={(e) => setMotivo(e.target.value)} /></Field>
            <Button loading={busy} disabled={km === '' || +km < 0 || motivo.trim().length < 3} onClick={corrigir}>Gravar km</Button>
          </div>
        </div>
      )}

      {pendentes.length > 0 && (
        <div className="flex flex-col gap-2">
          <span className="text-small font-semibold">Leituras para conferir</span>
          {pendentes.map((l) => (
            <div key={l.id} className="flex flex-wrap items-center gap-tight rounded-card border border-line px-4 py-3">
              <span className="flex-1 min-w-[14rem] text-small"><span className="font-semibold num">{num(l.km)} km</span> · {ORIGEM_ODOMETRO[l.origin]} em {fmtDT(l.at)}{l.author ? ` · ${l.author}` : ''}<span className="block text-ink-2">{l.reason}</span></span>
              {podeEditar && <><Button size="sm" variant="danger" onClick={() => decidir(l, 'descartar')}>Descartar</Button><Button size="sm" onClick={() => decidir(l, 'aceitar')}>Aceitar</Button></>}
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-small font-semibold">Histórico de leituras</span>
        <Table dense minWidth={560} pageSize={8} loading={leituras === null} empty="Nenhum km informado ainda."
          align={['left', 'left', 'right', 'left', 'left']} head={['Quando', 'Origem', 'Km', 'Situação', 'Detalhe']}
          rows={(leituras || []).map((l) => [
            <span className="text-small whitespace-nowrap">{fmtDT(l.at)}</span>,
            <span className="text-small">{ORIGEM_ODOMETRO[l.origin]}</span>,
            <Num value={l.km} digits={1} unit="km" size="body" />,
            <Badge tone={SITUACAO[l.situation].tone}>{SITUACAO[l.situation].label}</Badge>,
            <span className="text-small text-ink-2">{[l.author, l.reason].filter(Boolean).join(' · ') || '—'}</span>,
          ])} />
      </div>
    </div>
  );
}
