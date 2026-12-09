// Apoio do e2e de manutenção (apps/web/e2e/manutencao-os.spec.ts) no "Cliente Demo" (cliente do usuário e2e). Só banco local.
//
//   node scripts/e2e-manutencao.mjs limpar "E2E OS <n>"   → apaga as OS com esse título exato (e a leitura do odômetro delas)
//   node scripts/e2e-manutencao.mjs preparar <n>          → escolhe um ativo sem modelo e lança a OS "E2E OS <n>" com
//                                                           9.600 km (base do odômetro); imprime {"placa": ...}
//   node scripts/e2e-manutencao.mjs desfazer <n>          → apaga plano, OS dos marcos, item, modelo e a OS do preparar
import 'dotenv/config';
import pg from 'pg';

const [, , acao, arg] = process.argv;
const n = acao === 'limpar' ? /^E2E OS ([0-9]{6,12})$/.exec(arg ?? '')?.[1] : /^[0-9]{6,12}$/.test(arg ?? '') ? arg : null;
if (!['limpar', 'preparar', 'desfazer'].includes(acao) || !n) {
  console.error('uso: e2e-manutencao.mjs limpar "E2E OS <n>" | preparar <n> | desfazer <n>');
  process.exit(2);
}
// localhost pode resolver para ::1 no Windows e o Postgres do Docker escuta no IPv4
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL.replace('localhost', '127.0.0.1') });
try {
  const cliente = (await pool.query(`select id from clients where name = 'Cliente Demo'`)).rows[0].id;
  if (acao === 'limpar') {
    await pool.query(`delete from odometro_leituras where client_id = $1 and origem = 'os' and ref_id in (select id from ordens_servico where client_id = $1 and titulo = $2)`, [cliente, `E2E OS ${n}`]);
    await pool.query('delete from ordens_servico where client_id = $1 and titulo = $2', [cliente, `E2E OS ${n}`]);
  } else if (acao === 'preparar') {
    const ativo = (await pool.query(
      `select id, plate from assets where client_id = $1 and modelo_id is null and status = 'ativo' and plate is not null order by random() limit 1`,
      [cliente],
    )).rows[0];
    const os = (await pool.query(
      `insert into ordens_servico (client_id, asset_id, tipo, titulo, status, aberta_em, liberada_em, odometro) values ($1, $2, 'corretiva', $3, 'concluida', now() - interval '1 hour', now() - interval '1 hour', 9600) returning id, liberada_em`,
      [cliente, ativo.id, `E2E OS ${n}`],
    )).rows[0];
    // o km da OS entra no odômetro único como leitura (o ManutencaoService faz o mesmo ao gravar a OS)
    await pool.query(
      `insert into odometro_leituras (client_id, asset_id, km, lida_em, origem, ref_id) values ($1, $2, 9600, $3, 'os', $4)`,
      [cliente, ativo.id, os.liberada_em, os.id],
    );
    console.log(JSON.stringify({ placa: ativo.plate }));
  } else {
    await pool.query(
      `delete from odometro_leituras where client_id = $1 and origem = 'os' and ref_id in (select id from ordens_servico where client_id = $1 and titulo = $2)`,
      [cliente, `E2E OS ${n}`],
    );
    await pool.query(
      `delete from ordens_servico where client_id = $1 and (titulo = $2 or marco_id in (select k.id from plano_marcos k join planos_manutencao p on p.id = k.plano_id where p.client_id = $1 and p.nome = $3))`,
      [cliente, `E2E OS ${n}`, `E2E Plano ${n}`],
    );
    await pool.query('delete from planos_manutencao where client_id = $1 and nome = $2', [cliente, `E2E Plano ${n}`]);
    await pool.query('delete from manutencao_itens where client_id = $1 and nome = $2', [cliente, `E2E Item ${n}`]);
    await pool.query('delete from ativo_marcas where client_id = $1 and nome = $2', [cliente, `E2E Marca ${n}`]); // modelo cai junto; o ativo fica sem modelo
  }
} finally {
  await pool.end();
}
