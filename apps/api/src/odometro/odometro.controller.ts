import { Controller, Get, UseGuards } from '@nestjs/common';
import { ClientId } from '../clients/client-id.decorator';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { RequirePermission } from '../permissions/require-permission.decorator';
import { OdometroRepository } from './odometro.repository';

@Controller('odometro')
@UseGuards(PermissionsGuard)
export class OdometroController {
  constructor(private readonly repo: OdometroRepository) {}

  /** Odômetro atual de cada ativo com base (listagem de Ativos, OS, manutenção). Escopo do usuário pelo `assetId`. */
  @Get()
  @RequirePermission('ativos.ver')
  async listar(@ClientId() clientId: string) {
    return [...(await this.repo.atual(clientId)).values()];
  }
}
