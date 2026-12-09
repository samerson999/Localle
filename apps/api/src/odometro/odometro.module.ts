import { Module } from '@nestjs/common';
import { AuthGuardsModule } from '../auth/auth-guards.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { SettingsModule } from '../settings/settings.module';
import { OdometroController } from './odometro.controller';
import { OdometroRepository } from './odometro.repository';
import { OdometroService } from './odometro.service';

@Module({
  imports: [AuthGuardsModule, PermissionsModule, SettingsModule],
  controllers: [OdometroController],
  providers: [OdometroRepository, OdometroService],
  exports: [OdometroRepository, OdometroService],
})
export class OdometroModule {}
