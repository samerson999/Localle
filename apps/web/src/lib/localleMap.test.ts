import { describe, expect, it } from 'vitest';
import { nomeDoAtivo, eventoToReplay, regraToRule, ruleToRegraBody, alertaIdOf, alertaToAlert, applyPosicao, cercaToFence, createSseParser, fenceToCercaBody, mesclarFrota, toAsset, toVehicle, velocidadePainelAtual, type CurrentRow } from './localleMap';

const row = (o: Partial<CurrentRow> = {}): CurrentRow => ({
  assetId: 'a1', plate: 'ABC1D23', fixTime: '2026-01-01T12:00:00.000Z', longitude: -34.88, latitude: -8.05,
  speedKmh: '42.6', ignition: true, rastreadorId: 'r1', ultimoPacoteEm: '2026-01-01T12:00:00.000Z', comunicacao: 'online', ...o,
});

describe('createSseParser', () => {
  it('junta pedaços quebrados no meio e devolve só eventos completos', () => {
    const parse = createSseParser();
    expect(parse('data: {"a"')).toEqual([]);
    expect(parse(':1}\n\ndata: {"b":2}\n')).toEqual(['{"a":1}']);
    expect(parse('\n')).toEqual(['{"b":2}']);
  });

  it('ignora ping e aceita CRLF e data em várias linhas', () => {
    const parse = createSseParser();
    expect(parse('event: ping\r\ndata: \r\n\r\ndata: x\r\ndata: y\r\n\r\n')).toEqual(['x\ny']);
  });
});

describe('toAsset / toVehicle', () => {
  it('ativo com rastreador vira veículo real com origem localle; sem rastreador, sem tracker', () => {
    expect(toAsset(row(), undefined).tracker).toMatchObject({ id: 'r1', live: true, source: 'localle' });
    expect(toAsset(row({ rastreadorId: null }), undefined).tracker).toBeUndefined();
    expect(toAsset(row(), { groupIds: ['x'] }).groupIds).toEqual(['x']);
    expect(toAsset(row(), undefined).groupIds).toEqual([]); // sem grupo fixo da tela: grupos vêm só da API
  });

  it('ativo sem placa: nome vem do rótulo (identificador) e a placa fica vazia; apelido do cadastro fica', () => {
    const semPlaca = row({ plate: null, rotulo: 'RETRO-01' });
    expect(toAsset(semPlaca, undefined)).toMatchObject({ name: 'RETRO-01', plate: '' });
    expect(toAsset(semPlaca, { name: 'RETRO-01', serial: 'RETRO-01' }).name).toBe('RETRO-01');
    expect(toAsset(semPlaca, { name: 'Retro do pátio' }).name).toBe('Retro do pátio');
  });

  it('com placa, a placa é o nome exibido e o apelido fica à parte (nunca a substitui)', () => {
    expect(toAsset(row(), { name: 'Caminhão do Zé', plate: 'ABC1D23' })).toMatchObject({ name: 'ABC1D23', apelido: 'Caminhão do Zé', plate: 'ABC1D23' });
    expect(toAsset(row(), { apelido: 'Caminhão do Zé', name: 'ABC1D23' })).toMatchObject({ name: 'ABC1D23', apelido: 'Caminhão do Zé' });
    expect(toAsset(row(), { name: 'ABC1D23', plate: 'ABC1D23' }).apelido).toBe('');
  });

  it('nomeDoAtivo: placa, depois apelido, depois código', () => {
    expect(nomeDoAtivo('ABC1D23', 'Apelido', 'COD-1')).toBe('ABC1D23');
    expect(nomeDoAtivo('', 'Trator de esteira', 'COD-1')).toBe('Trator de esteira');
    expect(nomeDoAtivo('  ', ' ', 'COD-1')).toBe('COD-1');
  });

  it('ícone ilustrado vem da API; null limpa; resposta sem o campo mantém o do navegador', () => {
    expect(toAsset(row({ icone: '02-sedan' }), { icon: '08-motocicleta' }).icon).toBe('02-sedan');
    expect(toAsset(row({ icone: null }), { icon: '08-motocicleta' }).icon).toBe('');
    expect(toAsset(row(), { icon: '08-motocicleta' }).icon).toBe('08-motocicleta');
  });

  it('telemetria que a API não envia fica null, mesmo com valor de exemplo salvo no navegador', () => {
    const v = toVehicle(row(), { battery: 12.6, gps: 0, gsm: 0, blocked: false })!;
    expect(v).toMatchObject({ battery: null, gps: null, gsm: null, blocked: null, power: null });
  });

  it('telemetria da API vira bateria/satélites/sinal/bloqueio/alimentação; posição ao vivo sem telemetria mantém a última', () => {
    const t = { tensaoV: 13.3, satelites: 15, sinalGsm: 5, bloqueado: false, alimentacaoExterna: true };
    const v = toVehicle(row({ telemetria: t }), undefined)!;
    expect(v).toMatchObject({ battery: 13.3, gps: 15, gsm: 5, blocked: false, power: true });
    const p = { kind: 'posicao' as const, assetId: 'a1', rastreadorId: 'r1', fixTime: '2026-01-01T12:05:00Z', lat: -8, lon: -34, speedKmh: 0, ignition: true };
    expect(applyPosicao(v, p)).toMatchObject({ battery: 13.3, gps: 15 });
    expect(applyPosicao(v, { ...p, telemetria: { ...t, satelites: 9, tensaoV: null } })).toMatchObject({ battery: null, gps: 9 });
    expect(applyPosicao(v, { ...p, telemetria: { ...t, tensaoV: 0.7, alimentacaoExterna: false } })).toMatchObject({ battery: 0.7, power: false });
  });

  it('odômetro do painel (CAN) vem da telemetria; aparelho sem CAN fica null', () => {
    const t = { tensaoV: 12.8, satelites: 24, sinalGsm: 5, bloqueado: null, alimentacaoExterna: true, odometroPainelKm: 26840, lidaEm: { tensaoV: null, satelites: null, sinalGsm: null, bloqueado: null, alimentacaoExterna: null, odometroPainel: '2026-11-12T01:38:16.217Z' } };
    const v = toVehicle(row({ telemetria: t }), undefined)!;
    expect(v).toMatchObject({ odoPainel: 26840, telemetriaEm: { odometroPainel: '2026-11-12T01:38:16.217Z' } });
    expect(toVehicle(row({ telemetria: { ...t, odometroPainelKm: undefined } }), undefined)!.odoPainel).toBeNull();
  });

  it('velocidade do painel só vale no pacote da posição atual: valor guardado de pacote antigo não aparece', () => {
    const lastUpdate = Date.parse('2026-11-12T01:37:42.874Z');
    const em = (iso: string) => ({ velocidadePainel: iso });
    expect(velocidadePainelAtual({ velPainel: 27.7, lastUpdate, telemetriaEm: em('2026-11-12T01:37:42.153Z') })).toBe(27.7);
    // ignição desligada: os pacotes seguintes não trazem obdSpeed e o 27,7 guardado é de meia hora antes
    expect(velocidadePainelAtual({ velPainel: 27.7, lastUpdate: lastUpdate + 30 * 60_000, telemetriaEm: em('2026-11-12T01:37:42.153Z') })).toBeNull();
    expect(velocidadePainelAtual({ velPainel: 27.7, lastUpdate, telemetriaEm: null })).toBeNull();
    expect(velocidadePainelAtual({ velPainel: null, lastUpdate, telemetriaEm: em('2026-11-12T01:37:42.153Z') })).toBeNull();
    expect(velocidadePainelAtual(undefined)).toBeNull();
  });

  it('sem posição ainda (aguardando) não vira veículo no mapa', () => {
    expect(toVehicle(row({ fixTime: null, latitude: null, longitude: null }), undefined)).toBeNull();
  });

  it('converte velocidade numérica vinda como texto e marca sem sinal/sem GPS', () => {
    const v = toVehicle(row(), undefined)!;
    expect(v).toMatchObject({ assetId: 'lc_a1', pos: [-8.05, -34.88], speed: 43, ignition: true, noSignal: false });
    expect(toVehicle(row({ comunicacao: 'sem_sinal' }), undefined)!.noSignal).toBe(true);
    expect(toVehicle(row({ comunicacao: 'sem_gps' }), undefined)!.noSignal).toBe(true);
  });
});

describe('applyPosicao', () => {
  const p = { kind: 'posicao' as const, assetId: 'a1', rastreadorId: 'r1', fixTime: '2026-01-01T12:00:05.000Z', lat: -8, lon: -34, speedKmh: 10.4, ignition: false };

  it('aplica posição mais nova e limpa "sem sinal"', () => {
    const v = applyPosicao({ lastUpdate: Date.parse('2026-01-01T12:00:00Z'), noSignal: true, odometer: 5 }, p)!;
    expect(v).toMatchObject({ pos: [-8, -34], speed: 10, ignition: false, noSignal: false, odometer: 5 });
  });

  it('descarta posição mais antiga ou igual à que já está na tela', () => {
    expect(applyPosicao({ lastUpdate: Date.parse('2026-01-01T12:00:05Z') }, p)).toBeNull();
  });
});

describe('cercas: API ↔ front', () => {
  it('ida e volta preserva círculo e polígono; 0/vazio vira "sem limite" (null)', () => {
    const circ = { id: 'c1', nome: 'Pátio', tipo: 'Pátio', forma: 'circulo' as const, centro: [-8, -34] as [number, number], raioM: 200, pontos: null, alertaEntrada: true, alertaSaida: false, prioridadeAlerta: null, iniciaViagem: true, encerraViagem: false, velocidadeLimiteKmh: null, permanenciaMaxMin: 30 };
    const f = cercaToFence(circ);
    expect(f).toMatchObject({ id: 'c1', shape: 'circle', center: [-8, -34], radius: 200, alertIn: true, startsTrip: true, speedLimit: 0, maxStayMin: 30 });
    expect(fenceToCercaBody(f)).toMatchObject({ forma: 'circulo', centro: [-8, -34], raioM: 200, pontos: null, velocidadeLimiteKmh: null, permanenciaMaxMin: 30 });

    const poly = { ...circ, forma: 'poligono' as const, centro: null, raioM: null, pontos: [[0, 0], [0, 1], [1, 1]] as [number, number][], prioridadeAlerta: 'alta' as const };
    const fp = cercaToFence(poly);
    expect(fp).toMatchObject({ shape: 'polygon', points: [[0, 0], [0, 1], [1, 1]], alertPriority: 'alta' });
    expect(fenceToCercaBody({ ...fp, speedLimit: '' })).toMatchObject({ forma: 'poligono', centro: null, raioM: null, prioridadeAlerta: 'alta', velocidadeLimiteKmh: null });
  });
});

describe('alertas: API → store', () => {
  const base = { id: 'x1', assetId: 'a1', origem: 'cerca' as const, tipo: 'cerca_entrada', titulo: 'Entrada em Pátio', detalhe: null, prioridade: 'alta' as const, exigeTratamento: true, ts: '2026-01-01T12:00:00.000Z', lidoEm: null, tratadoEm: null, tratadoPor: null, motivo: null, obs: null };

  it('aberto e não lido; detalhe cai para a placa; ocorrência vem da API', () => {
    expect(alertaToAlert(base, 'ABC1D23')).toEqual({ id: 'al:lc:x1', ts: Date.parse(base.ts), assetId: 'lc_a1', title: 'Entrada em Pátio', detail: 'ABC1D23', priority: 'alta', requiresTreatment: true, read: false, source: 'cerca' });
    expect(alertaToAlert({ ...base, exigeTratamento: false })).toMatchObject({ priority: 'alta', requiresTreatment: false });
    expect(alertaIdOf('al:lc:x1')).toBe('x1');
    expect(alertaIdOf('al_local')).toBeNull();
  });

  it('tratado leva quem, quando, motivo e observação', () => {
    const t = alertaToAlert({ ...base, lidoEm: base.ts, tratadoEm: '2026-01-01T13:00:00.000Z', tratadoPor: 'g@x.com', motivo: 'Falso positivo', obs: 'ok' });
    expect(t).toMatchObject({ read: true, resolvedAt: Date.parse('2026-01-01T13:00:00.000Z'), resolvedBy: 'g@x.com', resolvedReason: 'Falso positivo', resolvedNote: 'ok' });
  });
});

describe('regras: API ↔ tela', () => {
  it('ida e volta; valor da condição sempre texto; groupId não vai para a API', () => {
    const api = { id: 'r1', nome: 'Após 22h', ativa: true, prioridade: 'media' as const, condicoes: [{ field: 'horario', op: 'depois de', value: '22:00' }], acoes: { painel: true }, disparos30d: 3 };
    const rule = regraToRule(api);
    expect(rule).toEqual({ id: 'r1', name: 'Após 22h', active: true, priority: 'media', conditions: api.condicoes, actions: { painel: true }, disparos30d: 3 });
    const body = ruleToRegraBody({ ...rule, groupId: 'g1', conditions: [{ field: 'velocidade', op: '>', value: 90 }] });
    expect(body).toEqual({ nome: 'Após 22h', ativa: true, prioridade: 'media', condicoes: [{ field: 'velocidade', op: '>', value: '90' }], acoes: { painel: true } });
  });
});

describe('eventos → Replay', () => {
  const base = { id: '7', ts: '2026-01-01T12:00:00.000Z', latitude: -8, longitude: -34, speedKmh: '61.4', attributes: null };
  it('mapeia para o catálogo do produto quando existe equivalente; senão usa rótulo próprio', () => {
    expect(eventoToReplay({ ...base, tipo: 'hardBraking' })).toMatchObject({ id: 'ev:lc:7', type: 'frenagem_brusca', pos: [-8, -34], value: 61 });
    expect(eventoToReplay({ ...base, tipo: 'sos' })).toMatchObject({ type: 'sos', label: 'Pânico (SOS)' });
    expect(eventoToReplay({ ...base, tipo: 'cerca_entrada', attributes: { nome: 'Pátio' } })?.label).toBe('Entrada em Pátio');
    expect(eventoToReplay({ ...base, tipo: 'regra', attributes: { nome: 'Após 22h', ranking: true } })).toMatchObject({ type: 'fora_horario', label: 'Regra: Após 22h' });
  });
  it('evento sem posição fica fora do mapa', () => {
    expect(eventoToReplay({ ...base, tipo: 'sos', latitude: null, longitude: null })).toBeNull();
  });
});

// Bug da HML (12/11/2026): ativo de outra sessão salva no navegador nunca saía da tela.
describe('mesclarFrota', () => {
  const s = {
    assets: [{ id: 'lc_outro', plate: 'OUT1R00' }, { id: 'lc_a1', plate: 'ABC1D23', apelido: 'Van' }, { id: 'local_x' }],
    vehicles: { lc_outro: { pos: [1, 1] }, lc_a1: { lastUpdate: 0 } },
    history: { lc_outro: [[1, 1, 1, 0, 1]] },
  };

  it('retira ativo da API que não veio na frota do cliente, com veículo e trilha', () => {
    const r = mesclarFrota(s, [row()]);
    expect(r.assets.map((a) => a.id)).toEqual(['lc_a1', 'local_x']);
    expect(Object.keys(r.vehicles)).toEqual(['lc_a1']);
    expect(r.history).toEqual({});
  });

  it('atualiza o ativo que veio, mantendo o que é do navegador, e inclui o novo', () => {
    const r = mesclarFrota(s, [row(), row({ assetId: 'a2', plate: 'NOV1A22' })]);
    expect(r.assets.find((a) => a.id === 'lc_a1').apelido).toBe('Van');
    expect(r.assets.find((a) => a.id === 'lc_a2').plate).toBe('NOV1A22');
    expect(r.vehicles.lc_a2.pos).toEqual([-8.05, -34.88]);
  });

  it('frota vazia retira todos os ativos da API', () => {
    expect(mesclarFrota(s, []).assets.map((a) => a.id)).toEqual(['local_x']);
  });
});
