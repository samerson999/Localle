import { Injectable, Logger } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';
import { type LeituraRow, OdometroRepository, type OrigemLeitura } from './odometro.repository';

export interface LeituraInformada {
  assetId: string;
  km: number;
  lidaEm: Date;
  origem: OrigemLeitura;
  /** Registro de origem (OS, abastecimento, resposta do checklist, instalação, ativo): editar o registro regrava a leitura. */
  refId?: string | null;
  autor?: string | null;
  usuarioId?: string | null;
  motivo?: string | null;
}

/** Origens digitadas na operação (frentista, motorista, porteiro): fora da tolerância esperam o gestor. */
const CONFERIDAS: ReadonlySet<OrigemLeitura> = new Set(['abastecimento', 'checklist', 'portaria']);

/**
 * Regras de entrada do odômetro único (decisões do usuário em 08/12/2026):
 * - km menor que a última leitura aceita fica pendente — só o ajuste do gestor baixa o odômetro;
 * - abastecimento, checklist e portaria a mais de `combustivel.salto_km_suspeito` do odômetro calculado ficam pendentes
 *   (o gestor aceita ou descarta); OS, instalação, cadastro e ajuste valem direto;
 * - com odômetro do painel (CAN) o painel é a verdade: toda leitura só confere, e a que diverge vira pendência; o ajuste
 *   do gestor é recusado (não há o que ajustar).
 * Menor que o calculado, mas acima da última leitura, é aceito: o GPS costuma medir um pouco a mais que o painel.
 */
@Injectable()
export class OdometroService {
  private readonly logger = new Logger(OdometroService.name);

  constructor(
    private readonly repo: OdometroRepository,
    private readonly settings: SettingsService,
  ) {}

  /** `segue_can` = ajuste num veículo cujo odômetro vem do painel; `null` = ativo não é do cliente. */
  async registrar(clientId: string, l: LeituraInformada): Promise<LeituraRow | 'segue_can' | null> {
    const refId = l.refId ?? null;
    const existente = refId ? await this.repo.porRef(clientId, l.origem, refId) : null;
    if (existente && existente.asset_id === l.assetId && Number(existente.km) === l.km && existente.lida_em.getTime() === l.lidaEm.getTime()) return existente;

    const excetoId = existente?.id ?? null;
    const [odo, ultima, tolerancia] = await Promise.all([
      this.repo.atual(clientId, [l.assetId], { ate: l.lidaEm, excetoId }),
      this.repo.ultimaAceita(clientId, l.assetId, l.lidaEm, excetoId),
      this.settings.resolveMenorPorAtivo(clientId, 'combustivel.salto_km_suspeito'),
    ]);
    const esperado = odo.get(l.assetId) ?? null;
    const can = esperado?.origem === 'can';
    if (can && l.origem === 'ajuste') return 'segue_can';

    let situacao: LeituraRow['situacao'] = 'aceita';
    let motivo = l.motivo ?? null;
    const fmt = (n: number) => n.toLocaleString('pt-BR');
    if (l.origem !== 'ajuste' && ultima && l.km < ultima.km) {
      situacao = 'pendente';
      motivo = `Menor que a última leitura aceita (${fmt(ultima.km)} km)`;
    } else if (esperado && (can || CONFERIDAS.has(l.origem)) && Math.abs(l.km - esperado.km) > tolerancia(l.assetId)) {
      situacao = 'pendente';
      motivo = `${fmt(Math.round(Math.abs(l.km - esperado.km)))} km de diferença para o odômetro ${can ? 'do painel' : 'calculado'} (${fmt(esperado.km)} km)`;
    }

    const gravada = await this.repo.gravar(clientId, {
      assetId: l.assetId, km: l.km, lidaEm: l.lidaEm, origem: l.origem, refId, situacao, motivo,
      kmEsperado: esperado?.km ?? null, autor: l.autor ?? null, usuarioId: l.usuarioId ?? null,
    });
    if (!gravada) return null;
    if (situacao === 'pendente') {
      this.logger.warn(`leitura pendente id=${gravada.id} asset_id=${l.assetId} client_id=${clientId} origem=${l.origem} km=${l.km} esperado=${esperado?.km ?? '-'}: ${motivo}`);
    } else if (l.origem === 'ajuste') {
      this.logger.log(`odômetro ajustado asset_id=${l.assetId} client_id=${clientId} user_id=${l.usuarioId ?? '-'} km=${l.km} (antes ${esperado?.km ?? '-'})`);
    }
    return gravada;
  }

  /**
   * Leitura vinda de outro módulo depois que o registro dele já foi gravado: falhar aqui não pode desfazer a OS ou o
   * abastecimento, então o erro é logado com o registro de origem para refazer a leitura.
   */
  async registrarDoModulo(clientId: string, l: LeituraInformada): Promise<void> {
    try {
      await this.registrar(clientId, l);
    } catch (e) {
      this.logger.error(`leitura do odômetro não gravada asset_id=${l.assetId} client_id=${clientId} origem=${l.origem} ref_id=${l.refId ?? '-'} km=${l.km}: ${(e as Error).message}`, (e as Error).stack);
    }
  }

  /** O registro de origem foi apagado (ou deixou de ter km): a leitura sai junto. */
  async removerDoModulo(clientId: string, origem: OrigemLeitura, refId: string): Promise<void> {
    try {
      await this.repo.removerPorRef(clientId, origem, refId);
    } catch (e) {
      this.logger.error(`leitura do odômetro não removida client_id=${clientId} origem=${origem} ref_id=${refId}: ${(e as Error).message}`, (e as Error).stack);
    }
  }
}
