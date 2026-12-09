import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ClientId } from '../clients/client-id.decorator';
import { CurrentUserId } from '../clients/current-role.decorator';
import { instanteOpcional, numero, opcao, textoOpcional, texto, uuid, uuidOpcional } from '../common/validar';
import { AtivosVisiveis } from '../escopo/ativos-visiveis.decorator';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { RequirePermission } from '../permissions/require-permission.decorator';
import { type LeituraRow, OdometroRepository, type OrigemLeitura, SITUACOES_LEITURA } from './odometro.repository';
import { OdometroService } from './odometro.service';

export const leituraDto = (l: LeituraRow) => ({
  id: l.id,
  assetId: l.asset_id,
  km: Number(l.km),
  lidaEm: l.lida_em.toISOString(),
  origem: l.origem,
  refId: l.ref_id,
  situacao: l.situacao,
  motivo: l.motivo,
  kmEsperado: l.km_esperado === null ? null : Number(l.km_esperado),
  autor: l.autor,
  decididaEm: l.decidida_em?.toISOString() ?? null,
});

export function parseLeitura(body: unknown, origem: Extract<OrigemLeitura, 'ajuste' | 'portaria'>) {
  const b = (body ?? {}) as Record<string, unknown>;
  const lidaEm = instanteOpcional(b.lidaEm, 'lidaEm') ?? new Date();
  if (lidaEm.getTime() > Date.now() + 3600_000) throw new BadRequestException('"lidaEm" não pode estar no futuro');
  return {
    assetId: uuid(b.assetId, 'assetId'),
    km: numero(b.km, 'km', 0, 10_000_000),
    lidaEm,
    origem,
    autor: textoOpcional(b.autor, 'autor', 120),
    // o ajuste baixa o odômetro e passa por cima do calculado: o motivo fica no histórico
    motivo: origem === 'ajuste' ? texto(b.motivo, 'motivo', 300, 3) : null,
  };
}

@Controller('odometro')
@UseGuards(PermissionsGuard)
export class OdometroController {
  constructor(
    private readonly repo: OdometroRepository,
    private readonly service: OdometroService,
  ) {}

  /** Odômetro atual de cada ativo com base (listagem de Ativos, OS, manutenção). Escopo do usuário pelo `assetId`. */
  @Get()
  @RequirePermission('ativos.ver')
  async listar(@ClientId() clientId: string) {
    return [...(await this.repo.atual(clientId)).values()];
  }

  /** Histórico de leituras (de um ativo) ou as pendentes da frota (`situacao=pendente`). */
  @Get('leituras')
  @RequirePermission('ativos.ver')
  async leituras(@ClientId() clientId: string, @Query('assetId') assetId?: string, @Query('situacao') situacao?: string) {
    const f = { assetId: uuidOpcional(assetId, 'assetId'), situacao: situacao ? opcao(situacao, 'situacao', SITUACOES_LEITURA) : null, limite: 500 };
    return (await this.repo.listar(clientId, f)).map(leituraDto);
  }

  /** Correção do gestor: vale direto, mesmo abaixo da última leitura (com motivo). Veículo com CAN segue o painel. */
  @Post('ajuste')
  @RequirePermission('ativos.editar')
  async ajustar(@ClientId() clientId: string, @CurrentUserId() userId: string, @Body() body: unknown) {
    return this.tratar(await this.service.registrar(clientId, { ...parseLeitura(body, 'ajuste'), usuarioId: userId }));
  }

  /** Km anotado na portaria (saída/entrada do pátio). */
  @Post('portaria')
  @RequirePermission('viagens.editar')
  async portaria(@ClientId() clientId: string, @CurrentUserId() userId: string, @Body() body: unknown) {
    return this.tratar(await this.service.registrar(clientId, { ...parseLeitura(body, 'portaria'), usuarioId: userId }));
  }

  @Post('leituras/:id/aceitar')
  @RequirePermission('ativos.editar')
  async aceitar(@ClientId() clientId: string, @CurrentUserId() userId: string, @AtivosVisiveis() ativos: ReadonlySet<string> | null, @Param('id', ParseUUIDPipe) id: string) {
    return this.decidir(clientId, userId, ativos, id, 'aceita');
  }

  @Post('leituras/:id/descartar')
  @RequirePermission('ativos.editar')
  async descartar(@ClientId() clientId: string, @CurrentUserId() userId: string, @AtivosVisiveis() ativos: ReadonlySet<string> | null, @Param('id', ParseUUIDPipe) id: string) {
    return this.decidir(clientId, userId, ativos, id, 'descartada');
  }

  /** O pedido só traz o id da leitura: o escopo de veículos do usuário é conferido antes de gravar, não só na resposta. */
  private async decidir(clientId: string, userId: string, ativos: ReadonlySet<string> | null, id: string, situacao: 'aceita' | 'descartada') {
    const atual = await this.repo.buscar(clientId, id);
    if (!atual || (ativos && !ativos.has(atual.asset_id))) throw new NotFoundException('Leitura não encontrada');
    const l = await this.repo.decidir(clientId, id, situacao, userId);
    if (!l) throw new ConflictException('Esta leitura já foi decidida');
    return leituraDto(l);
  }

  private tratar(r: LeituraRow | 'segue_can' | null) {
    if (r === 'segue_can') throw new ConflictException('O odômetro deste veículo vem do painel (CAN) e não pode ser ajustado à mão');
    if (!r) throw new NotFoundException('Ativo não encontrado');
    return leituraDto(r);
  }
}
