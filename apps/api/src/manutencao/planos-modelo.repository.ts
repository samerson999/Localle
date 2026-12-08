import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/pg-pool.provider';
import { withTransaction } from '../db/with-transaction';

export interface MarcoItemRow {
  item_id: string;
  quantidade: number;
  nome: string;
  unidade: string;
  custo_ref: number;
}

export interface MarcoRow {
  id: string;
  nome: string;
  km: number;
  meses: number | null;
  itens: MarcoItemRow[];
}

export interface PlanoModeloRow {
  id: string;
  client_id: string;
  nome: string;
  descricao: string;
  antecedencia_km: number;
  antecedencia_dias: number;
  critico_km: number | null;
  critico_dias: number | null;
  ativo: boolean;
  modelo_ids: string[];
  marcos: MarcoRow[];
}

export interface MarcoInput {
  nome: string;
  km: number;
  meses: number | null;
  itens: { itemId: string; quantidade: number }[];
}

export interface PlanoModeloInput {
  nome: string;
  descricao: string;
  antecedenciaKm: number;
  antecedenciaDias: number;
  criticoKm: number | null;
  criticoDias: number | null;
  ativo: boolean;
  modeloIds: string[];
  marcos: MarcoInput[];
}

export interface OsDeMarco {
  id: string;
  numero: string;
  asset_id: string;
  marco_id: string;
  status: string;
  liberada_em: Date | null;
}

const SELECT = `
  select p.*,
    coalesce((select array_agg(m.modelo_id order by m.modelo_id) from plano_modelos m where m.plano_id = p.id), '{}') as modelo_ids,
    coalesce((select json_agg(json_build_object('id', k.id, 'nome', k.nome, 'km', k.km, 'meses', k.meses,
        'itens', coalesce((select json_agg(json_build_object('item_id', i.item_id, 'quantidade', i.quantidade, 'nome', c.nome, 'unidade', c.unidade, 'custo_ref', c.custo_ref) order by c.nome)
                           from plano_marco_itens i join manutencao_itens c on c.id = i.item_id where i.marco_id = k.id), '[]'::json))
        order by k.km) from plano_marcos k where k.plano_id = p.id), '[]'::json) as marcos
  from planos_manutencao p`;

/**
 * Plano de manutenção por modelo (08/12/2026): ligado a 1+ modelos do catálogo (`ativo_modelos`), com marcos em
 * tabela fixa e itens previstos por marco. Modelo ou item de outro cliente não entram (insert ... select filtrado).
 */
@Injectable()
export class PlanosModeloRepository {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async listar(clientId: string): Promise<PlanoModeloRow[]> {
    const { rows } = await this.pool.query<PlanoModeloRow>(`${SELECT} where p.client_id = $1 order by lower(p.nome)`, [clientId]);
    return rows;
  }

  async salvar(clientId: string, p: PlanoModeloInput, id: string | null): Promise<PlanoModeloRow | null> {
    return withTransaction(this.pool, async (tx) => {
      const v = [clientId, p.nome, p.descricao, p.antecedenciaKm, p.antecedenciaDias, p.criticoKm, p.criticoDias, p.ativo];
      let planoId = id;
      if (id) {
        const r = await tx.query(
          `update planos_manutencao set nome = $2, descricao = $3, antecedencia_km = $4, antecedencia_dias = $5, critico_km = $6, critico_dias = $7,
             ativo = $8, updated_at = now() where client_id = $1 and id = $9`,
          [...v, id],
        );
        if (r.rowCount === 0) return null;
      } else {
        const r = await tx.query<{ id: string }>(
          `insert into planos_manutencao (client_id, nome, descricao, antecedencia_km, antecedencia_dias, critico_km, critico_dias, ativo)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
          v,
        );
        planoId = r.rows[0].id;
      }
      await tx.query('delete from plano_modelos where client_id = $1 and plano_id = $2', [clientId, planoId]);
      if (p.modeloIds.length) {
        await tx.query(
          'insert into plano_modelos (client_id, plano_id, modelo_id) select $1, $2, m.id from ativo_modelos m where m.client_id = $1 and m.id = any($3::uuid[])',
          [clientId, planoId, p.modeloIds],
        );
      }
      // marco com o mesmo km mantém o id (as OS já ligadas a ele continuam contando como feitas); o resto é recriado
      const atuais = await tx.query<{ id: string; km: number }>('select id, km from plano_marcos where client_id = $1 and plano_id = $2', [clientId, planoId]);
      const porKm = new Map(atuais.rows.map((m) => [m.km, m.id]));
      await tx.query('delete from plano_marcos where client_id = $1 and plano_id = $2 and not (km = any($3::int[]))', [clientId, planoId, p.marcos.map((m) => m.km)]);
      for (const m of p.marcos) {
        let marcoId = porKm.get(m.km);
        if (marcoId) await tx.query('update plano_marcos set nome = $3, meses = $4 where client_id = $1 and id = $2', [clientId, marcoId, m.nome, m.meses]);
        else marcoId = (await tx.query<{ id: string }>('insert into plano_marcos (client_id, plano_id, nome, km, meses) values ($1, $2, $3, $4, $5) returning id', [clientId, planoId, m.nome, m.km, m.meses])).rows[0].id;
        await tx.query('delete from plano_marco_itens where client_id = $1 and marco_id = $2', [clientId, marcoId]);
        if (m.itens.length) {
          await tx.query(
            `insert into plano_marco_itens (client_id, marco_id, item_id, quantidade)
             select $1, $2, c.id, x.quantidade from jsonb_to_recordset($3::jsonb) as x(item_id uuid, quantidade numeric)
               join manutencao_itens c on c.client_id = $1 and c.id = x.item_id`,
            [clientId, marcoId, JSON.stringify(m.itens.map((i) => ({ item_id: i.itemId, quantidade: i.quantidade })))],
          );
        }
      }
      const { rows } = await tx.query<PlanoModeloRow>(`${SELECT} where p.client_id = $1 and p.id = $2`, [clientId, planoId]);
      return rows[0];
    });
  }

  async remover(clientId: string, id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('delete from planos_manutencao where client_id = $1 and id = $2', [clientId, id]);
    return (rowCount ?? 0) > 0;
  }

  /** Ativos em operação ligados a um modelo do plano (vendido/baixado fica de fora). */
  async ativosDosPlanos(clientId: string): Promise<{ plano_id: string; asset_id: string }[]> {
    const { rows } = await this.pool.query<{ plano_id: string; asset_id: string }>(
      `select pm.plano_id, a.id as asset_id from plano_modelos pm join assets a on a.client_id = pm.client_id and a.modelo_id = pm.modelo_id
        where pm.client_id = $1 and a.status = 'ativo'`,
      [clientId],
    );
    return rows;
  }

  async inicios(clientId: string): Promise<{ plano_id: string; asset_id: string; km: string; em: Date }[]> {
    const { rows } = await this.pool.query('select plano_id, asset_id, km, em from manutencao_inicio where client_id = $1', [clientId]);
    return rows;
  }

  /** Entrada do ativo no plano com o km daquele momento; já registrada fica como estava. */
  async registrarInicio(clientId: string, planoId: string, assetId: string, km: number, em: Date): Promise<void> {
    await this.pool.query(
      `insert into manutencao_inicio (client_id, plano_id, asset_id, km, em)
       select $1, p.id, a.id, $4, $5 from planos_manutencao p, assets a where p.client_id = $1 and p.id = $2 and a.client_id = $1 and a.id = $3
       on conflict (plano_id, asset_id) do nothing`,
      [clientId, planoId, assetId, km, em],
    );
  }

  /** OS ligadas a marcos (fora as canceladas): o que já foi feito e o que está em andamento. */
  async osDeMarcos(clientId: string): Promise<OsDeMarco[]> {
    const { rows } = await this.pool.query<OsDeMarco>(
      `select id, numero, asset_id, marco_id, status, liberada_em from ordens_servico where client_id = $1 and marco_id is not null and status <> 'cancelada'`,
      [clientId],
    );
    return rows;
  }
}
