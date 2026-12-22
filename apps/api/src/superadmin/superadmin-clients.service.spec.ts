import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogRepository } from '../audit/audit-log.repository';
import { ActiveUserRepository } from '../auth/active-user.repository';
import { AuthService } from '../auth/auth.service';
import { ClientsRepository } from '../clients/clients.repository';
import { hashCodigo } from '../auth/codigo';
import { ConvitesService } from '../convites/convites.service';
import { MailService } from '../mail/mail.service';
import { UsersRepository } from '../users/users.repository';
import { SuperadminClientsService } from './superadmin-clients.service';

/**
 * Contra o Postgres local e o Mailpit (infra/mail): o que está sob teste é a atomicidade da transação, o
 * unique de `users.email` e o convite chegando de verdade por SMTP, com um código que funciona uma vez só.
 */
const MAILPIT = process.env.MAILPIT_API_URL || 'http://127.0.0.1:8025'; // localhost pode virar ::1 (IPv6) e o Mailpit escuta no IPv4

async function codigoRecebido(email: string): Promise<string> {
  // o envio é síncrono no service (await do SMTP); o Mailpit indexa na hora — sem espera arbitrária
  const busca: any = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json();
  const id = busca.messages?.[0]?.ID;
  if (!id) throw new Error(`nenhum e-mail para ${email} no Mailpit`);
  const msg: any = await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json();
  const m = /código de primeiro acesso é:\s+(\d{6})/.exec(msg.Text);
  if (!m) throw new Error('e-mail sem código de convite');
  return m[1];
}

describe('SuperadminClientsService + convite de primeiro acesso', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const clientsRepo = new ClientsRepository(pool);
  const usersRepo = new UsersRepository(pool);
  const audit = new AuditLogRepository(pool);
  const activeUsers = new ActiveUserRepository(pool);
  const convites = new ConvitesService(pool, new MailService(), activeUsers, audit);
  const service = new SuperadminClientsService(clientsRepo, usersRepo, audit, convites, pool);
  const auth = new AuthService(usersRepo, activeUsers);
  const superadminId = randomUUID();
  const criados: string[] = [];
  const rastreadoresCriados: string[] = [];
  const env = { ...process.env };

  beforeAll(() => {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1025';
    process.env.SMTP_SECURE = 'false'; // o .env local pode apontar para o Gmail (465 com TLS)
    process.env.SMTP_FROM = 'Localle <nao-responda@localle.dev>';
    delete process.env.SMTP_USER;
  });

  afterAll(async () => {
    process.env = env;
    await pool.query('delete from audit_log where actor_id = $1 or client_id = any($2)', [superadminId, criados]);
    await pool.query('delete from clients where id = any($1)', [criados]);
    for (const tabela of ['ingest_posicoes_recebidas', 'eventos', 'ultima_posicao', 'rastreador_comunicacao', 'posicoes', 'instalacoes', 'rastreador_vinculos']) {
      await pool.query(`delete from ${tabela} where rastreador_id = any($1)`, [rastreadoresCriados]);
    }
    await pool.query('delete from rastreadores where id = any($1)', [rastreadoresCriados]);
    await pool.end();
  });

  const email = () => `teste-${randomUUID()}@exemplo.com`;
  const nome = () => `teste-superadmin-${randomUUID()}`;

  it('cria cliente e admin convidado (sem senha), audita e envia o convite por e-mail', async () => {
    const adminEmail = email();
    const { client, admin, conviteEnviado } = await service.createClient(superadminId, { name: nome(), admin: { email: adminEmail } });
    criados.push(client.id);
    expect(admin).toMatchObject({ client_id: client.id, role: 'admin', password_hash: null, email_confirmado_em: null });
    expect(conviteEnviado).toBe(true);

    // filtrado no banco: findRecent(50) é a janela global, e os outros specs em paralelo também auditam — as linhas
    // deste teste saíam dela (falha intermitente "expected [] to deeply equal [...]")
    const log = await pool.query<{ action: string }>('select action from audit_log where actor_id = $1 and client_id = $2', [superadminId, client.id]);
    expect(log.rows.map((e) => e.action).sort()).toEqual(['client.create', 'user.create_initial_admin']);

    const codigo = await codigoRecebido(adminEmail);
    const { rows } = await pool.query('select token_hash from convites where user_id = $1', [admin!.id]);
    expect(rows).toEqual([{ token_hash: hashCodigo(admin!.id, codigo) }]); // o banco só tem o HMAC
  });

  it('aceitar o convite define a senha, confirma o e-mail e loga; o código não serve de novo', async () => {
    const adminEmail = email();
    const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: adminEmail } });
    criados.push(client.id);
    const codigo = await codigoRecebido(adminEmail);

    // antes do aceite, nenhuma senha funciona
    await expect(auth.login(adminEmail, 'qualquer-senha')).rejects.toMatchObject({ status: 401 });
    expect(await convites.verificar(adminEmail, codigo)).toEqual({ email: adminEmail, clientName: client.name });

    const { accessToken } = await convites.aceitar(adminEmail, codigo, 'minha-senha-forte');
    expect(accessToken).toBeTruthy();
    expect((await usersRepo.findOneByClient(client.id, admin!.id))?.email_confirmado_em).toBeInstanceOf(Date);
    expect((await auth.login(adminEmail, 'minha-senha-forte')).accessToken).toBeTruthy();

    await expect(convites.aceitar(adminEmail, codigo, 'outra-senha-forte')).rejects.toMatchObject({ status: 400 });
    await expect(convites.verificar(adminEmail, codigo)).rejects.toMatchObject({ status: 400 });
  });

  it('reenviar revoga o link anterior; convite expirado não vale; quem já tem senha não recebe convite', async () => {
    const adminEmail = email();
    const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: adminEmail } });
    criados.push(client.id);
    const primeiro = await codigoRecebido(adminEmail);
    const idPrimeiro = (await pool.query<{ id: string }>('select id from convites where user_id = $1', [admin!.id])).rows[0].id;

    await service.reenviarConvite(superadminId, client.id, admin!.id);
    const { rows: [rev] } = await pool.query('select revogado_em from convites where id = $1', [idPrimeiro]);
    expect(rev.revogado_em).not.toBeNull();
    const segundo = await codigoRecebido(adminEmail);

    await pool.query("update convites set expira_em = now() - interval '1 minute' where user_id = $1 and revogado_em is null", [admin!.id]);
    await expect(convites.aceitar(adminEmail, segundo, 'minha-senha-forte')).rejects.toMatchObject({ status: 400 });
    if (primeiro !== segundo) await expect(convites.aceitar(adminEmail, primeiro, 'minha-senha-forte')).rejects.toMatchObject({ status: 400 });

    await service.reenviarConvite(superadminId, client.id, admin!.id);
    await convites.aceitar(adminEmail, await codigoRecebido(adminEmail), 'minha-senha-forte');
    await expect(service.reenviarConvite(superadminId, client.id, admin!.id)).rejects.toMatchObject({ status: 400 });
    // usuário de outro cliente: 404, nunca alcança
    await expect(service.reenviarConvite(superadminId, randomUUID(), admin!.id)).rejects.toMatchObject({ status: 404 });
  });

  it('cliente suspenso: login com a senha certa é 403 e token já emitido deixa de valer; reativado, volta', async () => {
    const adminEmail = email();
    const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: adminEmail } });
    criados.push(client.id);
    await convites.aceitar(adminEmail, await codigoRecebido(adminEmail), 'minha-senha-forte');
    expect(await activeUsers.isActive(admin!.id, Math.floor(Date.now() / 1000) + 60)).toBe(true); // sem contrato (implantação) acessa

    const { rows: [c] } = await pool.query<{ id: string }>("insert into contratos (client_id, status) values ($1, 'suspenso') returning id", [client.id]);
    await expect(auth.login(adminEmail, 'minha-senha-forte')).rejects.toMatchObject({ status: 403 });
    await expect(auth.login(adminEmail, 'senha-errada')).rejects.toMatchObject({ status: 401 }); // não revela a suspensão
    expect(await activeUsers.isActive(admin!.id, Math.floor(Date.now() / 1000) + 60)).toBe(false);

    await pool.query("update contratos set status = 'ativo' where id = $1", [c.id]);
    expect(await activeUsers.isActive(admin!.id, Math.floor(Date.now() / 1000) + 60)).toBe(true);
    expect((await auth.login(adminEmail, 'minha-senha-forte')).accessToken).toBeTruthy();
  });

  // regressão (pentest 24/10/2026): senha/e-mail não-string faziam o bcrypt lançar → 500 num endpoint público
  it('login com corpo sem string é 401 genérico, não 500', async () => {
    for (const [e, p] of [['a@b.com', { b: 2 }], ['a@b.com', undefined], [{ a: 1 }, 'x'], [null, null]] as const) {
      await expect(auth.login(e, p)).rejects.toMatchObject({ status: 401 });
    }
  });

  it('e-mail de admin já usado: 409 e o cliente também não é criado', async () => {
    const repetido = email();
    const primeiro = await service.createClient(superadminId, { name: nome(), admin: { email: repetido } });
    criados.push(primeiro.client.id);
    const orfao = nome();
    await expect(service.createClient(superadminId, { name: orfao, admin: { email: repetido } })).rejects.toMatchObject({ status: 409 });
    expect((await clientsRepo.findAll()).some((c) => c.name === orfao)).toBe(false);
  });

  it('SMTP fora: usuário e convite ficam criados, conviteEnviado=false (reenviável)', async () => {
    process.env.SMTP_PORT = '1'; // nada escuta aqui
    try {
      const { client, admin, conviteEnviado } = await service.createClient(superadminId, { name: nome(), admin: { email: email() } });
      criados.push(client.id);
      expect(conviteEnviado).toBe(false);
      const { rows } = await pool.query('select 1 from convites where user_id = $1 and usado_em is null', [admin!.id]);
      expect(rows).toHaveLength(1);
    } finally {
      process.env.SMTP_PORT = '1025';
    }
  });

  it('sem admin, cria só o cliente; admin inicial em cliente inexistente é 404', async () => {
    const { client, admin } = await service.createClient(superadminId, { name: nome() });
    criados.push(client.id);
    expect(admin).toBeNull();
    await expect(service.createInitialAdmin(superadminId, randomUUID(), { email: email() })).rejects.toMatchObject({ status: 404 });
    const { user, conviteEnviado } = await service.createInitialAdmin(superadminId, client.id, { email: email() });
    expect(user.client_id).toBe(client.id);
    expect(conviteEnviado).toBe(true);
  });

  it('findAllResumo conta usuários ativos, veículos e rastreadores instalados por cliente', async () => {
    const { client } = await service.createClient(superadminId, { name: nome(), admin: { email: email() } });
    criados.push(client.id);
    const { client: vazio } = await service.createClient(superadminId, { name: nome() });
    criados.push(vazio.id);
    await pool.query('insert into assets (client_id, plate) values ($1, $2), ($1, $3)', [client.id, 'TST0001', 'TST0002']);
    await pool.query(
      `insert into users (client_id, email, password_hash, role, desativado_em) values ($1, $2, 'x', 'operador', now())`,
      [client.id, email()],
    );

    const resumo = await clientsRepo.findAllResumo();
    expect(resumo.find((c) => c.id === client.id)).toMatchObject({ usuarios_ativos: 0, convites_pendentes: 1, veiculos: 2, rastreadores_instalados: 0, contrato_status: null });
    expect(resumo.find((c) => c.id === vazio.id)).toMatchObject({ usuarios_ativos: 0, convites_pendentes: 0, veiculos: 0 });
  });

  describe('excluir cliente', () => {
    async function rastreadorNoCliente(clientId: string) {
      const imei = String(Date.now()).padEnd(15, String(Math.floor(Math.random() * 10)));
      const { rows: [r] } = await pool.query<{ id: string }>('insert into rastreadores (imei) values ($1) returning id', [`${imei.slice(0, 9)}${Math.floor(Math.random() * 1e6)}`.padEnd(15, '0')]);
      rastreadoresCriados.push(r.id);
      const { rows: [a] } = await pool.query<{ id: string }>('insert into assets (client_id, plate) values ($1, $2) returning id', [clientId, 'EXC0001']);
      await pool.query('insert into rastreador_vinculos (rastreador_id, client_id) values ($1, $2)', [r.id, clientId]);
      await pool.query("insert into instalacoes (rastreador_id, client_id, asset_id, instalado_em, tecnico) values ($1, $2, $3, now() - interval '1 day', 'teste')", [r.id, clientId, a.id]);
      return { rastreadorId: r.id, assetId: a.id };
    }

    it('apaga o cliente e tudo dele; rastreador volta ao estoque com a saúde do aparelho; auditado', async () => {
      const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: email() } });
      criados.push(client.id);
      const { rastreadorId, assetId } = await rastreadorNoCliente(client.id);
      const { rows: [p] } = await pool.query<{ id: string }>(
        `insert into posicoes (rastreador_id, client_id, asset_id, traccar_position_id, fix_time, server_time, valid, geom)
         values ($1, $2, $3, 1, now(), now(), true, st_setsrid(st_makepoint(-38.5, -3.7), 4326)) returning id`,
        [rastreadorId, client.id, assetId],
      );
      await pool.query(
        `insert into ultima_posicao (rastreador_id, client_id, asset_id, posicao_id, fix_time, geom, speed_kmh, ignition)
         values ($1, $2, $3, $4, now(), st_setsrid(st_makepoint(-38.5, -3.7), 4326), 0, false)`,
        [rastreadorId, client.id, assetId, p.id],
      );
      await pool.query('insert into rastreador_comunicacao (rastreador_id, client_id, asset_id, ultimo_pacote_em) values ($1, $2, $3, now())', [rastreadorId, client.id, assetId]);
      await pool.query(`insert into eventos (rastreador_id, client_id, asset_id, origem, tipo, ts) values ($1, $2, $3, 'aparelho', 'ignitionOn', now())`, [rastreadorId, client.id, assetId]);

      await service.excluirCliente(superadminId, client.id);

      expect(await clientsRepo.findById(client.id)).toBeNull();
      expect((await pool.query('select 1 from users where id = $1', [admin!.id])).rows).toEqual([]);
      for (const tabela of ['assets', 'posicoes', 'eventos', 'ultima_posicao', 'instalacoes', 'rastreador_vinculos']) {
        expect((await pool.query(`select count(*)::int as n from ${tabela} where client_id = $1`, [client.id])).rows[0].n, tabela).toBe(0);
      }
      expect((await pool.query('select 1 from rastreadores where id = $1', [rastreadorId])).rows).toHaveLength(1);
      expect((await pool.query('select client_id, asset_id, ultimo_pacote_em from rastreador_comunicacao where rastreador_id = $1', [rastreadorId])).rows[0])
        .toMatchObject({ client_id: null, asset_id: null, ultimo_pacote_em: expect.any(Date) });
      const { rows } = await pool.query("select client_id, before from audit_log where action = 'client.excluir' and target = $1", [client.id]);
      expect(rows[0]).toMatchObject({ client_id: null, before: { name: client.name, usuarios: 1, veiculos: 1, rastreadoresInstalados: 1, rastreadoresVinculados: 1, posicoes: 1, eventos: 1 } });
      await expect(service.excluirCliente(superadminId, client.id)).rejects.toMatchObject({ status: 404 });
    });

    it('com fatura lançada, recusa e não apaga nada', async () => {
      const { client } = await service.createClient(superadminId, { name: nome() });
      criados.push(client.id);
      const { rastreadorId } = await rastreadorNoCliente(client.id);
      const contrato = (await pool.query<{ id: string }>("insert into contratos (client_id, status) values ($1, 'ativo') returning id", [client.id])).rows[0].id;
      const versao = (await pool.query<{ id: string }>(
        `insert into contrato_versoes (contrato_id, client_id, tipo_cobranca, historico_meses, dia_vencimento, criado_por)
         values ($1, $2, 'mensalidade_fixa', 12, 10, $3) returning id`,
        [contrato, client.id, superadminId],
      )).rows[0].id;
      await pool.query(
        `insert into faturas (client_id, competencia, contrato_versao_id, valor_base, valor_excedente, valor_total, vencimento, fechada_por)
         values ($1, date_trunc('month', current_date), $2, 100, 0, 100, current_date, $3)`,
        [client.id, versao, superadminId],
      );

      await expect(service.excluirCliente(superadminId, client.id)).rejects.toThrow(/já tem 1 fatura: o histórico financeiro/);
      expect(await clientsRepo.findById(client.id)).not.toBeNull();
      expect((await pool.query('select count(*)::int as n from instalacoes where rastreador_id = $1', [rastreadorId])).rows[0].n).toBe(1);
    });
  });
  describe('redefinir senha pelo Console', () => {
    it('define a senha, aceita login, revoga convite aberto, derruba sessão antiga e não alcança outro cliente', async () => {
      const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: email() } });
      const { client: outro } = await service.createClient(superadminId, { name: nome() });
      criados.push(client.id, outro.id);
      expect(await service.listarUsuarios(client.id)).toEqual([{ id: admin!.id, email: admin!.email, username: null, role: 'admin', ativo: true, pendente: true }]);

      const antes = Math.floor(Date.now() / 1000) - 5;
      await service.redefinirSenha(superadminId, client.id, admin!.id, 'senha-nova-do-suporte');
      await expect(auth.login(admin!.email, 'senha-nova-do-suporte')).resolves.toHaveProperty('accessToken');
      expect(await activeUsers.isActive(admin!.id, antes)).toBe(false);
      const { rows: abertos } = await pool.query('select 1 from convites where user_id = $1 and usado_em is null and revogado_em is null', [admin!.id]);
      expect(abertos).toHaveLength(0);
      const { rows: log } = await pool.query("select actor_id, before, after from audit_log where action = 'user.redefinir_senha' and target = $1", [admin!.id]);
      expect(log).toEqual([{ actor_id: superadminId, before: null, after: null }]);
      expect((await service.listarUsuarios(client.id))[0].pendente).toBe(false);

      await expect(service.redefinirSenha(superadminId, outro.id, admin!.id, 'tentativa-cruzada-1')).rejects.toMatchObject({ status: 404 });
      await expect(auth.login(admin!.email, 'senha-nova-do-suporte')).resolves.toHaveProperty('accessToken');
    });

    it('sem senha digitada aplica SENHA_PADRAO_RESET; sem a variável (ou curta), recusa e não mexe na senha', async () => {
      const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: email() } });
      criados.push(client.id);
      const original = process.env.SENHA_PADRAO_RESET;
      try {
        delete process.env.SENHA_PADRAO_RESET;
        await expect(service.redefinirSenha(superadminId, client.id, admin!.id, null)).rejects.toMatchObject({ status: 400 });
        process.env.SENHA_PADRAO_RESET = 'curta';
        await expect(service.redefinirSenha(superadminId, client.id, admin!.id, null)).rejects.toMatchObject({ status: 400 });
        expect((await service.listarUsuarios(client.id))[0].pendente).toBe(true);

        process.env.SENHA_PADRAO_RESET = 'senha-padrao-do-teste';
        await service.redefinirSenha(superadminId, client.id, admin!.id, null);
        await expect(auth.login(admin!.email, 'senha-padrao-do-teste')).resolves.toHaveProperty('accessToken');
      } finally {
        if (original === undefined) delete process.env.SENHA_PADRAO_RESET;
        else process.env.SENHA_PADRAO_RESET = original;
      }
    });
  });

  describe('alterar e-mail pelo Console', () => {
    it('convite pendente: o código novo vai para o e-mail novo, o antigo não vale e a troca é auditada', async () => {
      const antigo = email();
      const novo = email();
      const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: antigo } });
      criados.push(client.id);
      const codigoAntigo = await codigoRecebido(antigo);

      expect(await service.alterarEmail(superadminId, client.id, admin!.id, novo)).toMatchObject({ email: novo, conviteEnviado: true });
      await expect(convites.aceitar(antigo, codigoAntigo, 'minha-senha-forte')).rejects.toMatchObject({ status: 400 });
      await convites.aceitar(novo, await codigoRecebido(novo), 'minha-senha-forte');
      await expect(auth.login(novo, 'minha-senha-forte')).resolves.toHaveProperty('accessToken');

      const { rows: log } = await pool.query("select actor_id, before, after from audit_log where action = 'user.alterar_email' and target = $1", [admin!.id]);
      expect(log).toEqual([{ actor_id: superadminId, before: { email: antigo }, after: { email: novo } }]);
    });

    it('usuário ativo: entra com o e-mail novo, não com o antigo; e-mail novo fica sem confirmação e sem convite', async () => {
      const antigo = email();
      const novo = email();
      const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: antigo } });
      criados.push(client.id);
      await service.redefinirSenha(superadminId, client.id, admin!.id, 'senha-do-usuario-1');

      expect(await service.alterarEmail(superadminId, client.id, admin!.id, novo)).toEqual({ email: novo, conviteEnviado: false, codigo: null });
      await expect(auth.login(novo, 'senha-do-usuario-1')).resolves.toHaveProperty('accessToken');
      await expect(auth.login(antigo, 'senha-do-usuario-1')).rejects.toMatchObject({ status: 401 });
      expect((await usersRepo.findOneByClient(client.id, admin!.id))?.email_confirmado_em).toBeNull();
      const { rows: abertos } = await pool.query('select 1 from convites where user_id = $1 and usado_em is null and revogado_em is null', [admin!.id]);
      expect(abertos).toHaveLength(0);
    });

    it('e-mail já usado é 409, o mesmo de agora é 400, outro cliente é 404 — e nada muda', async () => {
      const meu = email();
      const { client, admin } = await service.createClient(superadminId, { name: nome(), admin: { email: meu } });
      const { client: outro, admin: adminOutro } = await service.createClient(superadminId, { name: nome(), admin: { email: email() } });
      criados.push(client.id, outro.id);

      await expect(service.alterarEmail(superadminId, client.id, admin!.id, adminOutro!.email!)).rejects.toMatchObject({ status: 409 });
      await expect(service.alterarEmail(superadminId, client.id, admin!.id, meu)).rejects.toMatchObject({ status: 400 });
      await expect(service.alterarEmail(superadminId, outro.id, admin!.id, email())).rejects.toMatchObject({ status: 404 });
      await expect(service.alterarEmail(superadminId, randomUUID(), admin!.id, email())).rejects.toMatchObject({ status: 404 });
      expect((await usersRepo.findOneByClient(client.id, admin!.id))?.email).toBe(meu);
      const { rows: log } = await pool.query("select 1 from audit_log where action = 'user.alterar_email' and target = $1", [admin!.id]);
      expect(log).toHaveLength(0);
    });
  });
});
