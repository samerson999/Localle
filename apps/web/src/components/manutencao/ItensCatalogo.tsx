import { useState } from 'react';
import { brl } from '@localle/shared/utils';
import { removerItemManutencao, salvarItemManutencao } from '../../lib/localleApi';
import { usePode } from '../../lib/permissoes';
import { useStore } from '../../lib/store';
import { Icon } from '../icons';
import { Badge, Button, Card, Check, EmptyState, Field, FormGroup, Input, Modal, Select, Table, TextButton, confirmAction, toast } from '../ui';

const TIPO: Record<string, string> = { peca: 'Peça', servico: 'Serviço' };
const vazio = () => ({ code: '', name: '', type: 'peca', unit: 'un', costRef: '', active: true });

/** Catálogo de peças e serviços do cliente: base dos marcos dos planos e dos itens das OS. Sem estoque por enquanto. */
export function ItensCatalogo() {
  const itens = useStore((s) => s.maintItems) || [];
  const podeEditar = usePode('manutencao.editar');
  const [it, setIt] = useState<any>(null);
  const [salvando, setSalvando] = useState(false);
  const salvar = async () => {
    setSalvando(true);
    try {
      await salvarItemManutencao({ ...it, costRef: Number(it.costRef) || 0 });
      toast(it.id ? 'Item atualizado.' : 'Item cadastrado.');
      setIt(null);
    } catch (e: any) { toast('Não foi possível salvar o item: ' + (e.message || e), { tone: 'crit' }); } finally { setSalvando(false); }
  };
  const excluir = async (x: any) => {
    if (!(await confirmAction({ title: `Excluir "${x.name}"?`, detail: 'O item sai do catálogo. As OS que já usaram o item ficam como estão.' }))) return;
    try { await removerItemManutencao(x.id); toast('Item excluído.'); } catch (e: any) { toast(e.message || String(e), { tone: 'crit' }); }
  };
  return (
    <>
      <Card title="Peças e serviços" actions={podeEditar && <Button variant="ghost" onClick={() => setIt(vazio())}><Icon name="mais" size={16} />Novo item</Button>}>
        <Table onRow={podeEditar ? (i) => setIt({ ...itens[i] }) : undefined} align={['left', 'left', 'left', 'left', 'right', 'left', 'right']}
          emptyState={<EmptyState illustration="ilu-manutencao" layout="row" title="Nenhum item cadastrado" detail="Cadastre as peças e os serviços que entram nas revisões (óleo, filtros, mão de obra) para montar os marcos dos planos." />}
          head={['Código', 'Item', 'Tipo', 'Unidade', 'Custo de referência', 'Situação', '']}
          rows={itens.map((x: any) => [
            <span className="font-mono text-small">{x.code || '—'}</span>, <span className="font-medium">{x.name}</span>, TIPO[x.type], x.unit, <span className="num">{brl(x.costRef)}</span>,
            x.active ? <Badge tone="green">Ativo</Badge> : <Badge tone="gray">Inativo</Badge>,
            podeEditar ? <TextButton tone="danger" onClick={(e) => { e.stopPropagation(); excluir(x); }}>Excluir</TextButton> : null,
          ])} />
      </Card>
      <Modal open={!!it} onClose={() => setIt(null)} title={it?.id ? 'Editar item' : 'Novo item'} width="max-w-xl"
        footer={<><Button variant="ghost" onClick={() => setIt(null)}>Cancelar</Button><Button disabled={!it?.name?.trim() || salvando} onClick={salvar}>{salvando ? 'Salvando…' : 'Salvar item'}</Button></>}>
        {it && <>
          <FormGroup cols={2}>
            <Field label="Nome"><Input value={it.name} onChange={(e) => setIt({ ...it, name: e.target.value })} placeholder="Ex.: Óleo 15W40" /></Field>
            <Field label="Código" hint="Opcional: código da peça ou do fornecedor"><Input value={it.code} onChange={(e) => setIt({ ...it, code: e.target.value })} /></Field>
          </FormGroup>
          <FormGroup cols={3}>
            <Field label="Tipo"><Select value={it.type} onChange={(e) => setIt({ ...it, type: e.target.value })} options={[{ value: 'peca', label: 'Peça' }, { value: 'servico', label: 'Serviço' }]} /></Field>
            <Field label="Unidade"><Input value={it.unit} onChange={(e) => setIt({ ...it, unit: e.target.value })} placeholder="un, L, h" /></Field>
            <Field label="Custo de referência (R$)" hint="Por unidade; vira o estimado da OS"><Input type="number" value={it.costRef} onChange={(e) => setIt({ ...it, costRef: e.target.value })} /></Field>
          </FormGroup>
          <Check label="Item ativo (aparece para escolher nos planos e nas OS)" checked={it.active} onChange={(v) => setIt({ ...it, active: v })} />
        </>}
      </Modal>
    </>
  );
}
