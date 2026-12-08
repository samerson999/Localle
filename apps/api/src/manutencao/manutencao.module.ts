import { Module } from '@nestjs/common';
import { AuthGuardsModule } from '../auth/auth-guards.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { SettingsModule } from '../settings/settings.module';
import { ManutencaoController } from './manutencao.controller';
import { ManutencaoRepository } from './manutencao.repository';
import { ManutencaoService } from './manutencao.service';
import { ItensRepository } from './itens.repository';
import { MarcosService } from './marcos.service';
import { PlanosModeloRepository } from './planos-modelo.repository';
import { OdometroModule } from '../odometro/odometro.module';

@Module({
  imports: [AuthGuardsModule, PermissionsModule, SettingsModule, OdometroModule],
  controllers: [ManutencaoController],
  providers: [ManutencaoRepository, ManutencaoService, ItensRepository, PlanosModeloRepository, MarcosService],
})
export class ManutencaoModule {}
