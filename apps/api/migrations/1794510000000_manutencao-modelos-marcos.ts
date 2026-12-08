import { ColumnDefinitions, MigrationBuilder } from 'node-pg-migrate';

export const shorthands: ColumnDefinitions | undefined = undefined;

// Redesenho da manutenção (08/12/2026):
// - o plano vale por modelo de veículo: reaproveita o catálogo de marcas/modelos do cliente (`ativo_modelos`,
//   migration 1794260000000) e o vínculo que o ativo já tem (`assets.modelo_id`);
// - catálogo de itens (peça/serviço, unidade, custo de referência) — sem estoque por enquanto;
// - plano próprio, ligado a 1+ modelos, com marcos em tabela fixa (km + meses opcionais, vence o que chegar primeiro)
//   e os itens previstos de cada marco com quantidade; depois do último marco o plano termina;
// - `manutencao_inicio`: km/data em que o ativo entrou no plano — quem entra já rodado começa do próximo marco;
// - OS ganha o marco que ela cumpre e itens em tabela própria (antes ficavam em `dados`).
// Os planos antigos (`manutencao_planos`/`manutencao_plano_ativos`) ficam como estão: a API pública (/v1) ainda os lê.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    create table public.manutencao_itens (
      id uuid primary key default gen_random_uuid(),
      client_id uuid not null references public.clients(id) on delete cascade,
      codigo text not null default '',
      nome text not null,
      tipo text not null default 'peca' check (tipo in ('peca', 'servico')),
      unidade text not null default 'un',
      custo_ref numeric(12, 2) not null default 0 check (custo_ref >= 0),
      ativo boolean not null default true,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create index on public.manutencao_itens (client_id);

    create table public.planos_manutencao (
      id uuid primary key default gen_random_uuid(),
      client_id uuid not null references public.clients(id) on delete cascade,
      nome text not null,
      descricao text not null default '',
      antecedencia_km integer not null default 1000 check (antecedencia_km >= 0),
      antecedencia_dias integer not null default 15 check (antecedencia_dias >= 0),
      critico_km integer check (critico_km is null or critico_km between 100 and 50000),
      critico_dias integer check (critico_dias is null or critico_dias between 1 and 90),
      ativo boolean not null default true,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create index on public.planos_manutencao (client_id);

    create table public.plano_modelos (
      client_id uuid not null references public.clients(id) on delete cascade,
      plano_id uuid not null references public.planos_manutencao(id) on delete cascade,
      modelo_id uuid not null,
      primary key (plano_id, modelo_id),
      constraint plano_modelos_modelo_fk foreign key (client_id, modelo_id) references public.ativo_modelos(client_id, id) on delete cascade
    );
    create index on public.plano_modelos (client_id, modelo_id);

    create table public.plano_marcos (
      id uuid primary key default gen_random_uuid(),
      client_id uuid not null references public.clients(id) on delete cascade,
      plano_id uuid not null references public.planos_manutencao(id) on delete cascade,
      nome text not null default '',
      km integer not null check (km > 0),
      meses integer check (meses is null or meses between 1 and 120),
      unique (plano_id, km)
    );

    create table public.plano_marco_itens (
      client_id uuid not null references public.clients(id) on delete cascade,
      marco_id uuid not null references public.plano_marcos(id) on delete cascade,
      item_id uuid not null references public.manutencao_itens(id) on delete restrict,
      quantidade numeric(10, 2) not null check (quantidade > 0),
      primary key (marco_id, item_id)
    );

    create table public.manutencao_inicio (
      client_id uuid not null references public.clients(id) on delete cascade,
      plano_id uuid not null references public.planos_manutencao(id) on delete cascade,
      asset_id uuid not null references public.assets(id) on delete cascade,
      km numeric(12, 1) not null,
      em timestamptz not null default now(),
      primary key (plano_id, asset_id)
    );

    alter table public.ordens_servico add column marco_id uuid references public.plano_marcos(id) on delete set null;
    create index on public.ordens_servico (client_id, asset_id, marco_id);

    create table public.os_itens (
      id uuid primary key default gen_random_uuid(),
      client_id uuid not null references public.clients(id) on delete cascade,
      os_id uuid not null references public.ordens_servico(id) on delete cascade,
      item_id uuid references public.manutencao_itens(id) on delete set null,
      ordem integer not null default 0,
      descricao text not null,
      quantidade numeric(10, 2) not null default 1 check (quantidade > 0),
      custo_previsto numeric(12, 2) check (custo_previsto is null or custo_previsto >= 0),
      custo_real numeric(12, 2) check (custo_real is null or custo_real >= 0),
      feito boolean not null default false
    );
    create index on public.os_itens (client_id, os_id);
    create index on public.os_itens (client_id, item_id);
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    drop table public.os_itens;
    alter table public.ordens_servico drop column marco_id;
    drop table public.manutencao_inicio;
    drop table public.plano_marco_itens;
    drop table public.plano_marcos;
    drop table public.plano_modelos;
    drop table public.planos_manutencao;
    drop table public.manutencao_itens;
  `);
}
