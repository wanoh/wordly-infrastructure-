import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import {
  AuthSessionResponse,
  CSRF_HEADER,
  MiniPaySessionRequest,
  ProofChallengeRequest,
  ProofChallengeResponse,
  ProofCompleteRequest,
  ProofCompleteResponse,
  ProofStatusResponse,
  ErrorEnvelope,
  HealthLiveResponse,
  HealthReadyResponse,
  SESSION_COOKIE,
  SessionView,
  Uuid,
} from '@wordplay/schemas';
import { z } from 'zod';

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

  const jsonBody = <T>(schema: T) => ({ body: { required: true, content: json(schema) } });
  const rateLimited = errorResponse('RATE_LIMITED (Retry-After header set)');
  const originNote = 'Requires an allowed Origin header.';

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/minipay/session',
    tags: ['auth'],
    summary: 'Sign in from MiniPay (address claim + wp_device cookie)',
    description: `${originNote} New address → new player and wp_device cookie. Known address → session only with that wallet's device credential, else 409 PROOF_REQUIRED with details.challengeEndpoint. Limits: per IP and per address per minute.`,
    request: jsonBody(MiniPaySessionRequest.meta({ id: 'MiniPaySessionRequest' })),
    responses: {
      200: {
        description: 'Signed in; wp_session + wp_csrf (and wp_device for new players) set',
        content: json(AuthSessionResponse.meta({ id: 'AuthSessionResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED (incl. wrong chain)'),
      403: errorResponse('FORBIDDEN (Origin, or account not active)'),
      409: errorResponse('PROOF_REQUIRED'),
      429: rateLimited,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/minipay/proof/challenge',
    tags: ['auth'],
    summary: 'Get a WalletProof challenge',
    description: `${originNote} Sets a fresh wp_device cookie that binds the challenge to this browser.`,
    request: jsonBody(ProofChallengeRequest.meta({ id: 'ProofChallengeRequest' })),
    responses: {
      200: {
        description: 'Send WalletProof.prove(challenge) to contract',
        content: json(ProofChallengeResponse.meta({ id: 'ProofChallengeResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED'),
      429: rateLimited,
      503: errorResponse('CHAIN_UNAVAILABLE (WalletProof not deployed)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/minipay/proof/complete',
    tags: ['auth'],
    summary: 'Submit the proof transaction hash',
    description: `${originNote} Only the browser holding the challenge's wp_device cookie.`,
    request: jsonBody(ProofCompleteRequest.meta({ id: 'ProofCompleteRequest' })),
    responses: {
      202: {
        description: 'Verification started; poll the status endpoint',
        content: json(ProofCompleteResponse.meta({ id: 'ProofCompleteResponse' })),
      },
      404: errorResponse('NOT_FOUND'),
      409: errorResponse('CONFLICT (expired or already used)'),
      429: rateLimited,
      503: errorResponse('CHAIN_UNAVAILABLE'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/auth/minipay/proof/{challengeId}',
    tags: ['auth'],
    summary: 'Poll a wallet proof',
    description: "Only the browser holding the challenge's wp_device cookie; others get 404.",
    request: { params: z.object({ challengeId: Uuid }) },
    responses: {
      200: {
        description: 'Proof status',
        content: json(ProofStatusResponse.meta({ id: 'ProofStatusResponse' })),
      },
      404: errorResponse('NOT_FOUND'),
    },
  });

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Wordplay API', version: '1.0.0' },
    servers: [{ url: '/' }],
  });
}
