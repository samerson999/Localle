import { describe, expect, it, vi } from 'vitest';
import { fmtCoord } from './reportExport';

// jsPDF sem download: guarda o conteúdo gerado para o teste ler
vi.mock('jspdf', async (orig) => {
  const m: any = await orig();
  class SemDownload extends m.default {
    constructor(...a: any[]) { super(...a); (this as any).save = () => { (globalThis as any).__pdf = (this as any).output(); return this; }; }
  }
  return { ...m, default: SemDownload };
});

// Sprint de monitoramento 28/10/2026, bug 4: coordenada exportada com casas variáveis/mal lida no Excel.
describe('fmtCoord', () => {
  it('6 casas fixas, ponto decimal, sinal preservado', () => {
    expect(fmtCoord(-8.0512345678)).toBe('-8.051235');
    expect(fmtCoord(-34.9)).toBe('-34.900000');
    expect(fmtCoord('-8.05')).toBe('-8.050000'); // a API devolve numeric como texto
    expect(fmtCoord(0)).toBe('0.000000');
  });

  it('sem valor válido sai vazio, nunca "NaN"', () => {
    expect(fmtCoord(null)).toBe('');
    expect(fmtCoord(undefined)).toBe('');
    expect(fmtCoord('')).toBe('');
    expect(fmtCoord('abc')).toBe('');
  });
});

// Sprint de monitoramento 28/10/2026, melhoria 5: identidade da revenda no cabeçalho e paginação "N de M".
describe('PDF dos relatórios', () => {
  it('cor da marca: usa a da revenda; cor clara pede texto escuro; inválida cai no azul da Localle', async () => {
    const { corDaMarca } = await import('./reportExport');
    expect(corDaMarca('#2251E6')).toEqual({ rgb: [34, 81, 230], textoEscuro: false });
    expect(corDaMarca('#FACC15').textoEscuro).toBe(true);
    expect(corDaMarca('azul').rgb).toEqual([34, 81, 230]);
    expect(corDaMarca(undefined).rgb).toEqual([34, 81, 230]);
  });

  it('várias páginas: rodapé com "Página N de M" preenchido e nome da marca no cabeçalho', async () => {
    const { pdf } = await import('./reportExport');
    const rows = Array.from({ length: 120 }, (_, i) => [`linha ${i}`, i]);
    await pdf({ file: 't.pdf', titulo: 'Teste', cliente: 'Cliente X', usuario: 'Ana', role: 'gestor', meta: [{ label: 'Período', value: 'hoje' }],
      sections: [{ title: 'Seção', head: ['A', 'B'], rows }], marca: { name: 'Revenda Exemplo', tagline: 'Rastreamento', color: '#0F766E' } });
    const saida: string = (globalThis as any).__pdf;
    const paginas = (saida.match(/\/Type \/Page\b/g) || []).length;
    expect(paginas).toBeGreaterThan(1);
    expect(saida).toContain(`de ${paginas}`);
    expect(saida).not.toContain('{total}');
    expect(saida).toContain('Revenda Exemplo');
  });

  // 15/12/2026: aceite da sprint — cabeçalho com a marca, tabelas legíveis, paginação correta
  it('toda página tem cabeçalho e "Página N de M" exato, inclusive a da nota que não coube', async () => {
    const { pdf } = await import('./reportExport');
    const rows = Array.from({ length: 33 }, (_, i) => [`15/12/2026 10:${String(i % 60).padStart(2, '0')}`, `Rua ${i}`]);
    await pdf({ file: 't.pdf', titulo: 'Relatorio X', cliente: 'Cliente X', usuario: 'Ana', role: 'gestor', meta: [{ label: 'Período', value: 'hoje' }],
      sections: [{ title: 'Seção longa', head: ['Data/hora', 'Endereço'], rows }], nota: 'Nota final. '.repeat(400), marca: { name: 'Revenda Exemplo' } });
    const saida: string = (globalThis as any).__pdf;
    const paginas = (saida.match(/\/Type \/Page\b/g) || []).length;
    expect(paginas).toBeGreaterThan(1);
    for (let n = 1; n <= paginas; n++) expect(saida).toContain(`Página ${n} de ${paginas}`);
    expect(saida.split('Relatorio X').length - 1).toBe(paginas);
  });

  it('tabela que passa de página repete o título da seção como continuação', async () => {
    const { pdf } = await import('./reportExport');
    const rows = Array.from({ length: 150 }, (_, i) => [`linha ${i}`, i]);
    await pdf({ file: 't.pdf', titulo: 'T', cliente: 'C', usuario: 'Ana', role: 'gestor', meta: [],
      sections: [{ title: 'ABC1D23 - posicoes', head: ['A', 'B'], rows }], marca: { name: 'R' } });
    // o jsPDF escapa o parêntese no conteúdo da página
    expect((globalThis as any).__pdf).toContain('ABC1D23 - posicoes \\(continua');
  });

  it('logo PNG entra como imagem; sem logo, o nome da marca vai por extenso', async () => {
    const { pdf, logoParaPdf } = await import('./reportExport');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    expect(await logoParaPdf(png)).toBe(png);
    expect(await logoParaPdf('')).toBeNull();
    expect(await logoParaPdf('https://exemplo.com/logo.png')).toBeNull();
    await pdf({ file: 't.pdf', titulo: 'T', cliente: 'C', usuario: 'Ana', role: 'gestor', meta: [], sections: [{ title: 'S', head: ['A'], rows: [] }],
      marca: { name: 'Marca Com Logo', logo: png } });
    const saida: string = (globalThis as any).__pdf;
    expect(saida).toContain('/Subtype /Image');
    expect(saida).not.toContain('Marca Com Logo');
  });
});

describe('estilo das colunas do PDF', () => {
  const medir = (s: string) => s.length * 4; // ~4 pt por caractere em helvetica 8
  it('números (km, km/h, duração, coordenada, moeda) à direita; texto à esquerda; Total e traço não contam', async () => {
    const { estilosColunas } = await import('./reportExport');
    const head = ['Veículo', 'Distância', 'Vel.', 'Tempo', 'Lat', 'Valor', 'Endereço'];
    const rows = [
      ['ABC1D23', '120 km', '88 km/h', '2h05', '-8.051235', 'R$ 1.234,50', 'Av. Boa Viagem, 1000 - Recife'],
      ['Total', '—', '90 km/h', '10h00', '', 'R$ 10,00', ''],
    ];
    const e = estilosColunas(head, rows, medir, 786);
    expect(e[0].halign).toBeUndefined();
    for (const c of [1, 2, 3, 4, 5]) expect(e[c].halign).toBe('right');
    expect(e[6].halign).toBeUndefined();
  });

  it('coluna curta ganha largura mínima (data/hora não quebra); texto longo não; colunas curtas demais juntas, nenhuma', async () => {
    const { estilosColunas } = await import('./reportExport');
    const longo = 'Rua muito comprida de um bairro distante, 1234 - Jaboatão dos Guararapes - PE';
    const e = estilosColunas(['Data/hora', 'Endereço'], [['15/12/2026 10:22', longo]], medir, 786);
    expect(e[0].minCellWidth).toBe(16 * 4 + 12);
    expect(e[1].minCellWidth).toBeUndefined();
    const muitas = estilosColunas(Array(10).fill('X'), [Array(10).fill('15/12/2026 10:22')], medir, 500);
    expect(Object.values(muitas).every((c) => c.minCellWidth === undefined)).toBe(true);
  });
});

// Sprint de monitoramento 28/10/2026, melhoria 6: Excel com as seções do PDF, uma por aba.
describe('nome das abas do Excel', () => {
  it('até 31 caracteres, sem caracteres proibidos e sem repetir', async () => {
    const { nomeAba } = await import('./reportExport');
    const usados = new Set<string>();
    expect(nomeAba('Resumo por veículo', usados)).toBe('Resumo por veículo');
    expect(nomeAba('Resumo por veículo', usados)).toBe('Resumo por veículo (2)');
    expect(nomeAba('ABC1D23 · Veículo ABC1D23 — paradas/[x]?', usados).length).toBeLessThanOrEqual(31);
    expect(nomeAba('a:b\c/d?e*f[g]h', usados)).not.toMatch(/[:\/?*[\]]/);
    expect(nomeAba('', usados)).toBe('Aba');
  });
});
