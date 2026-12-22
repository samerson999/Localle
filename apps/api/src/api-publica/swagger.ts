import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { ApiPublicaModule } from './api-publica.module';
import { DocumentacaoMestra } from './chaves-mestras/documentacao-mestra';
import { ESCOPOS } from './auth/escopos';
import { LIMITES } from './auth/limitador';

const GUIA = `API de consulta dos dados da sua frota. Somente leitura.

**Autenticação** — a chave de acesso (64 caracteres) é fornecida pela equipe da plataforma. Envie em todas as chamadas:
\`Authorization: Bearer <chave>\`. Revogação e reset valem em até 1 minuto.

**Escopos** — cada chave acessa só os grupos marcados nela (${Object.keys(ESCOPOS).join(', ')}), e só os módulos do
seu contrato.

**Paginação** — listas devolvem \`{ dados, proximoCursor }\`. Para a próxima página, repita a chamada com
\`cursor=<proximoCursor>\`; \`null\` indica a última. \`limite\` padrão 100, máximo 500 (posições: padrão 500, máximo
1.000). Cadastros (grupos, motoristas, cercas, pneus…) vêm inteiros numa página.

**Períodos** — séries temporais (posições, eventos, alertas, viagens, abastecimentos…) exigem \`de\` e \`ate\` em ISO 8601:
até 31 dias por chamada, 7 dias para posições de um veículo. Relatórios da frota: até 50 \`veiculoIds\` com 31 dias, ou a
frota toda com 7 dias.

**Limites** — ${LIMITES.cliente.porMinuto} requisições por minuto e ${LIMITES.cliente.porDia.toLocaleString('pt-BR')} por dia, por
chave. Cabeçalhos \`X-RateLimit-Limite\`, \`X-RateLimit-Restante\` e \`X-RateLimit-Reinicio\`; acima do limite, \`429\`
com \`Retry-After\`.

**Erros** — \`{ statusCode, codigo, message }\`. Informe o cabeçalho \`X-Request-Id\` ao suporte.

**Datas** em ISO 8601 (UTC).`;

/**
 * Só rotas `/v1`, e nenhuma da chave mestra (`/v1/clientes...`) — decisão de 23/11: o Swagger não menciona a chave
 * mestra. As controllers usam o mesmo handler para os dois caminhos, então o corte é no documento pronto. O filtro por
 * `/v1/` é a segunda barreira: a gestão das chaves (rota interna) já sai por `@ApiExcludeController()`.
 */
export function semChaveMestra(doc: OpenAPIObject): OpenAPIObject {
  const paths = Object.fromEntries(Object.entries(doc.paths).filter(([p]) => p.startsWith('/v1/') && !p.startsWith('/v1/clientes')));
  return soSchemasUsados({ ...doc, paths });
}

/** Tira de `components.schemas` o que nenhuma rota do documento usa (ex.: `PaginaClientes`, só da chave mestra). */
function soSchemasUsados(doc: OpenAPIObject): OpenAPIObject {
  const todos = doc.components?.schemas ?? {};
  const refs = (v: unknown) => [...JSON.stringify(v).matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map((m) => m[1]);
  const usados = new Set<string>();
  const fila = refs(doc.paths);
  while (fila.length) {
    const nome = fila.pop()!;
    if (usados.has(nome) || !todos[nome]) continue;
    usados.add(nome);
    fila.push(...refs(todos[nome]));
  }
  const schemas = Object.fromEntries(Object.entries(todos).filter(([nome]) => usados.has(nome)));
  return { ...doc, components: { ...doc.components, schemas } };
}

const GUIA_MESTRA = `Chave mestra da equipe da plataforma: consulta **qualquer cliente**, somente leitura. Uso interno — esta
documentação não é publicada; a dos clientes fica em \`/api/v1/docs\`.

**Autenticação** — \`Authorization: Bearer <chave mestra>\` (64 caracteres), gerada no Console › API › Chaves mestras.
Vale até a data de vencimento (no máximo 90 dias); revogação e reset valem em até 1 minuto.

**Cliente no caminho** — \`GET /v1/clientes\` lista os clientes. As demais rotas são as mesmas da API dos clientes,
com \`/clientes/{clientId}\` antes do recurso: \`/v1/clientes/{clientId}/veiculos\`. Sem o cliente no caminho a chave
mestra recebe \`401\`; cliente inexistente, \`404\` (\`cliente_nao_encontrado\`).

**Módulos** — a chave mestra não tem escopos, mas só lê os módulos do contrato do cliente (fora dele, \`403\`
\`modulo_nao_contratado\`). Contrato suspenso não bloqueia a chave mestra.

**Auditoria** — toda consulta fica registrada (cliente, rota, IP e status) em Acessos, na tela da chave. Todo
superadmin recebe e-mail quando a chave é criada, revogada, resetada ou usada pela primeira vez de um IP.

**Paginação, períodos e datas** — iguais aos da API dos clientes: listas devolvem \`{ dados, proximoCursor }\`;
séries temporais exigem \`de\` e \`ate\` em ISO 8601 (UTC).

**Limites** — ${LIMITES.mestra.porMinuto} requisições por minuto e ${LIMITES.mestra.porDia.toLocaleString('pt-BR')} por dia, por chave;
acima disso, \`429\` com \`Retry-After\`.

**Erros** — \`{ statusCode, codigo, message }\`, com o cabeçalho \`X-Request-Id\`.`;

const CLIENT_ID = { name: 'clientId', in: 'path', required: true, description: 'Cliente consultado (`id` de `GET /v1/clientes`)', schema: { type: 'string', format: 'uuid' } } as const;

/**
 * Só as rotas da chave mestra: `/v1/clientes` (primeiro) e `/v1/clientes/{clientId}/...`. O `clientId` vem do caminho e é lido
 * pelo guard (não por `@Param`), então entra aqui como parâmetro de cada operação.
 */
export function soChaveMestra(doc: OpenAPIObject): OpenAPIObject {
  const paths = Object.fromEntries(
    Object.entries(doc.paths)
      .filter(([p]) => p === '/v1/clientes' || p.startsWith('/v1/clientes/{clientId}/'))
      .sort(([a], [b]) => Number(b === '/v1/clientes') - Number(a === '/v1/clientes')) // a lista de clientes primeiro
      .map(([p, item]) => {
        if (p === '/v1/clientes') return [p, item];
        const comCliente = Object.fromEntries(Object.entries(item).map(([metodo, op]: [string, any]) => {
          const params: any[] = op?.parameters ?? [];
          return [metodo, params.some((x) => x.name === 'clientId') ? op : { ...op, parameters: [CLIENT_ID, ...params] }];
        }));
        return [p, comCliente];
      }),
  );
  return { ...doc, info: { ...doc.info, title: 'API de consulta — chave mestra', description: GUIA_MESTRA }, paths };
}

function documentoCompleto(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('API de consulta')
    .setDescription(GUIA)
    .setVersion('v1')
    .addServer(process.env.API_PUBLICA_BASE ?? '/api')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: '64 caracteres', description: 'Chave de acesso fornecida pela equipe da plataforma' })
    .addSecurityRequirements('bearer')
    .build();
  return SwaggerModule.createDocument(app, config, { include: [ApiPublicaModule] });
}

/**
 * `/v1/docs` (UI) e `/v1/openapi.json` — no app, `/api/v1/...` pelo proxy do container web. A documentação da chave
 * mestra não ganha URL aberta: fica com `DocumentacaoMestra`, lida pelo Console.
 */
export function registrarSwagger(app: INestApplication) {
  const completo = documentoCompleto(app);
  SwaggerModule.setup('v1/docs', app, semChaveMestra(completo), {
    jsonDocumentUrl: 'v1/openapi.json',
    customSiteTitle: 'API de consulta',
  });
  app.get(DocumentacaoMestra).definir(soChaveMestra(completo));
}
