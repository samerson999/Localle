import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { ReenvioPedidoException } from './reenvio-pedido.exception';
import type { Request, Response } from 'express';
import type { RequestAuth } from '../auth/auth.guard';

/**
 * Filtro global (`APP_FILTER`, `app.module.ts`). Dois papéis:
 * - time técnico: todo 5xx loga método, rota, status, `client_id`/`user_id` do JWT (quando há) e a mensagem
 *   original com stack — o handler padrão do Nest logava só o stack, sem dizer de qual cliente/rota veio;
 * - usuário: erro inesperado responde em português, nunca o `Internal server error` do Nest. HttpException
 *   lançada pelo código (400/401/403/404/409/503…) passa intacta — a mensagem dela já é pensada para a tela.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { auth?: RequestAuth }>();
    const res = http.getResponse<Response>();
    const esperada = exception instanceof HttpException;
    const leitura = esperada ? null : erroDeLeitura(exception);
    if (leitura) {
      this.logger.warn(`${leitura.status} ${req.method} ${req.originalUrl ?? req.url} — ${contexto(req.auth)}: corpo recusado (${leitura.tipo})`);
      if (!res.headersSent) res.status(leitura.status).json({ statusCode: leitura.status, message: leitura.mensagem });
      return;
    }
    const status = esperada ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const corpo = esperada ? exception.getResponse() : null;

    // 503 de reenvio pedido ao Traccar (id 0 no Forwarding) é fluxo normal, resumido pelo próprio controller
    if (status >= 500 && !(exception instanceof ReenvioPedidoException)) {
      const err = exception as Error;
      this.logger.error(`${status} ${req.method} ${req.originalUrl ?? req.url} — ${contexto(req.auth)}: ${err?.message ?? String(exception)}`, err?.stack);
    }
    if (res.headersSent) return; // SSE/stream já em curso: só o log acima
    res.status(status).json(
      esperada
        ? typeof corpo === 'string'
          ? { statusCode: status, message: corpo }
          : corpo
        : { statusCode: status, message: 'Erro inesperado no servidor. Tente de novo; se persistir, avise o suporte.' },
    );
  }
}

/**
 * Erro do body-parser do Express (JSON malformado, corpo acima do limite de main.ts): não é HttpException, mas é
 * culpa do pedido, não do servidor. Antes caía no 500 genérico — foi o "não foi possível salvar a OS" com foto anexada.
 */
function erroDeLeitura(e: unknown): { status: number; tipo: string; mensagem: string } | null {
  const x = e as { status?: unknown; type?: unknown } | null;
  if (!x || typeof x.status !== 'number' || typeof x.type !== 'string' || x.status < 400 || x.status >= 500) return null;
  if (x.type === 'entity.too.large') return { status: 413, tipo: x.type, mensagem: 'O envio passou do tamanho aceito. Reduza ou remova anexos e tente de novo.' };
  if (x.type === 'entity.parse.failed') return { status: 400, tipo: x.type, mensagem: 'Pedido em formato inválido' };
  return { status: x.status, tipo: x.type, mensagem: 'Pedido recusado pelo servidor' };
}

function contexto(auth: RequestAuth | undefined): string {
  if (!auth) return 'sem auth';
  return auth.role === 'superadmin' ? `superadmin user_id=${auth.userId}` : `client_id=${auth.clientId} user_id=${auth.userId}`;
}
