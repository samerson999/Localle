// Console › API › Documentação da chave mestra: o OpenAPI das rotas /v1/clientes/... (só superadmin lê). A documentação
// pública (/api/v1/docs) não menciona a chave mestra (decisão 23/11), então ela é lida aqui, pela sessão do Console.
import { Fragment, useMemo, useState } from 'react';
import { Callout, Card, EmptyState, SearchInput, Section, Skeleton, Table } from '../ui';
import { useAdminQuery } from '../../lib/localleApi';
import { chavesMestrasApi, type OpenApiDoc, type OpenApiParametro, type OpenApiSchema } from '../../lib/apiChavesApi';

const GRUPOS: Record<string, string> = {
  clientes: 'Clientes', veiculos: 'Veículos', empresa: 'Empresa', grupos: 'Grupos', operacoes: 'Operações', rastreadores: 'Rastreadores',
  motoristas: 'Motoristas', cercas: 'Cercas', regras: 'Regras', posicoes: 'Posições', eventos: 'Eventos', alertas: 'Alertas',
  comandos: 'Comandos', relatorios: 'Relatórios', viagens: 'Viagens', jornada: 'Jornada', ranking: 'Ranking',
  abastecimentos: 'Abastecimentos', multas: 'Multas', manutencao: 'Manutenção', checklists: 'Checklists', pneus: 'Pneus',
};

interface Rota { metodo: string; caminho: string; descricao: string; parametros: OpenApiParametro[]; resposta?: OpenApiSchema }

/** `/v1/clientes/{clientId}/veiculos/{id}` → `veiculos`; `/v1/clientes` → `clientes`. */
const grupoDe = (caminho: string) => caminho.replace(/^\/v1\/clientes(\/\{clientId\})?\/?/, '').split('/')[0] || 'clientes';

/** Trecho do guia: `código` e **negrito**, como no Swagger. */
function Texto({ children }: { children: string }) {
  return (
    <>
      {children.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((t, i) =>
        t.startsWith('`') ? <code key={i} className="font-mono text-[0.92em] bg-surface-muted rounded px-1">{t.slice(1, -1)}</code>
          : t.startsWith('**') ? <strong key={i} className="font-semibold">{t.slice(2, -2)}</strong>
            : <Fragment key={i}>{t}</Fragment>,
      )}
    </>
  );
}

const nomeDoRef = (ref?: string) => ref?.split('/').pop() ?? '';

function tipoDe(s: OpenApiSchema | undefined): string {
  if (!s) return '—';
  if (s.$ref) return nomeDoRef(s.$ref);
  const base = s.type === 'array' ? `${tipoDe(s.items)}[]` : s.enum ? s.enum.map((v) => `"${v}"`).join(' | ') : (s.format ? `${s.type} (${s.format})` : s.type) ?? 'objeto';
  return s.nullable ? `${base} | null` : base;
}

/** Campos da resposta: a página `{ dados, proximoCursor }` mostra também os campos de cada item. */
function CamposDaResposta({ doc, schema }: { doc: OpenApiDoc; schema?: OpenApiSchema }) {
  const resolver = (s?: OpenApiSchema) => (s?.$ref ? doc.components?.schemas?.[nomeDoRef(s.$ref)] : s);
  const raiz = resolver(schema?.type === 'array' ? schema.items : schema);
  if (!raiz?.properties) return <p className="text-small text-ink-2">Resposta: <span className="font-mono">{tipoDe(schema)}</span></p>;
  const blocos: { titulo: string; s: OpenApiSchema }[] = [{ titulo: schema?.type === 'array' ? `Cada item (${tipoDe(schema)})` : `Resposta (${tipoDe(schema)})`, s: raiz }];
  const dados = raiz.properties.dados;
  const item = resolver(dados?.type === 'array' ? dados.items : undefined);
  if (item?.properties) blocos.push({ titulo: `Cada item de dados (${tipoDe(dados?.items)})`, s: item });
  return (
    <>
      {blocos.map((b) => (
        <div key={b.titulo} className="flex flex-col gap-tight">
          <span className="text-small font-medium">{b.titulo}</span>
          <Table dense minWidth={520} pageSize={200} card={false} head={['Campo', 'Tipo', 'Descrição']}
            rows={Object.entries(b.s.properties!).map(([nome, p]) => [
              <span className="text-small font-mono">{nome}</span>,
              <span className="text-small font-mono text-ink-2">{tipoDe(p)}</span>,
              <span className="text-small text-ink-2">{p.description ? <Texto>{p.description}</Texto> : '—'}</span>,
            ])} />
        </div>
      ))}
    </>
  );
}

function RotaDetalhe({ doc, rota }: { doc: OpenApiDoc; rota: Rota }) {
  return (
    <details className="border-t border-line first:border-t-0 group">
      <summary className="flex flex-wrap items-baseline gap-x-stack gap-y-hair py-3 cursor-pointer list-none">
        <span className="text-caption font-semibold text-brand-ink">{rota.metodo}</span>
        <span className="text-small font-mono break-all">{rota.caminho}</span>
        {rota.descricao && <span className="text-small text-ink-2 basis-full"><Texto>{rota.descricao.split('\n')[0]}</Texto></span>}
      </summary>
      <div className="flex flex-col gap-stack pb-4">
        {rota.descricao.includes('\n') && <p className="text-small text-ink-2 whitespace-pre-line"><Texto>{rota.descricao.split('\n').slice(1).join('\n').trim()}</Texto></p>}
        {rota.parametros.length > 0 && (
          <Table dense minWidth={520} pageSize={100} card={false} head={['Parâmetro', 'Onde', 'Descrição']}
            rows={rota.parametros.map((p) => [
              <span className="text-small font-mono">{p.name}{p.required && <span className="text-crit-ink" title="Obrigatório"> *</span>}</span>,
              <span className="text-small text-ink-2">{p.in === 'path' ? 'caminho' : 'consulta'} · <span className="font-mono">{tipoDe(p.schema)}</span></span>,
              <span className="text-small text-ink-2">{p.description ? <Texto>{p.description}</Texto> : '—'}</span>,
            ])} />
        )}
        <CamposDaResposta doc={doc} schema={rota.resposta} />
      </div>
    </details>
  );
}

export function DocumentacaoMestraAba() {
  const { data: doc, error, loading } = useAdminQuery(chavesMestrasApi.documentacao);
  const [busca, setBusca] = useState('');

  const grupos = useMemo(() => {
    const porGrupo = new Map<string, Rota[]>();
    for (const [caminho, item] of Object.entries(doc?.paths ?? {})) {
      for (const [metodo, op] of Object.entries(item)) {
        const rota: Rota = {
          metodo: metodo.toUpperCase(), caminho, descricao: [op.summary, op.description].filter(Boolean).join('\n'),
          parametros: op.parameters ?? [], resposta: op.responses?.['200']?.content?.['application/json']?.schema,
        };
        const g = grupoDe(caminho);
        porGrupo.set(g, [...(porGrupo.get(g) ?? []), rota]);
      }
    }
    const q = busca.trim().toLowerCase();
    return [...porGrupo.entries()]
      .map(([g, rotas]) => ({ g, rotas: q ? rotas.filter((r) => `${r.caminho} ${r.descricao} ${GRUPOS[g] ?? g}`.toLowerCase().includes(q)) : rotas }))
      .filter((x) => x.rotas.length > 0);
  }, [doc, busca]);

  if (error) return <Callout tone="crit">Não foi possível carregar a documentação: {error}</Callout>;
  if (loading && !doc) return <div className="flex flex-col gap-stack"><Skeleton className="h-40" /><Skeleton className="h-64" /></div>;
  if (!doc) return null;

  return (
    <>
      <Section title="Como usar a chave mestra" description="Uso interno da equipe: esta documentação só aparece aqui no Console. A documentação dos clientes fica em /api/v1/docs.">
        <Card>
          <div className="flex flex-col gap-stack text-small">
            {(doc.info.description ?? '').split(/\n\s*\n/).map((p, i) => <p key={i}><Texto>{p.replace(/\n/g, ' ')}</Texto></p>)}
          </div>
        </Card>
      </Section>
      <Section title="Rotas" description={`${Object.keys(doc.paths).length} rotas, todas GET. Base: /api. Toque numa rota para ver parâmetros e campos da resposta.`}
        actions={<SearchInput value={busca} onChange={setBusca} placeholder="Buscar rota" aria-label="Buscar rota" />}>
        {grupos.length === 0 && <EmptyState icon="busca" title="Nenhuma rota encontrada" detail="Tente outro termo." />}
        {grupos.map(({ g, rotas }) => (
          <Card key={g} title={GRUPOS[g] ?? g}>
            <div className="flex flex-col">{rotas.map((r) => <RotaDetalhe key={`${r.metodo} ${r.caminho}`} doc={doc} rota={r} />)}</div>
          </Card>
        ))}
      </Section>
    </>
  );
}
