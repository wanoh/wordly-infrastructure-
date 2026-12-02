import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { ErrorEnvelope, HealthLiveResponse, HealthReadyResponse } from '@wordplay/schemas';

/**
 * OpenAPI 3.1 document generated from the shared Zod schemas (Backend PRD §1).
 * Every new route registers its path here in the same change.
 */
export type OpenApiDocument = ReturnType<OpenApiGeneratorV31['generateDocument']>;

export function buildOpenApiDocument(): OpenApiDocument {
  const registry = new OpenAPIRegistry();
  // `.meta({ id })` makes each schema a named component without patching zod globally.
  const error = ErrorEnvelope.meta({ id: 'ErrorEnvelope' });
  const live = HealthLiveResponse.meta({ id: 'HealthLiveResponse' });
  const ready = HealthReadyResponse.meta({ id: 'HealthReadyResponse' });
  const json = <T>(schema: T) => ({ 'application/json': { schema } });

  registry.registerPath({
    method: 'get',
    path: '/health/live',
    tags: ['health'],
    summary: 'Liveness probe',
    responses: { 200: { description: 'Process is up', content: json(live) } },
  });

  registry.registerPath({
    method: 'get',
    path: '/health/ready',
    tags: ['health'],
    summary: 'Readiness probe (database and Redis)',
    responses: {
      200: { description: 'All fatal dependencies reachable', content: json(ready) },
      503: { description: 'A fatal dependency is unreachable', content: json(ready) },
      default: { description: 'Error', content: json(error) },
    },
  });

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Wordplay API', version: '1.0.0' },
    servers: [{ url: '/' }],
  });
}
