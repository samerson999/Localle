import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/pg-pool.provider';

export const TIPOS_ITEM = ['peca', 'servico'] as const;
export type TipoItem = (typeof TIPOS_ITEM)[number];

export interface ItemRow {
  id: string;
  client_id: string;
  codigo: string;
  nome: string;
  tipo: TipoItem;
  unidade: string;
  custo_ref: string;
  ativo: boolean;
}

export interface ItemInput {
  codigo: string;
  nome: string;
  tipo: TipoItem;
  unidade: string;
  custoRef: number;
  ativo: boolean;
}

/** Catálogo de peças e serviços do cliente (base dos marcos do plano e dos itens da OS). Sem estoque por enquanto. */
@Injectable()
export class ItensRepository {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async listar(clientId: string): Promise<ItemRow[]> {
    const { rows } = await this.pool.query<ItemRow>('select * from manutencao_itens where client_id = $1 order by lower(nome)', [clientId]);
    return rows;
  }

  async salvar(clientId: string, i: ItemInput, id: string | null): Promise<ItemRow | null> {
    const v = [clientId, i.codigo, i.nome, i.tipo, i.unidade, i.custoRef, i.ativo];
    const { rows } = id
      ? await this.pool.query<ItemRow>(
          `update manutencao_itens set codigo = $2, nome = $3, tipo = $4, unidade = $5, custo_ref = $6, ativo = $7, updated_at = now()
           where client_id = $1 and id = $8 returning *`,
          [...v, id],
        )
      : await this.pool.query<ItemRow>(
          'insert into manutencao_itens (client_id, codigo, nome, tipo, unidade, custo_ref, ativo) values ($1, $2, $3, $4, $5, $6, $7) returning *',
          v,
        );
    return rows[0] ?? null;
  }

  /** Item usado em marco de plano não sai (FK `restrict`): devolve 'em_uso' para a tela sugerir desativar. */
  async remover(clientId: string, id: string): Promise<boolean | 'em_uso'> {
    const uso = await this.pool.query('select 1 from plano_marco_itens where client_id = $1 and item_id = $2 limit 1', [clientId, id]);
    if ((uso.rowCount ?? 0) > 0) return 'em_uso';
    const { rowCount } = await this.pool.query('delete from manutencao_itens where client_id = $1 and id = $2', [clientId, id]);
    return (rowCount ?? 0) > 0;
  }
}
