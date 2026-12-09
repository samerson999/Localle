// Dados do e2e do odômetro único na ficha do ativo (apps/web/e2e/odometro-ativo.spec.ts), no cliente do usuário e2e
// ("Cliente Demo", o mesmo do seed-demo-user). Só banco local.
//
//   node scripts/e2e-odometro.mjs preparar <tag>  → imprime { assetId, placa } em JSON
//   node scripts/e2e-odometro.mjs limpar <tag>
//
// `preparar`: veículo com odômetro de 100.000 km (correção do gestor de 2 dias atrás) e um abastecimento de 180.000 km
// pendente (salto acima da tolerância), como o serviço do odômetro grava.
import 'dotenv/config';
import pg from 'pg';

const [, , acao, tag] = process.argv;
if (!['preparar', 'limpar'].includes(acao) || !/^[a-z0-9]{6,16}$/.test(tag ?? '')) {
  console.error('uso: e2e-odometro.mjs preparar|limpar <tag de 6 a 16 letras/números minúsculos>');
  process.exit(2);
}
// localhost pode resolver para ::1 no Windows e o Postgres do Docker escuta no IPv4
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL.replace('localhost', '127.0.0.1') });
const placa = `OD${tag.slice(0, 6).toUpperCase()}`;

try {
  const cliente = (await pool.query("select id from clients where name = 'Cliente Demo'")).rows[0];
  if (!cliente) throw new Error('Cliente Demo não existe: rode o global-setup (seed-demo-user) antes');
  if (acao === 'preparar') {
    const asset = (await pool.query('insert into assets (client_id, plate, dados) values ($1, $2, $3::jsonb) returning id', [
      cliente.id, placa, JSON.stringify({ kind: 'veiculo', category: 'caminhao', tipo: 'caminhao', meter: 'km', name: placa, brand: 'VW', model: '24.280' }),
    ])).rows[0];
    await pool.query(
      `insert into odometro_leituras (client_id, asset_id, km, lida_em, origem, motivo, autor) values ($1, $2, 100000, now() - interval '2 days', 'ajuste', 'conferido no painel', 'e2e')`,
      [cliente.id, asset.id],
    );
    await pool.query(
      `insert into odometro_leituras (client_id, asset_id, km, lida_em, origem, situacao, motivo, km_esperado, autor)
       values ($1, $2, 180000, now() - interval '1 day', 'abastecimento', 'pendente', '80.000 km de diferença para o odômetro calculado (100.000 km)', 100000, 'Posto e2e')`,
      [cliente.id, asset.id],
    );
    console.log(JSON.stringify({ assetId: asset.id, placa }));
  } else {
    await pool.query('delete from assets where client_id = $1 and plate = $2', [cliente.id, placa]);
  }
} finally {
  await pool.end();
}
