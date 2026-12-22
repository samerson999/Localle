// Console da Locale · Clientes › Usuários: lista quem acessa a conta do cliente e deixa a Locale corrigir o e-mail
// ou definir a senha de um usuário (suporte: esqueceu a senha e o e-mail não chega). As sessões abertas do usuário
// caem na hora na troca de senha.
import { useState } from 'react';
import { Badge, Button, Callout, EmptyState, Field, Input, Modal, Radio, Table, TextButton, toast } from './ui';
import { adminApi, useAdminQuery, type AdminClient, type UsuarioDoCliente } from '../lib/localleApi';
import { avisarEntrega, ConviteLink, type EntregaPendente } from './ConviteLink';
import { EditarUsuarioDoClienteModal, identificacao } from './EditarUsuarioDoClienteModal';

const PAPEL: Record<UsuarioDoCliente['role'], string> = { admin: 'Administrador', gestor: 'Gestor', operador: 'Operador' };

export function UsuariosDoClienteModal({ client, onClose }: { client: AdminClient; onClose: () => void }) {
  const { data, error, loading, reload } = useAdminQuery(() => adminApi.usuariosDoCliente(client.id), [client.id]);
  const [redefinindo, setRedefinindo] = useState<UsuarioDoCliente | null>(null);
  const [editando, setEditando] = useState<UsuarioDoCliente | null>(null);
  const [convite, setConvite] = useState<EntregaPendente | null>(null);
  const usuarios = data || [];

  if (convite) return <ConviteLink {...convite} onClose={() => setConvite(null)} />;
  if (redefinindo) return <RedefinirSenhaModal client={client} usuario={redefinindo} onClose={() => setRedefinindo(null)} onDone={reload} />;
  if (editando) return (
    <EditarUsuarioDoClienteModal client={client} usuario={editando} onClose={() => setEditando(null)}
      onDone={(email, entrega) => { reload(); if (entrega) avisarEntrega(entrega, email, setConvite); }} />
  );
  return (
    <Modal open onClose={onClose} title={`Usuários · ${client.name}`} width="max-w-2xl" footer={<Button variant="quiet" onClick={onClose}>Fechar</Button>}>
      {error && <Callout tone="crit">Não foi possível carregar os usuários: {error}</Callout>}
      <Table minWidth={600} loading={loading && !data} align={['left', 'left', 'left', 'right']}
        head={['E-mail', 'Perfil', 'Situação', '']}
        emptyState={<EmptyState illustration="ilu-clientes" title="Nenhum usuário" detail="Convide o administrador do cliente." />}
        rows={usuarios.map((u) => [
          <span className="break-all">{identificacao(u)}</span>,
          PAPEL[u.role] || u.role,
          !u.ativo ? <Badge tone="gray">Desativado</Badge> : u.pendente ? <Badge tone="orange">Convite pendente</Badge> : <Badge tone="green">Ativo</Badge>,
          <span className="inline-flex gap-4 justify-end">
            <TextButton onClick={() => setEditando(u)}>Editar</TextButton>
            <TextButton onClick={() => setRedefinindo(u)}>Redefinir senha</TextButton>
          </span>,
        ])}
      />
    </Modal>
  );
}

function RedefinirSenhaModal({ client, usuario, onClose, onDone }: { client: AdminClient; usuario: UsuarioDoCliente; onClose: () => void; onDone: () => void }) {
  const [padrao, setPadrao] = useState(true);
  const [senha, setSenha] = useState('');
  const [repetida, setRepetida] = useState('');
  const [busy, setBusy] = useState(false);
  const curta = senha.length > 0 && senha.length < 8;
  const diferente = repetida.length > 0 && repetida !== senha;
  const salvar = async () => {
    setBusy(true);
    try {
      await adminApi.redefinirSenha(client.id, usuario.id, padrao ? null : senha);
      toast(`Senha de ${identificacao(usuario)} redefinida.`, { detail: padrao ? 'O usuário entra com a senha padrão de reset.' : 'Repasse a nova senha ao usuário por um canal seguro.' });
      onDone();
      onClose();
    } catch (e: any) { toast(e.message || String(e), { tone: 'crit' }); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Redefinir senha · ${identificacao(usuario)}`} width="max-w-md"
      footer={<><Button variant="quiet" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={!padrao && (senha.length < 8 || senha !== repetida)} onClick={salvar}>Redefinir senha</Button></>}>
      <Callout tone="warn">O usuário sai de todas as sessões abertas e passa a entrar com a senha que você definir.{usuario.pendente ? ' O convite pendente deixa de valer.' : ''}</Callout>
      <div role="radiogroup" aria-label="Senha" className="flex flex-col gap-3">
        <Radio name="senha-reset" checked={padrao} onChange={() => setPadrao(true)} label="Senha padrão" description="A senha de reset configurada na plataforma." />
        <Radio name="senha-reset" checked={!padrao} onChange={() => setPadrao(false)} label="Outra senha" />
      </div>
      {!padrao && <>
        <Field label="Nova senha" hint="Mínimo de 8 caracteres" error={curta ? 'Mínimo de 8 caracteres' : undefined}><Input type="password" autoFocus autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} /></Field>
        <Field label="Repita a senha" error={diferente ? 'As senhas não conferem' : undefined}><Input type="password" autoComplete="new-password" value={repetida} onChange={(e) => setRepetida(e.target.value)} /></Field>
      </>}
    </Modal>
  );
}
