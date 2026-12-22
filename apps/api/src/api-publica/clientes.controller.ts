import { Controller, Get } from '@nestjs/common';
import { ApiChavesMestrasRepository } from './chaves-mestras/api-chaves-mestras.repository';
import { ApiPublicaMestra } from './auth/api-publica.decorator';
import { PaginaClientes } from './dto/cliente.dto';

/**
 * Só chave mestra: os clientes que ela pode consultar pelo caminho `clientes/:clientId/...`. Fica fora do Swagger
 * público (decisão 23/11) e entra só na documentação da chave mestra, no Console (`semChaveMestra`/`soChaveMestra`).
 */
@Controller('v1')
export class ClientesController {
  constructor(private readonly mestras: ApiChavesMestrasRepository) {}

  /** Lista os clientes que a chave mestra consulta. O `id` de cada um vai no caminho das demais rotas. */
  @Get('clientes')
  @ApiPublicaMestra()
  async listar(): Promise<PaginaClientes> {
    return { dados: await this.mestras.listarClientes(), proximoCursor: null };
  }
}
