// Exportação dos relatórios: CSV, Excel (XLSX) e PDF, todos baixados direto pelo navegador (sem passar
// pela caixa de diálogo de impressão). NO PRODUTO REAL o backend pode gerar os três formatos sob demanda,
// mas o conteúdo e as colunas são os mesmos.
// xlsx e jspdf (~280 KB comprimidos) só baixam quando a pessoa exporta: antes vinham junto com a tela de cada relatório.
import { useStore } from './store';

export { fmtCoord } from './geocode';

export type ReportMeta = { empresa: string; periodo: string; filtros: string; emitidoEm: string };
export type PdfSection = { title: string; head: string[]; rows: (string | number)[][] };

// biblioteca baixada na hora; sem rede (ou arquivo de um deploy anterior que já saiu do servidor), a falha sobe com
// uma frase para a tela — quem chama (ExportReportModal, Faturamento) mostra o aviso
async function carregar<T>(lib: () => Promise<T>): Promise<T> {
  try { return await lib(); } catch (e) {
    console.error('Gerador de arquivo não carregou', e);
    throw new Error('Não foi possível carregar o gerador do arquivo. Confira a conexão ou recarregue a página e tente de novo.');
  }
}

export function csv(name: string, head: string[], rows: (string | number)[][]) {
  const esc = (x: any) => { const s = String(x ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob(['﻿' + [head, ...rows].map((r) => r.map(esc).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
  // link no documento durante o clique (o Firefox e o Safari ignoram clique em link solto); endereço liberado depois
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// Nome de aba do Excel: até 31 caracteres, sem : \ / ? * [ ], único na pasta de trabalho.
export function nomeAba(titulo: string, usados: Set<string>) {
  const base = (titulo.replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim() || 'Aba').slice(0, 31);
  let nome = base, n = 2;
  while (usados.has(nome.toLowerCase())) { const suf = ` (${n++})`; nome = base.slice(0, 31 - suf.length) + suf; }
  usados.add(nome.toLowerCase());
  return nome;
}

/**
 * Excel com a tabela principal na 1ª aba e, em `extras`, as demais seções do PDF (resumo por veículo, eventos e
 * paradas…) cada uma na sua aba, com as mesmas colunas (sprint 28/10/2026, melhoria 6). O CSV, que só comporta uma
 * tabela, leva a principal.
 */
export async function xlsx(name: string, meta: ReportMeta, head: string[], rows: (string | number)[][], extras: PdfSection[] = [], principal = 'Relatório') {
  const cab = [[meta.empresa], [meta.periodo], [meta.filtros], [`Emitido em ${meta.emitidoEm}`], []];
  const XLSX = await carregar(() => import('xlsx'));
  const wb = XLSX.utils.book_new();
  const usados = new Set<string>();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...cab, head, ...rows]), nomeAba(principal, usados));
  for (const s of extras) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...cab, s.head, ...s.rows]), nomeAba(s.title, usados));
  XLSX.writeFile(wb, name);
}

// Nome de arquivo no padrão Localle: Relatorio_<Titulo>_<placa ou intervalo de dias>.pdf
export function pdfFileName(titulo: string, from: number, to: number, filtro?: string) {
  const slug = titulo.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '_');
  const d2 = (n: number) => String(n).padStart(2, '0');
  const partsOf = (ms: number) => { const d = new Date(ms); return { day: d2(d.getDate()), month: d2(d.getMonth() + 1), year: d.getFullYear() }; };
  const a = partsOf(from), b = partsOf(to);
  const datePart = filtro
    ? `${filtro}_${b.day}-${b.month}-${b.year}`
    : a.day === b.day && a.month === b.month && a.year === b.year ? `${a.day}-${a.month}-${a.year}`
    : a.month === b.month && a.year === b.year ? `${a.day}-${b.day}-${a.month}-${a.year}`
    : `${a.day}-${a.month}-${a.year}_a_${b.day}-${b.month}-${b.year}`;
  return `Relatorio_${slug}_${datePart}.pdf`;
}

export type PdfMetaItem = { label: string; value: string };

const ROLE_LABEL: Record<string, string> = { gestor: 'gestor', revenda: 'revenda', locale: 'administrador', portaria: 'portaria' };

// A fonte padrão do jsPDF (helvetica/WinAnsi) não tem glifo para →/–/— etc.: sem isso o texto não quebra
// certo (splitTextToSize erra a largura) e uma coluna invade a outra. Troca por equivalentes em ASCII.
const clean = (s: unknown) => String(s ?? '').replace(/[→➝➔↦]/g, '-').replace(/[–—]/g, '-');

export type MarcaPdf = { name: string; tagline?: string; color?: string; logo?: string };

const AZUL_LOCALLE: [number, number, number] = [34, 81, 230];
/** Cor da faixa do cabeçalho (cor da revenda, ou o azul da Localle) e se o texto sobre ela precisa ser escuro. */
export function corDaMarca(hex?: string): { rgb: [number, number, number]; textoEscuro: boolean } {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
  const rgb: [number, number, number] = m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as [number, number, number] : AZUL_LOCALLE;
  // luminância relativa (WCAG): acima de ~0,45 o branco perde contraste — texto grafite
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  return { rgb, textoEscuro: L > 0.45 };
}

const marcaAtual = (): MarcaPdf => { try { return useStore.getState().revenda?.branding || { name: 'Localle' }; } catch { return { name: 'Localle' }; } };

/**
 * Logo da revenda em PNG/JPEG para o jsPDF, que não lê SVG nem WebP: esses passam por um canvas. Sem imagem (ou se
 * ela não carregar), `null` — o cabeçalho cai no nome da marca por extenso.
 */
export async function logoParaPdf(src?: string): Promise<string | null> {
  if (!src) return null;
  if (/^data:image\/(png|jpe?g);/i.test(src)) return src;
  if (!/^data:image\//i.test(src) || typeof Image === 'undefined') return null;
  return new Promise((res) => {
    const img = new Image();
    const t = setTimeout(() => res(null), 3000);
    img.onload = () => {
      clearTimeout(t);
      try {
        const h = 160, w = Math.round((img.naturalWidth / img.naturalHeight) * h);
        if (!w || !Number.isFinite(w)) return res(null);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d'); if (!ctx) return res(null);
        ctx.drawImage(img, 0, 0, w, h);
        res(c.toDataURL('image/png'));
      } catch { res(null); }
    };
    img.onerror = () => { clearTimeout(t); res(null); };
    img.src = src;
  });
}

// quantidade, distância, velocidade, duração (2h05), moeda, coordenada: alinhados à direita para comparar de relance
const NUMERICO = /^[-+]?(R\$\s?)?\d[\d.]*(,\d+)?\s?(km\/h|km|%|L|h|min|kWh)?$|^-?\d+h\d{2}$/;
const VAZIO = (v: string) => v === '' || v === '—' || v === '-';

export type EstiloColuna = { halign?: 'left' | 'right'; minCellWidth?: number };
/**
 * Estilo de cada coluna a partir do conteúdo: números à direita, e coluna curta (data/hora, placa, coordenada) com
 * largura mínima do seu maior valor, para não quebrar em duas linhas. Texto longo (endereço) fica com o que sobra.
 * `medir` devolve a largura do texto em pt na fonte do corpo; amostra das primeiras 400 linhas.
 */
export function estilosColunas(head: string[], rows: (string | number)[][], medir: (s: string) => number, larguraUtil: number): Record<number, EstiloColuna> {
  const amostra = rows.slice(0, 400);
  const estilos: Record<number, EstiloColuna> = {};
  let somaMin = 0;
  head.forEach((_, c) => {
    const valores = amostra.map((r) => clean(r[c]).trim()).filter((v) => !VAZIO(v) && v !== 'Total');
    const numerico = valores.length > 0 && valores.every((v) => NUMERICO.test(v));
    const maior = valores.reduce((m, v) => Math.max(m, medir(v)), 0);
    const e: EstiloColuna = {};
    if (numerico) e.halign = 'right';
    if (maior > 0 && maior <= 120) { e.minCellWidth = Math.ceil(maior) + 12; somaMin += e.minCellWidth; }
    estilos[c] = e;
  });
  // colunas curtas demais para caber juntas: deixa o autotable distribuir em vez de espremer o endereço a nada
  if (somaMin > larguraUtil * 0.8) Object.values(estilos).forEach((e) => delete e.minCellWidth);
  return estilos;
}

// PDF no padrão visual da plataforma (sprint 28/10/2026, melhoria 5; refeito em 15/12/2026): cabeçalho branco com o
// logo da revenda (ou nome e slogan) e um filete na cor dela — o logo fica legível qualquer que seja a cor —, caixa de
// filtros, tabelas zebradas com cabeçalho repetido e o título da seção "(continuação)" nas páginas seguintes, e rodapé
// com emissor/usuário e "Página N de M". Cabeçalho e rodapé são desenhados no fim, em todas as páginas, já com o total.
export async function pdf(opts: { file: string; titulo: string; cliente: string; usuario: string; role: string; meta: PdfMetaItem[]; sections: PdfSection[]; nota?: string; marca?: MarcaPdf }) {
  const { file, titulo, cliente, usuario, role, meta, sections, nota } = opts;
  const marca = opts.marca ?? marcaAtual();
  const { rgb, textoEscuro } = corDaMarca(marca.color);
  const [{ default: jsPDF }, { default: autoTable }] = await carregar(() => Promise.all([import('jspdf'), import('jspdf-autotable')]));
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 28;
  const TOPO = 68; // conteúdo começa abaixo do cabeçalho
  const BASE = 40; // e termina acima do rodapé
  const TINTA = 20, CINZA = 110;
  const emitidoEm = new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  let logo: { data: string; w: number; h: number } | null = null;
  const logoSrc = await logoParaPdf(marca.logo);
  if (logoSrc) {
    try {
      const pr = doc.getImageProperties(logoSrc);
      const ratio = pr.width / pr.height;
      // cabe em 150 x 30 pt sem distorcer
      const h = Math.min(30, 150 / ratio);
      logo = { data: logoSrc, w: h * ratio, h };
    } catch { logo = null; }
  }

  const header = () => {
    if (logo) {
      // alias: a imagem entra uma vez no arquivo e se repete por referência; FAST comprime (sem isso, ~400 KB a mais)
      doc.addImage(logo.data, /^data:image\/png/i.test(logo.data) ? 'PNG' : 'JPEG', M, 14 + (30 - logo.h) / 2, logo.w, logo.h, 'logo', 'FAST');
    } else {
      // cor clara demais para texto sobre branco (amarelo etc.): o nome sai em grafite
      if (textoEscuro) doc.setTextColor(TINTA); else doc.setTextColor(...rgb);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
      doc.text(clean(marca.name || 'Localle'), M, marca.tagline ? 28 : 34);
      if (marca.tagline) { doc.setTextColor(CINZA); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.text(clean(marca.tagline), M, 40); }
    }
    doc.setTextColor(TINTA); doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    doc.text(clean(titulo), W - M, 27, { align: 'right' });
    doc.setTextColor(CINZA); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
    doc.text(clean(`Cliente: ${cliente} · Emitido em ${emitidoEm}`), W - M, 40, { align: 'right' });
    doc.setFillColor(...rgb);
    doc.rect(M, 51, W - 2 * M, 2, 'F');
  };

  const footer = (n: number, total: number) => {
    doc.setDrawColor(224); doc.setLineWidth(0.5);
    doc.line(M, H - 28, W - M, H - 28);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(130);
    doc.text(clean(`Gerado por Plataforma Localle · Usuário: ${usuario} (${ROLE_LABEL[role] || role}) · Horários em America/Recife (UTC-3)`), M, H - 16);
    doc.text(`Página ${n} de ${total}`, W - M, H - 16, { align: 'right' });
  };

  // filtros em colunas iguais; a altura acompanha o valor mais longo (quebra em até 3 linhas)
  const metaBox = (y: number) => {
    if (!meta.length) return y;
    const colW = (W - 2 * M) / meta.length;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
    const linhas = meta.map((m) => (doc.splitTextToSize(clean(m.value), colW - 22) as string[]).slice(0, 3));
    const boxH = 26 + (Math.max(...linhas.map((l) => l.length)) - 1) * 10.5;
    doc.setFillColor(246, 248, 251);
    doc.rect(M, y, W - 2 * M, boxH, 'F');
    doc.setFillColor(...rgb);
    doc.rect(M, y, 2.5, boxH, 'F');
    meta.forEach((m, i) => {
      const x = M + 12 + i * colW;
      doc.setTextColor(CINZA); doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
      doc.text(clean(m.label), x, y + 11);
      doc.setTextColor(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
      doc.text(linhas[i], x, y + 22);
    });
    return y + boxH + 20;
  };

  const tituloSecao = (t: string, y: number) => {
    doc.setTextColor(TINTA); doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5);
    doc.text(clean(t), M, y);
  };

  sections.forEach((s, i) => {
    let startY = i === 0 ? metaBox(TOPO) : (doc as any).lastAutoTable.finalY + 26;
    // título sem espaço para o cabeçalho da tabela e ao menos duas linhas: a seção começa na página seguinte
    if (startY > H - BASE - 70) { doc.addPage(); startY = TOPO + 8; }
    tituloSecao(s.title, startY);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    const colunas = estilosColunas(s.head, s.rows, (t) => doc.getTextWidth(t), W - 2 * M);
    autoTable(doc, {
      head: [s.head.map((h, c) => ({ content: clean(h), styles: { halign: colunas[c]?.halign ?? 'left' } }))],
      body: s.rows.length
        ? s.rows.map((r) => r.map(clean))
        : [[{ content: 'Nada para exportar neste período.', colSpan: Math.max(1, s.head.length), styles: { halign: 'center', textColor: CINZA, fontStyle: 'italic' } }]],
      startY: startY + 8,
      // nas páginas seguintes a tabela começa mais abaixo, para caber o título "(continuação)"
      margin: { left: M, right: M, top: TOPO + 22, bottom: BASE },
      columnStyles: colunas,
      styles: { font: 'helvetica', fontSize: 8, cellPadding: { top: 4.5, bottom: 4.5, left: 6, right: 6 }, textColor: 35, valign: 'middle', overflow: 'linebreak', lineColor: [226, 230, 236], lineWidth: { bottom: 0.4 } },
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontStyle: 'bold', lineWidth: 0 },
      alternateRowStyles: { fillColor: [246, 248, 251] },
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      didParseCell: (data) => {
        if (data.row.section !== 'body' || String((data.row.raw as any)?.[0]).trim() !== 'Total') return;
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = [236, 240, 245];
        data.cell.styles.lineWidth = { top: 0.8, bottom: 0.4 };
        data.cell.styles.lineColor = [148, 163, 184];
      },
      didDrawPage: (data) => { if (data.pageNumber > 1) tituloSecao(`${s.title} (continuação)`, TOPO + 12); },
    });
  });

  if (nota) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
    const linhas = doc.splitTextToSize(clean(nota), W - 2 * M) as string[];
    let y = (sections.length ? (doc as any).lastAutoTable.finalY : TOPO) + 16;
    if (y + linhas.length * 9 > H - BASE) { doc.addPage(); y = TOPO + 8; }
    doc.setTextColor(CINZA);
    doc.text(linhas, M, y);
  }

  const total = doc.getNumberOfPages();
  for (let n = 1; n <= total; n++) { doc.setPage(n); header(); footer(n, total); }
  doc.save(file);
}

