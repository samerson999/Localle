import { Injectable, Logger } from '@nestjs/common';
import { OdometroRepository } from '../odometro/odometro.repository';
import { SettingsService } from '../settings/settings.service';
import { ManutencaoRepository } from './manutencao.repository';
import { type MarcoRow, type OsDeMarco, type PlanoModeloRow, PlanosModeloRepository } from './planos-modelo.repository';

const DIA = 86_400_000;

export type SituacaoMarco = 'sem_odometro' | 'em_dia' | 'proxima' | 'vencida' | 'os_aberta' | 'concluido';

export interface SituacaoPlanoAtivo {
  planoId: string;
  planoNome: string;
  assetId: string;
  kmAtual: number | null;
  /** Próximo marco a cumprir; `null` = sem odômetro ou plano terminado (depois do último marco o plano para). */
  marcoId: string | null;
  marcoNome: string | null;
  marcoKm: number | null;
  restaKm: number | null;
  proximoEm: string | null;
  restaDias: number | null;
  situacao: SituacaoMarco;
  nivel: 'crit' | 'alerta' | null;
  criticoDesde: string | null;
  osAbertaId: string | null;
  osAbertaNumero: number | null;
}

export interface EntradaSituacao {
  plano: Pick<PlanoModeloRow, 'id' | 'nome' | 'antecedencia_km' | 'antecedencia_dias' | 'critico_km' | 'critico_dias'>;
  marcos: Pick<MarcoRow, 'id' | 'nome' | 'km' | 'meses'>[];
  assetId: string;
  kmAtual: number | null;
  inicio: { km: number; em: Date } | null;
  /** OS do ativo ligadas a marcos deste plano (concluídas e abertas). */
  os: Pick<OsDeMarco, 'id' | 'numero' | 'marco_id' | 'status' | 'liberada_em'>[];
  critPadrao: { dias: number; km: number };
  agora: Date;
}

const somaMeses = (d: Date, meses: number) => {
  const x = new Date(d);
  x.setMonth(x.getMonth() + meses);
  return x;
};

/**
 * Situação de um ativo num plano por marcos (decisões de 08/12/2026):
 * - marcos em tabela fixa; o próximo é o primeiro marco não feito acima da referência, que é o maior entre o km em que o
 *   ativo entrou no plano (quem entra já rodado começa do próximo marco) e o km do último marco já feito;
 * - vence pelo km do marco ou pelos meses do marco (contados do último marco feito ou da entrada), o que chegar antes;
 * - depois do último marco o plano termina (`concluido`);
 * - antecedência e prazo de crítico do plano; vazio herda o Setup (`manutencao.critico_apos_*`), como o plano antigo.
 */
export function situacaoDoAtivo(e: EntradaSituacao): SituacaoPlanoAtivo {
  const base = { planoId: e.plano.id, planoNome: e.plano.nome, assetId: e.assetId, kmAtual: e.kmAtual };
  const vazio = { marcoId: null, marcoNome: null, marcoKm: null, restaKm: null, proximoEm: null, restaDias: null, nivel: null, criticoDesde: null, osAbertaId: null, osAbertaNumero: null };
  if (e.kmAtual === null || !e.inicio) return { ...base, ...vazio, situacao: 'sem_odometro' };
  const ids = new Set(e.marcos.map((m) => m.id));
  const feitas = e.os.filter((o) => o.status === 'concluida' && ids.has(o.marco_id));
  const feitos = new Set(feitas.map((o) => o.marco_id));
  const ultimoFeito = e.marcos.filter((m) => feitos.has(m.id)).sort((a, b) => b.km - a.km)[0];
  const ref = Math.max(e.inicio.km, ultimoFeito?.km ?? 0);
  const marco = [...e.marcos].sort((a, b) => a.km - b.km).find((m) => m.km > ref && !feitos.has(m.id));
  if (!marco) return { ...base, ...vazio, situacao: 'concluido' };
  const desde = ultimoFeito ? (feitas.filter((o) => o.marco_id === ultimoFeito.id).map((o) => o.liberada_em).filter(Boolean).sort((a, b) => b!.getTime() - a!.getTime())[0] ?? e.inicio.em) : e.inicio.em;
  const proximoEm = marco.meses ? somaMeses(desde, marco.meses) : null;
  const restaKm = Math.round((marco.km - e.kmAtual) * 10) / 10;
  const restaDias = proximoEm ? Math.round((proximoEm.getTime() - e.agora.getTime()) / DIA) : null;
  const aberta = e.os.find((o) => o.marco_id === marco.id && o.status !== 'concluida');
  const vencida = restaKm <= 0 || (restaDias !== null && restaDias <= 0);
  const proxima = restaKm <= e.plano.antecedencia_km || (restaDias !== null && restaDias <= e.plano.antecedencia_dias);
  const critDias = e.plano.critico_dias ?? e.critPadrao.dias;
  const critKm = e.plano.critico_km ?? e.critPadrao.km;
  const critT = restaDias !== null && restaDias <= -critDias;
  const critK = restaKm <= -critKm;
  return {
    ...base,
    marcoId: marco.id,
    marcoNome: marco.nome || null,
    marcoKm: marco.km,
    restaKm,
    proximoEm: proximoEm?.toISOString() ?? null,
    restaDias,
    situacao: aberta ? 'os_aberta' : vencida ? 'vencida' : proxima ? 'proxima' : 'em_dia',
    nivel: critT || critK ? 'crit' : vencida ? 'alerta' : null,
    criticoDesde: critT && proximoEm ? new Date(proximoEm.getTime() + critDias * DIA).toISOString() : null,
    osAbertaId: aberta?.id ?? null,
    osAbertaNumero: aberta ? Number(aberta.numero) : null,
  };
}

@Injectable()
export class MarcosService {
  private readonly logger = new Logger(MarcosService.name);

  constructor(
    private readonly planos: PlanosModeloRepository,
    private readonly os: ManutencaoRepository,
    private readonly odometro: OdometroRepository,
    private readonly settings: SettingsService,
  ) {}

  /** Situação de todos os pares plano × ativo (ativo ligado a um modelo do plano). */
  async situacao(clientId: string, agora = new Date()): Promise<SituacaoPlanoAtivo[]> {
    const [planos, pares, inicios, os, odo, critDias, critKm] = await Promise.all([
      this.planos.listar(clientId),
      this.planos.ativosDosPlanos(clientId),
      this.planos.inicios(clientId),
      this.planos.osDeMarcos(clientId),
      this.odometro.atual(clientId),
      this.settings.resolve(clientId, 'manutencao.critico_apos_dias'),
      this.settings.resolve(clientId, 'manutencao.critico_apos_km'),
    ]);
    const porPlano = new Map(planos.filter((p) => p.ativo).map((p) => [p.id, p]));
    const inicio = new Map(inicios.map((i) => [`${i.plano_id}:${i.asset_id}`, { km: Number(i.km), em: i.em }]));
    const out: SituacaoPlanoAtivo[] = [];
    for (const par of pares) {
      const plano = porPlano.get(par.plano_id);
      if (!plano) continue;
      const kmAtual = odo.get(par.asset_id)?.km ?? null;
      let ini = inicio.get(`${plano.id}:${par.asset_id}`) ?? null;
      // primeira vez que o ativo aparece no plano com odômetro: a entrada fica registrada com o km de agora
      if (!ini && kmAtual !== null) {
        ini = { km: kmAtual, em: agora };
        await this.planos.registrarInicio(clientId, plano.id, par.asset_id, kmAtual, agora);
        this.logger.log(`ativo ${par.asset_id} entrou no plano ${plano.id} (client_id=${clientId}) com ${kmAtual} km`);
      }
      out.push(situacaoDoAtivo({
        plano,
        marcos: plano.marcos,
        assetId: par.asset_id,
        kmAtual,
        inicio: ini,
        os: os.filter((o) => o.asset_id === par.asset_id),
        critPadrao: { dias: Number(critDias), km: Number(critKm) },
        agora,
      }));
    }
    return out;
  }

  /**
   * Abre a OS preventiva de cada marco vencido ou próximo que ainda não tem OS, já com os itens previstos do marco.
   * Duas chamadas ao mesmo tempo (duas abas abrindo a Manutenção) duplicariam as OS: a geração do cliente é serializada
   * por advisory lock, e a segunda já encontra o par (ativo, marco) com OS aberta.
   */
  async gerarPreventivas(clientId: string, agora = new Date()): Promise<number> {
    return this.os.comTravaDoCliente(clientId, 'preventivas', async () => {
      const [sit, planos] = await Promise.all([this.situacao(clientId, agora), this.planos.listar(clientId)]);
      const marcos = new Map(planos.flatMap((p) => p.marcos.map((m) => [m.id, { plano: p, marco: m }] as const)));
      let n = 0;
      for (const s of sit) {
        if ((s.situacao !== 'vencida' && s.situacao !== 'proxima') || !s.marcoId) continue;
        const { plano, marco } = marcos.get(s.marcoId)!;
        const r = await this.os.salvarOs(clientId, {
          assetId: s.assetId,
          planoId: null,
          marcoId: marco.id,
          tipo: 'preventiva',
          titulo: `${plano.nome} · ${marco.nome || `${marco.km.toLocaleString('pt-BR')} km`}`.slice(0, 160),
          descricao: `Gerada automaticamente pelo plano ao chegar perto do marco de ${marco.km.toLocaleString('pt-BR')} km.`,
          servicos: [],
          status: 'aberta',
          naoPlanejada: false,
          abertaEm: agora,
          entradaOficinaEm: null,
          liberadaEm: null,
          odometro: null, // o km real entra ao concluir; o da abertura viraria base do odômetro sem ninguém ter lido o painel
          custo: 0,
          fornecedor: null,
          dados: { auto: true },
          itens: marco.itens.map((i) => ({ itemId: i.item_id, descricao: i.nome, quantidade: Number(i.quantidade), custoPrevisto: Math.round(Number(i.custo_ref) * Number(i.quantidade) * 100) / 100, custoReal: null, feito: false })),
        }, null);
        if (r && typeof r === 'object') n++;
        else this.logger.warn(`preventiva não gerada: ativo ${s.assetId} marco ${marco.id} (client_id=${clientId}): ${String(r)}`);
      }
      if (n) this.logger.log(`${n} OS preventiva(s) gerada(s) pelos marcos (client_id=${clientId})`);
      return n;
    });
  }
}
