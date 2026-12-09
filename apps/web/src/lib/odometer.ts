// Dados da instalação do rastreador que ficam no ativo (técnico, data, foto do painel). O km da instalação vai para a
// API em `instalarRastreador` e entra no odômetro único do veículo (lib/odometroApi.ts) — nada de km local aqui.
import { useStore } from './store';

export function linkTrackerWithInstall(assetId: string, tracker: any, inst: { initialKm: number | null; photo: string; technician: string; kmCalculated: boolean; installedAt: number }) {
  const st = useStore.getState();
  st.linkTracker(assetId, tracker);
  const installation = { ...inst, imei: tracker.imei, photo: inst.photo ? '[foto]' : '' };
  st.upsert('assets', { id: assetId, installation, installPhoto: inst.photo, kmCalculated: inst.kmCalculated });
}
