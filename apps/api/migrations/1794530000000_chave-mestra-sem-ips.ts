import { ColumnDefinitions, MigrationBuilder } from 'node-pg-migrate';

export const shorthands: ColumnDefinitions | undefined = undefined;

// Chave mestra da API sem lista de IPs (decisão do usuário em 22/12/2026): basta o valor e a validade (até 90 dias).
// Continuam a auditoria por requisição e o e-mail aos superadmins no primeiro uso de cada IP.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`alter table public.api_chaves_mestras drop column ips_permitidos`);
}

// Volta a coluna liberando qualquer IP para as chaves que já existirem.
export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    alter table public.api_chaves_mestras
      add column ips_permitidos cidr[] not null default '{0.0.0.0/0,::/0}' check (cardinality(ips_permitidos) > 0);
    alter table public.api_chaves_mestras alter column ips_permitidos drop default;
  `);
}
