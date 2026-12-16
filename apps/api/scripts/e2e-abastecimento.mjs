// Dados do e2e da edição de abastecimento (apps/web/e2e/combustivel-editar.spec.ts), no cliente do usuário e2e
// ("Cliente Demo", o mesmo do seed-demo-user). Só banco local.
//
//   node scripts/e2e-abastecimento.mjs preparar <tag>  → imprime { assetId, placa, abastecimentoId } em JSON
//   node scripts/e2e-abastecimento.mjs limpar <tag>
//
// `preparar`: veículo com um abastecimento de 100 L / R$ 605,00 a 100.000 km, com nota e um campo extra em `dados`.
import 'dotenv/config';
import pg from 'pg';

const [, , acao, tag] = process.argv;
if (!['preparar', 'limpar'].includes(acao) || !/^[a-z0-9]{6,16}$/.test(tag ?? '')) {
  console.error('uso: e2e-abastecimento.mjs preparar|limpar <tag de 6 a 16 letras/números minúsculos>');
  process.exit(2);
}
// localhost pode resolver para ::1 no Windows e o Postgres do Docker escuta no IPv4
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL.replace('localhost', '127.0.0.1') });
const placa = `AB${tag.slice(0, 6).toUpperCase()}`;

try {
  const cliente = (await pool.query("select id from clients where name = 'Cliente Demo'")).rows[0];
  if (!cliente) throw new Error('Cliente Demo não existe: rode o global-setup (seed-demo-user) antes');
  if (acao === 'preparar') {
    const asset = (await pool.query('insert into assets (client_id, plate, dados) values ($1, $2, $3::jsonb) returning id', [
      cliente.id, placa, JSON.stringify({ kind: 'veiculo', category: 'caminhao', tipo: 'caminhao', meter: 'km', name: placa, brand: 'VW', model: '24.280' }),
    ])).rows[0];
    const ab = (await pool.query(
      `insert into abastecimentos (client_id, asset_id, ts, odometro, litros, total, preco_litro, combustivel, posto, nf, dados)
       values ($1, $2, now() - interval '1 day', 100000, 100, 605, 6.05, 'Diesel S10', 'Posto e2e', $3::jsonb, $4::jsonb) returning id`,
      [cliente.id, asset.id, JSON.stringify({ litros: 100, total: 605 }), JSON.stringify({ frota: 'F-12' })],
    )).rows[0];
    console.log(JSON.stringify({ assetId: asset.id, placa, abastecimentoId: ab.id }));
  } else {
    await pool.query('delete from abastecimentos where client_id = $1 and asset_id in (select id from assets where client_id = $1 and plate = $2)', [cliente.id, placa]);
    await pool.query('delete from odometro_leituras where client_id = $1 and asset_id in (select id from assets where client_id = $1 and plate = $2)', [cliente.id, placa]);
    await pool.query('delete from assets where client_id = $1 and plate = $2', [cliente.id, placa]);
  }
} finally {
  await pool.end();
}
