import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EscopoInterceptor } from './escopo/escopo.interceptor';
import { HttpExceptionFilter } from './common/http-exception.filter';
import { ApiPublicaModule } from './api-publica/api-publica.module';
import { AssetsModule } from './assets/assets.module';
import { AuditModule } from './audit/audit.module';
import { AuthGuard } from './auth/auth.guard';
import { AuthGuardsModule } from './auth/auth-guards.module';
import { AlertasModule } from './alertas/alertas.module';
import { CercasModule } from './cercas/cercas.module';
import { ChecklistModule } from './checklist/checklist.module';
import { RegrasModule } from './regras/regras.module';
import { JornadaModule } from './jornada/jornada.module';
import { LinksModule } from './links/links.module';
import { AuthModule } from './auth/auth.module';
import { ClientsModule } from './clients/clients.module';
import { ComandosModule } from './comandos/comandos.module';
import { CombustivelModule } from './combustivel/combustivel.module';
import { ContratosModule } from './contratos/contratos.module';
import { ConvitesModule } from './convites/convites.module';
import { MultasModule } from './multas/multas.module';
import { PainelModule } from './painel/painel.module';
import { DbModule } from './db/db.module';
import { GruposModule } from './grupos/grupos.module';
import { OperacoesModule } from './operacoes/operacoes.module';
import { AvatarModule } from './avatar/avatar.module';
import { CatalogoAtivosModule } from './catalogo-ativos/catalogo-ativos.module';
import { EmpresaModule } from './empresa/empresa.module';
import { HealthController } from './health/health.controller';
import { PollerModule } from './ingest/poller.module';
import { IngestWebhookModule } from './ingest/webhook.module';
import { ManutencaoModule } from './manutencao/manutencao.module';
import { OdometroModule } from './odometro/odometro.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { MotoristasModule } from './motoristas/motoristas.module';
import { NotificacoesModule } from './notificacoes/notificacoes.module';
import { PermissionsModule } from './permissions/permissions.module';
import { PneusModule } from './pneus/pneus.module';
import { QueueModule } from './queue/queue.module';
import { RealtimeModule } from './realtime/realtime.module';
import { RankingModule } from './ranking/ranking.module';
import { RastreadoresModule } from './rastreadores/rastreadores.module';
import { ReportsModule } from './reports/reports.module';
import { RetencaoModule } from './retencao/retencao.module';
import { SettingsModule } from './settings/settings.module';
import { SuperadminModule } from './superadmin/superadmin.module';
import { UsersModule } from './users/users.module';
import { ViagensModule } from './viagens/viagens.module';

@Module({
  imports: [
    DbModule,
    AuditModule,
    ClientsModule,
    AssetsModule,
    AuthModule,
    AuthGuardsModule,
    QueueModule,
    PollerModule,
    IngestWebhookModule,
    RastreadoresModule,
    ReportsModule,
    MonitoringModule,
    CercasModule,
    AlertasModule,
    NotificacoesModule,
    RegrasModule,
    LinksModule,
    ComandosModule,
    RetencaoModule,
    GruposModule,
    OperacoesModule,
    CatalogoAtivosModule,
    EmpresaModule,
    MotoristasModule,
    JornadaModule,
    MultasModule,
    CombustivelModule,
    ManutencaoModule,
    OdometroModule,
    ChecklistModule,
    PneusModule,
    RankingModule,
    ViagensModule,
    RealtimeModule,
    SettingsModule,
    PermissionsModule,
    SuperadminModule,
    ContratosModule,
    ConvitesModule,
    PainelModule,
    UsersModule,
    AvatarModule,
    ApiPublicaModule,
  ],
  controllers: [HealthController],
  // AuthGuard global (achado #1 da auditoria de 23/10/2026) — fail-closed por padrão, ver auth/auth.guard.ts.
  // Filtro global: 5xx com rota+tenant no log e mensagem em português na resposta — ver common/http-exception.filter.ts.
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: EscopoInterceptor },
  ],
})
export class AppModule {}
