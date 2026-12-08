import { useState } from 'react';
import { Icon } from '../icons';
import { Check, IconButton, Pagination, SearchInput } from '../ui';

const POR_PAGINA = 8;

/**
 * Modelos do plano: os escolhidos ficam em cima (removíveis); abaixo, busca por nome e lista paginada, um por linha.
 * Antes eram todos os checkboxes soltos — com 100+ modelos a tela virava uma parede.
 */
export function SeletorModelos({ modelos, value, onChange, veiculosDe }: {
  modelos: { id: string; label: string }[]; value: string[]; onChange: (ids: string[]) => void; veiculosDe: (id: string) => number;
}) {
  const [q, setQ] = useState('');
  const [pagina, setPagina] = useState(1);
  const t = q.trim().toLowerCase();
  const filtrados = modelos.filter((m) => !t || m.label.toLowerCase().includes(t)).sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const atual = Math.min(pagina, paginas);
  const daPagina = filtrados.slice((atual - 1) * POR_PAGINA, atual * POR_PAGINA);
  const escolhidos = value.map((id) => modelos.find((m) => m.id === id)).filter(Boolean) as { id: string; label: string }[];
  const alternar = (id: string, v: boolean) => onChange(v ? [...value, id] : value.filter((x) => x !== id));
  return (
    <div className="flex flex-col gap-2">
      {escolhidos.length > 0 && (
        <ul aria-label="Modelos escolhidos" className="flex flex-wrap gap-tight">
          {escolhidos.map((m) => (
            <li key={m.id} className="inline-flex items-center gap-hair rounded-chip bg-card-2 border border-line pl-2 text-small">
              {m.label}
              <IconButton size="sm" aria-label={`Tirar ${m.label} do plano`} onClick={() => alternar(m.id, false)}><Icon name="fechar" size={14} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      <SearchInput className="w-full sm:w-80" placeholder="Buscar modelo pelo nome" aria-label="Buscar modelo" value={q} onChange={(v) => { setQ(v); setPagina(1); }} />
      <ul className="flex flex-col border border-line rounded-ctl">
        {daPagina.map((m) => (
          <li key={m.id} className="flex items-center gap-3 px-3 py-2 border-t border-line first:border-t-0">
            <Check label={m.label} checked={value.includes(m.id)} onChange={(v) => alternar(m.id, v)} />
            <span className="ml-auto text-caption text-ink-2 num whitespace-nowrap">{veiculosDe(m.id)} veíc.</span>
          </li>
        ))}
        {!daPagina.length && <li className="px-3 py-2 text-small text-ink-3">Nenhum modelo com esse nome.</li>}
      </ul>
      {paginas > 1 && <Pagination compact page={atual} pages={paginas} onChange={setPagina} total={filtrados.length} pageSize={POR_PAGINA} />}
    </div>
  );
}
