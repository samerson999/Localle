import { describe, expect, it } from 'vitest';
import { limparGrupoFixo } from './store';

// O grupo "Frota real (rastreador)" (g_api) era hardcoded pelo front para todos os clientes (removido em 08/12/2026).
describe('limparGrupoFixo', () => {
  it('tira o grupo g_api e a referência dele nos ativos do estado salvo', () => {
    const persisted = {
      groups: [{ id: 'g_api', name: 'Frota real (rastreador)' }, { id: 'u1', name: 'Norte' }],
      assets: [{ id: 'lc_a', groupIds: ['g_api', 'u1'] }, { id: 'lc_b', groupIds: ['g_api'] }, { id: 'lc_c' }],
      outro: 1,
    };
    expect(limparGrupoFixo(persisted)).toEqual({
      groups: [{ id: 'u1', name: 'Norte' }],
      assets: [{ id: 'lc_a', groupIds: ['u1'] }, { id: 'lc_b', groupIds: [] }, { id: 'lc_c' }],
      outro: 1,
    });
  });
  it('não mexe no estado que já não tem o grupo', () => {
    const persisted = { groups: [{ id: 'u1' }], assets: [{ id: 'lc_a', groupIds: ['u1'] }] };
    expect(limparGrupoFixo(persisted)).toBe(persisted);
    expect(limparGrupoFixo(undefined)).toBeUndefined();
  });
});
