import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/pg-pool.provider';
import { lerSinal, SEM_MAPEAMENTO_SINAIS } from '../telemetria/sinais-motor';

export const ORIGENS_LEITURA = ['instalacao', 'cadastro', 'os', 'abastecimento', 'checklist', 'portaria', 'ajuste'] as const;
export type OrigemLeitura = (typeof ORIGENS_LEITURA)[number];
/** De onde vem a base do odômetro: uma leitura aceita, ou o painel do veículo (CAN) quando o rastreador manda. */
export type OrigemOdometro = OrigemLeitura | 'can';
export const SITUACOES_LEITURA = ['aceita', 'pendente', 'descartada'] as const;
export type SituacaoLeitura = (typeof SITUACOES_LEITURA)[number];

export interface OdometroAtivo {
  assetId: string;
  /** km de agora: a base + o que o rastreador andou desde ela. */
  km: number;
  baseKm: number;
  baseEm: string;
  origem: OrigemOdometro;
  /** Distância do rastreador desde a base (trajetória das posições, `uso_5min`). */
  rodadoKm: number;
  /** Leituras esperando o gestor aceitar ou descartar. */
  pendentes: number;
}

export interface LeituraRow {
  id: string;
  client_id: string;
  asset_id: string;
  km: string;
  lida_em: Date;
  origem: OrigemLeitura;
  ref_id: string | null;
  situacao: SituacaoLeitura;
  motivo: string | null;
  km_esperado: string | null;
  autor: string | null;
  usuario_id: string | null;
  decidida_em: Date | null;
  decidida_por: string | null;
  created_at: Date;
}

export interface NovaLeitura {
  assetId: string;
  km: number;
  lidaEm: Date;
  origem: OrigemLeitura;
  refId: string | null;
  situacao: SituacaoLeitura;
  motivo: string | null;
  kmEsperado: number | null;
  autor: string | null;
  usuarioId: string | null;
}

interface Base {
  km: number;
  em: Date;
  origem: OrigemOdometro;
}

/**
 * Odômetro do veículo como fonte única (decisões do usuário em 08/12/2026, migration 1794520000000): todo km informado por
 * um módulo vira uma leitura em `odometro_leituras`, e o odômetro é a última leitura aceita + a distância que o
 * rastreador registrou desde ela. Quando o rastreador vigente manda o odômetro do painel (CAN), o painel é a verdade: a
 * base passa a ser ele (+ o que andou desde o último pacote com a chave). Sem base nenhuma o ativo não tem odômetro (não
 * entra no mapa). A distância vem do agregado `uso_5min` (trajetória de todos os pontos válidos; na HML em 08/12/2026
 * ficou a ~0,04% da trajetória ponto a ponto e 0,1–2% acima do odômetro do aparelho).
 */
@Injectable()
export class OdometroRepository {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * Odômetro de cada ativo (todos, ou `assetIds`). `ate` calcula o odômetro naquele instante (conferência de uma leitura
   * retroativa); `excetoId` ignora uma leitura (a que está sendo regravada, para não servir de base para ela mesma).
   */
  async atual(clientId: string, assetIds: string[] | null = null, opts: { ate?: Date | null; excetoId?: string | null } = {}): Promise<Map<string, OdometroAtivo>> {
    const ate = opts.ate ?? null;
    const [leituras, paineis, pendentes] = await Promise.all([
      this.pool.query<{ asset_id: string; km: string; lida_em: Date; origem: OrigemLeitura }>(
        `select distinct on (asset_id) asset_id, km, lida_em, origem from odometro_leituras
          where client_id = $1 and situacao = 'aceita' and ($2::uuid[] is null or asset_id = any($2::uuid[]))
            and ($3::timestamptz is null or lida_em <= $3) and ($4::uuid is null or id <> $4)
          order by asset_id, lida_em desc, created_at desc`,
        [clientId, assetIds, ate, opts.excetoId ?? null],
      ),
      // odômetro do painel do rastreador vigente (principal ou o módulo CAN), na chave do modelo ou na padrão do Traccar;
      // valor chegado antes da instalação é do ativo anterior
      this.pool.query<{ asset_id: string; atributo: string; valor: unknown; em: string | null; instalado_em: Date }>(
        `select distinct on (i.asset_id) i.asset_id, k.atributo, rc.ultimos_atributos -> k.atributo as valor,
                rc.atributos_vistos_em ->> k.atributo as em, i.instalado_em
           from instalacoes i
           join rastreadores r on r.id = i.rastreador_id
           left join rastreador_modelos m on m.id = r.modelo_id
           join rastreador_comunicacao rc on rc.rastreador_id = i.rastreador_id
           cross join lateral (select coalesce(nullif(m.atributo_odometro, ''), 'obdOdometer') as atributo) k
          where i.client_id = $1 and i.desinstalado_em is null and i.papel in ('principal', 'can')
            and ($2::uuid[] is null or i.asset_id = any($2::uuid[])) and rc.ultimos_atributos ? k.atributo
          order by i.asset_id, (i.papel = 'can') desc`,
        [clientId, assetIds],
      ),
      this.pool.query<{ asset_id: string; n: string }>(
        `select asset_id, count(*) as n from odometro_leituras
          where client_id = $1 and situacao = 'pendente' and ($2::uuid[] is null or asset_id = any($2::uuid[])) group by asset_id`,
        [clientId, assetIds],
      ),
    ]);

    const bases = new Map<string, Base>();
    for (const l of leituras.rows) bases.set(l.asset_id, { km: Number(l.km), em: l.lida_em, origem: l.origem });
    for (const p of paineis.rows) {
      const em = p.em ? new Date(p.em) : null;
      if (!em || Number.isNaN(em.getTime()) || em < p.instalado_em || (ate && em > ate)) continue;
      const lido = lerSinal({ [p.atributo]: p.valor }, 'odometro', { ...SEM_MAPEAMENTO_SINAIS, atributos: { ...SEM_MAPEAMENTO_SINAIS.atributos, odometro: p.atributo } });
      if (lido.tipo !== 'valida') continue;
      bases.set(p.asset_id, { km: Math.round(lido.valor / 100) / 10, em, origem: 'can' });
    }
    if (bases.size === 0) return new Map();

    const ids = [...bases.keys()];
    const { rows } = await this.pool.query<{ asset_id: string; rodado_m: string | null }>(
      // trajetória dentro de cada bloco de 5 min + o trecho entre um bloco e o seguinte (mesma conta de usoDiario)
      `select b.asset_id,
              (select sum(coalesce(z.dist_m, 0) + coalesce(st_distance(z.p_ant::geography, z.p_ini::geography), 0))
                 from (select x.dist_m, x.p_ini, lag(x.p_fim) over (order by x.bucket) as p_ant
                         from uso_5min x
                        where x.client_id = $1 and x.asset_id = b.asset_id and x.bucket >= b.em
                          and ($4::timestamptz is null or x.bucket < $4)) z) as rodado_m
         from unnest($2::uuid[], $3::timestamptz[]) as b(asset_id, em)`,
      [clientId, ids, ids.map((id) => bases.get(id)!.em), ate],
    );
    const pend = new Map(pendentes.rows.map((p) => [p.asset_id, Number(p.n)]));
    const out = new Map<string, OdometroAtivo>();
    for (const r of rows) {
      const b = bases.get(r.asset_id)!;
      const rodadoKm = Math.round(Number(r.rodado_m ?? 0) / 100) / 10;
      out.set(r.asset_id, {
        assetId: r.asset_id, km: Math.round((b.km + rodadoKm) * 10) / 10, baseKm: b.km, baseEm: b.em.toISOString(), origem: b.origem, rodadoKm, pendentes: pend.get(r.asset_id) ?? 0,
      });
    }
    return out;
  }

  /** Última leitura aceita até `ate` — piso do odômetro: só o ajuste do gestor grava km abaixo dela. */
  async ultimaAceita(clientId: string, assetId: string, ate: Date, excetoId: string | null): Promise<{ km: number; lidaEm: Date } | null> {
    const { rows } = await this.pool.query<{ km: string; lida_em: Date }>(
      `select km, lida_em from odometro_leituras
        where client_id = $1 and asset_id = $2 and situacao = 'aceita' and lida_em <= $3 and ($4::uuid is null or id <> $4)
        order by lida_em desc, created_at desc limit 1`,
      [clientId, assetId, ate, excetoId],
    );
    return rows[0] ? { km: Number(rows[0].km), lidaEm: rows[0].lida_em } : null;
  }

  async porRef(clientId: string, origem: OrigemLeitura, refId: string): Promise<LeituraRow | null> {
    const { rows } = await this.pool.query<LeituraRow>('select * from odometro_leituras where client_id = $1 and origem = $2 and ref_id = $3', [clientId, origem, refId]);
    return rows[0] ?? null;
  }

  /** Grava a leitura; com `ref_id`, a leitura do mesmo registro de origem é substituída (editar a OS/abastecimento). */
  async gravar(clientId: string, l: NovaLeitura): Promise<LeituraRow | null> {
    const { rows } = await this.pool.query<LeituraRow>(
      `insert into odometro_leituras (client_id, asset_id, km, lida_em, origem, ref_id, situacao, motivo, km_esperado, autor, usuario_id)
       select $1, a.id, $3, $4, $5, $6, $7, $8, $9, $10, $11 from assets a where a.client_id = $1 and a.id = $2
       on conflict (client_id, origem, ref_id) where ref_id is not null do update set
         asset_id = excluded.asset_id, km = excluded.km, lida_em = excluded.lida_em, situacao = excluded.situacao, motivo = excluded.motivo,
         km_esperado = excluded.km_esperado, autor = excluded.autor, usuario_id = excluded.usuario_id, decidida_em = null, decidida_por = null
       returning *`,
      [clientId, l.assetId, l.km, l.lidaEm, l.origem, l.refId, l.situacao, l.motivo, l.kmEsperado, l.autor, l.usuarioId],
    );
    return rows[0] ?? null;
  }

  async removerPorRef(clientId: string, origem: OrigemLeitura, refId: string): Promise<boolean> {
    const r = await this.pool.query('delete from odometro_leituras where client_id = $1 and origem = $2 and ref_id = $3', [clientId, origem, refId]);
    return (r.rowCount ?? 0) > 0;
  }

  async listar(clientId: string, f: { assetId: string | null; situacao: SituacaoLeitura | null; limite: number }): Promise<LeituraRow[]> {
    const { rows } = await this.pool.query<LeituraRow>(
      `select * from odometro_leituras
        where client_id = $1 and ($2::uuid is null or asset_id = $2) and ($3::text is null or situacao = $3)
        order by lida_em desc, created_at desc limit $4`,
      [clientId, f.assetId, f.situacao, f.limite],
    );
    return rows;
  }

  async buscar(clientId: string, id: string): Promise<LeituraRow | null> {
    const { rows } = await this.pool.query<LeituraRow>('select * from odometro_leituras where client_id = $1 and id = $2', [clientId, id]);
    return rows[0] ?? null;
  }

  /** Aceita ou descarta uma leitura pendente; `null` = não existe, é de outro cliente ou já foi decidida. */
  async decidir(clientId: string, id: string, situacao: 'aceita' | 'descartada', usuarioId: string | null): Promise<LeituraRow | null> {
    const { rows } = await this.pool.query<LeituraRow>(
      `update odometro_leituras set situacao = $3, decidida_em = now(), decidida_por = $4
        where client_id = $1 and id = $2 and situacao = 'pendente' returning *`,
      [clientId, id, situacao, usuarioId],
    );
    return rows[0] ?? null;
  }
}
