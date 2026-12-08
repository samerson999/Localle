import { Module } from '@nestjs/common';
import { AuthGuardsModule } from '../auth/auth-guards.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { OdometroController } from './odometro.controller';
import { OdometroRepository } from './odometro.repository';

@Module({
  imports: [AuthGuardsModule, PermissionsModule],
  controllers: [OdometroController],
  providers: [OdometroRepository],
  exports: [OdometroRepository],
})
export class OdometroModule {}
