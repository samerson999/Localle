/** Cliente que a chave mestra pode consultar pelo caminho `clientes/{clientId}/...`. */
export class ClienteDto {
  /** Use no caminho das demais rotas: `/v1/clientes/{clientId}/...`. */
  id!: string;
  nome!: string;
}

export class PaginaClientes {
  /** Todos os clientes, em ordem de nome. */
  dados!: ClienteDto[];
  /** Sempre `null`: a lista vem inteira. */
  proximoCursor!: string | null;
}
