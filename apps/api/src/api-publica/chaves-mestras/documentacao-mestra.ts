import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';

/**
 * Documento OpenAPI só da chave mestra, montado no boot junto com o Swagger público (`registrarSwagger`). Não tem
 * URL aberta: o Console lê pela rota de superadmin, para a API pública continuar sem mencionar a chave mestra.
 */
@Injectable()
export class DocumentacaoMestra {
  private readonly logger = new Logger(DocumentacaoMestra.name);
  private doc: OpenAPIObject | null = null;

  definir(doc: OpenAPIObject) {
    this.doc = doc;
  }

  ler(): OpenAPIObject {
    if (this.doc) return this.doc;
    this.logger.warn('documentação da chave mestra pedida antes do Swagger ser montado');
    throw new ServiceUnavailableException('Documentação ainda não disponível');
  }
}
