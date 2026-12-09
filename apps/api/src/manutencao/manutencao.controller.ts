import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ClientId } from '../clients/client-id.decorator';
import { booleano, erro, instante, instanteOpcional, listaUuids, numero, numeroOpcional, opcao, texto, textoOpcional, uuid, uuidOpcional } from '../common/validar';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { RequirePermission } from '../permissions/require-permission.decorator';
import { GATILHOS, ManutencaoRepository, type OsInput, type OsItemInput, type OsRow, type PlanoInput, STATUS_OS, TIPOS_OS } from './manutencao.repository';
import { ItensRepository, type ItemInput, TIPOS_ITEM } from './itens.repository';
import { ManutencaoService } from './manutencao.service';
import { MarcosService } from './marcos.service';
import { type PlanoModeloInput, PlanosModeloRepository } from './planos-modelo.repository';
import { Modulo } from '../auth/modulo.guard';

/** Plano antigo (um serviço por intervalo, ativo a ativo): só a API pública (/v1) ainda lê; a tela usa o plano por modelo. */
export function parsePlano(body: unknown): PlanoInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const gatilho = opcao(b.gatilho, 'gatilho', GATILHOS);
  const p: PlanoInput = {
    nome: texto(b.nome, 'nome', 120),
    servico: texto(b.servico, 'servico', 40),
    itens: textoOpcional(b.itens, 'itens', 500) ?? '',
    gatilho,
    kmIntervalo: numeroOpcional(b.kmIntervalo, 'kmIntervalo', 0, 1_000_000, true) ?? 0,
    diasIntervalo: numeroOpcional(b.diasIntervalo, 'diasIntervalo', 0, 3650, true) ?? 0,
    antecedenciaKm: numeroOpcional(b.antecedenciaKm, 'antecedenciaKm', 0, 100_000, true) ?? 0,
    antecedenciaDias: numeroOpcional(b.antecedenciaDias, 'antecedenciaDias', 0, 365, true) ?? 0,
    criticoDias: numeroOpcional(b.criticoDias, 'criticoDias', 1, 90, true),
    criticoKm: numeroOpcional(b.criticoKm, 'criticoKm', 100, 50_000, true),
    ativo: booleano(b.ativo, 'ativo', true),
    assetIds: listaUuids(b.assetIds, 'assetIds'),
  };
  if (gatilho !== 'tempo' && p.kmIntervalo <= 0) erro('"kmIntervalo" é obrigatório para gatilho por km');
  if (gatilho !== 'km' && p.diasIntervalo <= 0) erro('"diasIntervalo" é obrigatório para gatilho por tempo');
  return p;
}

export function parseItem(body: unknown): ItemInput {
  const b = (body ?? {}) as Record<string, unknown>;
  return {
    codigo: textoOpcional(b.codigo, 'codigo', 40) ?? '',
    nome: texto(b.nome, 'nome', 120),
    tipo: opcao(b.tipo, 'tipo', TIPOS_ITEM, 'peca'),
    unidade: textoOpcional(b.unidade, 'unidade', 12) ?? 'un',
    custoRef: numero(b.custoRef ?? 0, 'custoRef', 0, 10_000_000),
    ativo: booleano(b.ativo, 'ativo', true),
  };
}

export function parsePlanoModelo(body: unknown): PlanoModeloInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const marcos = Array.isArray(b.marcos) ? b.marcos : [];
  if (marcos.length > 60) erro('"marcos" aceita até 60 marcos');
  const lista = marcos.map((m, k) => {
    const x = (m ?? {}) as Record<string, unknown>;
    const itens = Array.isArray(x.itens) ? x.itens : [];
    if (itens.length > 80) erro(`marco ${k + 1}: até 80 itens`);
    return {
      nome: textoOpcional(x.nome, `marcos[${k}].nome`, 80) ?? '',
      km: numero(x.km, `marcos[${k}].km`, 1, 5_000_000, true),
      meses: numeroOpcional(x.meses, `marcos[${k}].meses`, 1, 120, true),
      itens: itens.map((i, j) => {
        const y = (i ?? {}) as Record<string, unknown>;
        return { itemId: uuid(y.itemId, `marcos[${k}].itens[${j}].itemId`), quantidade: numero(y.quantidade ?? 1, `marcos[${k}].itens[${j}].quantidade`, 0.01, 100_000) };
      }),
    };
  });
  if (new Set(lista.map((m) => m.km)).size !== lista.length) erro('Dois marcos com o mesmo km');
  return {
    nome: texto(b.nome, 'nome', 120),
    descricao: textoOpcional(b.descricao, 'descricao', 500) ?? '',
    antecedenciaKm: numeroOpcional(b.antecedenciaKm, 'antecedenciaKm', 0, 100_000, true) ?? 1000,
    antecedenciaDias: numeroOpcional(b.antecedenciaDias, 'antecedenciaDias', 0, 365, true) ?? 15,
    criticoKm: numeroOpcional(b.criticoKm, 'criticoKm', 100, 50_000, true),
    criticoDias: numeroOpcional(b.criticoDias, 'criticoDias', 1, 90, true),
    ativo: booleano(b.ativo, 'ativo', true),
    modeloIds: listaUuids(b.modeloIds, 'modeloIds'),
    marcos: lista.sort((x, y) => x.km - y.km),
  };
}

function parseItensOs(v: unknown): OsItemInput[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 200) erro('"itens" precisa ser uma lista de até 200 itens');
  return v.map((i, k) => {
    const x = (i ?? {}) as Record<string, unknown>;
    return {
      itemId: uuidOpcional(x.itemId, `itens[${k}].itemId`),
      descricao: texto(x.descricao, `itens[${k}].descricao`, 160),
      quantidade: numero(x.quantidade ?? 1, `itens[${k}].quantidade`, 0.01, 100_000),
      custoPrevisto: numeroOpcional(x.custoPrevisto, `itens[${k}].custoPrevisto`, 0, 100_000_000),
      custoReal: numeroOpcional(x.custoReal, `itens[${k}].custoReal`, 0, 100_000_000),
      feito: booleano(x.feito, `itens[${k}].feito`),
    };
  });
}

/** Teto de `dados` (itens, orçamentos, comentários e evidências em data URL até o R2), abaixo do limite do corpo em main.ts. */
export const MAX_DADOS_OS = 2_500_000;

export function parseOs(body: unknown): OsInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const dados = typeof b.dados === 'object' && b.dados !== null && !Array.isArray(b.dados) ? (b.dados as Record<string, unknown>) : {};
  if (JSON.stringify(dados).length > MAX_DADOS_OS) erro('Os anexos da OS passam de 2,5 MB. Remova alguma foto ou vídeo e salve de novo.');
  const status = opcao(b.status, 'status', STATUS_OS, 'aberta');
  const liberadaEm = instanteOpcional(b.liberadaEm, 'liberadaEm');
  if (status === 'concluida' && !liberadaEm) erro('"liberadaEm" é obrigatório para concluir a OS');
  const servicos = Array.isArray(b.servicos) ? b.servicos : [];
  if (servicos.length > 20 || servicos.some((s) => typeof s !== 'string' || s.length === 0 || s.length > 40)) erro('"servicos" precisa ser uma lista de até 20 códigos');
  return {
    assetId: uuid(b.assetId, 'assetId'),
    planoId: uuidOpcional(b.planoId, 'planoId'),
    marcoId: uuidOpcional(b.marcoId, 'marcoId'),
    itens: parseItensOs(b.itens),
    tipo: opcao(b.tipo, 'tipo', TIPOS_OS),
    titulo: texto(b.titulo, 'titulo', 160),
    descricao: textoOpcional(b.descricao, 'descricao', 2000),
    servicos: servicos as string[],
    status,
    naoPlanejada: booleano(b.naoPlanejada, 'naoPlanejada'),
    abertaEm: b.abertaEm === undefined ? new Date() : instante(b.abertaEm, 'abertaEm'),
    entradaOficinaEm: instanteOpcional(b.entradaOficinaEm, 'entradaOficinaEm'),
    liberadaEm,
    odometro: numeroOpcional(b.odometro, 'odometro', 0, 10_000_000),
    custo: numero(b.custo ?? 0, 'custo', 0, 100_000_000),
    fornecedor: textoOpcional(b.fornecedor, 'fornecedor', 120),
    dados,
  };
}

function tratarOs(r: OsRow | null | 'ativo_invalido' | 'plano_invalido' | 'marco_invalido'): OsRow {
  if (r === 'ativo_invalido') throw new BadRequestException('Ativo não encontrado');
  if (r === 'marco_invalido') throw new BadRequestException('Marco do plano não encontrado');
  if (r === 'plano_invalido') throw new BadRequestException('Plano não encontrado');
  if (!r) throw new NotFoundException('OS não encontrada');
  return r;
}

@Controller('manutencao')
@UseGuards(PermissionsGuard)
@Modulo('manutencao')
export class ManutencaoController {
  constructor(
    private readonly repo: ManutencaoRepository,
    private readonly itens: ItensRepository,
    private readonly planos: PlanosModeloRepository,
    private readonly marcos: MarcosService,
    private readonly service: ManutencaoService,
  ) {}

  // ---------- catálogo de itens (peças e serviços)
  @Get('itens')
  @RequirePermission('manutencao.ver')
  listarItens(@ClientId() clientId: string) {
    return this.itens.listar(clientId);
  }

  @Post('itens')
  @RequirePermission('manutencao.editar')
  criarItem(@ClientId() clientId: string, @Body() body: unknown) {
    return this.itens.salvar(clientId, parseItem(body), null);
  }

  @Put('itens/:id')
  @RequirePermission('manutencao.editar')
  async atualizarItem(@ClientId() clientId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const i = await this.itens.salvar(clientId, parseItem(body), id);
    if (!i) throw new NotFoundException('Item não encontrado');
    return i;
  }

  @Delete('itens/:id')
  @RequirePermission('manutencao.editar')
  @HttpCode(204)
  async removerItem(@ClientId() clientId: string, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.itens.remover(clientId, id);
    if (r === 'em_uso') throw new ConflictException('O item está em marcos de plano. Tire-o dos planos ou desative o item.');
    if (!r) throw new NotFoundException('Item não encontrado');
  }

  // ---------- planos por modelo, com marcos
  @Get('planos')
  @RequirePermission('manutencao.ver')
  listarPlanos(@ClientId() clientId: string) {
    return this.planos.listar(clientId);
  }

  @Post('planos')
  @RequirePermission('manutencao.editar')
  criarPlano(@ClientId() clientId: string, @Body() body: unknown) {
    return this.planos.salvar(clientId, parsePlanoModelo(body), null);
  }

  @Put('planos/:id')
  @RequirePermission('manutencao.editar')
  async atualizarPlano(@ClientId() clientId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const p = await this.planos.salvar(clientId, parsePlanoModelo(body), id);
    if (!p) throw new NotFoundException('Plano não encontrado');
    return p;
  }

  @Delete('planos/:id')
  @RequirePermission('manutencao.editar')
  @HttpCode(204)
  async removerPlano(@ClientId() clientId: string, @Param('id', ParseUUIDPipe) id: string) {
    if (!(await this.planos.remover(clientId, id))) throw new NotFoundException('Plano não encontrado');
  }

  /** Situação plano × ativo pelo odômetro: próximo marco, quanto falta, nível e OS aberta. */
  @Get('situacao')
  @RequirePermission('manutencao.ver')
  situacao(@ClientId() clientId: string) {
    return this.marcos.situacao(clientId);
  }

  /** Abre as OS preventivas dos marcos vencidos ou próximos que ainda não têm OS. */
  @Post('preventivas')
  @RequirePermission('manutencao.editar')
  async gerarPreventivas(@ClientId() clientId: string) {
    return { geradas: await this.marcos.gerarPreventivas(clientId) };
  }

  @Get('os')
  @RequirePermission('manutencao.ver')
  listarOs(@ClientId() clientId: string, @Query('assetId') assetId?: string, @Query('abertas') abertas?: string) {
    return this.repo.listarOs(clientId, uuidOpcional(assetId, 'assetId'), abertas === 'true');
  }

  @Get('os/:id')
  @RequirePermission('manutencao.ver')
  async buscarOs(@ClientId() clientId: string, @Param('id', ParseUUIDPipe) id: string) {
    return tratarOs(await this.repo.buscarOs(clientId, id));
  }

  @Post('os')
  @RequirePermission('manutencao.editar')
  async criarOs(@ClientId() clientId: string, @Body() body: unknown) {
    return tratarOs(await this.service.salvarOs(clientId, parseOs(body), null));
  }

  @Put('os/:id')
  @RequirePermission('manutencao.editar')
  async atualizarOs(@ClientId() clientId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return tratarOs(await this.service.salvarOs(clientId, parseOs(body), id));
  }
}
