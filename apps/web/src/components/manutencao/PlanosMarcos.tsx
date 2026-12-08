import { useState } from 'react';
import { CRIT_DEFAULT } from '@localle/shared/maint';
import { brl, num, uid } from '@localle/shared/utils';
import { removerPlano, salvarPlano } from '../../lib/localleApi';
import { usePode } from '../../lib/permissoes';
import { useStore } from '../../lib/store';
import { Icon } from '../icons';
import { Badge, Button, Card, Check, EmptyState, Field, FormGroup, IconButton, Input, Modal, SearchSelect, Table, TextButton, Textarea, confirmAction, toast } from '../ui';

const novoPlano = () => ({ name: '', description: '', advanceKm: 1000, advanceDays: 15, critKm: '', critDays: '', active: true, modelIds: [] as string[], milestones: [{ id: uid('mc'), name: '', km: 10000, months: '', items: [] as any[] }] });

/** Plano de manutenção por modelo (08/12/2026): modelos do catálogo de ativos, marcos em tabela fixa e itens por marco. */
export function PlanosMarcos() {
  const plans = useStore((s) => s.plans);
  const catalogo = useStore((s) => s.catalogoAtivos);
  const assets = useStore((s) => s.assets);
  const podeEditar = usePode('manutencao.editar');
  const [p, setP] = useState<any>(null);
  const modelos = (catalogo?.modelos || []).map((m: any) => ({ ...m, label: `${catalogo.marcas.find((x: any) => x.id === m.marcaId)?.nome || ''} ${m.nome}`.trim() }));
  const nomeModelo = (id: string) => modelos.find((m: any) => m.id === id)?.label || 'Modelo removido';
  const ativosDe = (ids: string[]) => assets.filter((a: any) => a.modeloId && ids.includes(a.modeloId)).length;
  const excluir = async (x: any) => {
    if (!(await confirmAction({ title: `Excluir o plano "${x.name}"?`, detail: 'Os ativos deixam de ter revisões previstas por este plano. As OS já abertas continuam.' }))) return;
    try { await removerPlano(x.id); toast('Plano excluído.'); } catch (e: any) { toast('Não foi possível excluir: ' + (e.message || e), { tone: 'crit' }); }
  };
  return (
    <>
      <Card title="Planos de manutenção por modelo" actions={podeEditar && <Button variant="ghost" onClick={() => setP(novoPlano())}><Icon name="mais" size={16} />Novo plano</Button>}>
        <Table onRow={podeEditar ? (i) => setP(JSON.parse(JSON.stringify(plans[i]))) : undefined}
          emptyState={<EmptyState illustration="ilu-manutencao" layout="row" title="Nenhum plano ainda" detail="Monte o plano de revisões de um modelo (ex.: a cada 10 mil km, com as peças de cada revisão) e ligue os modelos da frota." />}
          head={['Plano', 'Modelos', 'Marcos', 'Antecedência', 'Ativos', 'Situação', '']}
          rows={plans.map((x: any) => [
            <span className="font-medium">{x.name}</span>,
            x.modelIds.length ? x.modelIds.map(nomeModelo).join(', ') : <span className="text-ink-3">Nenhum modelo</span>,
            x.milestones.length ? <span className="num whitespace-nowrap">{x.milestones.length} · {num(x.milestones[0].km)} a {num(x.milestones[x.milestones.length - 1].km)} km</span> : '—',
            [x.advanceKm && `${num(x.advanceKm)} km`, x.advanceDays && `${x.advanceDays} dias`].filter(Boolean).join(' / ') || '—',
            <span className="num">{ativosDe(x.modelIds)}</span>,
            x.active ? <Badge tone="green">Ativo</Badge> : <Badge tone="gray">Pausado</Badge>,
            podeEditar ? <TextButton tone="danger" onClick={(e) => { e.stopPropagation(); excluir(x); }}>Excluir</TextButton> : null,
          ])} />
      </Card>
      {p && <PlanoModal plano={p} modelos={modelos} ativosDe={ativosDe} onClose={() => setP(null)} />}
    </>
  );
}

function PlanoModal({ plano, modelos, ativosDe, onClose }: { plano: any; modelos: any[]; ativosDe: (ids: string[]) => number; onClose: () => void }) {
  const itens = (useStore((s) => s.maintItems) || []).filter((i: any) => i.active);
  const [p, setP] = useState<any>(plano);
  const [salvando, setSalvando] = useState(false);
  const up = (k: string, v: any) => setP((c: any) => ({ ...c, [k]: v }));
  const upMarco = (id: string, k: string, v: any) => setP((c: any) => ({ ...c, milestones: c.milestones.map((m: any) => (m.id === id ? { ...m, [k]: v } : m)) }));
  const kms = p.milestones.map((m: any) => +m.km);
  const repetido = kms.some((k: number, i: number) => kms.indexOf(k) !== i);
  const invalido = !p.name.trim() || repetido || kms.some((k: number) => !(k > 0));
  const addMarco = () => { const ult = p.milestones[p.milestones.length - 1]; up('milestones', [...p.milestones, { id: uid('mc'), name: '', km: (ult ? +ult.km : 0) + 10000, months: '', items: ult ? ult.items.map((i: any) => ({ ...i })) : [] }]); };
  const salvar = async () => {
    setSalvando(true);
    try {
      await salvarPlano({ ...p, milestones: [...p.milestones].sort((a: any, b: any) => a.km - b.km) });
      toast(p.id ? 'Plano atualizado.' : 'Plano criado.');
      onClose();
    } catch (e: any) { toast('Não foi possível salvar o plano: ' + (e.message || e), { tone: 'crit' }); } finally { setSalvando(false); }
  };
  return (
    <Modal open onClose={onClose} title={p.id ? 'Editar plano' : 'Novo plano'} width="max-w-4xl"
      footer={<><Button variant="ghost" onClick={onClose}>Cancelar</Button><Button disabled={invalido || salvando} onClick={salvar}>{salvando ? 'Salvando…' : 'Salvar plano'}</Button></>}>
      <FormGroup cols={2}>
        <Field label="Nome"><Input value={p.name} onChange={(e) => up('name', e.target.value)} placeholder="Ex.: Revisões Volvo FH 540" /></Field>
        <Check label="Plano ativo (gera as preventivas)" checked={p.active} onChange={(v) => up('active', v)} />
      </FormGroup>
      <Field label="Descrição" hint="Opcional"><Textarea rows={2} value={p.description} onChange={(e) => up('description', e.target.value)} /></Field>
      <FormGroup cols={4}>
        <Field label="Abrir OS antes (km)"><Input type="number" value={p.advanceKm ?? ''} onChange={(e) => up('advanceKm', e.target.value)} /></Field>
        <Field label="Abrir OS antes (dias)"><Input type="number" value={p.advanceDays ?? ''} onChange={(e) => up('advanceDays', e.target.value)} /></Field>
        <Field label="Crítico após (km)" hint={`Vazio: padrão da empresa (${num(CRIT_DEFAULT.km)} km)`}><Input type="number" placeholder={String(CRIT_DEFAULT.km)} value={p.critKm ?? ''} onChange={(e) => up('critKm', e.target.value)} /></Field>
        <Field label="Crítico após (dias)" hint={`Vazio: padrão da empresa (${CRIT_DEFAULT.days} dias)`}><Input type="number" placeholder={String(CRIT_DEFAULT.days)} value={p.critDays ?? ''} onChange={(e) => up('critDays', e.target.value)} /></Field>
      </FormGroup>

      <section aria-label="Modelos do plano" className="flex flex-col gap-2">
        <h3 className="text-h3 font-semibold">Modelos de veículo</h3>
        <p className="text-small text-ink-2">Os ativos desses modelos seguem o plano ({ativosDe(p.modelIds)} hoje). Modelos e os veículos de cada um se cadastram em Ativos › Modelos.</p>
        {modelos.length ? (
          <div className="flex flex-wrap gap-x-grid gap-y-tight">{modelos.map((m: any) => <Check key={m.id} label={m.label} checked={p.modelIds.includes(m.id)} onChange={(v) => up('modelIds', v ? [...p.modelIds, m.id] : p.modelIds.filter((x: string) => x !== m.id))} />)}</div>
        ) : <p className="text-small text-ink-3">Nenhum modelo cadastrado ainda: cadastre em Ativos › Modelos.</p>}
      </section>

      <section aria-label="Marcos do plano" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2"><h3 className="text-h3 font-semibold mr-auto">Marcos</h3><Button size="sm" variant="ghost" onClick={addMarco}><Icon name="mais" size={16} />Adicionar marco</Button></div>
        <p className="text-small text-ink-2">Cada marco vence pelo km ou pelos meses (o que chegar primeiro, contando do marco anterior). Depois do último marco o plano termina. Um ativo que entra já rodado começa do próximo marco.</p>
        {repetido && <p className="text-small text-loss-ink">Dois marcos com o mesmo km.</p>}
        {!itens.length && <p className="text-small text-ink-3">Cadastre as peças e serviços em "Peças e serviços" para montar os itens de cada marco.</p>}
        {[...p.milestones].sort((a: any, b: any) => a.km - b.km).map((m: any) => (
          <div key={m.id} className="rounded-ctl border border-line p-card-sm flex flex-col gap-2" aria-label={`Marco de ${num(+m.km)} km`}>
            <div className="grid grid-cols-[1fr_1fr_2fr_auto] max-md:grid-cols-2 gap-field items-end">
              <Field label="Km"><Input type="number" value={m.km} onChange={(e) => upMarco(m.id, 'km', e.target.value)} /></Field>
              <Field label="Ou meses"><Input type="number" value={m.months ?? ''} placeholder="—" onChange={(e) => upMarco(m.id, 'months', e.target.value)} /></Field>
              <Field label="Nome do marco"><Input value={m.name} placeholder={`Revisão ${num(+m.km)} km`} onChange={(e) => upMarco(m.id, 'name', e.target.value)} /></Field>
              <IconButton tone="danger" aria-label={`Remover marco de ${num(+m.km)} km`} onClick={() => up('milestones', p.milestones.filter((x: any) => x.id !== m.id))}><Icon name="fechar" size={16} /></IconButton>
            </div>
            {m.items.length > 0 && (
              <ul className="flex flex-col gap-tight">
                {m.items.map((i: any) => {
                  const cat = itens.find((x: any) => x.id === i.itemId);
                  return (
                    <li key={i.itemId} className="grid grid-cols-[1fr_6rem_6rem_auto] gap-2 items-center text-small">
                      <span className="truncate">{i.name || cat?.name}</span>
                      <Input type="number" aria-label={`Quantidade de ${i.name}`} className="h-8 text-small" value={i.qty} onChange={(e) => upMarco(m.id, 'items', m.items.map((x: any) => (x.itemId === i.itemId ? { ...x, qty: e.target.value } : x)))} />
                      <span className="text-ink-2 num">{brl((cat?.costRef ?? i.costRef ?? 0) * (+i.qty || 0))}</span>
                      <IconButton size="sm" tone="danger" aria-label={`Tirar ${i.name}`} onClick={() => upMarco(m.id, 'items', m.items.filter((x: any) => x.itemId !== i.itemId))}><Icon name="fechar" size={14} /></IconButton>
                    </li>
                  );
                })}
              </ul>
            )}
            <SearchSelect aria-label={`Adicionar item ao marco de ${num(+m.km)} km`} placeholder="Adicionar peça ou serviço…" value=""
              options={itens.filter((x: any) => !m.items.some((i: any) => i.itemId === x.id)).map((x: any) => ({ value: x.id, label: x.code ? `${x.name} · ${x.code}` : x.name }))}
              onChange={(v) => { const x = itens.find((i: any) => i.id === v); if (x) upMarco(m.id, 'items', [...m.items, { itemId: x.id, name: x.name, unit: x.unit, costRef: x.costRef, qty: 1 }]); }} />
          </div>
        ))}
      </section>
    </Modal>
  );
}
