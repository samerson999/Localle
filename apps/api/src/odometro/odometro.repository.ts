import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/pg-pool.provider';

export type OrigemOdometro = 'instalacao' | 'cadastro' | 'os';

export interface OdometroAtivo {
  assetId: string;
  /** km de agora: a base mais recente + o que o rastreador andou desde ela. */
  km: number;
  baseKm: number;
  baseEm: string;
  origem: OrigemOdometro;
  /** Distância do rastreador desde a base (trajetória das posições, `uso_5min`). */
  rodadoKm: number;
}

/**
 * Odômetro calculado no servidor (decisão do usuário em 08/12/2026): parte do km informado — km inicial da instalação do
 * rastreador, km inicial da ficha do ativo ou km lançado numa OS, o que for mais recente — e soma a distância que o
 * rastreador registrou desde aquele momento. Uma OS com km acerta a base e o cálculo segue pelo rastreador a partir dela.
 * Sem base nenhuma o ativo não tem odômetro (não entra no mapa). A distância vem do agregado `uso_5min` (trajetória de
 * todos os pontos válidos, a 0,1–0,4% do odômetro do aparelho na conferência de 12/11 — migration 1794310000000).
 */
@Injectable()
export class OdometroRepository {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async atual(clientId: string, assetIds: string[] | null = null): Promise<Map<string, OdometroAtivo>> {
    const { rows } = await this.pool.query<{ asset_id: string; km: string; em: Date; origem: OrigemOdometro; rodado_m: string | null }>(
      `with bases as (
         select asset_id, km_inicial as km, instalado_em as em, 'instalacao' as origem
           from instalacoes where client_id = $1 and km_inicial is not null
         union all
         select id, (dados->>'initialKm')::numeric, created_at, 'cadastro'
           from assets where client_id = $1 and dados->>'initialKm' ~ '^[0-9]+(\.[0-9]+)?$'
         union all
         select asset_id, odometro, coalesce(liberada_em, aberta_em), 'os'
           from ordens_servico where client_id = $1 and odometro is not null and status <> 'cancelada'
       ), ultima as (
         select distinct on (asset_id) asset_id, km, em, origem from bases
          where $2::uuid[] is null or asset_id = any($2::uuid[])
          order by asset_id, em desc
       )
       select u.asset_id, u.km, u.em, u.origem,
              -- trajetória dentro de cada bloco de 5 min + o trecho entre um bloco e o seguinte (mesma conta de usoDiario)
              (select sum(coalesce(z.dist_m, 0) + coalesce(st_distance(z.p_ant::geography, z.p_ini::geography), 0))
                 from (select x.dist_m, x.p_ini, lag(x.p_fim) over (order by x.bucket) as p_ant
                         from uso_5min x where x.client_id = $1 and x.asset_id = u.asset_id and x.bucket >= u.em) z) as rodado_m
         from ultima u`,
      [clientId, assetIds],
    );
    const out = new Map<string, OdometroAtivo>();
    for (const r of rows) {
      const baseKm = Number(r.km);
      const rodadoKm = Math.round(Number(r.rodado_m ?? 0) / 100) / 10;
      out.set(r.asset_id, { assetId: r.asset_id, km: Math.round((baseKm + rodadoKm) * 10) / 10, baseKm, baseEm: r.em.toISOString(), origem: r.origem, rodadoKm });
    }
    return out;
  }
}
