import { describe, expect, it } from 'vitest';
import { assetKm, consolidateTrackerReadings, kmDoRastreador } from './km';

// 12/11/2026: os veículos da nossa API tinham odômetro 0 (a API não manda odômetro do aparelho): o km "oficial" dava 0 ou o
// ajuste da instalação parado, e a manutenção por km nunca andava. Decisão: km só do que o aparelho manda (painel/CAN);
// sem isso, valem os lançamentos.
const base = (asset: any, vehicle: any, extra: any = {}) => ({
  assets: [{ id: 'a1', tracker: true, meter: 'km', kmSource: 'rastreador', kmOffset: 0, ...asset }],
  vehicles: vehicle ? { a1: vehicle } : {},
  fuelings: [], odometerReadings: [], workOrders: [], ...extra,
});

describe('kmDoRastreador', () => {
  it('odômetro do painel (CAN) entra como veio, sem o ajuste do ativo', () => {
    expect(kmDoRastreador({ meter: 'km', kmOffset: 45000 }, { odometer: null, odoPainel: 120345.6 })).toBe(120345.6);
  });

  it('aparelho da API sem CAN não informa km: null, nunca 0', () => {
    expect(kmDoRastreador({ meter: 'km', kmOffset: 45000 }, { odometer: null, odoPainel: null })).toBeNull();
    expect(kmDoRastreador({ meter: 'horimetro' }, { hourmeter: null })).toBeNull();
    expect(kmDoRastreador({ meter: 'km' }, undefined)).toBeNull();
  });

  it('integração antiga: odômetro do aparelho com o ajuste do ativo', () => {
    expect(kmDoRastreador({ meter: 'km', kmOffset: 1000 }, { odometer: 500 })).toBe(1500);
    expect(kmDoRastreador({ meter: 'km', kmOffset: 1000 }, { odometer: 500 }, false)).toBe(500);
  });
});

describe('assetKm — odômetro único (08/12/2026)', () => {
  const abastecimento = { assetId: 'a1', ts: 1, odometer: 80200 };

  it('veículo: o odômetro do servidor, qualquer que seja a origem antiga escolhida no ativo', () => {
    const odometers = { a1: { km: 81234.5 } };
    for (const kmSource of ['rastreador', 'manual', 'mescla']) {
      expect(assetKm(base({ kmSource, kmOffset: 45000 }, { odometer: 500, odoPainel: 90000 }, { fuelings: [abastecimento], odometers }), 'a1')).toBe(81234.5);
    }
  });

  it('veículo sem odômetro no servidor: 0 — lançamento local e ajuste antigo não viram km', () => {
    expect(assetKm(base({ kmSource: 'mescla', kmOffset: 45000 }, { odometer: 500 }, { fuelings: [abastecimento] }), 'a1')).toBe(0);
  });

  it('carreta por engate: soma o km do cavalo enquanto engatada', () => {
    const s = {
      assets: [{ id: 'cav', meter: 'km' }, { id: 'car', meter: 'km', kmSource: 'engate', kmBase: 100 }],
      vehicles: {}, fuelings: [], workOrders: [], odometers: { cav: { km: 10_500 } },
      couplings: [{ id: 'e1', tractorId: 'cav', items: ['car'], from: 1, kmFrom: 10_000 }],
    };
    expect(assetKm(s, 'car')).toBe(600);
  });

  it('horímetro segue a origem do ativo: rastreador, ou o último lançamento quando o aparelho não informa', () => {
    expect(assetKm(base({ meter: 'horimetro' }, { hourmeter: 1200 }), 'a1')).toBe(1200);
    expect(assetKm(base({ meter: 'horimetro' }, { hourmeter: null }, { fuelings: [{ assetId: 'a1', ts: 1, odometer: 900 }] }), 'a1')).toBe(900);
  });
});

describe('consolidateTrackerReadings', () => {
  it('rastreador sem km não grava leitura "do rastreador"', () => {
    expect(consolidateTrackerReadings(base({ kmOffset: 45000 }, { odometer: null, odoPainel: null }))).toBeNull();
  });

  it('com CAN grava a leitura do dia com o número do painel', () => {
    const r = consolidateTrackerReadings(base({ kmOffset: 45000 }, { odometer: null, odoPainel: 81000.44 }), Date.parse('2026-11-12T15:00:00Z'));
    expect(r).toEqual([expect.objectContaining({ assetId: 'a1', km: 81000.4, source: 'rastreador' })]);
  });
});
