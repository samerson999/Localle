// Odômetro único do veículo (decisões do usuário em 08/12/2026, apps/api/src/odometro): o servidor guarda o km que cada
// módulo informa (instalação, OS, abastecimento, checklist, portaria, ajuste do gestor) e calcula o odômetro — última
// leitura aceita + o que o rastreador andou desde ela, ou o painel (CAN) quando o rastreador manda. O front só lê o
// resultado e manda as leituras; leitura fora da tolerância ou km menor que o último fica pendente para o gestor.
import { apiGet, apiSend } from './localleApi';
import { assetIdFor, backendIdOf } from './localleMap';
import { useStore } from './store';

export type OrigemOdometro = 'instalacao' | 'cadastro' | 'os' | 'abastecimento' | 'checklist' | 'portaria' | 'ajuste' | 'can';
export type SituacaoLeitura = 'aceita' | 'pendente' | 'descartada';

export interface Odometro {
  km: number;
  baseKm: number;
  baseAt: number;
  origin: OrigemOdometro;
  /** O que o rastreador andou desde a base. */
  trackedKm: number;
  pending: number;
}

export interface LeituraOdometro {
  id: string;
  assetId: string;
  km: number;
  at: number;
  origin: Exclude<OrigemOdometro, 'can'>;
  situation: SituacaoLeitura;
  reason: string | null;
  expectedKm: number | null;
  author: string | null;
}

export const ORIGEM_ODOMETRO: Record<OrigemOdometro, string> = {
  instalacao: 'Instalação do rastreador',
  cadastro: 'Cadastro do ativo',
  os: 'Ordem de serviço',
  abastecimento: 'Abastecimento',
  checklist: 'Checklist',
  portaria: 'Portaria',
  ajuste: 'Correção do gestor',
  can: 'Painel do veículo (CAN)',
};

/** Odômetro calculado no servidor, por id do ativo no front. */
export function odometrosDaApi(lista: any[]): Record<string, Odometro> {
  return Object.fromEntries(lista.map((o) => [assetIdFor(o.assetId), { km: o.km, baseKm: o.baseKm, baseAt: Date.parse(o.baseEm), origin: o.origem, trackedKm: o.rodadoKm, pending: o.pendentes ?? 0 }]));
}

export const leituraDaApi = (l: any): LeituraOdometro => ({
  id: l.id, assetId: assetIdFor(l.assetId), km: l.km, at: Date.parse(l.lidaEm), origin: l.origem, situation: l.situacao, reason: l.motivo, expectedKm: l.kmEsperado, author: l.autor,
});

const patch = (fn: (s: any) => any) => useStore.getState().patch(fn);

/** Odômetro de cada ativo e as leituras esperando o gestor ("Precisa de você"). */
export async function syncOdometros() {
  const [lista, pendentes] = await Promise.all([apiGet<any[]>('/odometro'), apiGet<any[]>('/odometro/leituras?situacao=pendente')]);
  patch(() => ({ odometers: odometrosDaApi(lista), odometerPending: pendentes.map(leituraDaApi) }));
}

/** Depois de gravar um km por outro módulo: atualiza sem derrubar a tela se a leitura falhar. */
export const atualizarOdometros = () => syncOdometros().catch(() => undefined);

export async function leiturasDoAtivo(assetId: string): Promise<LeituraOdometro[]> {
  return (await apiGet<any[]>(`/odometro/leituras?assetId=${backendIdOf(assetId)}`)).map(leituraDaApi);
}

/** Correção do gestor: vale direto, mesmo abaixo da última leitura (com motivo). Veículo com CAN segue o painel. */
export async function ajustarOdometro(assetId: string, km: number, motivo: string, autor: string) {
  const l = leituraDaApi(await apiSend('POST', '/odometro/ajuste', { assetId: backendIdOf(assetId), km, motivo, autor }));
  await syncOdometros();
  return l;
}

/** Km anotado na portaria; devolve a leitura (pendente quando foge do odômetro). */
export async function kmDaPortaria(assetId: string, km: number, autor: string) {
  const l = leituraDaApi(await apiSend('POST', '/odometro/portaria', { assetId: backendIdOf(assetId), km, autor }));
  await syncOdometros();
  return l;
}

export async function decidirLeitura(id: string, acao: 'aceitar' | 'descartar') {
  await apiSend('POST', `/odometro/leituras/${id}/${acao}`);
  await syncOdometros();
}
