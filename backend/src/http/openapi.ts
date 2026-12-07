import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import {
  CSRF_HEADER,
  ErrorEnvelope,
  HealthLiveResponse,
  HealthReadyResponse,
  SESSION_COOKIE,
  SessionView,
} from '@wordplay/schemas';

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
  const sessionView = SessionView.meta({ id: 'SessionView' });
  const json = <T>(schema: T) => ({ 'application/json': { schema } });
  const errorResponse = (description: string) => ({ description, content: json(error) });

  const session = registry.registerComponent('securitySchemes', 'session', {
    type: 'apiKey',
    in: 'cookie',
    name: SESSION_COOKIE,
    description: `Opaque session cookie. State-changing requests also need the ${CSRF_HEADER} header and an allowed Origin.`,
  });
  const csrfHeader = {
    name: CSRF_HEADER,
    in: 'header' as const,
    required: true,
    schema: { type: 'string' as const },
    description: 'CSRF token from SessionView.csrfToken (equals the wp_csrf cookie)',
  };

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

  registry.registerPath({
    method: 'get',
    path: '/v1/auth/session',
    tags: ['auth'],
    summary: 'Current session and its CSRF token',
    security: [{ [session.name]: [] }],
    responses: {
      200: { description: 'Live session', content: json(sessionView) },
      401: errorResponse('UNAUTHENTICATED'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/logout',
    tags: ['auth'],
    summary: 'Revoke the current session and clear its cookies',
    security: [{ [session.name]: [] }],
    parameters: [csrfHeader],
    responses: {
      204: { description: 'Signed out' },
      401: errorResponse('UNAUTHENTICATED'),
      403: errorResponse('FORBIDDEN (CSRF or Origin)'),
    },
  });

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Wordplay API', version: '1.0.0' },
    servers: [{ url: '/' }],
  });
}
