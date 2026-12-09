import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kmDaResposta } from '../checklist/checklist.controller';
import type { ModeloRow } from '../checklist/checklist.repository';
import { AbastecimentosRepository } from '../combustivel/abastecimentos.repository';
import { parseAbastecimento } from '../combustivel/combustivel.controller';
import { CombustivelService } from '../combustivel/combustivel.service';
import { SettingsRepository } from '../settings/settings.repository';
import { SettingsService } from '../settings/settings.service';
import { OdometroController, parseLeitura } from './odometro.controller';
import { OdometroRepository } from './odometro.repository';
import { OdometroService } from './odometro.service';

const d = (s: string) => new Date(s);

describe('odômetro único — regras puras de entrada', () => {
  it('ajuste do gestor exige motivo; portaria não', () => {
    const id = randomUUID();
    expect(() => parseLeitura({ assetId: id, km: 1000 }, 'ajuste')).toThrow(/motivo/);
    expect(parseLeitura({ assetId: id, km: 1000, motivo: 'painel trocado' }, 'ajuste')).toMatchObject({ km: 1000, motivo: 'painel trocado', origem: 'ajuste' });
    expect(parseLeitura({ assetId: id, km: 1000 }, 'portaria')).toMatchObject({ km: 1000, motivo: null, origem: 'portaria' });
    expect(() => parseLeitura({ assetId: id, km: -1 }, 'portaria')).toThrow(/km/);
  });

  it('checklist: km da primeira pergunta do tipo km com número', () => {
    const modelo = { perguntas: [{ id: 'q1', label: 'Pneus ok?', type: 'sim_nao' }, { id: 'q2', label: 'Km', type: 'km' }] } as unknown as ModeloRow;
    expect(kmDaResposta(modelo, { respostas: { q2: { value: '45200' } } })).toBe(45_200);
    expect(kmDaResposta(modelo, { respostas: { q2: { value: 45_200 } } })).toBe(45_200);
    expect(kmDaResposta(modelo, { respostas: { q2: { value: '' } } })).toBeNull();
    expect(kmDaResposta(modelo, { respostas: { q2: { value: 'abc' } } })).toBeNull();
    expect(kmDaResposta(modelo, { respostas: {} })).toBeNull();
  });
});

describe('odômetro único — leituras, pendências, CAN e isolamento (Postgres real)', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const settings = new SettingsService(new SettingsRepository(pool), pool);
  const repo = new OdometroRepository(pool);
  const service = new OdometroService(repo, settings);
  const abast = new AbastecimentosRepository(pool);
  const combustivel = new CombustivelService(abast, settings, service);
  const rastreadores: string[] = [];
  const C = { a: '', b: '', ativoA: '', ativoCan: '', ativoB: '' };

  const ativo = async (client: string, plate: string) =>
    (await pool.query<{ id: string }>('insert into assets (client_id, plate) values ($1, $2) returning id', [client, plate])).rows[0].id;
  const km = async (client: string, assetId: string) => (await repo.atual(client, [assetId])).get(assetId) ?? null;

  beforeAll(async () => {
    C.a = (await pool.query<{ id: string }>('insert into clients (name) values ($1) returning id', [`odo-a-${randomUUID()}`])).rows[0].id;
    C.b = (await pool.query<{ id: string }>('insert into clients (name) values ($1) returning id', [`odo-b-${randomUUID()}`])).rows[0].id;
    C.ativoA = await ativo(C.a, 'ODO1A11');
    C.ativoCan = await ativo(C.a, 'ODO2C22');
    C.ativoB = await ativo(C.b, 'ODO3B33');
  });

  afterAll(async () => {
    await pool.query('delete from rastreador_comunicacao where rastreador_id = any($1)', [rastreadores]);
    await pool.query('delete from instalacoes where rastreador_id = any($1)', [rastreadores]);
    await pool.query('delete from rastreador_vinculos where rastreador_id = any($1)', [rastreadores]);
    await pool.query('delete from clients where id = any($1)', [[C.a, C.b]]);
    await pool.query('delete from rastreadores where id = any($1)', [rastreadores]);
    await pool.end();
  });

  it('a primeira leitura vira a base; dentro da tolerância o abastecimento atualiza o odômetro', async () => {
    expect(await km(C.a, C.ativoA)).toBeNull();
    const l = await service.registrar(C.a, { assetId: C.ativoA, km: 100_000, lidaEm: d('2026-12-01T10:00:00Z'), origem: 'abastecimento', refId: randomUUID() });
    expect(l).toMatchObject({ situacao: 'aceita' });
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 100_000, origem: 'abastecimento', pendentes: 0 });
    await service.registrar(C.a, { assetId: C.ativoA, km: 100_800, lidaEm: d('2026-12-02T10:00:00Z'), origem: 'checklist', refId: randomUUID() });
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 100_800, origem: 'checklist' });
  });

  it('salto acima de combustivel.salto_km_suspeito fica pendente até o gestor aceitar', async () => {
    const l = await service.registrar(C.a, { assetId: C.ativoA, km: 180_000, lidaEm: d('2026-12-03T10:00:00Z'), origem: 'abastecimento', refId: randomUUID() });
    expect(l).toMatchObject({ situacao: 'pendente', km_esperado: '100800.0' });
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 100_800, pendentes: 1 });
    const pend = await repo.listar(C.a, { assetId: null, situacao: 'pendente', limite: 10 });
    expect(pend.map((x) => x.id)).toEqual([(l as { id: string }).id]);
    // outro cliente não vê nem decide a pendência
    expect(await repo.listar(C.b, { assetId: null, situacao: 'pendente', limite: 10 })).toEqual([]);
    expect(await repo.decidir(C.b, pend[0].id, 'aceita', null)).toBeNull();
    expect(await repo.decidir(C.a, pend[0].id, 'descartada', null)).toMatchObject({ situacao: 'descartada' });
    expect(await repo.decidir(C.a, pend[0].id, 'aceita', null)).toBeNull(); // já decidida
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 100_800, pendentes: 0 });
  });

  it('km menor que a última leitura: pendente na operação, aceito no ajuste do gestor; OS vale direto', async () => {
    const menor = await service.registrar(C.a, { assetId: C.ativoA, km: 100_500, lidaEm: d('2026-12-04T10:00:00Z'), origem: 'portaria' });
    expect(menor).toMatchObject({ situacao: 'pendente' });
    expect((menor as { motivo: string }).motivo).toMatch(/Menor que a última leitura/);
    const ajuste = await service.registrar(C.a, { assetId: C.ativoA, km: 99_000, lidaEm: d('2026-12-04T11:00:00Z'), origem: 'ajuste', motivo: 'painel trocado' });
    expect(ajuste).toMatchObject({ situacao: 'aceita', motivo: 'painel trocado' });
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 99_000, origem: 'ajuste' });
    // OS longe do calculado (mas acima da última leitura) é aceita: oficina lê o painel
    expect(await service.registrar(C.a, { assetId: C.ativoA, km: 130_000, lidaEm: d('2026-12-05T10:00:00Z'), origem: 'os', refId: randomUUID() })).toMatchObject({ situacao: 'aceita' });
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 130_000, origem: 'os' });
  });

  it('o registro de origem regrava a mesma leitura; apagar o registro tira a leitura', async () => {
    const entrada = parseAbastecimento({ assetId: C.ativoA, ts: '2026-12-06T10:00:00Z', odometro: 130_400, litros: 80, total: 480, combustivel: 'Diesel S10' });
    const a = await combustivel.salvar(C.a, entrada, null);
    if (!a || typeof a !== 'object') throw new Error('abastecimento não gravado');
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 130_400, origem: 'abastecimento' });
    await combustivel.salvar(C.a, { ...entrada, odometro: 130_450 }, a.id);
    expect((await repo.listar(C.a, { assetId: C.ativoA, situacao: null, limite: 50 })).filter((l) => l.ref_id === a.id).map((l) => Number(l.km))).toEqual([130_450]);
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 130_450 });
    // mesma leitura de novo: nada muda
    const antes = await repo.porRef(C.a, 'abastecimento', a.id);
    expect((await service.registrar(C.a, { assetId: C.ativoA, km: 130_450, lidaEm: a.ts, origem: 'abastecimento', refId: a.id }) as { id: string }).id).toBe(antes!.id);
    // o outro cliente não apaga; o dono apaga e a base volta à OS
    expect(await combustivel.remover(C.b, a.id)).toBe(false);
    expect(await combustivel.remover(C.a, a.id)).toBe(true);
    expect(await repo.porRef(C.a, 'abastecimento', a.id)).toBeNull();
    expect(await km(C.a, C.ativoA)).toMatchObject({ km: 130_000, origem: 'os' });
  });

  it('isolamento: leitura num ativo de outro cliente não grava; o odômetro de um cliente não aparece no outro', async () => {
    expect(await service.registrar(C.b, { assetId: C.ativoA, km: 1, lidaEm: d('2026-12-07T10:00:00Z'), origem: 'ajuste', motivo: 'x' })).toBeNull();
    expect((await repo.atual(C.b)).has(C.ativoA)).toBe(false);
    expect(await repo.listar(C.b, { assetId: C.ativoA, situacao: null, limite: 50 })).toEqual([]);
    expect(await service.registrar(C.b, { assetId: C.ativoB, km: 5_000, lidaEm: d('2026-12-07T10:00:00Z'), origem: 'ajuste', motivo: 'inicial' })).toMatchObject({ situacao: 'aceita' });
    expect((await repo.atual(C.a)).has(C.ativoB)).toBe(false);
    expect(await km(C.b, C.ativoB)).toMatchObject({ km: 5_000 });
  });

  it('aceitar/descartar: usuário com escopo de veículos só decide leitura de veículo que ele vê', async () => {
    const controller = new OdometroController(repo, service);
    const l = await service.registrar(C.a, { assetId: C.ativoA, km: 300_000, lidaEm: d('2026-12-07T12:00:00Z'), origem: 'checklist', refId: randomUUID() });
    const id = (l as { id: string; situacao: string }).id;
    expect((l as { situacao: string }).situacao).toBe('pendente');
    await expect(controller.aceitar(C.a, randomUUID(), new Set([C.ativoCan]), id)).rejects.toBeInstanceOf(NotFoundException);
    expect((await repo.buscar(C.a, id))!.situacao).toBe('pendente'); // nada gravado
    await expect(controller.descartar(C.b, randomUUID(), null, id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await controller.descartar(C.a, randomUUID(), new Set([C.ativoA]), id)).toMatchObject({ situacao: 'descartada', assetId: C.ativoA });
    await expect(controller.aceitar(C.a, randomUUID(), null, id)).rejects.toBeInstanceOf(ConflictException);
  });

  it('CAN é a verdade: o painel vira a base, leitura divergente fica pendente e o ajuste é recusado', async () => {
    const r = (await pool.query<{ id: string }>('insert into rastreadores (imei) values ($1) returning id', [randomUUID().replace(/-/g, '').slice(0, 15)])).rows[0].id;
    rastreadores.push(r);
    await pool.query('insert into rastreador_vinculos (rastreador_id, client_id) values ($1, $2)', [r, C.a]);
    await pool.query("insert into instalacoes (client_id, rastreador_id, asset_id, instalado_em, tecnico) values ($1, $2, $3, '2026-12-01T00:00:00Z', 'teste')", [C.a, r, C.ativoCan]);
    await service.registrar(C.a, { assetId: C.ativoCan, km: 50_000, lidaEm: d('2026-12-02T00:00:00Z'), origem: 'os', refId: randomUUID() });
    // painel lido antes da instalação é do ativo anterior: ainda vale a leitura
    await pool.query(
      `insert into rastreador_comunicacao (rastreador_id, asset_id, client_id, ultimo_pacote_em, ultimos_atributos, atributos_vistos_em)
       values ($1, $2, $3, now(), $4::jsonb, $5::jsonb)`,
      [r, C.ativoCan, C.a, JSON.stringify({ obdOdometer: 81_234_500 }), JSON.stringify({ obdOdometer: '2026-11-30T00:00:00Z' })],
    );
    expect(await km(C.a, C.ativoCan)).toMatchObject({ km: 50_000, origem: 'os' });

    const vistoEm = new Date(Date.now() - 60_000).toISOString();
    await pool.query('update rastreador_comunicacao set atributos_vistos_em = $2::jsonb where rastreador_id = $1', [r, JSON.stringify({ obdOdometer: vistoEm })]);
    expect(await km(C.a, C.ativoCan)).toMatchObject({ km: 81_234.5, baseKm: 81_234.5, origem: 'can' });
    expect(await service.registrar(C.a, { assetId: C.ativoCan, km: 70_000, lidaEm: new Date(), origem: 'ajuste', motivo: 'x' })).toBe('segue_can');
    // OS que bate com o painel é aceita; a que diverge vira pendência — e o odômetro continua sendo o do painel
    expect(await service.registrar(C.a, { assetId: C.ativoCan, km: 81_300, lidaEm: new Date(), origem: 'os', refId: randomUUID() })).toMatchObject({ situacao: 'aceita' });
    expect(await service.registrar(C.a, { assetId: C.ativoCan, km: 95_000, lidaEm: new Date(), origem: 'os', refId: randomUUID() })).toMatchObject({ situacao: 'pendente' });
    expect(await km(C.a, C.ativoCan)).toMatchObject({ km: 81_234.5, origem: 'can', pendentes: 1 });
    // o outro cliente não enxerga o painel deste ativo
    expect((await repo.atual(C.b)).has(C.ativoCan)).toBe(false);
  });
});
