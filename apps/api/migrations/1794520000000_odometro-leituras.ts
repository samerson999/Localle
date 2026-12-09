import { ColumnDefinitions, MigrationBuilder } from 'node-pg-migrate';

export const shorthands: ColumnDefinitions | undefined = undefined;

// Odômetro como fonte única (decisão do usuário em 08/12/2026): todo km informado por um módulo (instalação, cadastro,
// OS, abastecimento, checklist, portaria, ajuste do gestor) vira uma leitura aqui. O odômetro do veículo é a última
// leitura aceita + a distância do rastreador desde ela — ou o odômetro do painel (CAN), quando o rastreador manda.
// Leitura de abastecimento/checklist/portaria fora da tolerância (`combustivel.salto_km_suspeito`) e qualquer km
// menor que a última leitura aceita (exceto o ajuste do gestor) ficam `pendente` até o gestor aceitar ou descartar.
// `ref_id` aponta o registro de origem (OS, abastecimento, resposta, instalação, ativo): editar o registro atualiza a
// mesma leitura, e apagá-lo remove a leitura.
// Backfill: os km que o odômetro anterior já usava (instalação, ficha, OS) e os abastecimentos, todos aceitos.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    create table public.odometro_leituras (
      id uuid primary key default gen_random_uuid(),
      client_id uuid not null references public.clients(id) on delete cascade,
      asset_id uuid not null references public.assets(id) on delete cascade,
      km numeric(12, 1) not null check (km >= 0),
      lida_em timestamptz not null,
      origem text not null check (origem in ('instalacao', 'cadastro', 'os', 'abastecimento', 'checklist', 'portaria', 'ajuste')),
      ref_id uuid,
      situacao text not null default 'aceita' check (situacao in ('aceita', 'pendente', 'descartada')),
      motivo text,
      km_esperado numeric(12, 1),
      autor text,
      usuario_id uuid,
      decidida_em timestamptz,
      decidida_por uuid,
      created_at timestamptz not null default now()
    );
    create unique index odometro_leituras_ref_uniq on public.odometro_leituras (client_id, origem, ref_id) where ref_id is not null;
    create index odometro_leituras_base_idx on public.odometro_leituras (client_id, asset_id, lida_em desc) where situacao = 'aceita';
    create index odometro_leituras_pendentes_idx on public.odometro_leituras (client_id) where situacao = 'pendente';

    insert into public.odometro_leituras (client_id, asset_id, km, lida_em, origem, ref_id, autor)
    select client_id, asset_id, km_inicial, instalado_em, 'instalacao', id, tecnico from public.instalacoes where km_inicial is not null;

    insert into public.odometro_leituras (client_id, asset_id, km, lida_em, origem, ref_id)
    select client_id, id, (dados->>'initialKm')::numeric, created_at, 'cadastro', id from public.assets
     where dados->>'initialKm' ~ '^[0-9]+(\\.[0-9]+)?$';

    insert into public.odometro_leituras (client_id, asset_id, km, lida_em, origem, ref_id)
    select client_id, asset_id, odometro, coalesce(liberada_em, aberta_em), 'os', id from public.ordens_servico
     where odometro is not null and status <> 'cancelada';

    insert into public.odometro_leituras (client_id, asset_id, km, lida_em, origem, ref_id)
    select client_id, asset_id, odometro, ts, 'abastecimento', id from public.abastecimentos;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql('drop table public.odometro_leituras;');
}
