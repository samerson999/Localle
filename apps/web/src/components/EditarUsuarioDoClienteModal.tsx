// Console da Locale · Clientes › Usuários › Editar: a Locale corrige o e-mail de um usuário do cliente (admin
// cadastrado com e-mail errado, ou que trocou de endereço). Com convite pendente, o código novo vai para o e-mail novo.
import { useState } from 'react';
import { Button, Callout, Field, Input, Modal, toast } from './ui';
import { adminApi, type AdminClient, type Entrega, type UsuarioDoCliente } from '../lib/localleApi';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Como o usuário aparece na lista: o e-mail, ou o nome de usuário de quem ainda não informou um. */
export const identificacao = (u: UsuarioDoCliente) => u.email ?? u.username ?? '';

export function EditarUsuarioDoClienteModal({ client, usuario, onClose, onDone }: {
  client: AdminClient;
  usuario: UsuarioDoCliente;
  onClose: () => void;
  /** Depois de salvar; `entrega` vem quando um convite novo foi emitido para o e-mail novo. */
  onDone: (email: string, entrega: Entrega | null) => void;
}) {
  const [email, setEmail] = useState(usuario.email ?? '');
  const [busy, setBusy] = useState(false);
  const limpo = email.trim().toLowerCase();
  const invalido = limpo.length > 0 && !EMAIL.test(limpo);
  const igual = limpo === (usuario.email ?? '');
  const salvar = async () => {
    setBusy(true);
    try {
      const r = await adminApi.alterarEmailUsuario(client.id, usuario.id, limpo);
      if (!usuario.pendente) toast(`E-mail alterado para ${r.email}.`, { detail: 'O usuário passa a entrar com o e-mail novo.' });
      onDone(r.email, usuario.pendente ? r : null);
      onClose();
    } catch (e: any) { toast(e.message || String(e), { tone: 'crit' }); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Editar usuário · ${identificacao(usuario)}`} width="max-w-md"
      footer={<><Button variant="quiet" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={!limpo || invalido || igual} onClick={salvar}>Salvar</Button></>}>
      <Callout tone="warn">
        {usuario.pendente
          ? 'O convite atual deixa de valer e um código novo vai para o e-mail novo.'
          : 'O usuário passa a entrar com o e-mail novo; o antigo deixa de funcionar. As sessões abertas continuam.'}
      </Callout>
      <Field label="E-mail" error={invalido ? 'E-mail inválido' : undefined}>
        <Input type="email" autoFocus autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && limpo && !invalido && !igual && !busy) salvar(); }} />
      </Field>
    </Modal>
  );
}
