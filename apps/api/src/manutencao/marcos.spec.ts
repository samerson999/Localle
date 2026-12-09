import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OdometroRepository } from '../odometro/odometro.repository';
import { OdometroService } from '../odometro/odometro.service';
import { SettingsRepository } from '../settings/settings.repository';
import { SettingsService } from '../settings/settings.service';
import { parseOs, parsePlanoModelo } from './manutencao.controller';
import { ItensRepository } from './itens.repository';
import { ManutencaoRepository } from './manutencao.repository';
import { ManutencaoService } from './manutencao.service';
import { type EntradaSituacao, MarcosService, situacaoDoAtivo } from './marcos.service';
import { PlanosModeloRepository } from './planos-modelo.repository';

const DIA = 86_400_000;

describe('situacaoDoAtivo — plano por marcos (regra pura)', () => {
  const agora = new Date('2026-12-08T12:00:00Z');
  const plano = { id: 'p', nome: 'Revisão', antecedencia_km: 1000, antecedencia_dias: 15, critico_km: null, critico_dias: null };
  const marcos = [10_000, 20_000, 30_000, 40_000].map((km) => ({ id: `m${km}`, nome: '', km, meses: km === 10_000 ? 6 : null }));
  const e = (x: Partial<EntradaSituacao>): EntradaSituacao => ({
    plano, marcos, assetId: 'a', kmAtual: 0, inicio: { km: 0, em: new Date(agora.getTime() - 30 * DIA) }, os: [], critPadrao: { dias: 10, km: 1000 }, agora, ...x,
  });

  it('sem odômetro não calcula', () => {
    expect(situacaoDoAtivo(e({ kmAtual: null })).situacao).toBe('sem_odometro');
    expect(situacaoDoAtivo(e({ inicio: null })).situacao).toBe('sem_odometro');
  });

  it('ativo que entra já rodado começa do próximo marco', () => {
    const s = situacaoDoAtivo(e({ kmAtual: 23_000, inicio: { km: 23_000, em: agora } }));
    expect(s).toMatchObject({ marcoKm: 30_000, restaKm: 7000, situacao: 'em_dia', nivel: null });
  });

  it('próxima, vencida e crítica pelo km; prazo de crítico do Setup', () => {
    expect(situacaoDoAtivo(e({ kmAtual: 9_500 })).situacao).toBe('proxima');
    expect(situacaoDoAtivo(e({ kmAtual: 10_200 }))).toMatchObject({ situacao: 'vencida', nivel: 'alerta', restaKm: -200 });
    expect(situacaoDoAtivo(e({ kmAtual: 11_000 })).nivel).toBe('crit');
  });

  it('vence pelos meses do marco antes do km', () => {
    const s = situacaoDoAtivo(e({ kmAtual: 2_000, inicio: { km: 0, em: new Date('2026-05-01T12:00:00Z') } }));
    expect(s.situacao).toBe('vencida');
    expect(s.proximoEm).toBe('2026-11-01T12:00:00.000Z');
  });

  it('marco feito passa para o seguinte; OS aberta do marco aparece; depois do último o plano termina', () => {
    const feita = { id: 'os1', numero: '7', marco_id: 'm10000', status: 'concluida', liberada_em: agora };
    expect(situacaoDoAtivo(e({ kmAtual: 10_100, os: [feita] }))).toMatchObject({ marcoKm: 20_000, situacao: 'em_dia' });
    const aberta = { id: 'os2', numero: '8', marco_id: 'm20000', status: 'aberta', liberada_em: null };
    expect(situacaoDoAtivo(e({ kmAtual: 19_500, os: [feita, aberta] }))).toMatchObject({ situacao: 'os_aberta', osAbertaId: 'os2', osAbertaNumero: 8 });
    const todas = marcos.map((m, i) => ({ id: `x${i}`, numero: String(i), marco_id: m.id, status: 'concluida', liberada_em: agora }));
    expect(situacaoDoAtivo(e({ kmAtual: 45_000, os: todas })).situacao).toBe('concluido');
    expect(situacaoDoAtivo(e({ kmAtual: 45_000, inicio: { km: 41_000, em: agora } })).situacao).toBe('concluido');
  });

  it('validação do plano: km repetido e marcos ordenados', () => {
    expect(() => parsePlanoModelo({ nome: 'x', marcos: [{ km: 10 }, { km: 10 }] })).toThrow(/mesmo km/);
    expect(parsePlanoModelo({ nome: 'x', marcos: [{ km: 20 }, { km: 10 }] }).marcos.map((m) => m.km)).toEqual([10, 20]);
  });
});

describe('manutenção por marcos — odômetro, planos, OS e isolamento (Postgres real)', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const settings = new SettingsService(new SettingsRepository(pool), pool);
  const odometro = new OdometroRepository(pool);
  const itens = new ItensRepository(pool);
  const planos = new PlanosModeloRepository(pool);
  const os = new ManutencaoRepository(pool);
  const marcos = new MarcosService(planos, os, odometro, settings);
  const leituras = new OdometroService(odometro, settings);
  const manut = new ManutencaoService(os, settings, odometro, leituras);
  const rastreadores: string[] = [];
  const C = { a: '', b: '', ativoA: '', ativoB: '', modeloA: '', modeloB: '', rastreador: '' };

  async function cliente(nome: string) {
    const client = (await pool.query<{ id: string }>('insert into clients (name) values ($1) returning id', [`${nome}-${randomUUID()}`])).rows[0].id;
    const marca = (await pool.query<{ id: string }>('insert into ativo_marcas (client_id, nome) values ($1, $2) returning id', [client, `Marca ${randomUUID().slice(0, 6)}`])).rows[0].id;
    const modelo = (await pool.query<{ id: string }>('insert into ativo_modelos (client_id, marca_id, nome) values ($1, $2, $3) returning id', [client, marca, 'Modelo X'])).rows[0].id;
    const ativo = (await pool.query<{ id: string }>('insert into assets (client_id, plate, modelo_id) values ($1, $2, $3) returning id', [client, 'MRC1A23', modelo])).rows[0].id;
    return { client, modelo, ativo };
  }

  beforeAll(async () => {
    const a = await cliente('marcos-a');
    const b = await cliente('marcos-b');
    Object.assign(C, { a: a.client, b: b.client, ativoA: a.ativo, ativoB: b.ativo, modeloA: a.modelo, modeloB: b.modelo });
    C.rastreador = (await pool.query<{ id: string }>('insert into rastreadores (imei) values ($1) returning id', [randomUUID().replace(/-/g, '').slice(0, 15)])).rows[0].id;
    rastreadores.push(C.rastreador);
    await pool.query('insert into rastreador_vinculos (rastreador_id, client_id) values ($1, $2)', [C.rastreador, C.a]);
    // instalado em 01/12 com 87.000 km; depois anda ~11 km para leste (11 trechos de 0,01° de longitude a 8° S)
    // o km do técnico entra no odômetro como o serviço de instalação faz
    const inst = (await pool.query<{ id: string }>("insert into instalacoes (client_id, rastreador_id, asset_id, instalado_em, tecnico, km_inicial) values ($1, $2, $3, '2026-12-01T00:00:00Z', 'teste', 87000) returning id", [C.a, C.rastreador, C.ativoA])).rows[0].id;
    await leituras.registrar(C.a, { assetId: C.ativoA, km: 87_000, lidaEm: new Date('2026-12-01T00:00:00Z'), origem: 'instalacao', refId: inst });
    await pool.query(
      `insert into posicoes (rastreador_id, traccar_position_id, client_id, asset_id, fix_time, server_time, valid, geom, speed_kmh)
       select $1, n, $2, $3, '2026-12-02T10:00:00Z'::timestamptz + n * interval '1 minute', '2026-12-02T10:00:00Z'::timestamptz + n * interval '1 minute', true,
              st_setsrid(st_makepoint(-34.88 + n * 0.01, -8.05), 4326), 60 from generate_series(0, 11) n`,
      [C.rastreador, C.a, C.ativoA],
    );
  });

  afterAll(async () => {
    await pool.query('delete from posicoes where rastreador_id = any($1)', [rastreadores]);
    await pool.query('delete from instalacoes where rastreador_id = any($1)', [rastreadores]);
    await pool.query('delete from rastreador_vinculos where rastreador_id = any($1)', [rastreadores]);
    await pool.query('delete from clients where id = any($1)', [[C.a, C.b]]);
    await pool.query('delete from rastreadores where id = any($1)', [rastreadores]);
    await pool.end();
  });

  it('odômetro: km inicial da instalação + distância do rastreador; OS com km vira a nova base', async () => {
    let o = (await odometro.atual(C.a)).get(C.ativoA)!;
    expect(o.origem).toBe('instalacao');
    expect(o.baseKm).toBe(87_000);
    expect(o.rodadoKm).toBeGreaterThan(12);
    expect(o.rodadoKm).toBeLessThan(13);
    // OS lançada depois das posições acerta a base; o rastreador não andou desde então
    await manut.salvarOs(C.a, parseOs({ assetId: C.ativoA, tipo: 'corretiva', titulo: 'Acerto', odometro: 87_500, abertaEm: '2026-12-03T00:00:00Z' }), null);
    o = (await odometro.atual(C.a)).get(C.ativoA)!;
    expect(o).toMatchObject({ origem: 'os', baseKm: 87_500, km: 87_500, rodadoKm: 0 });
    // o outro cliente não enxerga o odômetro deste ativo, e ativo sem base fica fora
    expect((await odometro.atual(C.b)).size).toBe(0);
  });

  it('catálogo e plano: item e modelo de outro cliente não entram', async () => {
    const oleo = (await itens.salvar(C.a, { codigo: 'OL-15W40', nome: 'Óleo 15W40', tipo: 'peca', unidade: 'L', custoRef: 30, ativo: true }, null))!;
    const itemB = (await itens.salvar(C.b, { codigo: '', nome: 'Filtro B', tipo: 'peca', unidade: 'un', custoRef: 10, ativo: true }, null))!;
    expect(await itens.salvar(C.b, { codigo: '', nome: 'x', tipo: 'peca', unidade: 'un', custoRef: 0, ativo: true }, oleo.id)).toBeNull();
    const p = (await planos.salvar(C.a, parsePlanoModelo({
      nome: 'Revisão Modelo X', antecedenciaKm: 1000, modeloIds: [C.modeloA, C.modeloB],
      marcos: [{ km: 90_000, nome: 'Revisão 90 mil', itens: [{ itemId: oleo.id, quantidade: 28 }, { itemId: itemB.id, quantidade: 1 }] }, { km: 100_000 }],
    }), null))!;
    expect(p.modelo_ids).toEqual([C.modeloA]);
    expect(p.marcos.map((m) => m.km)).toEqual([90_000, 100_000]);
    expect(p.marcos[0].itens.map((i) => i.nome)).toEqual(['Óleo 15W40']);
    expect(await planos.listar(C.b)).toEqual([]);
    expect(await planos.salvar(C.b, parsePlanoModelo({ nome: 'x' }), p.id)).toBeNull();
    expect(await planos.remover(C.b, p.id)).toBe(false);
    expect(await itens.remover(C.a, oleo.id)).toBe('em_uso');
  });

  it('situação pelo odômetro, geração de preventiva com itens do marco e conclusão do marco', { timeout: 60_000 }, async () => {
    const agora = new Date('2026-12-08T12:00:00Z');
    let [s] = await marcos.situacao(C.a, agora);
    expect(s).toMatchObject({ assetId: C.ativoA, kmAtual: 87_500, marcoKm: 90_000, restaKm: 2500, situacao: 'em_dia' });
    expect(await marcos.situacao(C.b, agora)).toEqual([]);

    // anda até 89.200 km (OS com km) → fica "próxima" e a preventiva nasce com os itens do marco
    await manut.salvarOs(C.a, parseOs({ assetId: C.ativoA, tipo: 'corretiva', titulo: 'Leitura', odometro: 89_200, abertaEm: '2026-12-04T00:00:00Z' }), null);
    expect(await marcos.gerarPreventivas(C.a, agora)).toBe(1);
    expect(await marcos.gerarPreventivas(C.a, agora)).toBe(0); // já tem OS aberta do marco
    [s] = await marcos.situacao(C.a, agora);
    expect(s.situacao).toBe('os_aberta');
    const prev = (await os.buscarOs(C.a, s.osAbertaId!))!;
    expect(prev.itens).toMatchObject([{ descricao: 'Óleo 15W40', quantidade: 28, custo_previsto: 840, feito: false }]);
    expect(await os.buscarOs(C.b, prev.id)).toBeNull();

    // conclui com o km real: o marco de 90 mil fica feito e o próximo é o de 100 mil
    await manut.salvarOs(C.a, parseOs({
      assetId: C.ativoA, tipo: 'preventiva', titulo: prev.titulo, marcoId: prev.marco_id, status: 'concluida', abertaEm: prev.aberta_em.toISOString(),
      liberadaEm: '2026-12-05T00:00:00Z', odometro: 90_100, itens: [{ descricao: 'Óleo 15W40', quantidade: 28, custoReal: 900, feito: true }],
    }), prev.id);
    [s] = await marcos.situacao(C.a, agora);
    expect(s).toMatchObject({ marcoKm: 100_000, restaKm: 9900, situacao: 'em_dia' });
    // marco de outro cliente não é aceito na OS
    const [pB] = [(await planos.salvar(C.b, parsePlanoModelo({ nome: 'B', modeloIds: [C.modeloB], marcos: [{ km: 5000 }] }), null))!];
    await expect(os.salvarOs(C.a, parseOs({ assetId: C.ativoA, tipo: 'preventiva', titulo: 'x', marcoId: pB.marcos[0].id }), null)).resolves.toBe('marco_invalido');
  });
});
