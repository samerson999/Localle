
export const SERVICES: Record<string, string> = { oleo_motor: 'Troca de óleo do motor', freios: 'Sistema de freios', lubrificacao: 'Lubrificação', embreagem: 'Embreagem', pneus: 'Pneus', suspensao: 'Suspensão', eletrica: 'Elétrica', arrefecimento: 'Arrefecimento', outro: 'Outro' };
export const OS_STATUS: Record<string, { label: string; tone: string }> = {
  aberta: { label: 'Aberta', tone: 'blue' }, orcamento: { label: 'Em orçamento', tone: 'orange' }, aprovada: { label: 'Aprovada', tone: 'blue' },
  execucao: { label: 'Em execução', tone: 'orange' }, concluida: { label: 'Concluída', tone: 'green' }, cancelada: { label: 'Cancelada', tone: 'gray' },
};

// Prazo para uma preventiva vencida virar Crítica: padrão do Setup "manutencao.critico_apos_dias|km" quando o plano não
// tem o próprio (o cálculo é do servidor, apps/api/src/manutencao/marcos.service.ts; aqui só o texto da tela).
export const CRIT_DEFAULT = { days: 10, km: 1000 };
