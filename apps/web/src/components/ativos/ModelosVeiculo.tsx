import { useState } from 'react';
import { opAssets } from '../../lib/assetLifecycle';
import { CATALOGO_VAZIO, type CatalogoAtivos, chaveCatalogo, mesmoNome } from '../../lib/catalogoAtivos';
import { criarMarca, criarModelo, definirVeiculosDoModelo, removerModeloVeiculo, renomearNoCatalogo } from '../../lib/localleApi';
import { usePode } from '../../lib/permissoes';
import { useStore } from '../../lib/store';
import { Icon } from '../icons';
import { AssetName } from '../story';
import { Button, Card, Check, EmptyState, Field, FormGroup, Input, Modal, SearchInput, SearchSelect, Table, TextButton, confirmAction, toast } from '../ui';

/**
 * Cadastro de modelos de veículo (08/12/2026): o modelo é criado e editado aqui; o veículo só é ligado a um modelo que
 * já existe (aqui ou na ficha, escolhendo da lista). O plano de manutenção enxerga o modelo, não o veículo.
 */
export function ModelosVeiculo() {
  const c: CatalogoAtivos = useStore((s) => s.catalogoAtivos) || CATALOGO_VAZIO;
  const assets = useStore((s) => opAssets(s));
  const plans = useStore((s) => s.plans) || [];
  const podeEditar = usePode('ativos.editar');
  const [edit, setEdit] = useState<any>(null);
  const [q, setQ] = useState('');
  const marcaDe = (id: string) => c.marcas.find((m) => m.id === id)?.nome || '';
  const veiculosDe = (id: string) => assets.filter((a: any) => a.modeloId === id);
  const planosDe = (id: string) => plans.filter((p: any) => (p.modelIds || []).includes(id));
  const t = q.trim().toLowerCase();
  const lista = c.modelos
    .map((m) => ({ ...m, marca: marcaDe(m.marcaId) }))
    .filter((m) => !t || `${m.marca} ${m.nome}`.toLowerCase().includes(t))
    .sort((a, b) => `${a.marca} ${a.nome}`.localeCompare(`${b.marca} ${b.nome}`, 'pt-BR'));
  const excluir = async (m: any) => {
    if (!(await confirmAction({ title: `Excluir o modelo ${m.marca} ${m.nome}?`, detail: planosDe(m.id).length ? 'O modelo sai também dos planos de manutenção que o usam.' : 'O modelo sai da lista.' }))) return;
    try { await removerModeloVeiculo(m.id); toast('Modelo excluído.'); } catch (e: any) { toast(e.message || String(e), { tone: 'crit' }); }
  };
  return (
    <>
      <Card title="Modelos de veículo" icon="ativos" actions={podeEditar && <Button variant="ghost" onClick={() => setEdit({ marcaId: '', novaMarca: '', nome: '', veiculos: [] })}><Icon name="mais" size={16} />Novo modelo</Button>}>
        <p className="text-small text-ink-2 mb-card-head max-w-[80ch]">Cadastre aqui os modelos da frota e ligue os veículos a cada um. O plano de manutenção vale para o modelo: todo veículo ligado a ele segue o plano.</p>
        <SearchInput className="w-full sm:w-80 mb-card-head" placeholder="Buscar marca ou modelo" aria-label="Buscar modelo" value={q} onChange={setQ} />
        <Table onRow={podeEditar ? (i) => { const m = lista[i]; setEdit({ id: m.id, marcaId: m.marcaId, novaMarca: '', nome: m.nome, veiculos: veiculosDe(m.id).map((a: any) => a.id) }); } : undefined}
          emptyState={<EmptyState illustration="ilu-onboarding-frota" layout="row" title={c.modelos.length ? 'Nenhum modelo com essa busca' : 'Nenhum modelo cadastrado'} detail="Cadastre o modelo (ex.: Volvo FH 540) e ligue os veículos dele." />}
          head={['Marca', 'Modelo', 'Veículos', 'Planos de manutenção', '']}
          rows={lista.map((m) => [
            m.marca, <span className="font-medium">{m.nome}</span>, <span className="num">{veiculosDe(m.id).length}</span>,
            planosDe(m.id).map((p: any) => p.name).join(', ') || <span className="text-ink-3">—</span>,
            podeEditar ? <TextButton tone="danger" onClick={(e) => { e.stopPropagation(); excluir(m); }}>Excluir</TextButton> : null,
          ])} />
      </Card>
      {edit && <ModeloModal inicial={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

const NOVA_MARCA = { value: '__nova__', label: 'Cadastrar nova marca' };

function ModeloModal({ inicial, onClose }: { inicial: any; onClose: () => void }) {
  const c: CatalogoAtivos = useStore((s) => s.catalogoAtivos) || CATALOGO_VAZIO;
  // qualquer ativo pode ser de um modelo: o tipo é do ativo, não do modelo
  const veiculos = useStore((s) => opAssets(s));
  const [m, setM] = useState<any>(inicial);
  const [busca, setBusca] = useState('');
  const [salvando, setSalvando] = useState(false);
  const usandoNovaMarca = m.marcaId === '__nova__';
  const repetido = !m.id && !usandoNovaMarca && m.marcaId ? mesmoNome(m.nome, c.modelos.filter((x) => x.marcaId === m.marcaId)) : undefined;
  const valido = chaveCatalogo(m.nome) && (usandoNovaMarca ? chaveCatalogo(m.novaMarca) : m.marcaId) && !repetido;
  // "Cadastrar nova marca" fica sempre na lista, mesmo com a busca digitada (antes sumia ao filtrar)
  const opcoesMarca = [...c.marcas.map((x) => ({ value: x.id, label: x.nome })), NOVA_MARCA];
  const t = busca.trim().toLowerCase();
  const visiveis = veiculos.filter((a: any) => !t || [a.name, a.plate, a.apelido].some((x) => (x || '').toLowerCase().includes(t)));
  const modeloAtual = (a: any) => (a.modeloId && a.modeloId !== m.id ? c.modelos.find((x) => x.id === a.modeloId)?.nome : null);
  const salvar = async () => {
    setSalvando(true);
    try {
      let id = m.id;
      if (id) {
        if (m.nome.trim() !== inicial.nome) await renomearNoCatalogo('modelos', id, m.nome.trim());
      } else {
        const marcaId = usandoNovaMarca ? (await criarMarca(m.novaMarca.trim())).id : m.marcaId;
        id = (await criarModelo(marcaId, m.nome.trim())).id;
      }
      await definirVeiculosDoModelo(id, m.veiculos);
      toast(m.id ? 'Modelo atualizado.' : 'Modelo cadastrado.');
      onClose();
    } catch (e: any) { toast('Não foi possível salvar o modelo: ' + (e.message || e), { tone: 'crit' }); } finally { setSalvando(false); }
  };
  return (
    <Modal open onClose={onClose} title={m.id ? 'Editar modelo' : 'Novo modelo'} width="max-w-3xl"
      footer={<><Button variant="ghost" onClick={onClose}>Cancelar</Button><Button disabled={!valido || salvando} onClick={salvar}>{salvando ? 'Salvando…' : 'Salvar modelo'}</Button></>}>
      <FormGroup cols={2}>
        <Field label="Marca">
          {m.id
            ? <Input disabled value={c.marcas.find((x) => x.id === m.marcaId)?.nome || ''} />
            : <SearchSelect aria-label="Marca" value={m.marcaId} onChange={(v) => setM({ ...m, marcaId: v })} placeholder="Buscar marca"
                options={opcoesMarca} onQuery={async (q) => [...opcoesMarca.filter((o) => o.value !== '__nova__' && o.label.toLowerCase().includes(q)), NOVA_MARCA]} />}
        </Field>
        {usandoNovaMarca && <Field label="Nome da nova marca"><Input value={m.novaMarca} onChange={(e) => setM({ ...m, novaMarca: e.target.value })} placeholder="Ex.: Volvo" /></Field>}
        <Field label="Modelo" hint={repetido ? `Já existe ${repetido.nome} nessa marca` : undefined}><Input value={m.nome} onChange={(e) => setM({ ...m, nome: e.target.value })} placeholder="Ex.: FH 540" /></Field>
      </FormGroup>
      <section aria-label="Veículos do modelo" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2"><h3 className="text-h3 font-semibold mr-auto">Veículos deste modelo</h3><span className="text-small text-ink-2 num">{m.veiculos.length} ligados</span></div>
        <p className="text-small text-ink-2">Marcar um veículo que está em outro modelo troca o modelo dele.</p>
        <SearchInput className="w-full sm:w-72" placeholder="Buscar placa ou nome" aria-label="Buscar veículo" value={busca} onChange={setBusca} />
        <ul className="flex flex-col max-h-72 overflow-auto border border-line rounded-ctl">
          {visiveis.map((a: any) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2 border-t border-line first:border-t-0">
              <Check aria-label={`Ligar ${a.name}`} checked={m.veiculos.includes(a.id)} onChange={(v) => setM({ ...m, veiculos: v ? [...m.veiculos, a.id] : m.veiculos.filter((x: string) => x !== a.id) })} />
              <AssetName name={a.name} />
              {modeloAtual(a) && <span className="text-caption text-ink-2">hoje em {modeloAtual(a)}</span>}
            </li>
          ))}
          {!visiveis.length && <li className="px-3 py-2 text-small text-ink-3">Nenhum veículo com essa busca.</li>}
        </ul>
      </section>
    </Modal>
  );
}
