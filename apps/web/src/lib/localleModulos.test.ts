import { describe, expect, it } from 'vitest';
import {
  abastecimentoToFueling, ativoDaApi, driverToMotoristaBody, fichaDoAtivo, temFicha, eventToEventoRankingBody, fineToMultaBody, fuelingToAbastecimentoBody, groupIdsByAsset, grupoToGroup,
  marcacaoToMark, markToMarcacaoBody, matrizToMatrix, matrixToMatrizBody, modeloToTemplate, motoristaToDriver, multaToFine, osToWorkOrder, planoToPlan, planToPlanoBody,
  responseToRespostaBody, respostaToResponse, tiposToRankCfg, tripToViagemBody, viagemToTrip, workOrderToOsBody, mesclarVinculos, aplicarVinculoTempoReal,
  pneuDaApi, pneuNovoBody,
} from './localleModulos';
import { movesOf, tireStats } from '@localle/shared/pneus';

const U = '11111111-1111-4111-8111-111111111111';

describe('motoristas e grupos', () => {
  it('motorista API ↔ driver do store (campos da tela, extras em dados)', () => {
    const d = motoristaToDriver({ id: 'm1', nome: 'Ana', cnh: '04512378901', cnh_categoria: 'E', cnh_validade: '2027-05-01', toxicologico_validade: null, telefone: null, regime: 'cargas', ear: true, desativado_em: null, dados: { cpf: '000' } });
    expect(d).toMatchObject({ id: 'm1', name: 'Ana', cnhCat: 'E', cnhDue: '2027-05-01', toxDue: '', phone: '', ear: true, active: true, cpf: '000' });
    expect(driverToMotoristaBody({ ...d, registration: 'R1' })).toEqual({ nome: 'Ana', cnh: '04512378901', cnhCategoria: 'E', cnhValidade: '2027-05-01', toxicologicoValidade: null, telefone: null, regime: 'cargas', ear: true, codigoIdentificacao: null, dados: { cpf: '000', registration: 'R1' } });
  });
  it('grupo traz os ativos com prefixo lc_; groupIdsByAsset inverte o vínculo', () => {
    const g = grupoToGroup({ id: 'g1', name: 'Pesados', assetIds: [U] });
    expect(g.assetIds).toEqual(['lc_' + U]);
    expect(groupIdsByAsset([g, { id: 'g2', assetIds: ['lc_' + U] }])).toEqual({ ['lc_' + U]: ['g1', 'g2'] });
  });
});

describe('jornada, multas e combustível', () => {
  it('marcação: ts em ms, tipo/origem renomeados; corpo volta em ISO com id de ativo do backend', () => {
    const m = marcacaoToMark({ id: 'j1', motorista_id: 'm1', asset_id: U, ts: '2026-10-20T09:00:00.000Z', tipo: 'inicio_jornada', origem: 'app' });
    expect(m).toEqual({ id: 'j1', driverId: 'm1', assetId: 'lc_' + U, ts: Date.parse('2026-10-20T09:00:00.000Z'), type: 'inicio_jornada', source: 'app' });
    expect(markToMarcacaoBody(m)).toEqual({ motoristaId: 'm1', assetId: U, ts: '2026-10-20T09:00:00.000Z', tipo: 'inicio_jornada', origem: 'app' });
  });
  it('multa: datas-dia viram meio-dia local no store e voltam como YYYY-MM-DD; extras vão para dados', () => {
    const f = multaToFine({ id: 'x', auto: 'R1', orgao: 'DETRAN', asset_id: U, motorista_id: null, ts: '2026-10-01T10:00:00.000Z', local: 'BR', codigo: '746-30', descricao: 'd', gravidade: 'Grave', pontos: 5, valor: '195.23', notificado_em: '2026-10-10', vencimento: '2026-11-10', status: 'aberta', indicado_em: null, origem: 'manual', dados: { operationId: 'op1' } });
    expect(f).toMatchObject({ assetId: 'lc_' + U, driverId: '', points: 5, value: 195.23, notifiedAt: Date.parse('2026-10-10T12:00:00'), operationId: 'op1' });
    const body = fineToMultaBody({ ...f, driverId: 'm1' });
    expect(body).toMatchObject({ auto: 'R1', orgao: 'DETRAN', assetId: U, motoristaId: 'm1', notificadoEm: '2026-10-10', vencimento: '2026-11-10', valor: 195.23, dados: { operationId: 'op1' } });
    expect(fineToMultaBody({ ...f, notifiedAt: undefined }).notificadoEm).toBeNull();
  });
  it('abastecimento: números da API (string) viram number; nota e km do rastreador opcionais', () => {
    const a = abastecimentoToFueling({ id: 'a', asset_id: U, motorista_id: 'm1', ts: '2026-10-10T08:00:00.000Z', odometro: '100000.0', litros: '100.00', total: '605.00', preco_litro: '6.050', combustivel: 'Diesel S10', posto: 'BR', posto_cnpj: null, km_rastreador: null, nf: null, divergencias: [{ tipo: 'km' }] });
    expect(a).toMatchObject({ odometer: 100000, liters: 100, total: 605, pricePerL: 6.05, kmTracker: undefined, nf: undefined, divergencias: [{ tipo: 'km' }] });
    expect(fuelingToAbastecimentoBody({ ...a, nf: { liters: 101, total: 610, date: '2026-10-11', cnpj: '1' } })).toMatchObject({ assetId: U, motoristaId: 'm1', odometro: 100000, nf: { litros: 101, total: 610, data: '2026-10-11', cnpj: '1', chave: null } });
    // a edição devolve os campos extras como vieram, sem apagar `dados`
    expect(fuelingToAbastecimentoBody(abastecimentoToFueling({ id: 'b', asset_id: U, ts: '2026-10-10T08:00:00.000Z', odometro: '1', litros: '1', total: '1', preco_litro: null, combustivel: 'Etanol', posto: null, posto_cnpj: null, km_rastreador: null, nf: null, dados: { frota: 'F-12' } })).dados).toEqual({ frota: 'F-12' });
  });
});

describe('manutenção e checklist', () => {
  it('plano por modelo: marcos e itens nos dois sentidos', () => {
    const p = planoToPlan({ id: 'p', nome: 'Revisões', descricao: '', antecedencia_km: 1000, antecedencia_dias: 15, critico_dias: null, critico_km: 500, ativo: true, modelo_ids: ['m1'],
      marcos: [{ id: 'k1', nome: '', km: 10000, meses: 6, itens: [{ item_id: 'i1', quantidade: 28, nome: 'Óleo', unidade: 'L', custo_ref: 30 }] }] });
    expect(p).toMatchObject({ modelIds: ['m1'], milestones: [{ id: 'k1', km: 10000, months: 6, items: [{ itemId: 'i1', qty: 28, costRef: 30 }] }] });
    expect(planToPlanoBody({ ...p, critDays: '' })).toMatchObject({ criticoDias: null, criticoKm: 500, modeloIds: ['m1'], marcos: [{ km: 10000, meses: 6, itens: [{ itemId: 'i1', quantidade: 28 }] }] });
  });
  it('OS: status execucao ↔ em_execucao; itens na tabela própria, extras em dados', () => {
    const w = osToWorkOrder({ id: 'o', numero: '1001', asset_id: U, plano_id: null, marco_id: 'k1', tipo: 'corretiva', titulo: 'Embreagem', descricao: null, servicos: ['embreagem'], status: 'em_execucao', nao_planejada: true, aberta_em: '2026-10-20T08:00:00.000Z', entrada_oficina_em: null, liberada_em: null, odometro: null, custo: '0.00', fornecedor: null, dados: { quotes: [{ id: 'q' }], winnerId: 'q' },
      itens: [{ id: 'x', item_id: 'i1', descricao: 'Óleo', quantidade: 28, custo_previsto: 840, custo_real: null, feito: false }] });
    expect(w).toMatchObject({ num: 1001, status: 'execucao', odometerAt: 0, milestoneId: 'k1', quotes: [{ id: 'q' }], winnerId: 'q', items: [{ itemId: 'i1', label: 'Óleo', qty: 28, est: 840, real: null, done: false }] });
    const body = workOrderToOsBody(w);
    expect(body).toMatchObject({ assetId: U, status: 'em_execucao', naoPlanejada: true, marcoId: 'k1', odometro: null, itens: [{ itemId: 'i1', descricao: 'Óleo', quantidade: 28, custoPrevisto: 840, custoReal: null, feito: false }], dados: { quotes: [{ id: 'q' }], winnerId: 'q', evidences: [], comments: [] } });
    expect(body.dados).not.toHaveProperty('items');
    // OS antiga: sem itens na tabela, continua com os de `dados`
    expect(osToWorkOrder({ ...w, id: 'o', numero: '1', asset_id: U, status: 'aberta', aberta_em: '2026-10-20T08:00:00.000Z', custo: '0', itens: [], dados: { items: [{ id: 'a', label: 'Velho' }] } }).items).toEqual([{ id: 'a', label: 'Velho' }]);
  });
  it('modelo/resposta de checklist; só motorista conhecido vira motoristaId', () => {
    expect(modeloToTemplate({ id: 't', nome: 'Diário', ativo: true, agenda: { type: 'diario' }, alvos: { groupIds: [], personIds: [] }, perguntas: [] })).toEqual({ id: 't', name: 'Diário', active: true, schedule: { type: 'diario' }, targets: { groupIds: [], personIds: [] }, questions: [] });
    const r = respostaToResponse({ id: 'r', modelo_id: 't', motorista_id: 'm1', asset_id: U, respondente: null, iniciado_em: '2026-10-20T06:00:00.000Z', finalizado_em: '2026-10-20T06:05:00.000Z', respostas: { q1: { value: 1 } }, nao_conformidades: 2 });
    expect(r).toMatchObject({ templateId: 't', personId: 'm1', assetId: 'lc_' + U, flagged: 2 });
    expect(responseToRespostaBody(r, new Set(['m1']))).toMatchObject({ modeloId: 't', motoristaId: 'm1', respondente: null, assetId: U });
    expect(responseToRespostaBody({ ...r, personId: 'st1' }, new Set(['m1']))).toMatchObject({ motoristaId: null, respondente: 'st1' });
  });
});

describe('ranking e viagens', () => {
  it('matriz efetiva vira rankCfg; evento manual vira corpo da API', () => {
    const cfg = tiposToRankCfg([{ code: 'excesso_velocidade', label: 'x', weight: 4, tiers: [], active: true }, { code: 'porta', label: 'Porta', weight: 2, tiers: [], active: true, custom: true, category: 'empresa' }], 100, 'mes');
    expect(cfg.types.excesso_velocidade).toMatchObject({ weight: 4 });
    expect(cfg.custom).toEqual([{ code: 'porta', label: 'Porta', weight: 2, tiers: [], active: true, category: 'empresa' }]);
    expect(eventToEventoRankingBody({ driverId: 'm1', type: 'ociosidade', value: '25', assetId: 'lc_' + U, ts: 1 })).toEqual({ motoristaId: 'm1', assetId: U, ts: '1970-01-01T00:00:00.001Z', tipo: 'ociosidade', valor: 25, origem: 'manual' });
  });
  it('matriz de viagem e viagem: etapas em ms, cercas vazias viram null no corpo', () => {
    const m = matrizToMatrix({ id: 'm', nome: 'Entregas', asset_id: U, motorista_id: null, dias: [1, 2], paradas: [{ fenceId: 'f', time: '08:00' }], dorme: { 1: 'f' }, ativa: true, created_at: '2026-10-01T00:00:00.000Z' });
    expect(m).toMatchObject({ assetId: 'lc_' + U, driverId: '', days: [1, 2], sleep: { 1: 'f' } });
    expect(matrixToMatrizBody(m)).toMatchObject({ nome: 'Entregas', assetId: U, motoristaId: null, dias: [1, 2], paradas: [{ fenceId: 'f', time: '08:00' }] });
    const t = viagemToTrip({ id: 'v', tipo: 'externo', nome: 'Coleta', asset_id: U, motorista_id: 'm1', matriz_id: null, origem_cerca_id: 'f1', carga_cerca_id: null, descarga_cerca_id: null, destino_cerca_id: 'f1', carga: null, status: 'em_andamento', iniciada_em: '2026-10-20T08:00:00.000Z', carregada_em: null, descarregada_em: null, encerrada_em: null, origem_inicio: 'rastreador', dados: {} });
    expect(t).toMatchObject({ assetId: 'lc_' + U, loadFenceId: '', startedAt: Date.parse('2026-10-20T08:00:00.000Z'), loadedAt: undefined, startSource: 'rastreador', stops: [] });
    expect(tripToViagemBody(t)).toMatchObject({ tipo: 'externo', assetId: U, motoristaId: 'm1', origemCercaId: 'f1', cargaCercaId: null, destinoCercaId: 'f1', carga: null });
  });
});

describe('ficha do ativo (assets.dados)', () => {
  const row = (o: any = {}) => ({ id: U, plate: 'ABC1D23', status: 'ativo', status_desde: '2026-11-01T12:00:00Z', icone: null, operacao_id: null, dados: {}, ...o });

  it('fichaDoAtivo leva só campos do cadastro e tira o arquivo dos documentos', () => {
    const f = fichaDoAtivo({ id: 'lc_' + U, plate: 'ABC1D23', photo: 'data:x', tracker: { id: 't' }, groupIds: ['g'], brand: 'Volvo', documents: [{ id: 'd1', type: 'crlv', file: 'data:pdf', fileName: 'crlv.pdf' }] });
    expect(f).toEqual({ brand: 'Volvo', documents: [{ id: 'd1', type: 'crlv', fileName: 'crlv.pdf' }] });
  });

  it('sem ficha na API mantém o que o navegador tinha; com ficha, a da API vale e o arquivo local volta pelo id', () => {
    const prev = { id: 'lc_' + U, plate: 'ABC1D23', brand: 'Scania', operationId: 'op1', photo: 'data:foto', documents: [{ id: 'd1', file: 'data:pdf' }] };
    expect(ativoDaApi(row(), prev)).toMatchObject({ brand: 'Scania', operationId: 'op1', photo: 'data:foto' });
    const a = ativoDaApi(row({ dados: { brand: 'Volvo', documents: [{ id: 'd1', fileName: 'x.pdf' }] }, operacao_id: 'op2' }), prev);
    expect(a).toMatchObject({ brand: 'Volvo', operationId: 'op2', photo: 'data:foto', documents: [{ id: 'd1', fileName: 'x.pdf', file: 'data:pdf' }] });
  });

  it('ativo que o navegador não conhecia nasce com os padrões e o nome da placa', () => {
    expect(ativoDaApi(row(), undefined)).toMatchObject({ id: 'lc_' + U, name: 'ABC1D23', kind: 'veiculo', groupIds: [], operationId: '' });
  });

  it('apelido da ficha não substitui a placa: name é a placa, apelido fica à parte e volta para a ficha', () => {
    const a = ativoDaApi(row({ dados: { name: 'Caminhão do Zé' } }), undefined);
    expect(a).toMatchObject({ name: 'ABC1D23', apelido: 'Caminhão do Zé', plate: 'ABC1D23' });
    expect(fichaDoAtivo(a).name).toBe('Caminhão do Zé');
    expect(ativoDaApi(row({ dados: { name: 'ABC1D23' } }), undefined).apelido).toBe('');
  });

  it('sem placa, o apelido da ficha é o nome exibido', () => {
    expect(ativoDaApi(row({ plate: null, identificador: 'TR-01', rotulo: 'TR-01', dados: { name: 'Trator de esteira' } }), undefined)).toMatchObject({ name: 'Trator de esteira', apelido: 'Trator de esteira' });
  });

  it('ativo sem placa: nome vem do identificador; placa vazia e identificador vira o código interno', () => {
    expect(ativoDaApi(row({ plate: null, identificador: 'RETRO-01', rotulo: 'RETRO-01' }), undefined)).toMatchObject({ name: 'RETRO-01', plate: '', serial: 'RETRO-01' });
  });

  it('modelo da lista: marca e modelo vêm do catálogo (renomeado vale), não do texto da ficha', () => {
    const catalogo = { marcas: [{ id: 'm1', nome: 'Volkswagen' }], modelos: [{ id: 'o1', marcaId: 'm1', nome: '13.190' }], tipos: [] };
    const a = ativoDaApi(row({ modelo_id: 'o1', dados: { brand: 'VW', model: '13190' } }), undefined, catalogo);
    expect(a).toMatchObject({ modeloId: 'o1', brand: 'Volkswagen', model: '13.190' });
    expect(ativoDaApi(row({ dados: { brand: 'VW', model: '13190' } }), undefined, catalogo)).toMatchObject({ modeloId: '', brand: 'VW', model: '13190' });
  });

  it('situação vendido/baixado vem do status da API; voltar a ativo na API desfaz a saída local', () => {
    expect(ativoDaApi(row({ status: 'baixado' }), undefined).lifecycle).toMatchObject({ status: 'baixa', at: Date.parse('2026-11-01T12:00:00Z') });
    const vendidoLocal = { lifecycle: { status: 'vendido', at: 1, note: 'comprador X', history: [{ to: 'vendido' }] } };
    expect(ativoDaApi(row({ status: 'vendido' }), vendidoLocal).lifecycle).toEqual(vendidoLocal.lifecycle);
    expect(ativoDaApi(row(), vendidoLocal).lifecycle).toMatchObject({ status: 'ativo', history: [{ to: 'vendido' }] });
  });

  it('temFicha só para cadastro além da placa', () => {
    expect(temFicha({ plate: 'ABC1D23', name: 'ABC1D23', kind: 'veiculo', specs: {} })).toBe(false);
    expect(temFicha({ plate: 'ABC1D23', name: 'Caminhão 08' })).toBe(true);
  });
});

describe('identificação do motorista pelo rastreador', () => {
  it('código do cartão vai e volta; vazio vira null', () => {
    expect(motoristaToDriver({ id: 'm1', nome: 'Ana', regime: 'cargas', codigo_identificacao: '2844255995', dados: {} }).idCode).toBe('2844255995');
    expect(driverToMotoristaBody({ name: 'Ana', idCode: ' 2844255995 ' }).codigoIdentificacao).toBe('2844255995');
    expect(driverToMotoristaBody({ name: 'Ana', idCode: '' }).codigoIdentificacao).toBeNull();
  });

  it('vínculos do rastreador vêm só da API; escala/app locais ficam', () => {
    const locais = [
      { id: 'l1', assetId: 'a1', driverId: 'd1', start: 1, end: null, source: 'escala' },
      { id: 'l2', assetId: 'a1', driverId: 'd9', start: 1, end: null, source: 'rastreador' },
    ];
    const daApi = [{ id: 'v1', asset_id: U, motorista_id: null, origem: 'rastreador', codigo: '2837467883', inicio: '2026-11-17T13:55:00Z', fim: null, encerrado_por: null }];
    const r = mesclarVinculos(locais, daApi);
    expect(r.map((l) => l.id)).toEqual(['l1', 'v1']);
    expect(r[1]).toMatchObject({ driverId: '', code: '2837467883', source: 'rastreador', start: Date.parse('2026-11-17T13:55:00Z'), end: null });
  });
  it('vínculo do cartão em tempo real: abre, liga ao motorista cadastrado depois e encerra pelo id', () => {
    const msg = { vinculoId: 'v9', assetId: U, codigo: '880011', ts: '2026-11-18T10:00:00Z' };
    const aberto = aplicarVinculoTempoReal([{ id: 'l1', source: 'escala' }], { ...msg, acao: 'abriu', motoristaId: null });
    expect(aberto[1]).toEqual({ id: 'v9', assetId: `lc_${U}`, driverId: '', code: '880011', start: Date.parse(msg.ts), end: null, source: 'rastreador', endedBy: null });
    const ligado = aplicarVinculoTempoReal(aberto, { ...msg, acao: 'abriu', motoristaId: 'm1' });
    expect(ligado).toHaveLength(2);
    expect(ligado[1]).toMatchObject({ driverId: 'm1', start: Date.parse(msg.ts), end: null });
    const fechado = aplicarVinculoTempoReal(ligado, { ...msg, acao: 'encerrou', motoristaId: 'm1', ts: '2026-11-18T11:00:00Z', encerradoPor: 'ignicao_desligada' });
    expect(fechado[1]).toMatchObject({ end: Date.parse('2026-11-18T11:00:00Z'), endedBy: 'ignicao_desligada' });
    expect(aplicarVinculoTempoReal(ligado, { ...msg, vinculoId: 'outro', acao: 'encerrou', motoristaId: null })).toBe(ligado);
  });
});

describe('pneus (API → formato de packages/shared/pneus)', () => {
  const P = '22222222-2222-4222-8222-222222222222';
  const t0 = Date.parse('2026-10-01T12:00:00Z');
  const em = (h: number) => new Date(t0 + h * 3_600_000).toISOString();
  const m = (tipo: string, h: number, x: Record<string, unknown> = {}) => ({ id: `${tipo}-${h}`, tipo, ts: em(h), asset_id: null, posicao: null, km_veiculo: null, sulco_mm: null, custo: null, obs: null, dados: {}, ...x });
  const row = { id: P, numero_fogo: 'LC-1024', marca: 'Michelin', modelo: 'X Multi', medida: '295/80 R22.5', vidas_max: 3, status: 'descartado', asset_id: null, posicao: null, sulco_inicial_mm: '14.0', custo_total: '2850.00', dados: { dot: '1225' }, created_at: em(0) };
  const movs = [
    m('compra', 0, { sulco_mm: '16.0', custo: '2200.00', dados: { fornecedor: 'Pneus Sul' } }),
    m('montagem', 1, { asset_id: U, posicao: '1E', km_veiculo: '1000.0' }),
    m('medicao', 2, { sulco_mm: '12.0', km_veiculo: '3000.0', dados: { fonte: 'profundimetro' } }),
    m('rodizio', 3, { asset_id: U, posicao: '2E', km_veiculo: '6000.0' }),
    m('retirada', 4, { asset_id: U, posicao: '2E', km_veiculo: '9000.0' }),
    m('envio_recapagem', 5),
    m('recapagem', 6, { sulco_mm: '14.0', custo: '650.00', dados: { fornecedor: 'Recap Norte', banda: 'BDR' } }),
    m('descarte', 7, { obs: 'corte lateral' }),
  ];

  it('vidas, montagens, medições e descarte saem das movimentações em ordem', () => {
    const t = pneuDaApi(row, movs);
    expect(t).toMatchObject({ id: P, fireNumber: 'LC-1024', dot: '1225', status: 'sucata', recappable: true, maxLives: 3, supplier: 'Pneus Sul', scrapReason: 'corte lateral', location: '' });
    expect(t.lives.map((l: any) => [l.n, l.kind, l.cost, l.tread, l.supplier])).toEqual([[1, 'novo', 2200, 16, 'Pneus Sul'], [2, 'recapagem', 650, 14, 'Recap Norte']]);
    expect(t.mounts.map((x: any) => [x.position, x.kmFrom, x.kmTo, x.life])).toEqual([['1E', 1000, 6000, 1], ['2E', 6000, 9000, 1]]);
    expect(t.mounts[0].assetId).toBe(`lc_${U}`);
    expect(t.measurements).toEqual([expect.objectContaining({ mm: 12, km: 3000, life: 1, source: 'profundimetro' })]);
    expect(t.recapSent).toEqual([Date.parse(em(5))]);
  });

  it('movesOf reconhece o rodízio e tireStats soma custo e km das vidas', () => {
    const t = pneuDaApi(row, movs);
    expect(movesOf(t).map((x) => x.kind).reverse()).toEqual(['compra', 'montagem', 'rodizio', 'retirada', 'envio_recapagem', 'recapagem', 'descarte']);
    const st = tireStats({ assets: [], vehicles: [] }, t);
    expect(st).toMatchObject({ lifeNo: 2, cost: 2850, kmAll: 8000, tread: 14 });
  });

  it('estoque mostra o local do cadastro; cadastro manda fornecedor na compra e data nunca no futuro', () => {
    expect(pneuDaApi({ ...row, status: 'estoque', dados: { local: 'Filial Sul' } }, movs.slice(0, 1)).location).toBe('Filial Sul');
    const amanha = Date.now() + 86_400_000;
    const b = pneuNovoBody({ fire: 'lc-7', brand: '', size: '275/80 R22.5', dot: '', recappable: false, maxLives: 3, tread: 18, cost: 1900, supplier: 'Pneus Sul', location: 'Matriz', purchasedAt: amanha });
    expect(b).toMatchObject({ numeroFogo: 'LC-7', marca: null, vidasMax: 1, sulcoInicialMm: 18, custo: 1900, dados: { local: 'Matriz' }, dadosCompra: { fornecedor: 'Pneus Sul' } });
    expect(Date.parse(b.ts!)).toBeLessThanOrEqual(Date.now());
  });
});
