import { useState } from 'react';
import { opAssets } from '../../lib/assetLifecycle';
import { CATALOGO_VAZIO, type CatalogoAtivos, chaveCatalogo, mesmoNome } from '../../lib/catalogoAtivos';
import { criarMarca, renomearNoCatalogo } from '../../lib/localleApi';
import { usePode } from '../../lib/permissoes';
import { useStore } from '../../lib/store';
import { Button, Card, EmptyState, InlineInput, Input, SearchInput, Table, toast } from '../ui';

/** Cadastro de marcas: a marca nasce aqui (ou no Novo modelo) e o modelo é cadastrado em Ativos › Modelos. */
export function MarcasVeiculo() {
  const c: CatalogoAtivos = useStore((s) => s.catalogoAtivos) || CATALOGO_VAZIO;
  const assets = useStore((s) => opAssets(s));
  const podeEditar = usePode('ativos.editar');
  const [novo, setNovo] = useState('');
  const [q, setQ] = useState('');
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const erro = (pre: string) => (e: any) => toast(pre + (e.message || e), { tone: 'crit' });
  const modelosDe = (id: string) => c.modelos.filter((m) => m.marcaId === id);
  const veiculosDe = (id: string) => assets.filter((a: any) => modelosDe(id).some((m) => m.id === a.modeloId)).length;
  const t = q.trim().toLowerCase();
  const lista = c.marcas.filter((m) => !t || m.nome.toLowerCase().includes(t)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const criar = async () => {
    const parecida = mesmoNome(novo, c.marcas);
    if (parecida) return toast(`Já existe a marca ${parecida.nome}.`, { tone: 'crit' });
    try { await criarMarca(novo.trim()); toast(`${novo.trim()} adicionada.`); setNovo(''); } catch (e: any) { erro('Não foi possível salvar: ')(e); }
  };
  const renomear = (m: { id: string; nome: string }) => {
    const nome = (nomes[m.id] ?? m.nome).trim();
    if (!nome || nome === m.nome) return;
    renomearNoCatalogo('marcas', m.id, nome).then(() => setNomes(({ [m.id]: _, ...r }) => r)).catch(erro('Nome não gravado: '));
  };
  return (
    <Card title="Marcas" icon="ativos">
      <p className="text-small text-ink-2 mb-card-head max-w-[80ch]">Cadastre as marcas da frota. Os modelos de cada marca se cadastram em Ativos › Modelos.</p>
      {podeEditar && (
        <div className="flex flex-wrap gap-tight mb-card-head max-w-lg">
          <Input className="flex-1 min-w-[200px]" value={novo} onChange={(e) => setNovo(e.target.value)} placeholder="Ex.: Volvo" aria-label="Nome da nova marca" />
          <Button disabled={!chaveCatalogo(novo)} onClick={criar}>Adicionar marca</Button>
        </div>
      )}
      <SearchInput className="w-full sm:w-80 mb-card-head" placeholder="Buscar marca" aria-label="Buscar marca" value={q} onChange={setQ} />
      <Table emptyState={<EmptyState illustration="ilu-onboarding-frota" layout="row" title={c.marcas.length ? 'Nenhuma marca com essa busca' : 'Nenhuma marca cadastrada'} detail="Adicione a marca (ex.: Volvo) e depois cadastre os modelos dela." />}
        head={['Marca', 'Modelos', 'Veículos']}
        rows={lista.map((m) => [
          podeEditar
            ? <InlineInput aria-label={`Nome da marca ${m.nome}`} className="font-medium w-full" value={nomes[m.id] ?? m.nome} onChange={(e) => setNomes({ ...nomes, [m.id]: e.target.value })} onBlur={() => renomear(m)} />
            : <span className="font-medium">{m.nome}</span>,
          <span className="num">{modelosDe(m.id).length}</span>,
          <span className="num">{veiculosDe(m.id)}</span>,
        ])} />
    </Card>
  );
}
