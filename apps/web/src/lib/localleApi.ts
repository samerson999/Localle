import { useEffect, useState } from 'react';
import { rotaPermitida } from './permissoes';
import type { CatalogoAtivos } from './catalogoAtivos';
import { create } from 'zustand';
import type { Alerta, RealtimeMessage, RealtimePosicao } from '@localle/shared/realtime';
import { MODULES, type BillingType, type ContractStatus, type ContractTerms, type ContractVersion } from '@localle/shared/contratos';
import type { TipoIdentificador } from '@localle/shared/rastreadorModelos';
import { inFence } from '@localle/shared/utils';
import { alertaIdOf, alertaToAlert, alertIdFor, applyComunicacao, applyPosicao, assetIdFor, backendIdOf, cercaToFence, createSseParser, fenceToCercaBody, regraToRule, ruleToRegraBody, eventoToReplay, type EventoApi, type RegraApi, mesclarFrota, type CercaApi, type CurrentRow } from './localleMap';
import { useStore } from './store';
import { estadoSemCliente } from './estadoInicial';
import * as M from './localleModulos';
import { atualizarOdometros, syncOdometros } from './odometroApi';
import { motoristaDoAtivo } from './driverLinks';
import { erroHttp, fetchOuErro, mensagemDeErro, MSG_SESSAO } from './apiErro';

// Integração com o NOSSO backend (apps/api): login e frota
// ao vivo. As chamadas passam pelo proxy do Vite (/api-localle → LOCALLE_API_URL).
// Carga inicial por GET /monitoring/current; depois o stream SSE /monitoring/stream mantém posições e
// eventos ao vivo (contrato em packages/shared/src/realtime.ts). Veículos daqui têm id "lc_<assetId>".

const BASE = '/api-localle';
const TOKEN_KEY = 'localle.token';
const RECONNECT_MS = [1000, 3000, 10000, 30000];


// ---------- sessão ----------
// Sessão persistente (docs/PLANO-APK-TWA.md §§ 2-3): o token vive em localStorage (sobrevive ao fechar o
// app/aba — é o que faz abrir pelo toque numa notificação não pedir login de novo) e em memória (fallback
// quando o storage é bloqueado). Sem teto de dias (decisão do usuário, igual ao padrão de app nativo): só
// termina por logout, troca de senha ou desativação — todos já derrubam a sessão no backend na hora.
let memToken: string | null = null;
export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY) ?? memToken; } catch { return memToken; }
}
function setToken(t: string | null) {
  memToken = t;
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* storage bloqueado: fica só em memória */ }
}

const RENOVACAO_MS = 60 * 60 * 1000; // token dura 8h; renovar de hora em hora deixa folga de sobra

/**
 * Chama no boot do app (main.tsx). `POST /auth/renovar` só funciona com token ainda válido — por isso
 * roda de tempos em tempos e sempre que o app volta a ficar visível (ex.: usuário reabriu pelo toque numa
 * notificação push depois de horas com o app em segundo plano), nunca espera o usuário interagir.
 */
export function iniciarRenovacaoSessao(): void {
  const tentar = async () => {
    if (!getToken()) return;
    try {
      const { accessToken } = await apiSend<{ accessToken: string }>('POST', '/auth/renovar');
      setToken(accessToken);
    } catch {
      // 401 (sessão realmente encerrada: logout/senha trocada/desativado/teto de dias) já chama
      // encerrarSessao() dentro de apiSend; qualquer outro erro (rede) tenta de novo no próximo ciclo.
    }
  };
  void tentar();
  setInterval(tentar, RENOVACAO_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void tentar(); });
}

/** Token recusado pela API (expirado, usuário desativado): derruba também a sessão do front. */
function encerrarSessao() {
  setToken(null);
  limparDadosDoCliente();
}

/**
 * Apaga do store (e do localStorage, pelo persist) tudo o que é do cliente da sessão: troca de sessão no mesmo
 * navegador nunca pode mostrar a frota, alertas ou cadastros do cliente anterior. `session` é a nova (ou null).
 */
export function limparDadosDoCliente(session: unknown = null) {
  useStore.setState(estadoSemCliente(useStore.getState(), session) as any, true);
}

async function postLogin(path: string, email: string, password: string): Promise<string | null> {
  const r = await fetchOuErro(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (r.status === 401) return null;
  // 403 só vem depois da senha certa (cliente suspenso): a mensagem da API é a que o usuário precisa ver
  if (r.status === 403) throw new Error((await r.json().catch(() => null))?.message || 'Acesso suspenso');
  if (!r.ok) throw erroHttp(r.status);
  return (await r.json()).accessToken;
}

// ---------- código de uso único por e-mail (rotas públicas: a credencial é o código) ----------
// Convite de primeiro acesso e "esqueci minha senha" usam o mesmo desenho: verificar o código (passo 1) e,
// com ele, definir a senha (passo 2). Código errado conta tentativa na API; no limite, é preciso pedir outro.
async function postCodigo<T>(rota: string, body: Record<string, string>, invalido: string): Promise<T> {
  const r = await fetchOuErro(`${BASE}${rota}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw r.status === 400 && /inválido ou expirado/.test(data?.message ?? '') ? new Error(invalido) : erroHttp(r.status, data);
  return data as T;
}
const CONVITE_INVALIDO = 'Código inválido ou expirado. Confira o e-mail mais recente ou peça um novo convite a quem cadastrou você.';
const REDEFINICAO_INVALIDA = 'Código inválido ou expirado. Confira o e-mail mais recente ou peça um novo código.';

export const verificarConvite = (email: string, codigo: string) =>
  postCodigo<{ email: string; clientName: string }>('/auth/convites/verificar', { email, codigo }, CONVITE_INVALIDO);

/** Define a senha; em caso de sucesso já deixa a sessão aberta (token salvo). Convite é sempre de usuário de cliente. */
export async function aceitarConvite(email: string, codigo: string, password: string): Promise<'gestor'> {
  setToken((await postCodigo<{ accessToken: string }>('/auth/convites/aceitar', { email, codigo, password }, CONVITE_INVALIDO)).accessToken);
  return 'gestor';
}

/**
 * Usuário de cliente (admin/gestor/operador) entra como gestor da frota; superadmin da Locale entra no
 * Painel da Locale. O que cada um pode fazer é decidido pela API — o papel aqui só escolhe as telas.
 */
export async function login(email: string, password: string): Promise<'gestor' | 'locale'> {
  const user = await postLogin('/auth/login', email, password);
  if (user) { setToken(user); return 'gestor'; }
  const superadmin = await postLogin('/superadmin/login', email, password);
  if (superadmin) { setToken(superadmin); return 'locale'; }
  throw new Error('E-mail ou senha inválidos');
}

/** Desinscreve o push antes de derrubar o token — precisa da sessão ainda válida para a chamada à API. */
export async function logout(): Promise<void> {
  // melhor esforço com teto: rede lenta na desinscrição não pode segurar a saída
  await Promise.race([desativarPush().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  setToken(null);
  limparDadosDoCliente();
}

/** Confere a senha do usuário logado (confirmação de comando ao rastreador), sem trocar a sessão. */
export async function confirmarSenha(email: string, password: string): Promise<boolean> {
  if (!email || !password) return false;
  return !!(await postLogin('/auth/login', email, password));
}

/** Leitura autenticada da API (exportada para os arquivos de API por domínio, ex.: `apiChavesApi.ts`). */
export async function apiGet<T>(path: string): Promise<T> {
  const r = await fetchOuErro(BASE + path, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (r.status === 401) { encerrarSessao(); throw new Error(MSG_SESSAO); }
  if (!r.ok) throw erroHttp(r.status, await r.json().catch(() => null));
  return r.json();
}

// ---------- resumo de uso da frota (Home do gestor) ----------
/** Km e minutos em movimento por veículo e por dia (hoje + 7 dias), do agregado `uso_5min` da API. `assetId` já no formato do store. */
// kmAteAgora: o km do dia só até a hora de agora (comparar hoje com os dias anteriores na mesma hora); ausente em API antiga
export type ResumoUso = { fuso: string; dias: string[]; uso: { assetId: string; dia: string; km: number; kmAteAgora?: number; minutosMovimento: number }[] };
const RESUMO_USO_MS = 5 * 60_000; // o agregado rematerializa a cada 10 min; a parte recente vem na hora
// Última resposta guardada por sessão: voltar ao Início mostra o gráfico na hora (e atualiza por trás), em vez do skeleton
// até a API responder de novo.
let resumoUsoCache: { email: string; dados: ResumoUso } | null = null;
export function useResumoUso() {
  const email = useStore((s) => s.session?.email);
  const [st, setSt] = useState<{ dados: ResumoUso | null; carregando: boolean; erro: string }>(() =>
    ({ dados: resumoUsoCache && resumoUsoCache.email === email ? resumoUsoCache.dados : null, carregando: true, erro: '' }));
  useEffect(() => {
    if (!email) return;
    let vivo = true;
    const buscar = () => apiGet<ResumoUso>('/monitoring/resumo-uso')
      .then((r) => {
        const dados = { ...r, uso: r.uso.map((u) => ({ ...u, assetId: assetIdFor(u.assetId) })) };
        resumoUsoCache = { email, dados };
        if (vivo) setSt({ dados, carregando: false, erro: '' });
      })
      .catch((e) => vivo && setSt((x) => ({ dados: x.dados, carregando: false, erro: mensagemDeErro(e) })));
    void buscar();
    const t = setInterval(buscar, RESUMO_USO_MS);
    return () => { vivo = false; clearInterval(t); };
  }, [email]);
  return st;
}

// ---------- regras de alerta (avaliadas no backend a cada posição) ----------
export async function syncRegras() {
  const regras = await apiGet<RegraApi[]>('/regras');
  useStore.getState().patch(() => ({ rules: regras.map(regraToRule) }));
}

export async function salvarRegra(r: any) {
  await apiSend(r.id ? 'PUT' : 'POST', r.id ? `/regras/${r.id}` : '/regras', ruleToRegraBody(r));
  await syncRegras();
}

export async function removerRegra(id: string) {
  await apiSend('DELETE', `/regras/${id}`);
  await syncRegras();
}

// ---------- cercas (cadastro no backend; entrada/saída calculada lá, sobre cada posição) ----------
export async function syncCercas() {
  const cercas = await apiGet<CercaApi[]>('/cercas');
  useStore.getState().patch(() => ({ fences: cercas.map(cercaToFence) }));
}

export async function salvarCerca(f: any) {
  const body = fenceToCercaBody(f);
  await apiSend(f.id ? 'PUT' : 'POST', f.id ? `/cercas/${f.id}` : '/cercas', body);
  await syncCercas();
}

export async function removerCerca(id: string) {
  await apiSend('DELETE', `/cercas/${id}`);
  await syncCercas();
}

/** Escrita: devolve o corpo JSON; erro da API (400/409…) vira Error com a mensagem dela, para o toast. */
export async function apiSend<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const r = await fetchOuErro(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 401) { encerrarSessao(); throw new Error(MSG_SESSAO); }
  if (r.status === 403) throw new Error('Seu acesso não permite esta alteração');
  if (r.status === 204) return null as T;
  const data = await r.json().catch(() => null);
  // status e corpo vão junto: o 409 do catálogo traz o item que já existe
  if (!r.ok) throw Object.assign(erroHttp(r.status, data), { status: r.status, dados: data });
  return data as T;
}

// ---------- notificações push (docs/PLANO-APK-TWA.md §§ 2-3) ----------
// O navegador devolve a `applicationServerKey` como base64 "URL-safe"; a Push API espera Uint8Array.
function urlBase64ParaUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const base64Padrao = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64Padrao);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export type EstadoPush = 'ativo' | 'inativo' | 'bloqueado' | 'nao_suportado';

function suportaPush(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window;
}

// `serviceWorker.ready` nunca resolve sem service worker registrado (no `pnpm dev` ele não é registrado, main.tsx) —
// travava o logout para sempre. `getRegistration` responde na hora, com `undefined` quando não há.
const registroSw = () => navigator.serviceWorker.getRegistration();

export async function estadoPush(): Promise<EstadoPush> {
  if (!suportaPush()) return 'nao_suportado';
  if (Notification.permission === 'denied') return 'bloqueado';
  const reg = await registroSw();
  return reg && (await reg.pushManager.getSubscription()) ? 'ativo' : 'inativo';
}

/** Pede a permissão no toque (nunca ao abrir o app) e registra o aparelho na API. `false`: negada, bloqueada, ou canal não configurado neste ambiente (503 da API). */
export async function ativarPush(): Promise<boolean> {
  if (!suportaPush()) return false;
  if ((await Notification.requestPermission()) !== 'granted') return false;
  let publicKey: string;
  try {
    publicKey = (await apiGet<{ publicKey: string }>('/notificacoes/chave-publica')).publicKey;
  } catch {
    return false;
  }
  const reg = await registroSw();
  if (!reg) return false;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ParaUint8Array(publicKey) }));
  const json = sub.toJSON();
  await apiSend('POST', '/notificacoes/aparelhos', { endpoint: json.endpoint, keys: json.keys, userAgent: navigator.userAgent });
  return true;
}

/** Desinscreve no navegador e apaga na API — melhor esforço (chamado no logout; nunca deve travá-lo). */
export async function desativarPush(): Promise<void> {
  if (!suportaPush()) return;
  const reg = await registroSw();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  await apiSend('DELETE', '/notificacoes/aparelhos', { endpoint }).catch(() => {});
}

// ---------- Painel da Locale (rotas de superadmin) ----------
export interface AdminClient {
  id: string; name: string; revenda_id: string | null; created_at: string; usuarios_ativos: number; veiculos: number; rastreadores_instalados: number;
  convites_pendentes: number; admin_pendente_id: string | null; contrato_status: ContractStatus | null;
}
export interface AdminContrato { id: string; clientId: string; clientName: string; status: ContractStatus; inicioEm: string; fimEm: string | null; versaoAtual: ContractVersion; versoes: number }
export interface ContratoBody { status: ContractStatus; inicioEm: string; fimEm: string | null; terms: ContractTerms }
export interface LinhaFaturamento {
  clientId: string; clientName: string; contratoStatus: ContractStatus; billingType: BillingType;
  veiculosMedia: number; veiculosAgora: number; previsto: number; apurado: number;
  fatura: { id: string; vencimento: string; pago: number; emAberto: number; diasAtraso: number; critico: boolean } | null;
}
export interface Pagamento { id: string; valor: number; pagoEm: string; forma: 'pix' | 'boleto' | 'cartao' | 'transferencia'; observacao: string | null; registradoEm: number }
export interface VisaoGeral {
  competencia: string; contratosPorSituacao: Partial<Record<ContractStatus, number>>; veiculosAgora: number;
  receitaPrevista: number; apuradoAteHoje: number; porTipoCobranca: Partial<Record<BillingType, number>>;
  frotaPorCliente: { clientName: string; veiculos: number }[];
  /** Custo do mês pelas despesas vigentes (Console › Despesas); as por veículo usam os veículos de agora. */
  custos: { fixas: number; porVeiculo: number; total: number; itens: { id: string; nome: string; tipo: TipoDespesa; valorUnitario: number; total: number }[] };
  historico: { competencia: string; faturado: number; veiculos: number; fechado: boolean; custo: number }[];
  inadimplentes: { clientId: string; clientName: string; competencia: string; emAberto: number; diasAtraso: number; critico: boolean }[];
  contratosVencendo: { clientId: string; clientName: string; fimEm: string }[];
  rastreadoresSemSinal24h: number;
  aRecolher: { instalacaoId: string; imei: string; modelo: string | null; clientName: string; placa: string }[];
}
/** Despesa da Locale: fixa no mês ou por veículo ativo; vigência por mês 'YYYY-MM' (fimEm null = sem fim). */
export type TipoDespesa = 'fixa' | 'por_veiculo';
export interface Despesa { id: string; nome: string; tipo: TipoDespesa; valor: number; inicioEm: string; fimEm: string | null; observacao: string | null; atualizadoEm: string }
export type DespesaBody = Omit<Despesa, 'id' | 'atualizadoEm'>;
type Situacao = 'ok' | 'degradado' | 'fora' | 'desligado';
export interface Saude {
  banco: { tamanhoBytes: number; posicoesBytes: number | null; posicoes24h: number };
  /** pendentes/maisAntigaSeg: só tempo real ainda em tentativa; recuperadas (conciliação) e esgotadas à parte. */
  inbox: { pendentes: number; maisAntigaSeg: number | null; comErro24h: number; recuperadasPendentes: number; esgotadas: number };
  conciliacao: {
    ligada: boolean;
    ultimaVolta: { iniciadaEm: string; concluidaEm: string | null; recuperadas: number; falhas: number; interrompidaPor: string | null } | null;
    recuperadas24h: number;
  };
  comunicacao: { instalados: number; agora: number; ate24h: number };
  gateway: { status: Situacao; devices: number; online: number };
  /** Redis só carrega o tempo real do mapa; a fila de posições é o inbox (acima). */
  redis: 'ok' | 'fora';
  smtp: 'ok' | 'fora' | 'desligado';
  verificadoEm: number;
}
export interface AdminRastreador {
  id: string; imei: string; numero_serie: string | null; modelo: string | null; protocolo: string | null; status: 'cadastrado' | 'ativo' | 'desativado';
  traccar_device_id: string | null; criado_em: string;
  vinculo_id: string | null; client_id: string | null; client_name: string | null; vinculado_em: string | null;
  instalacao_id: string | null; asset_plate: string | null; instalado_em: string | null;
  sim_card_id: string | null; iccid: string | null; operadora: string | null; ultimo_pacote_em: string | null;
  modelo_id: string | null; modelo_fabricante: string | null; modelo_nome: string | null; modelo_protocolo: string | null; modelo_porta: number | null;
  modelo_tipo_identificador: TipoIdentificador | null; protocolo_divergente: boolean;
}
export interface AdminRastreadorModelo {
  id: string; fabricante: string; nome: string; protocolo: string; porta: number; tipo_identificador: TipoIdentificador; tipo_aparelho: 'rastreador' | 'tag'; ativo: boolean; rastreadores: number;
  /** 'catalogo' = mantido pela Localle a partir da lista do Traccar; 'manual' = cadastrado pela tela. */
  origem: 'catalogo' | 'manual';
  /** Mapeamento da telemetria; null = chave padrão do Traccar. */
  atributo_tensao: string | null; sinal_max: number | null; atributo_bloqueio: string | null;
  /** Chave do código do motorista (iButton/RFID); null = driverUniqueId do Traccar. */
  atributo_motorista: string | null;
  /** Aceita leitor de cartão do motorista (acessório; o leitor instalado é marcado na instalação). */
  leitor_motorista: boolean;
  /** Dados do painel / CAN: capacidade do modelo, sinais que promete e onde manda cada um (null = chave padrão). */
  suporte_can: SuporteCan; sinais_motor: SinalMotor[];
  atributo_rpm: string | null; atributo_odometro: string | null; atributo_combustivel: string | null; atributo_horimetro: string | null;
}
export type SuporteCan = 'nativo' | 'com_acessorio' | 'nao' | 'nao_informado';
export type SinalMotor = 'rpm' | 'odometro' | 'combustivel' | 'horimetro';
export type StatusSinal = 'recebido' | 'aguardando' | 'nao_recebido' | 'fora_do_esperado';
export interface ModeloBody {
  fabricante: string; nome: string; protocolo: string; porta: number; tipoIdentificador: TipoIdentificador; tipoAparelho?: 'rastreador' | 'tag';
  atributoTensao: string | null; sinalMax: number | null; atributoBloqueio: string | null; atributoMotorista?: string | null; leitorMotorista?: boolean;
  suporteCan?: SuporteCan; sinaisMotor?: SinalMotor[];
  atributoRpm?: string | null; atributoOdometro?: string | null; atributoCombustivel?: string | null; atributoHorimetro?: string | null;
}
/** O que o Traccar diz do modelo agora (GET /superadmin/rastreador-modelos/:id/traccar). */
export interface FichaTraccar {
  traccar: { configurado: boolean; versao: string | null; erro: string | null };
  /** null = Traccar não informa (anterior à 6.17). */
  protocolo: { ativo: boolean; porta: number | null; transporte: string | null } | null;
  /** null = nenhum aparelho do modelo conectou ainda pelo protocolo do modelo. */
  comandos: { tipos: string[]; imei: string } | null;
}
/** Situação do protocolo no Traccar da plataforma; null = o Traccar não informa (anterior à 6.17, fora ou sem config). */
export type SituacaoProtocolo = { ativo: boolean; porta: number | null } | null;
/** GET /superadmin/traccar-aparelhos/busca: modelos em uso + aparelhos da lista do Traccar ainda sem modelo. */
export interface BuscaModelos {
  modelos: (AdminRastreadorModelo & { situacao: SituacaoProtocolo })[];
  aparelhos: { id: number; nome: string; protocolo: string; porta: number; situacao: SituacaoProtocolo }[];
}
/** GET /superadmin/rastreadores/:id/diagnostico: fatos; o checklist é montado em lib/diagnosticoRastreador.ts. */
export interface DiagnosticoRastreador {
  imei: string; status: string; modeloId: string | null; protocoloDetectado: string | null; traccarDeviceId: string | null;
  /** null = não consultado (sem Traccar/device ou Traccar fora). */
  online: boolean | null;
  ultimoPacoteEm: string | null; atributos: Record<string, unknown>; atributosEm: string | null;
  /** Quando cada atributo chegou pela última vez (ISO): valor de chave que parou de vir continua em `atributos`. */
  atributosVistosEm: Record<string, string>;
  telemetria: TelemetriaLida;
  /** Última posição válida (com fix de GPS); null = nenhuma ainda. */
  ultimaPosicao: UltimaPosicao | null;
  ficha: FichaTraccar | null;
  /** Comandos deste aparelho; null antes da primeira posição. */
  comandos: string[] | null;
  /** Estado dos sinais do painel na instalação vigente; sinal fora de `sinais` = ainda não verificado. */
  sinaisMotor: SinaisMotorDiagnostico;
  /** Leitor de cartão do motorista na instalação principal vigente; null = sem instalação. */
  leitorMotorista: { aceita: boolean; instalado: boolean; ultimaLeituraEm: string | null; diasRodadosSemLeitura: number; situacao: 'nao_se_aplica' | 'ok' | 'sem_leitura' } | null;
}
export interface SinaisMotorDiagnostico {
  suporteCan: SuporteCan; esperados: SinalMotor[];
  sinais: { sinal: SinalMotor; status: StatusSinal; motivo: string; ultimoValor: number | null; ultimaLeituraEm: string | null; ultimoRecebimentoEm: string | null; atributo: string | null; avaliadoAte: string }[];
}
export interface TelemetriaLida {
  tensaoV: number | null; satelites: number | null; sinalGsm: number | null; bloqueado: boolean | null; alimentacaoExterna?: boolean | null;
  /** Quando chegou o atributo de cada leitura (ISO); null = idade desconhecida. */
  lidaEm?: { tensaoV: string | null; satelites: string | null; sinalGsm: string | null; bloqueado: string | null; alimentacaoExterna?: string | null };
}
export interface UltimaPosicao { em: string; latitude: number; longitude: number; velocidadeKmh: number | null; ignicao: boolean | null }
/** GET /superadmin/rastreadores/transmissao: o que cada rastreador não desativado está mandando (sem consultar o Traccar). */
export interface TransmissaoRastreador {
  id: string; imei: string; modeloId: string | null; modelo: string | null; modeloProtocolo: string | null; modeloPorta: number | null;
  protocoloDetectado: string | null; traccarDeviceId: string | null; cliente: string | null; placa: string | null;
  ultimoPacoteEm: string | null; ultimaPosicaoValidaEm: string | null; pacotesUltimaHora: number;
  ultimaPosicao: UltimaPosicao | null; atributos: Record<string, unknown>; atributosEm: string | null; telemetria: TelemetriaLida;
  /** Leitor de cartão marcado: `sem_leitura` = rodou N dias sem ler cartão (defeito, fiação ou falta de uso); null = sem leitor. */
  leitorMotorista: { situacao: 'ok' | 'sem_leitura'; diasRodadosSemLeitura: number } | null;
}
export interface AtributosRecebidos { imei: string; protocolo: string | null; atributos: Record<string, unknown>; atributos_em: string }
/**
 * Modelo escolhido na busca do cadastro: do catálogo (`id`) ou da lista do Traccar ainda sem modelo (`id` null) — esse
 * só entra no catálogo quando o rastreador é cadastrado (GET .../traccar-aparelhos/:id/previa não grava).
 */
export type PreviaModelo = Pick<AdminRastreadorModelo, 'fabricante' | 'nome' | 'protocolo' | 'porta' | 'tipo_identificador'> & { id: string | null };
export type EscolhaDeModelo = { modeloId: string } | { aparelhoId: number };
export interface AdminSimCard { id: string; iccid: string; operadora: string | null; numero: string | null; status: string; rastreador_id: string | null }
export interface AdminAuditEntry { id: string; actor_type: 'user' | 'superadmin'; actor_email: string | null; client_name: string | null; action: string; target: string | null; before: unknown; after: unknown; created_at: string }

/**
 * Resultado de um convite: sem SMTP, volta para quem convidou repassar — o `codigo` (usuário de cliente) ou o
 * `link` (equipe da Localle, que ainda entra por link).
 */
export interface Entrega { conviteEnviado: boolean; codigo?: string | null; link?: string | null }
export interface MembroLocalle { id: string; email: string; created_at: string; desativado_em: string | null; pendente: boolean }
/** Quais veículos a pessoa vê (Setup › Equipe). `restrito: false` = a frota toda. */
export interface EscopoVeiculos { restrito: boolean; semGrupo: boolean; grupoIds: string[]; operacaoIds: string[] }
/** `email` nulo: criado por usuário e ainda não informou o e-mail (pede no primeiro acesso). */
export interface MembroEquipe { id: string; email: string | null; usuario: string | null; role: 'admin' | 'gestor' | 'operador'; perfilId: string | null; ativo: boolean; pendente: boolean; createdAt: string; escopo: EscopoVeiculos }

/** Catálogo de tipos de alerta da plataforma (apps/api/src/alertas/alerta-tipos.repository.ts). */
export interface CondicaoAlerta { field: string; op: string; value: string; attr?: string }
export interface AlertaTipo {
  chave: string;
  /** alarme = o rastreador manda pronto; condicao = a plataforma avalia o estado lido; sistema = rotina da plataforma. */
  disparo: 'alarme' | 'condicao' | 'sistema';
  nome: string; prioridade: 'alta' | 'media' | 'baixa' | null;
  /** null = pela prioridade (alta exige). */
  exigeTratamento: boolean | null; geraAlerta: boolean; notificaPush: boolean;
  condicoes: CondicaoAlerta[] | null; duracaoMin: number; encerraSozinho: boolean; repetirMin: number;
  sistema: boolean;
  /** Tipo padrão: o que mede é fixo; só limite e duração mudam (e o cliente ajusta no Setup). */
  padrao: boolean;
  atualizadoEm: string;
}
export type AlertaTipoBody = Partial<Pick<AlertaTipo, 'nome' | 'prioridade' | 'exigeTratamento' | 'geraAlerta' | 'notificaPush' | 'condicoes' | 'duracaoMin' | 'encerraSozinho' | 'repetirMin'>>;

/** Setup do gestor: alertas da plataforma e se disparam para a operação dele (todos ligados por padrão). */
export interface AlertaTipoDoCliente {
  chave: string; nome: string; disparo: AlertaTipo['disparo']; prioridade: AlertaTipo['prioridade']; ligado: boolean;
  /** Só tipo padrão: o que mede, o padrão da plataforma e o ajuste da operação (null = usa o padrão). */
  padrao: boolean; campo: string | null; operador: string | null; limitePadrao: string | null; duracaoPadrao: number;
  limite: string | null; duracaoMin: number | null;
}
export const alertaTiposCliente = {
  listar: () => apiGet<AlertaTipoDoCliente[]>('/alerta-tipos'),
  definir: (chave: string, ajuste: { ligado?: boolean; valor?: number | null; duracaoMin?: number | null }) =>
    apiSend<AlertaTipoDoCliente>('PUT', `/alerta-tipos/${encodeURIComponent(chave)}`, ajuste),
};

/** `email` nulo: usuário criado por nome de usuário que ainda não informou o e-mail. */
export type UsuarioDoCliente = { id: string; email: string | null; username: string | null; role: 'admin' | 'gestor' | 'operador'; ativo: boolean; pendente: boolean };

export const adminApi = {
  alertaTipos: () => apiGet<AlertaTipo[]>('/superadmin/alerta-tipos'),
  criarAlertaTipo: (body: AlertaTipoBody & { disparo: 'alarme' | 'condicao'; chave?: string }) => apiSend<AlertaTipo>('POST', '/superadmin/alerta-tipos', body),
  atualizarAlertaTipo: (chave: string, body: AlertaTipoBody) => apiSend<AlertaTipo>('PATCH', `/superadmin/alerta-tipos/${encodeURIComponent(chave)}`, body),
  excluirAlertaTipo: (chave: string) => apiSend('DELETE', `/superadmin/alerta-tipos/${encodeURIComponent(chave)}`),
  clients: () => apiGet<AdminClient[]>('/clients'),
  createClient: (body: { name: string; admin?: { email: string } }) => apiSend<{ client: AdminClient } & Entrega>('POST', '/superadmin/clients', body),
  createInitialAdmin: (clientId: string, body: { email: string }) => apiSend<Entrega>('POST', `/superadmin/clients/${clientId}/admin-users`, body),
  reenviarConvite: (clientId: string, userId: string) => apiSend<Entrega>('POST', `/superadmin/clients/${clientId}/admin-users/${userId}/convite`),
  usuariosDoCliente: (clientId: string) => apiGet<UsuarioDoCliente[]>(`/superadmin/clients/${clientId}/users`),
  /** `novaSenha` nula = a senha padrão de reset, configurada na API. */
  redefinirSenha: (clientId: string, userId: string, novaSenha: string | null) => apiSend('POST', `/superadmin/clients/${clientId}/users/${userId}/senha`, novaSenha === null ? {} : { novaSenha }),
  /** Com convite pendente, o código novo vai para o e-mail novo. */
  alterarEmailUsuario: (clientId: string, userId: string, email: string) => apiSend<Entrega & { email: string }>('POST', `/superadmin/clients/${clientId}/users/${userId}/email`, { email }),
  contratos: () => apiGet<AdminContrato[]>('/superadmin/contratos'),
  versoes: (contratoId: string) => apiGet<ContractVersion[]>(`/superadmin/contratos/${contratoId}/versoes`),
  criarContrato: (clientId: string, body: ContratoBody) => apiSend<AdminContrato>('POST', `/superadmin/clients/${clientId}/contrato`, body),
  atualizarContrato: (contratoId: string, body: ContratoBody) => apiSend<AdminContrato>('PUT', `/superadmin/contratos/${contratoId}`, body),
  faturamento: (competencia: string) => apiGet<LinhaFaturamento[]>(`/superadmin/faturamento?competencia=${competencia}`),
  fecharCompetencia: (competencia: string) => apiSend<{ fechadas: number; jaFechadas: number }>('POST', `/superadmin/faturamento/${competencia}/fechar`),
  pagamentos: (faturaId: string) => apiGet<Pagamento[]>(`/superadmin/faturas/${faturaId}/pagamentos`),
  registrarPagamento: (faturaId: string, body: { valor: number; pagoEm: string; forma: string; observacao?: string }) => apiSend<{ saldo: number }>('POST', `/superadmin/faturas/${faturaId}/pagamentos`, body),
  visaoGeral: () => apiGet<VisaoGeral>('/superadmin/visao-geral'),
  saude: () => apiGet<Saude>('/superadmin/saude'),
  despesas: () => apiGet<Despesa[]>('/superadmin/despesas'),
  criarDespesa: (body: DespesaBody) => apiSend<Despesa>('POST', '/superadmin/despesas', body),
  atualizarDespesa: (id: string, body: DespesaBody) => apiSend<Despesa>('PUT', `/superadmin/despesas/${id}`, body),
  excluirDespesa: (id: string) => apiSend('DELETE', `/superadmin/despesas/${id}`),
  renameClient: (id: string, name: string) => apiSend('PATCH', `/clients/${id}`, { name }),
  excluirCliente: (id: string) => apiSend('DELETE', `/superadmin/clients/${id}`),
  rastreadores: () => apiGet<AdminRastreador[]>('/superadmin/rastreadores'),
  createRastreador: (body: { imei: string; numeroSerie?: string | null } & EscolhaDeModelo) => apiSend<AdminRastreador>('POST', '/superadmin/rastreadores', body),
  transmissao: () => apiGet<TransmissaoRastreador[]>('/superadmin/rastreadores/transmissao'),
  trocarModeloRastreador: (id: string, escolha: EscolhaDeModelo) => apiSend('PATCH', `/superadmin/rastreadores/${id}`, escolha),
  numeroSerieRastreador: (id: string, numeroSerie: string | null) => apiSend<AdminRastreador>('PATCH', `/superadmin/rastreadores/${id}`, { numeroSerie }),
  modelos: () => apiGet<AdminRastreadorModelo[]>('/superadmin/rastreador-modelos'),
  criarModelo: (body: ModeloBody) => apiSend<AdminRastreadorModelo>('POST', '/superadmin/rastreador-modelos', body),
  atualizarModelo: (id: string, body: Partial<ModeloBody> & { ativo?: boolean }) => apiSend<AdminRastreadorModelo>('PATCH', `/superadmin/rastreador-modelos/${id}`, body),
  atributosDoModelo: (id: string) => apiGet<AtributosRecebidos[]>(`/superadmin/rastreador-modelos/${id}/atributos`),
  buscarModelos: (q: string) => apiGet<BuscaModelos>(`/superadmin/traccar-aparelhos/busca?q=${encodeURIComponent(q)}`),
  previaDoAparelhoTraccar: (id: number) => apiGet<PreviaModelo>(`/superadmin/traccar-aparelhos/${id}/previa`),
  listaTraccar: () => apiGet<{ total: number; atualizado_em: string | null }>('/superadmin/traccar-aparelhos'),
  atualizarListaTraccar: () => apiSend<{ total: number; removidos: number }>('POST', '/superadmin/traccar-aparelhos/atualizar'),
  diagnosticoRastreador: (id: string) => apiGet<DiagnosticoRastreador>(`/superadmin/rastreadores/${id}/diagnostico`),
  fichaTraccarDoModelo: (id: string) => apiGet<FichaTraccar>(`/superadmin/rastreador-modelos/${id}/traccar`),
  desativarRastreador: (id: string) => apiSend('POST', `/superadmin/rastreadores/${id}/desativar`),
  /** Só cadastro errado (nunca transmitiu nem foi de cliente); a API recusa com 409 o resto. */
  excluirRastreador: (id: string) => apiSend('DELETE', `/superadmin/rastreadores/${id}`),
  excluirModelo: (id: string) => apiSend('DELETE', `/superadmin/rastreador-modelos/${id}`),
  desinstalar: (instalacaoId: string) => apiSend('POST', `/superadmin/rastreadores/instalacoes/${instalacaoId}/desinstalar`),
  vincularCliente: (id: string, clientId: string) => apiSend('POST', `/superadmin/rastreadores/${id}/vincular/${clientId}`),
  desvincularCliente: (id: string) => apiSend('POST', `/superadmin/rastreadores/${id}/desvincular`),
  simCards: () => apiGet<AdminSimCard[]>('/superadmin/rastreadores/sim-cards/all'),
  createSimCard: (body: { iccid: string; operadora?: string; numero?: string }) => apiSend('POST', '/superadmin/rastreadores/sim-cards', body),
  vincularSimCard: (simCardId: string, rastreadorId: string) => apiSend('POST', `/superadmin/rastreadores/sim-cards/${simCardId}/vincular/${rastreadorId}`),
  desvincularSimCard: (simCardId: string) => apiSend('POST', `/superadmin/rastreadores/sim-cards/${simCardId}/desvincular`),
  equipe: () => apiGet<MembroLocalle[]>('/superadmin/equipe'),
  convidarSuperadmin: (email: string) => apiSend<MembroLocalle & Entrega>('POST', '/superadmin/equipe', { email }),
  reenviarConviteSuperadmin: (id: string) => apiSend<Entrega>('POST', `/superadmin/equipe/${id}/convite`),
  desativarSuperadmin: (id: string) => apiSend<MembroLocalle>('POST', `/superadmin/equipe/${id}/desativar`),
  reativarSuperadmin: (id: string) => apiSend<MembroLocalle>('POST', `/superadmin/equipe/${id}/reativar`),
  auditoria: () => apiGet<AdminAuditEntry[]>('/superadmin/auditoria'),
};

// ---------- rastreadores do cliente (apps/api/src/rastreadores/rastreadores-cliente.controller.ts) ----------
// A Locale vincula o rastreador ao cliente; o cliente só escolhe em qual ativo ele está.
export interface MeuRastreador {
  id: string; imei: string; modelo: string | null; protocolo: string | null; vinculado_em: string;
  instalacao_id: string | null; asset_id: string | null; asset_plate: string | null; instalado_em: string | null; ultimo_pacote_em: string | null;
  /** Papel na instalação vigente: o mapa vem sempre do principal; o backup só comunica. */
  papel: 'principal' | 'backup' | 'can' | null;
  /** Tag = aparelho de bateria, de redundância: em veículo só entra como backup. */
  tipo_aparelho: 'rastreador' | 'tag';
  /** O modelo aceita leitor de cartão; `leitor_motorista` = leitor marcado na instalação vigente. */
  modelo_aceita_leitor: boolean; leitor_motorista: boolean;
  /** Última posição válida desde a instalação vigente (null antes da primeira). */
  posicao_em: string | null; latitude: number | null; longitude: number | null;
}
export const meusRastreadores = () => apiGet<MeuRastreador[]>('/rastreadores');
export async function instalarRastreador(rastreadorId: string, assetId: string, inst: { tecnico: string; kmInicial?: number | null; instaladoEm?: number; papel?: 'principal' | 'backup' }) {
  await apiSend('POST', `/rastreadores/${rastreadorId}/instalar`, {
    assetId: backendIdOf(assetId), tecnico: inst.tecnico, kmInicial: inst.kmInicial ?? undefined, papel: inst.papel,
    instaladoEm: inst.instaladoEm ? new Date(inst.instaladoEm).toISOString() : undefined,
  });
  await syncFrota();
  await atualizarOdometros();
}
/** Backup instalado no ativo (card do Monitoramento): o mapa é do principal, a posição do backup aparece só no card e na ficha. */
export type BackupDoAtivo = Pick<MeuRastreador, 'imei' | 'modelo' | 'tipo_aparelho' | 'posicao_em' | 'latitude' | 'longitude' | 'ultimo_pacote_em'>;
export const backupDoAtivo = (assetId: string) =>
  apiGet<{ backup: BackupDoAtivo | null }>(`/rastreadores/ativos/${backendIdOf(assetId)}/backup`).then((r) => r.backup);
/** Backup vira principal e vice-versa (o mapa passa a vir do outro aparelho). */
export async function trocarPrincipal(assetId: string) {
  await apiSend('POST', `/rastreadores/ativos/${backendIdOf(assetId)}/trocar-principal`);
  await syncFrota();
}
/** Leitor de cartão do motorista instalado junto: liga o aviso de "rodando sem identificação" do veículo (se o Setup exigir). */
export async function definirLeitorMotorista(instalacaoId: string, instalado: boolean) {
  await apiSend('POST', `/rastreadores/instalacoes/${instalacaoId}/leitor-motorista`, { instalado });
}
export async function desinstalarRastreador(instalacaoId: string) {
  await apiSend('POST', `/rastreadores/instalacoes/${instalacaoId}/desinstalar`);
  await syncFrota();
}
/** Situação da tela → status do ativo na API; "parado temporariamente" continua ativo lá (mantém rastreador e telas). */
export async function atualizarSituacaoAtivo(assetId: string, situacao: string) {
  const status = situacao === 'vendido' ? 'vendido' : situacao === 'baixa' ? 'baixado' : 'ativo';
  await apiSend('PATCH', `/assets/${backendIdOf(assetId)}`, { status });
}
/** Placa e código interno/nº de série (vazio limpa); a API exige que o ativo fique com pelo menos um dos dois. */
export async function atualizarIdentificacaoAtivo(assetId: string, plate: string, identificador: string) {
  await apiSend('PATCH', `/assets/${backendIdOf(assetId)}`, { plate: plate || null, identificador: identificador || null });
}
/** Ícone ilustrado do cadastro (png-tight); vazio volta para a silhueta da categoria. */
export async function atualizarIconeAtivo(assetId: string, icon: string) {
  await apiSend('PATCH', `/assets/${backendIdOf(assetId)}`, { icone: icon || null });
}
// ---------- minha conta e senha (apps/api/src/auth, src/superadmin) ----------
/** Troca a própria senha (exige a atual). Superadmin e usuário de cliente têm rotas separadas. */
export async function trocarSenha(role: 'locale' | 'gestor', senhaAtual: string, novaSenha: string) {
  await apiSend('POST', role === 'locale' ? '/superadmin/senha' : '/auth/senha', { senhaAtual, novaSenha });
}
/** Foto do avatar do próprio usuário (data URL já reduzido por fotoAvatar; null = sem foto). */
const rotaAvatar = (role: 'locale' | 'gestor') => (role === 'locale' ? '/superadmin/avatar' : '/auth/avatar');
export async function lerAvatar(role: 'locale' | 'gestor'): Promise<string | null> {
  return (await apiGet<{ imagem: string | null }>(rotaAvatar(role))).imagem;
}
export async function salvarAvatar(role: 'locale' | 'gestor', imagem: string) {
  await apiSend('PUT', rotaAvatar(role), { imagem });
}
export async function removerAvatar(role: 'locale' | 'gestor') {
  await apiSend('DELETE', rotaAvatar(role));
}
/** Sempre "ok" na tela (a API responde 202 exista o e-mail ou não — não revela quem é cliente). */
export async function esqueciSenha(email: string) {
  const r = await fetchOuErro(`${BASE}/auth/esqueci-senha`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  if (!r.ok && r.status !== 202) throw erroHttp(r.status, await r.json().catch(() => null));
}
export const verificarRedefinicao = (email: string, codigo: string) =>
  postCodigo<{ email: string }>('/auth/redefinir-senha/verificar', { email, codigo }, REDEFINICAO_INVALIDA);
/** Vale para usuário de cliente e para a equipe da Localle: o papel devolvido diz para onde ir. */
export async function redefinirSenha(email: string, codigo: string, password: string): Promise<'gestor' | 'locale'> {
  const r = await postCodigo<{ accessToken: string; role: string }>('/auth/redefinir-senha', { email, codigo, password }, REDEFINICAO_INVALIDA);
  setToken(r.accessToken);
  return r.role === 'superadmin' ? 'locale' : 'gestor';
}
export async function consultarConviteLocalle(token: string): Promise<{ email: string }> {
  const r = await fetchOuErro(`${BASE}/superadmin/convites/${encodeURIComponent(token)}`);
  if (!r.ok) throw r.status === 404 || r.status === 400 ? new Error('Convite inválido ou expirado. Peça um novo a alguém da equipe da Localle.') : erroHttp(r.status);
  return r.json();
}
export async function aceitarConviteLocalle(token: string, password: string): Promise<void> {
  const r = await fetchOuErro(`${BASE}/superadmin/convites/${encodeURIComponent(token)}/aceitar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw r.status === 404 ? new Error('Convite inválido ou expirado. Peça um novo a alguém da equipe da Localle.') : erroHttp(r.status, data);
  setToken(data.accessToken);
}
/** Equipe do próprio cliente (admin): convite por e-mail para Gestor/Operador. */
/** Primeiro acesso de quem foi criado por usuário: informa e confirma o próprio e-mail (apps/api/src/users/email-conta.service.ts). */
export const emailContaApi = {
  pedir: (email: string) => apiSend<{ enviado: boolean }>('POST', '/conta/email', { email }),
  confirmar: (codigo: string) => apiSend<{ email: string }>('POST', '/conta/email/confirmar', { codigo }),
};

export const equipeApi = {
  listar: () => apiGet<MembroEquipe[]>('/users'),
  /** `perfil`: 'gestor', 'operador' ou o id de um perfil próprio. */
  criar: (m: { usuario: string; senha: string; perfil: string; escopo: EscopoVeiculos }) => apiSend<MembroEquipe>('POST', '/users', m),
  definirPerfil: (id: string, perfil: string) => apiSend<MembroEquipe>('PUT', `/users/${id}/perfil`, { perfil }),
  definirEscopo: (id: string, escopo: EscopoVeiculos) => apiSend<EscopoVeiculos>('PUT', `/users/${id}/escopo`, escopo),
  definirSenha: (id: string, senha: string) => apiSend<void>('PUT', `/users/${id}/senha`, { senha }),
  excluir: (id: string) => apiSend<void>('DELETE', `/users/${id}`),
  desativar: (id: string) => apiSend<MembroEquipe>('POST', `/users/${id}/desativar`),
  reativar: (id: string) => apiSend<MembroEquipe>('POST', `/users/${id}/reativar`),
  permissoes: () => apiGet<PermissaoPapel[]>('/permissions'),
  definirPermissao: (role: PermissaoPapel['role'], key: string, allowed: boolean) => apiSend<PermissaoPapel>('PUT', `/permissions/${role}/${key}`, { allowed }),
  restaurarPermissao: (role: PermissaoPapel['role'], key: string) => apiSend<PermissaoPapel>('DELETE', `/permissions/${role}/${key}`),
  perfis: () => apiGet<PerfilAcesso[]>('/permissions/perfis'),
  /** `copiarDe`: 'gestor', 'operador' ou o id de outro perfil — o novo nasce com o que vale hoje para ele. */
  criarPerfil: (nome: string, descricao: string, copiarDe: string) => apiSend<PerfilAcesso>('POST', '/permissions/perfis', { nome, descricao, copiarDe }),
  renomearPerfil: (id: string, nome: string, descricao: string) => apiSend<PerfilAcesso>('PATCH', `/permissions/perfis/${id}`, { nome, descricao }),
  excluirPerfil: (id: string) => apiSend<void>('DELETE', `/permissions/perfis/${id}`),
  definirDoPerfil: (id: string, key: string, allowed: boolean) => apiSend<PerfilAcesso>('PUT', `/permissions/perfis/${id}/${key}`, { allowed }),
  padraoDoPerfil: (id: string, key: string) => apiSend<PerfilAcesso>('DELETE', `/permissions/perfis/${id}/${key}`),
};
/** Perfil próprio do cliente (além de Gestor e Operador); `origin: 'perfil'` = marcada no perfil, `padrao` = segue o papel-base. */
export interface PerfilAcesso {
  id: string; nome: string; descricao: string | null; baseRole: 'gestor' | 'operador'; usuarios: number;
  permissoes: { key: string; allowed: boolean; origin: 'perfil' | 'padrao'; editableByClient: boolean }[];
}
/** Uma linha por (permissão, papel); `origin: 'cliente'` = alterada pela empresa, `editableByClient: false` = travada pela Localle. */
export interface PermissaoPapel { key: string; label: string; tela: string; role: 'admin' | 'gestor' | 'operador'; allowed: boolean; origin: 'cliente' | 'padrao'; editableByClient: boolean }

/** Ativo novo nasce na API (é nele que o rastreador é instalado); devolve o id do store (lc_…). */
/** Ativo sem placa (linha amarela, equipamento) entra pelo identificador (código interno ou nº de série). */
export async function criarAtivo(plate: string, identificador = ''): Promise<string> {
  const a = await apiSend<{ id: string }>('POST', '/assets', { plate: plate || null, identificador: identificador || null });
  return assetIdFor(a.id);
}

// ---------- histórico de relatórios (tela Relatórios › Relatórios recentes; visível para a empresa toda) ----------
export type TipoRelatorio = 'cercas' | 'velocidade' | 'posicoes' | 'passou_por_aqui' | 'uso' | 'motoristas';
export interface RelatorioGerado { id: string; tipo: TipoRelatorio; inicio: string; fim: string; filtros: string; registros: number; formato: 'pdf' | 'xlsx' | 'csv'; geradoEm: string; geradoPor: string | null }
export const listarRelatoriosGerados = () => apiGet<RelatorioGerado[]>('/reports/historico');
/** Registro de que um relatório foi exportado. Falhar aqui não desfaz a exportação: só avisa no console. */
export function registrarRelatorio(r: { tipo: TipoRelatorio; inicio: number; fim: number; filtros: string; registros: number; formato: 'pdf' | 'xlsx' | 'csv' }) {
  apiSend('POST', '/reports/historico', { ...r, inicio: new Date(r.inicio).toISOString(), fim: new Date(r.fim).toISOString(), filtros: r.filtros.slice(0, 500) })
    .catch((e) => console.warn('[relatorios] histórico não registrado:', r.tipo, r.formato, e));
}

/** Carga simples para as telas do painel: dado, erro e recarregar. */
export function useAdminQuery<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let vivo = true;
    setState((s) => ({ ...s, loading: true }));
    load()
      .then((data) => vivo && setState({ data, error: '', loading: false }))
      .catch((e) => vivo && setState((s) => ({ ...s, error: mensagemDeErro(e), loading: false })));
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

// ---------- sincronização ----------
// prontos: o que já terminou a primeira carga nesta sessão (deu certo ou não); null = nada a carregar (sem sessão de
// cliente). Sem isso a tela mostrava "Nenhuma multa…" enquanto os dados ainda vinham — vazio e "ainda não sei" iguais.
interface SyncState { status: 'off' | 'ok' | 'erro'; ts: number; count: number; error: string; modulosFalhos: string[]; prontos: string[] | null }
export const useLocalle = create<SyncState>(() => ({ status: 'off', ts: 0, count: 0, error: '', modulosFalhos: [], prontos: null }));
const marcarPronto = (...nomes: string[]) => useLocalle.setState((st) => (st.prontos ? { prontos: [...new Set([...st.prontos, ...nomes])] } : st));
/** true enquanto a primeira carga do módulo (nome de syncModulos, ou 'frota') não terminou; a tela mostra esqueleto. */
export const useCarregando = (...nomes: string[]) => useLocalle((st) => !!st.prontos && nomes.some((n) => !st.prontos!.includes(n)));

const LIVE_HISTORY = 120;

export async function syncFrota() {
  const rows = await apiGet<CurrentRow[]>('/monitoring/current');
  useStore.getState().patch((s: any) => mesclarFrota(s, rows));
  useLocalle.setState({ status: 'ok', ts: Date.now(), count: rows.length, error: '' });
}

function applyMessage(m: RealtimeMessage) {
  useStore.getState().patch((s: any) => {
    const vehicles = { ...s.vehicles };
    const history = { ...s.history };
    const push = (p: RealtimePosicao) => {
      const id = assetIdFor(p.assetId);
      const v = applyPosicao(vehicles[id], p);
      if (!v) return;
      // "dentro de quais cercas" só para exibir; entrada/saída e alertas vêm do backend como evento
      vehicles[id] = { ...v, inside: s.fences.filter((f: any) => inFence(v.pos, f)).map((f: any) => f.id) };
      history[id] = [...(history[id] || []), [v.lastUpdate, v.pos[0], v.pos[1], v.speed, v.ignition == null ? null : v.ignition ? 1 : 0]].slice(-LIVE_HISTORY);
    };
    if (m.kind === 'snapshot') { m.posicoes.forEach(push); return { vehicles, history }; }
    if (m.kind === 'posicao') { push(m); return { vehicles, history }; }
    // recálculo do backend (limite "sem sinal" do cliente): só troca o que mudou
    if (m.kind === 'comunicacao') {
      let mudou = false;
      for (const item of m.ativos) {
        const id = assetIdFor(item.assetId);
        const v = applyComunicacao(vehicles[id], item);
        if (v) { vehicles[id] = v; mudou = true; }
      }
      return mudou ? { vehicles } : {};
    }
    // alerta novo ou atualizado (lido/tratado por outro usuário): quem cria e decide é o backend
    if (m.kind === 'alerta') return { alerts: upsertAlertas(s, [m.alerta]) };
    if (m.kind === 'comando_status') return aplicarComandoStatus(s, m.comando);
    // cartão do motorista lido ou encerrado (ignição desligada, troca, cartão zerado): o nome no mapa muda na hora
    if (m.kind === 'motorista') {
      const driverLinks = M.aplicarVinculoTempoReal(s.driverLinks || [], m);
      const id = assetIdFor(m.assetId);
      const novo = { ...s, driverLinks };
      return { driverLinks, assets: s.assets.map((a: any) => (a.id === id ? { ...a, driverId: motoristaDoAtivo(novo, id, a.driverId || '') } : a)) };
    }
    return {}; // evento cru: já está persistido; o que precisava de alerta chega como kind 'alerta'
  });
}

function upsertAlertas(s: any, alertas: Alerta[]) {
  const plate = (assetId: string | null) => s.assets.find((a: any) => a.id === assetIdFor(assetId || ''))?.plate;
  const novos = new Map(alertas.map((a) => [alertIdFor(a.id), alertaToAlert(a, plate(a.assetId))]));
  const mantidos = s.alerts.filter((a: any) => !novos.has(a.id));
  return [...mantidos, ...novos.values()].sort((a: any, b: any) => a.ts - b.ts).slice(-500);
}

// ---------- alertas (criados, lidos e tratados no backend; compartilhados entre os usuários do cliente) ----------
export async function syncAlertas() {
  const alertas = await apiGet<Alerta[]>('/alertas');
  useStore.getState().patch((s: any) => ({
    alerts: upsertAlertas({ ...s, alerts: s.alerts.filter((a: any) => !alertaIdOf(a.id)) }, alertas),
  }));
}

/** `ids` do store; sem ids, marca todos. Alertas sem id da API só mudam localmente. */
export async function marcarAlertasLidos(ids?: string[]) {
  const daApi = ids?.map(alertaIdOf).filter((x): x is string => !!x);
  if (ids && !daApi?.length) return;
  await apiSend('POST', '/alertas/lidos', ids ? { ids: daApi } : { todos: true });
}

export async function tratarAlerta(alertId: string, motivo: string, obs?: string) {
  const id = alertaIdOf(alertId);
  if (!id) return;
  const alerta = await apiSend<Alerta>('POST', `/alertas/${id}/tratar`, { motivo, obs: obs || undefined });
  if (alerta) useStore.getState().patch((s: any) => ({ alerts: upsertAlertas(s, [alerta]) }));
}

/** Cartões do motorista de novo da API. Falha aqui não segura a reconexão: fica o que já estava e a próxima tenta de novo. */
async function recarregarMotoristas() {
  try { await syncMotoristas(); } catch { /* idem */ }
}

/** Mantém o stream aberto, reconectando com `since` = último evento visto (a API reenvia o que faltou). */
function runStream(signal: AbortSignal) {
  let since: string | null = null;
  let attempt = 0;
  const connect = async () => {
    while (!signal.aborted) {
      try {
        // reconexão: o que mudou enquanto caído vem da API, não do pub/sub — inclusive o cartão do motorista (o
        // "encerrou" perdido com o celular bloqueado deixava o nome do motorista no veículo já desligado)
        if (attempt > 0) await Promise.all([syncFrota(), syncAlertas(), syncComandos(), recarregarMotoristas()]);
        const qs = since ? `?since=${encodeURIComponent(since)}` : '';
        const r = await fetchOuErro(`${BASE}/monitoring/stream${qs}`, { headers: { Authorization: `Bearer ${getToken()}` }, signal });
        if (r.status === 401) { encerrarSessao(); throw new Error(MSG_SESSAO); }
        if (!r.ok || !r.body) throw erroHttp(r.status);
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
        const parse = createSseParser();
        attempt = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const data of parse(value)) {
            const m = JSON.parse(data) as RealtimeMessage;
            if (m.kind === 'evento' && (!since || m.ts > since)) since = m.ts;
            applyMessage(m);
            useLocalle.setState({ status: 'ok', ts: Date.now(), error: '' });
          }
        }
        throw new Error('Conexão de tempo real encerrada');
      } catch (e: any) {
        if (signal.aborted) return;
        useLocalle.setState({ status: 'erro', ts: Date.now(), error: mensagemDeErro(e) });
        if (!getToken()) return;
        await new Promise((res) => setTimeout(res, RECONNECT_MS[Math.min(attempt++, RECONNECT_MS.length - 1)]));
      }
    }
  };
  // app de volta à tela: com o celular bloqueado a conexão pode ficar pendurada (aberta, sem entregar nada e sem erro),
  // e aí a reconexão acima nunca roda — o cartão encerrado nesse meio-tempo vem da API ao voltar
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void recarregarMotoristas(); }, { signal });
  if (!since) since = new Date().toISOString(); // primeira conexão: o painel começa daqui, sem lotar o sino com o passado
  void connect();
}

// Percurso para o replay, no mesmo formato do histórico local: [ts, lat, lng, velocidade, ignição]
export async function fetchRoute(assetId: string, from: number, to: number) {
  const qs = `from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`;
  const rows = await apiGet<any[]>(`/monitoring/assets/${backendIdOf(assetId)}/history?${qs}`);
  return rows.filter((p) => p.valid).map((p) => [Date.parse(p.fixTime), +p.latitude, +p.longitude, Math.round(+p.speedKmh || 0), p.ignition == null ? null : p.ignition ? 1 : 0]);
}

// Remove do navegador tudo que veio do backend (veículos lc_, alertas al:lc:), sem tocar no que é local.
export function purgeLocalleData() {
  const fromApi = (id: any) => String(id || '').startsWith('lc_');
  useStore.getState().patch((s: any) => {
    if (!s.assets.some((a: any) => fromApi(a.id))) return {};
    const drop = (rec: Record<string, any>) => Object.fromEntries(Object.entries(rec || {}).filter(([k]) => !fromApi(k)));
    return {
      assets: s.assets.filter((a: any) => !fromApi(a.id)),
      vehicles: drop(s.vehicles),
      history: drop(s.history),
      alerts: s.alerts.filter((a: any) => !String(a.id).startsWith('al:lc:')),
    };
  });
}

const COMANDOS_SYNC_MS = 15_000;

export function useLocalleSync() {
  const email = useStore((s) => s.session?.email);
  const role = useStore((s) => s.session?.role);
  useEffect(() => {
    // sessão persistida no navegador sem token (aba nova, token expirado): volta para o login
    if (email && !getToken()) { useStore.getState().patch(() => ({ session: null })); return; }
    // só usuário de cliente tem frota; superadmin não tem client_id
    if (!email || role !== 'gestor') { purgeLocalleData(); useStore.getState().patch(() => ({ permissoes: null })); useLocalle.setState({ prontos: null }); return; }
    const ctrl = new AbortController();
    useLocalle.setState({ prontos: [] });
    // acessos antes dos módulos: módulo fora do contrato nem é pedido
    Promise.all([syncFrota(), syncCercas(), syncAlertas(), syncRegras(), syncAcessos()])
      .then(() => { marcarPronto('frota'); return syncModulos(); })
      .then(() => runStream(ctrl.signal))
      // a frota falhou e os módulos nem foram pedidos: nada mais vai chegar, então nenhuma tela fica "carregando"; o aviso
      // do topo (AvisoBackend) é quem diz que não carregou
      .catch((e) => { useLocalle.setState({ status: 'erro', ts: Date.now(), error: mensagemDeErro(e) }); marcarPronto('frota', ...MODULOS_SYNC); });
    // enquanto houver comando aguardando o rastreador, confere no backend (só consulta se houver pendente)
    const conferir = setInterval(() => void syncComandos().catch(() => { /* próxima volta tenta de novo */ }), COMANDOS_SYNC_MS);
    void syncComandos().catch(() => {});
    return () => { ctrl.abort(); clearInterval(conferir); };
  }, [email, role]);
}

/** Eventos de um veículo real no período, já no formato dos marcadores do Replay. */
export async function fetchEventos(assetId: string, from: number, to: number) {
  const qs = `from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}&assetId=${backendIdOf(assetId)}`;
  const rows = await apiGet<EventoApi[]>(`/monitoring/events?${qs}`);
  return rows.map(eventoToReplay).filter((e): e is NonNullable<typeof e> => !!e).sort((a, b) => a.ts - b.ts);
}

// ---------- relatórios (calculados na API sobre as posições do banco, com as funções de packages/shared) ----------
export const isRealAsset = (a: any) => String(a?.id || '').startsWith('lc_');
const MAX_IDS_NA_URL = 200; // acima disso pede a frota toda e filtra aqui (URL longa estoura limite de header)

/**
 * Busca `/reports/<rota>` para os veículos reais do escopo e devolve cada linha com o ativo do store em `a`.
 * Veículos fora do backend ficam de fora — a tela continua calculando esses localmente.
 */
export function useRelatorioApi<T extends { assetId: string }>(rota: string, params: Record<string, string | number | null | undefined>, scope: any[], enabled = true) {
  const reais = scope.filter(isRealAsset);
  const ids = reais.map((a) => backendIdOf(a.id));
  const chave = rota + JSON.stringify(params) + ids.join();
  const [st, setSt] = useState<{ rows: (T & { a: any })[]; loading: boolean; error: string }>({ rows: [], loading: false, error: '' });
  useEffect(() => {
    if (!enabled || !reais.length) { setSt({ rows: [], loading: false, error: '' }); return; }
    let vivo = true;
    setSt((s) => ({ ...s, loading: true, error: '' }));
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') qs.set(k, String(v));
    if (ids.length <= MAX_IDS_NA_URL) qs.set('assetIds', ids.join(','));
    const porId = new Map(reais.map((a) => [backendIdOf(a.id), a]));
    apiGet<T[]>(`/reports/${rota}?${qs}`)
      .then((rows) => vivo && setSt({ rows: rows.filter((r) => porId.has(r.assetId)).map((r) => ({ ...r, a: porId.get(r.assetId) })), loading: false, error: '' }))
      .catch((e) => vivo && setSt({ rows: [], loading: false, error: mensagemDeErro(e) }));
    return () => { vivo = false; };
  }, [chave, enabled]);
  return st;
}

// ---------- link temporário de localização (token validado no backend; abre em qualquer navegador) ----------
interface LinkApi { id: string; assetId: string; destinatario: string | null; criadoPor: string | null; criadoEm: string; expiraEm: string; revogadoEm: string | null; aberturas: string[]; token?: string }

/** Formato que o modal de compartilhar já usa; `token` só existe logo após criar (o backend guarda o hash). */
const linkToShare = (l: LinkApi) => ({
  id: l.id, token: l.token, assetId: assetIdFor(l.assetId), to: l.destinatario || '', by: l.criadoPor || '',
  createdAt: Date.parse(l.criadoEm), expiresAt: Date.parse(l.expiraEm), revokedAt: l.revogadoEm ? Date.parse(l.revogadoEm) : undefined,
  opens: l.aberturas.map((t) => Date.parse(t)),
});

export async function criarLink(assetId: string, duracaoMs: number, destinatario: string) {
  return linkToShare(await apiSend<LinkApi>('POST', '/links-localizacao', { assetId: backendIdOf(assetId), duracaoMs, destinatario: destinatario.trim() || undefined }));
}
export async function listarLinks(assetId: string) {
  return (await apiGet<LinkApi[]>(`/links-localizacao?assetId=${backendIdOf(assetId)}`)).map(linkToShare);
}
export const revogarLink = (id: string) => apiSend('POST', `/links-localizacao/${id}/revogar`);

export interface LinkPublico { placa: string; expiraEm: string; posicao: { lat: number; lon: number; fixTime: string; speedKmh: number | null; ignition: boolean | null } | null }
/** Página pública: sem login. `abertura` = primeiro carregamento (conta como abertura para quem criou o link). */
export async function abrirLinkPublico(token: string, abertura: boolean): Promise<LinkPublico | { motivo: 'expirado' | 'revogado' | 'invalido' }> {
  const r = await fetchOuErro(`${BASE}/publico/localizacao/${encodeURIComponent(token)}${abertura ? '?abertura=1' : ''}`);
  if (r.status === 410) return { motivo: (await r.json().catch(() => null))?.motivo === 'revogado' ? 'revogado' : 'expirado' };
  if (r.status === 404 || r.status === 400) return { motivo: 'invalido' };
  if (!r.ok) throw erroHttp(r.status);
  return r.json();
}


// ---------- módulos de cadastro/operação que saíram do navegador (apps/api/src/<modulo>) ----------
// Mesmo desenho de cercas/regras: a coleção do store é a leitura (as telas continuam iguais), toda
// escrita vai à API e recarrega a coleção. Mapeamento em localleModulos.ts. Veículos fora do backend (id sem
// "lc_") não existem no backend: a API recusa com 400 e a tela mostra a mensagem.
const DIA = 86_400_000;
const desde = (dias: number) => `de=${new Date(Date.now() - dias * DIA).toISOString()}`;
const patch = (fn: (s: any) => any) => useStore.getState().patch(fn);

export async function syncMotoristas() {
  const [motoristas, assets, vinculos, leitores] = await Promise.all([
    apiGet<any[]>('/motoristas?incluirInativos=true'), apiGet<any[]>('/assets?incluirInativos=true'), apiGet<any[]>('/motoristas/vinculos'),
    apiGet<string[]>('/motoristas/leitores'),
  ]);
  const fixo = new Map(assets.map((a) => [assetIdFor(a.id), a.motorista_id || '']));
  patch((s) => {
    // identificação pelo rastreador (iButton/RFID): histórico da API, últimos 30 dias + os vigentes
    const novo = { ...s, driverLinks: M.mesclarVinculos(s.driverLinks, vinculos), leitorCartao: leitores.map(assetIdFor) };
    return {
      driverLinks: novo.driverLinks,
      leitorCartao: novo.leitorCartao,
      drivers: motoristas.map(M.motoristaToDriver).filter((d) => d.active),
      // desativados ficam fora das telas operacionais; só a lista de motoristas mostra, para reativar
      driversInativos: motoristas.map(M.motoristaToDriver).filter((d) => !d.active),
      // motorista atual = o do cartão no veículo com leitor (sem cartão, nenhum), o da ficha nos demais
      assets: s.assets.map((a: any) => (fixo.has(a.id) ? { ...a, driverId: motoristaDoAtivo(novo, a.id, fixo.get(a.id)!) } : a)),
    };
  });
}
export async function salvarMotorista(d: any) {
  const salvo = await apiSend<any>(d.id ? 'PATCH' : 'POST', d.id ? `/motoristas/${d.id}` : '/motoristas', M.driverToMotoristaBody(d));
  await syncMotoristas();
  return M.motoristaToDriver(salvo);
}
export async function desativarMotorista(id: string) { await apiSend('POST', `/motoristas/${id}/desativar`); await syncMotoristas(); }
export async function reativarMotorista(id: string) { await apiSend('POST', `/motoristas/${id}/reativar`); await syncMotoristas(); }
/** Motorista do cadastro do veículo (origem "escala"): grava no ativo real; os vínculos por origem continuam locais. */
export async function definirMotoristaDoAtivo(assetId: string, driverId: string) {
  await apiSend('PATCH', `/assets/${backendIdOf(assetId)}`, { motoristaId: driverId || null });
  await syncMotoristas();
}

export async function syncGrupos() {
  const grupos = (await apiGet<any[]>('/grupos')).map(M.grupoToGroup);
  const porAtivo = M.groupIdsByAsset(grupos);
  patch((s) => ({
    groups: grupos,
    assets: s.assets.map((a: any) => (isRealAsset(a) ? { ...a, groupIds: porAtivo[a.id] || [] } : a)),
  }));
}
export async function salvarGrupo(g: { id?: string; name: string }) {
  const salvo = await apiSend<{ id: string }>(g.id ? 'PUT' : 'POST', g.id ? `/grupos/${g.id}` : '/grupos', { name: g.name });
  await syncGrupos();
  return salvo.id;
}
export async function removerGrupo(id: string) { await apiSend('DELETE', `/grupos/${id}`); await syncGrupos(); }
export async function definirAtivosDoGrupo(id: string, assetIds: string[]) {
  await apiSend('PUT', `/grupos/${id}/ativos`, { assetIds: assetIds.filter((a) => isRealAsset({ id: a })).map(backendIdOf) });
  await syncGrupos();
}
/** Grupos marcados na ficha do ativo: o vínculo mora no grupo, então só os grupos que ganharam ou perderam o ativo são regravados. */
export async function definirGruposDoAtivo(assetId: string, groupIds: string[]) {
  await definirGruposEmLote({ [assetId]: groupIds });
}
/** Vários ativos de uma vez (importação): uma gravação por grupo alterado, não uma por ativo. */
export async function definirGruposEmLote(porAtivo: Record<string, string[]>) {
  const grupos = useStore.getState().groups.filter((g: any) => UUID.test(g.id));
  let mudou = 0;
  for (const g of grupos) {
    const ids = new Set<string>(g.assetIds);
    for (const [assetId, groupIds] of Object.entries(porAtivo)) { if (groupIds.includes(g.id)) ids.add(assetId); else ids.delete(assetId); }
    if (ids.size === g.assetIds.length && g.assetIds.every((x: string) => ids.has(x))) continue;
    await apiSend('PUT', `/grupos/${g.id}/ativos`, { assetIds: [...ids].filter((a) => isRealAsset({ id: a })).map(backendIdOf) });
    mudou++;
  }
  if (mudou) await syncGrupos();
}

// ---------- ficha do ativo (assets.dados), operações e empresa: cadastro que ficava só no navegador ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fold = (x: string) => x.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Grava a ficha e a operação do ativo real como estão no store (chamar depois do upsert local). */
export async function salvarFichaAtivo(assetId: string) {
  const a = useStore.getState().assets.find((x: any) => x.id === assetId);
  if (!a || !isRealAsset(a)) return;
  await apiSend('PATCH', `/assets/${backendIdOf(assetId)}`, { dados: M.fichaDoAtivo(a), operacaoId: UUID.test(a.operationId || '') ? a.operationId : null, modeloId: UUID.test(a.modeloId || '') ? a.modeloId : null });
}

/**
 * Cadastro dos ativos (todos, inclusive vendidos/baixados, que o mapa não traz). Ativo sem ficha na API mas com
 * cadastro no navegador (feito antes de a ficha ir para a API) é enviado agora, uma vez, para não se perder.
 */
export async function syncCadastroAtivos() {
  const rows = await apiGet<any[]>('/assets?incluirInativos=true');
  const antes: Record<string, any> = Object.fromEntries(useStore.getState().assets.map((a: any) => [a.id, a]));
  const migrar = rows.filter((r) => !Object.keys(r.dados || {}).length && M.temFicha(antes[assetIdFor(r.id)])).map((r) => assetIdFor(r.id));
  patch((s) => {
    const assets = [...s.assets];
    for (const r of rows) {
      const id = assetIdFor(r.id);
      const i = assets.findIndex((x: any) => x.id === id);
      const a = M.ativoDaApi(r, i >= 0 ? assets[i] : undefined, s.catalogoAtivos);
      if (i >= 0) assets[i] = a; else assets.push(a);
    }
    return { assets };
  });
  for (const id of migrar) await salvarFichaAtivo(id).catch((e) => console.warn('[localle] ficha do ativo não migrada', id, mensagemDeErro(e)));
}

/** Operações da API; as criadas só no navegador são enviadas (casando pelo nome) e os ativos passam a apontar para a da API. */
export async function syncOperacoes() {
  const ops = await apiGet<any[]>('/operacoes');
  const st = useStore.getState();
  const locais = (st.operations || []).filter((o: any) => !UUID.test(o.id));
  const troca: Record<string, string> = {};
  for (const o of locais) {
    let alvo = ops.find((x) => fold(x.nome) === fold(o.name));
    if (!alvo) {
      try { alvo = await apiSend<any>('POST', '/operacoes', { nome: o.name, metaKml: st.fuelGoals?.operations?.[o.id] || null }); ops.push(alvo); }
      catch (e) { console.warn('[localle] operação não migrada', o.name, mensagemDeErro(e)); continue; }
    }
    troca[o.id] = alvo.id;
  }
  patch((s) => ({
    // a que não pôde ir para a API (sem permissão) continua na tela
    operations: [...ops.map(M.operacaoToOperation), ...(s.operations || []).filter((o: any) => !UUID.test(o.id) && !troca[o.id])],
    assets: s.assets.map((a: any) => (troca[a.operationId] ? { ...a, operationId: troca[a.operationId] } : a)),
    fuelGoals: { ...(s.fuelGoals || {}), operations: { ...Object.fromEntries(Object.entries(s.fuelGoals?.operations || {}).filter(([k]) => !UUID.test(k) && !troca[k])), ...Object.fromEntries(ops.filter((o) => o.metaKml).map((o) => [o.id, o.metaKml])) } },
  }));
  // ativos reais que apontavam para a operação local passam a apontar para a da API
  const novos = new Set(Object.values(troca));
  const trocados = useStore.getState().assets.filter((a: any) => isRealAsset(a) && novos.has(a.operationId));
  for (const a of trocados) await salvarFichaAtivo(a.id).catch((e) => console.warn('[localle] operação do ativo não migrada', a.id, mensagemDeErro(e)));
}
export async function salvarOperacao(o: { id?: string; name: string; metaKml?: number | null }) {
  await apiSend(o.id ? 'PUT' : 'POST', o.id ? `/operacoes/${o.id}` : '/operacoes', { nome: o.name, metaKml: o.metaKml || null });
  await syncOperacoes();
}
export async function removerOperacao(id: string) { await apiSend('DELETE', `/operacoes/${id}`); await syncOperacoes(); }

// ---------- marcas, modelos e tipos do cadastro de ativos (apps/api/src/catalogo-ativos) ----------
export async function syncCatalogoAtivos() {
  const c = await apiGet<CatalogoAtivos>('/catalogo-ativos');
  patch(() => ({ catalogoAtivos: c }));
}
/** Cria na lista; nome que já existe com outra grafia (409) devolve o existente em vez de erro. */
async function criarNoCatalogo<T>(path: string, body: unknown): Promise<T> {
  try {
    const r = await apiSend<T>('POST', path, body);
    await syncCatalogoAtivos();
    return r;
  } catch (e: any) {
    // criado por outra pessoa com outra grafia: a lista daqui pode não ter ainda
    if (e?.status === 409 && e.dados?.repetido) { await syncCatalogoAtivos(); return e.dados.repetido as T; }
    throw e;
  }
}
export const criarMarca = (nome: string) => criarNoCatalogo<{ id: string; nome: string }>('/catalogo-ativos/marcas', { nome });
export const criarModelo = (marcaId: string, nome: string) => criarNoCatalogo<{ id: string; nome: string }>('/catalogo-ativos/modelos', { marcaId, nome });
/** Renomear corrige a grafia em todos os ativos que apontam para a marca/modelo (a ficha mostra o nome da lista). */
export async function renomearNoCatalogo(lista: 'marcas' | 'modelos', id: string, nome: string) {
  await apiSend('PUT', `/catalogo-ativos/${lista}/${id}`, { nome });
  await syncCatalogoAtivos();
  await syncCadastroAtivos();
}
/** Cadastro de modelos: exclui (a API recusa com veículo ligado) e define os veículos do modelo. */
export async function removerModeloVeiculo(id: string) {
  await apiSend('DELETE', `/catalogo-ativos/modelos/${id}`);
  await syncCatalogoAtivos();
}
export async function definirVeiculosDoModelo(id: string, assetIds: string[]) {
  await apiSend('PUT', `/catalogo-ativos/modelos/${id}/ativos`, { assetIds: assetIds.filter((a) => isRealAsset({ id: a })).map(backendIdOf) });
  await syncCadastroAtivos();
}
export async function salvarTipoAtivo(t: { id?: string; nome: string; base: string; padrao?: string | null; icone?: string | null }) {
  await apiSend(t.id ? 'PUT' : 'POST', t.id ? `/catalogo-ativos/tipos/${t.id}` : '/catalogo-ativos/tipos', { nome: t.nome, base: t.base, padrao: t.padrao || null, icone: t.icone || null });
  await syncCatalogoAtivos();
}

/** Empregador do espelho de ponto (jornada). O que estava só no navegador vai para a API na primeira carga. */
export async function syncEmpresa() {
  const e = await apiGet<{ razaoSocial: string | null; cnpj: string | null; endereco: string | null }>('/empresa');
  const cfg = useStore.getState().journeyCfg || {};
  if (!e.razaoSocial && !e.cnpj && !e.endereco && (cfg.companyName || cfg.companyCnpj || cfg.companyAddress)) {
    await salvarEmpresa({ companyName: cfg.companyName, companyCnpj: cfg.companyCnpj, companyAddress: cfg.companyAddress }).catch((err) => console.warn('[localle] dados do empregador não migrados', mensagemDeErro(err)));
    return;
  }
  patch((s) => ({ journeyCfg: { ...(s.journeyCfg || {}), companyName: e.razaoSocial || undefined, companyCnpj: e.cnpj || '', companyAddress: e.endereco || '' } }));
}
export async function salvarEmpresa(c: { companyName?: string; companyCnpj?: string; companyAddress?: string }) {
  await apiSend('PUT', '/empresa', { razaoSocial: c.companyName || null, cnpj: c.companyCnpj || null, endereco: c.companyAddress || null });
}

export async function syncJornada() {
  const marcacoes = await apiGet<any[]>(`/jornada/marcacoes?${desde(90)}`);
  patch(() => ({ journey: marcacoes.map(M.marcacaoToMark) }));
}
export async function registrarMarcacao(m: any) { await apiSend('POST', '/jornada/marcacoes', M.markToMarcacaoBody(m)); await syncJornada(); }
export async function removerMarcacao(id: string) { await apiSend('DELETE', `/jornada/marcacoes/${id}`); await syncJornada(); }

export async function syncMultas() {
  const multas = await apiGet<any[]>('/multas');
  patch(() => ({ fines: multas.map(M.multaToFine) }));
}
export async function salvarMulta(f: any) {
  await apiSend(f.id ? 'PUT' : 'POST', f.id ? `/multas/${f.id}` : '/multas', M.fineToMultaBody(f));
  await syncMultas();
}
export async function indicarCondutor(id: string, driverId: string) { await apiSend('POST', `/multas/${id}/indicar`, { motoristaId: driverId }); await syncMultas(); }

// ---------- pneus (apps/api/src/pneus): estado + movimentações; a tela lê `tires` no formato de packages/shared/pneus ----------
export async function syncPneus() {
  const [pneus, movimentos] = await Promise.all([apiGet<any[]>('/pneus'), apiGet<any[]>('/pneus/movimentos')]);
  const porPneu = new Map<string, any[]>();
  for (const m of movimentos) porPneu.set(m.pneu_id, [...(porPneu.get(m.pneu_id) || []), m]);
  guardarPneusDoNavegador();
  patch(() => ({ tires: pneus.map((p) => M.pneuDaApi(p, porPneu.get(p.id) || [])) }));
}
// Antes de 18/11/2026 os pneus ficavam só no navegador (id local, não uuid). A primeira carga da API os substitui;
// guarda uma cópia para poderem ser recadastrados, sem sobrescrever uma cópia anterior.
const PNEUS_LOCAIS_KEY = 'localle-pneus-do-navegador';
function guardarPneusDoNavegador() {
  const locais = (useStore.getState().tires || []).filter((t: any) => !/^[0-9a-f-]{36}$/i.test(String(t.id)));
  if (!locais.length) return;
  try { if (!localStorage.getItem(PNEUS_LOCAIS_KEY)) localStorage.setItem(PNEUS_LOCAIS_KEY, JSON.stringify(locais)); } catch { /* sem armazenamento */ }
}
export async function cadastrarPneu(f: any) { await apiSend('POST', '/pneus', M.pneuNovoBody(f)); await syncPneus(); }
/** Uma ou mais movimentações em sequência (ex.: retirada e envio à recapadora); recarrega mesmo se uma falhar no meio. */
export async function movimentarPneus(itens: { id: string; tipo: string; assetId?: string; posicao?: string; kmVeiculo?: number | null; sulcoMm?: number; custo?: number; obs?: string; troca?: boolean; dados?: Record<string, string> }[]) {
  try {
    for (const { id, assetId, ...m } of itens) await apiSend('POST', `/pneus/${id}/movimentos`, { ...m, ...(assetId ? { assetId: backendIdOf(assetId) } : {}) });
  } finally {
    await syncPneus();
  }
}

export async function syncAbastecimentos() {
  const rows = await apiGet<any[]>(`/abastecimentos?${desde(2 * 366)}`);
  patch(() => ({ fuelings: rows.map(M.abastecimentoToFueling) }));
}
export async function salvarAbastecimento(f: any) {
  await apiSend(f.id ? 'PUT' : 'POST', f.id ? `/abastecimentos/${f.id}` : '/abastecimentos', M.fuelingToAbastecimentoBody(f));
  await syncAbastecimentos();
  await atualizarOdometros();
}
export async function removerAbastecimento(id: string) { await apiSend('DELETE', `/abastecimentos/${id}`); await syncAbastecimentos(); await atualizarOdometros(); }

export async function syncManutencao() {
  const [planos, os, itens, situacao] = await Promise.all([
    apiGet<any[]>('/manutencao/planos'), apiGet<any[]>('/manutencao/os'), apiGet<any[]>('/manutencao/itens'), apiGet<any[]>('/manutencao/situacao'), syncOdometros(),
  ]);
  patch(() => ({ plans: planos.map(M.planoToPlan), workOrders: os.map(M.osToWorkOrder), maintItems: itens.map(M.itemDaApi), maintStatus: situacao.map(M.situacaoDaApi) }));
}
export async function salvarPlano(p: any) {
  await apiSend(p.id ? 'PUT' : 'POST', p.id ? `/manutencao/planos/${p.id}` : '/manutencao/planos', M.planToPlanoBody(p));
  await syncManutencao();
}
export async function removerPlano(id: string) { await apiSend('DELETE', `/manutencao/planos/${id}`); await syncManutencao(); }
export async function salvarItemManutencao(i: any) {
  const r = await apiSend<any>(i.id ? 'PUT' : 'POST', i.id ? `/manutencao/itens/${i.id}` : '/manutencao/itens', M.itemParaApi(i));
  await syncManutencao();
  return M.itemDaApi(r);
}
export async function removerItemManutencao(id: string) { await apiSend('DELETE', `/manutencao/itens/${id}`); await syncManutencao(); }
/** Devolve a OS no formato da tela (com o id/número gerados pelo backend quando é nova). */
export async function salvarOs(w: any) {
  const salvo = await apiSend<any>(w.id ? 'PUT' : 'POST', w.id ? `/manutencao/os/${w.id}` : '/manutencao/os', M.workOrderToOsBody(w));
  await syncManutencao();
  return M.osToWorkOrder(salvo);
}

/** OS preventivas dos marcos vencidos ou próximos: o servidor decide e abre (com os itens previstos do marco). */
export async function gerarPreventivas(): Promise<number> {
  const r = await apiSend<{ geradas: number }>('POST', '/manutencao/preventivas', {});
  if (r.geradas) await syncManutencao();
  return r.geradas;
}

export async function syncChecklist() {
  const [modelos, respostas] = await Promise.all([apiGet<any[]>('/checklist/modelos'), apiGet<any[]>(`/checklist/respostas?${desde(180)}`)]);
  patch(() => ({ checklistTemplates: modelos.map(M.modeloToTemplate), checklistResponses: respostas.map(M.respostaToResponse) }));
}
export async function salvarModeloChecklist(t: any) {
  await apiSend(t.id ? 'PUT' : 'POST', t.id ? `/checklist/modelos/${t.id}` : '/checklist/modelos', M.templateToModeloBody(t));
  await syncChecklist();
}
export async function removerModeloChecklist(id: string) { await apiSend('DELETE', `/checklist/modelos/${id}`); await syncChecklist(); }
export async function responderChecklist(r: any) {
  const motoristas = new Set<string>(useStore.getState().drivers.map((d: any) => d.id));
  await apiSend('POST', '/checklist/respostas', M.responseToRespostaBody(r, motoristas));
  await syncChecklist();
  await atualizarOdometros();
}

export async function syncRanking() {
  const [tipos, eventos, settings] = await Promise.all([apiGet<any[]>('/ranking/matriz'), apiGet<any[]>(`/ranking/eventos?${desde(366)}`), apiGet<any[]>('/settings')]);
  const v = (k: string) => settings.find((x) => x.key === k)?.value;
  patch(() => ({ events: eventos.map(M.eventoRankingToEvent), rankCfg: M.tiposToRankCfg(tipos, Number(v('ranking.limite_pontos') ?? 100), String(v('ranking.periodo_limite') ?? 'mes')), customEventTypes: [] }));
}
// o limite de pontos e o período moram no Setup do gestor (ranking.limite_pontos/periodo_limite); aqui só a matriz
export async function salvarMatrizRanking(tipos: any[]) {
  for (const t of tipos) await apiSend('PUT', `/ranking/matriz/${t.code}`, M.tipoToMatrizBody(t));
  await syncRanking();
}
export async function lancarEventoRanking(e: any) { await apiSend('POST', '/ranking/eventos', M.eventToEventoRankingBody(e)); await syncRanking(); }
export async function removerEventoRanking(id: string) { await apiSend('DELETE', `/ranking/eventos/${id}`); await syncRanking(); }

export async function syncViagens() {
  const [matrizes, viagens] = await Promise.all([apiGet<any[]>('/viagens/matrizes'), apiGet<any[]>('/viagens')]);
  patch(() => ({ matrices: matrizes.map(M.matrizToMatrix), trips: viagens.map(M.viagemToTrip) }));
}
export async function salvarMatrizViagem(m: any) {
  await apiSend(m.id ? 'PUT' : 'POST', m.id ? `/viagens/matrizes/${m.id}` : '/viagens/matrizes', M.matrixToMatrizBody(m));
  await syncViagens();
}
export async function removerMatrizViagem(id: string) { await apiSend('DELETE', `/viagens/matrizes/${id}`); await syncViagens(); }
export async function criarViagem(t: any) { await apiSend('POST', '/viagens', M.tripToViagemBody(t)); await syncViagens(); }
/** Portaria: viagem de pátio criada e já iniciada (o backend exige a etapa `iniciada` para ficar em andamento). */
export async function criarViagemPatio(t: any, origem: string) {
  const v = await apiSend<any>('POST', '/viagens', M.tripToViagemBody({ ...t, type: 'patio' }));
  await apiSend('POST', `/viagens/${v.id}/etapa`, { etapa: 'iniciada', origem });
  await syncViagens();
}
export async function etapaViagem(id: string, etapa: 'iniciada' | 'carregada' | 'descarregada' | 'encerrada', origem?: string) {
  await apiSend('POST', `/viagens/${id}/etapa`, { etapa, origem });
  await syncViagens();
}
export async function cancelarViagem(id: string) { await apiSend('POST', `/viagens/${id}/cancelar`); await syncViagens(); }

/** Carga inicial de todos os módulos depois do login (cada um independente: um erro não derruba os outros). */
const MODULOS_SYNC = ['motoristas', 'grupos', 'cadastro', 'empresa', 'jornada', 'multas', 'combustível', 'manutenção', 'checklist', 'ranking', 'viagens'];
// módulo do contrato de cada carga; módulo fora do contrato não é pedido (a API responderia 403)
const MODULO_DA_CARGA: Record<string, string> = { jornada: 'jornada', multas: 'multas', 'combustível': 'combustivel', 'manutenção': 'manutencao', checklist: 'checklist', ranking: 'ranking', viagens: 'viagens', pneus: 'pneus' };

/**
 * Módulos e páginas do contrato do cliente (GET /auth/acessos) viram o `revenda.modules` que menu e rotas já leem.
 * Substitui o mapa inteiro: nada do que ficou salvo no navegador (ou de outro cliente) sobrevive. Sem contrato, tudo ligado.
 */
export async function syncAcessos() {
  const a = await apiGet<{ modules: string[] | null; blockedPages: string[]; permissoes?: string[]; precisaEmail?: boolean; conta?: { email: string | null; usuario: string | null } }>('/auth/acessos');
  const modules: Record<string, boolean> = Object.fromEntries(MODULES.map((m) => [m.key, !a.modules || a.modules.includes(m.key)]));
  for (const p of a.blockedPages) modules[p] = false;
  patch((s) => ({ revenda: { ...s.revenda, modules }, permissoes: a.permissoes ?? null, precisaEmail: !!a.precisaEmail, conta: a.conta ?? null }));
}

export async function syncModulos() {
  // fora do contrato ou sem a permissão de ver no perfil: não é pedido (a API responderia 403)
  const { revenda, permissoes } = useStore.getState();
  const contratado = (nome: string) => !MODULO_DA_CARGA[nome] || (!!revenda.modules[MODULO_DA_CARGA[nome]] && rotaPermitida(permissoes, '', MODULO_DA_CARGA[nome]));
  const todas: [string, () => Promise<unknown>][] = [
    // operações e listas de marca/modelo antes da ficha: o ativo aponta para elas já com o id da API
    ['motoristas', syncMotoristas], ['grupos', syncGrupos], ['cadastro', () => syncOperacoes().then(syncCatalogoAtivos).then(syncCadastroAtivos).then(syncOdometros)], ['empresa', syncEmpresa], ['jornada', syncJornada], ['multas', syncMultas], ['combustível', syncAbastecimentos],
    ['manutenção', syncManutencao], ['checklist', syncChecklist], ['ranking', syncRanking], ['viagens', syncViagens], ['pneus', syncPneus],
  ];
  const partes = todas.filter(([nome]) => contratado(nome));
  marcarPronto(...todas.filter(([nome]) => !contratado(nome)).map(([nome]) => nome));
  const r = await Promise.allSettled(partes.map(([nome, f]) => f().finally(() => marcarPronto(nome))));
  const falhas = r.map((x, i) => (x.status === 'rejected' ? { nome: partes[i][0], motivo: mensagemDeErro(x.reason) } : null)).filter((x): x is { nome: string; motivo: string } => !!x);
  // depois dos grupos (a meta de combustível tem camada de grupo)
  try { await syncParametros(); } catch (e) { falhas.push({ nome: 'parâmetros do Setup', motivo: mensagemDeErro(e) }); }
  // a tela mostra "não carregou: motoristas, multas" com botão de tentar de novo; a lista vazia não pode passar por "sem dados"
  useLocalle.setState({ modulosFalhos: falhas.map((f) => f.nome), error: falhas.length ? falhas[0].motivo : '' });
}


// ---------- comandos ao rastreador (apps/api/src/comandos): bloqueio, desbloqueio e pedido de posição ----------
// O modal de comandos usa o modelo local (`commands` no store, status por veículo). Para o
// veículo real do nosso backend, o envio vai a POST /comandos[/bloqueio]; o estado final chega pelo tempo
// real (`comando_status`) — `expirado`/`cancelado` nunca viram "veículo liberado" (§ 4.6 da integração).
const TIPO_POR_KIND: Record<string, 'engineStop' | 'engineResume' | 'positionSingle'> = { bloqueio: 'engineStop', desbloqueio: 'engineResume', posicao: 'positionSingle' };
// vocabulário do modal: 'enviado' = ainda aguardando o rastreador (o toast segue esperando); 'pendente' = sem comunicação
const STATUS_TELA: Record<string, string> = { solicitado: 'enviado', enviado: 'enviado', aguardando: 'enviado', respondido: 'respondido', confirmado: 'confirmado', recusado: 'recusado', falhou: 'falhou', expirado: 'expirado', cancelado: 'cancelado' };

// O id do comando no backend fica na própria entrada do modal (`backend[assetId]`), que é persistida: recarregar a
// página ou perder uma mensagem do tempo real não deixa mais o comando preso em "aguardando" (sprint 28/10/2026, bug 1).
function aplicarComandoStatus(s: any, c: { id: string; assetId: string; tipo: string; status: string }) {
  const cmd = s.commands.find((x: any) => x.backend && Object.values(x.backend).includes(c.id));
  const assetId = cmd ? Object.keys(cmd.backend).find((k) => cmd.backend[k] === c.id)! : assetIdFor(c.assetId);
  const vehicles = { ...s.vehicles };
  // só a confirmação do aparelho muda o estado mostrado; e mesmo ela é "confirmado segundo o protocolo", não prova física
  if (c.status === 'confirmado' && vehicles[assetId] && (c.tipo === 'engineStop' || c.tipo === 'engineResume')) {
    vehicles[assetId] = { ...vehicles[assetId], blocked: c.tipo === 'engineStop' };
  }
  const commands = cmd ? s.commands.map((x: any) => (x.id === cmd.id ? { ...x, status: { ...x.status, [assetId]: STATUS_TELA[c.status] || c.status } } : x)) : s.commands;
  return { vehicles, commands };
}

const aguardandoNoBackend = (s: any) => s.commands.some((c: any) => c.backend && Object.keys(c.backend).some((aid) => c.status?.[aid] === 'enviado'));

/** Estado atual dos comandos no backend: cobre a confirmação que chegou antes da resposta do envio ou com o tempo real caído. */
export async function syncComandos() {
  if (!aguardandoNoBackend(useStore.getState())) return;
  const lista = await apiGet<{ id: string; assetId: string; tipo: string; status: string }[]>('/comandos');
  useStore.getState().patch((s: any) => {
    const conhecidos = new Set(s.commands.flatMap((c: any) => Object.values(c.backend || {})));
    // a API devolve do mais novo para o mais antigo; aplica na ordem em que aconteceram (o último bloqueio/desbloqueio vence)
    return lista.filter((c) => conhecidos.has(c.id)).reverse().reduce((acc: any, c) => ({ ...acc, ...aplicarComandoStatus({ ...s, ...acc }, c) }), {});
  });
}

/** Kind do catálogo da tela → tipo do backend; `null` = comando que o Traccar ainda não cobre por aqui. */
/** Tipos que o rastreador do ativo aceita (perguntado ao Traccar) e se está conectado; a tela só oferece esses. */
export const capacidadesComando = (assetId: string) => apiGet<{ tipos: string[]; online: boolean | null }>(`/comandos/capacidades?assetId=${backendIdOf(assetId)}`);

export const tipoComandoLocalle = (kind: string, payload?: string) => TIPO_POR_KIND[kind] ?? (payload === 'WHERE#' ? 'positionSingle' : null);

export async function enviarComandoLocalle(cmdId: string, assetId: string, kind: string, payload: string, motivo: string) {
  const setStatus = (status: string) => useStore.getState().patch((s: any) => ({ commands: s.commands.map((c: any) => (c.id === cmdId ? { ...c, status: { ...c.status, [assetId]: status } } : c)) }));
  const tipo = tipoComandoLocalle(kind, payload);
  if (!tipo) { setStatus('nao_suportado'); return; }
  try {
    const fisico = tipo === 'engineStop' || tipo === 'engineResume';
    const c = await apiSend<{ id: string; status: string; tipo: string; assetId: string }>('POST', fisico ? '/comandos/bloqueio' : '/comandos', { assetId: backendIdOf(assetId), tipo, motivo });
    useStore.getState().patch((s: any) => ({ commands: s.commands.map((x: any) => (x.id === cmdId ? { ...x, backend: { ...x.backend, [assetId]: c.id } } : x)) }));
    setStatus(STATUS_TELA[c.status] || c.status);
  } catch (e: any) {
    setStatus('falhou');
    throw e;
  }
}


/** Valor vigente de um parâmetro do Setup para o cliente logado (GET /settings é liberado a qualquer papel). */
export async function lerParametro(key: string): Promise<number | string | undefined> {
  return (await apiGet<{ key: string; value: number | string }[]>('/settings')).find((x) => x.key === key)?.value;
}

// ---------- parâmetros do Setup do gestor → o que as telas calculam ----------
// O backend já resolve estes valores pelo Setup (espelho de ponto, ranking, pneus); as telas calculavam com uma cópia no
// navegador (journeyCfg, tireCfg, fuelGoals) editada nas abas de cada módulo, e as duas podiam divergir. Agora a cópia é
// só reflexo do Setup (camadas empresa e grupo): editar é no Setup (pages/Setup.tsx), que chama isto ao salvar.
const JORNADA_SETUP: Record<string, string> = {
  baseH: 'jornada.base_diaria_h', maxExtra: 'jornada.extras_max_h', mealH: 'jornada.refeicao_min_h', interH: 'jornada.interjornada_min_h',
  weeklyH: 'jornada.descanso_semanal_min_h', contCargasH: 'jornada.direcao_continua_cargas_h', contPassageirosH: 'jornada.direcao_continua_passageiros_h',
};
const PNEUS_SETUP: Record<string, string> = { warn: 'pneus.sulco_alerta_mm', removal: 'pneus.sulco_retirada_mm', recapCost: 'pneus.custo_recapagem_padrao', maxLives: 'pneus.vidas_padrao' };
const numeros = (ps: { key: string; value: number | string }[], mapa: Record<string, string>) =>
  Object.fromEntries(Object.entries(mapa).map(([campo, key]) => [campo, Number(ps.find((p) => p.key === key)?.value)]).filter(([, v]) => Number.isFinite(v)));
export async function syncParametros() {
  const ps = await apiGet<SetupParametro[]>('/settings');
  const val = (key: string) => { const v = Number(ps.find((p) => p.key === key)?.value); return Number.isFinite(v) ? v : undefined; };
  // meta de consumo por grupo: só o que foi definido no próprio grupo; o resto herda a da empresa
  const grupos = useStore.getState().groups.filter((g: any) => /^[0-9a-f-]{36}$/i.test(g.id));
  const metasGrupo = await Promise.all(grupos.map((g: any) => apiGet<SetupParametro[]>(`/settings${grupoQs(g.id)}`)
    .then((l) => { const m = l.find((p) => p.key === 'combustivel.meta_kml'); return m?.origin === 'grupo' ? [g.id, Number(m.value)] as const : null; })
    .catch(() => null)));
  useStore.getState().patch((st: any) => {
    const fg = st.fuelGoals || { company: {}, operations: {}, groups: {} };
    return {
      journeyCfg: { ...(st.journeyCfg || {}), ...numeros(ps, JORNADA_SETUP) },
      tireCfg: { ...(st.tireCfg || {}), ...numeros(ps, PNEUS_SETUP) },
      rankCfg: { ...(st.rankCfg || {}), limit: val('ranking.limite_pontos') ?? st.rankCfg?.limit, limitPeriod: String(ps.find((p) => p.key === 'ranking.periodo_limite')?.value ?? st.rankCfg?.limitPeriod ?? 'mes') },
      fuelGoals: { ...fg, company: { ...fg.company, kml: val('combustivel.meta_kml') ?? fg.company?.kml, budget: val('combustivel.orcamento_mensal') ?? fg.company?.budget }, groups: Object.fromEntries(metasGrupo.filter(Boolean) as [string, number][]) },
    };
  });
}

// ---------- Setup (GET/PUT/DELETE /settings): registro central de parâmetros da API ----------
export interface SetupParametro {
  key: string; modulo: string; label: string; type: 'number' | 'boolean' | 'option'; options?: string[]; min: number; max: number;
  porGrupo: boolean; legal?: { limite: number; endurece: 'up' | 'down'; ref: string }; aplicacao: 'agora' | 'recalcula'; somenteLocale: boolean;
  semEfeito: boolean; grupoSemEfeito: boolean;
  value: number | string; origin: 'grupo' | 'cliente' | 'padrao';
}
export interface SetupHistorico { id: string; key: string; old_value: number | string | null; new_value: number | string | null; changed_by_email: string | null; reason: string | null; changed_at: string }
const grupoQs = (groupId: string | null) => (groupId ? `?groupId=${groupId}` : '');
export const setupApi = {
  listar: (groupId: string | null) => apiGet<SetupParametro[]>(`/settings${grupoQs(groupId)}`),
  set: (key: string, value: number | string, groupId: string | null, reason: string) => apiSend<SetupParametro>('PUT', `/settings/${key}`, { value, groupId: groupId || undefined, reason: reason || undefined }),
  restaurar: (key: string, groupId: string | null) => apiSend<SetupParametro>('DELETE', `/settings/${key}${grupoQs(groupId)}`),
  historico: (key: string, groupId: string | null) => apiGet<SetupHistorico[]>(`/settings/${key}/historico${grupoQs(groupId)}`),
};
