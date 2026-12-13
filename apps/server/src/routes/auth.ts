import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  changePasswordBodySchema,
  loginBodySchema,
  setupBodySchema,
  updateSessionDurationBodySchema,
  type AuthUser,
  type ChangePasswordInput,
  type ChangePasswordResult,
  type LoginInput,
  type SessionDurationSetting,
  type SetupInput,
  type UpdateSessionDurationResult,
} from '@mystry/shared';
import {
  changePassword,
  needsSetup,
  setupAdmin,
  verifyLogin,
  type SessionUser,
} from '../services/auth-service.js';
import { getSessionDuration, sessionExpiresIn, setSessionDuration } from '../services/session-duration-service.js';
import { config } from '../config.js';
import { errorBody, panelErrorBody, PanelError } from '../utils/errors.js';
import { createLoginFailureLimiter, createRateLimitHook, tokenMatches } from '../services/security-service.js';

/**
 * tv is the token version at issue time; tokens issued by 0.2.0-preview.3 and earlier lack this field and are treated as 0.
 * iat is the issue time (seconds), written automatically by @fastify/jwt and used to check against the current session duration.
 * exp is the expiry (seconds); it is absent for "never expire".
 */
export type JwtUser = { id: string; username: string; tv?: number; iat?: number; exp?: number };

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtUser;
    user: JwtUser;
  }
}

/**
 * Issues a JWT carrying the token version; the expiry follows the session duration set in the panel, and exp is not written for "never expire".
 * This is the only place that issues sign-in tokens; @fastify/jwt is registered without a default expiry.
 */
async function signToken(reply: FastifyReply, { id, username, tv }: JwtUser): Promise<string> {
  const expiresIn = sessionExpiresIn(getSessionDuration());
  return reply.jwtSign({ id, username, tv: tv ?? 0 }, expiresIn ? { expiresIn } : {});
}

/** The user in the response does not include the version. */
async function signSession(reply: FastifyReply, { tokenVersion, ...user }: SessionUser): Promise<{ token: string; user: AuthUser }> {
  const token = await signToken(reply, { id: user.id, username: user.username, tv: tokenVersion });
  return { token, user };
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const strictAuthLimit = createRateLimitHook({
    name: 'auth',
    max: config.authRateLimitMax,
    windowMs: config.authRateLimitWindowMs,
  });
  const loginFailureLimit = createLoginFailureLimiter({
    name: 'login-failure',
    max: config.authRateLimitMax,
    windowMs: config.authRateLimitWindowMs,
  });

  app.get('/api/auth/status', { config: { access: 'public' } }, async () => ({ needsSetup: needsSetup() }));

  app.post<{ Body: SetupInput }>(
    '/api/auth/setup',
    {
      attachValidation: true,
      config: { access: 'public' },
      schema: { body: setupBodySchema },
      preHandler: [strictAuthLimit],
    },
    async (req, reply) => {
      if (!tokenMatches(req.headers['x-setup-token'], config.setupToken)) {
        return reply.code(401).send(panelErrorBody('server.auth.invalidSetupToken'));
      }
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.auth.invalidCredentialFormat'));
      }
      try {
        return await signSession(reply, await setupAdmin(req.body.username, req.body.password));
      } catch (err) {
        const alreadyInitialized = err instanceof PanelError && err.messageKey === 'server.auth.alreadyInitialized';
        return reply.code(alreadyInitialized ? 409 : 400).send(errorBody(err));
      }
    },
  );

  // Successful logins do not consume the failure quota so an admin is not locked out;
  // loginFailureLimit enforces both per-(IP, username) and per-IP failure ceilings, while verifyLogin caps concurrent worker checks.
  app.post<{ Body: LoginInput }>(
    '/api/auth/login',
    {
      attachValidation: true,
      config: { access: 'public' },
      schema: { body: loginBodySchema },
    },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.auth.invalidCredentialFormat'));
      }
      if (loginFailureLimit.isBlocked(req, reply, req.body.username)) return reply;
      let user: SessionUser | null;
      try {
        user = await verifyLogin(req.body.username, req.body.password);
      } catch (err) {
        if (err instanceof PanelError && err.statusCode) {
          return reply.code(err.statusCode).send(errorBody(err));
        }
        throw err;
      }
      if (!user) {
        loginFailureLimit.recordFailure(req, reply, req.body.username);
        return reply.code(401).send(panelErrorBody('server.auth.invalidCredentials'));
      }
      loginFailureLimit.reset(req, req.body.username);
      return signSession(reply, user);
    },
  );

  app.post<{ Body: ChangePasswordInput }>(
    '/api/auth/password',
    {
      attachValidation: true,
      config: { access: 'self' },
      schema: { body: changePasswordBodySchema },
      preHandler: [strictAuthLimit],
    },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.auth.invalidCredentialFormat'));
      }
      let user: SessionUser;
      try {
        user = await changePassword(req.user.id, req.body.currentPassword, req.body.newPassword);
      } catch (err) {
        const status = err instanceof PanelError && err.statusCode ? err.statusCode : 400;
        return reply.code(status).send(errorBody(err));
      }
      // The old tokens (including the one used for this request) are all invalid now; the current session stays signed in with a reissued token.
      const result: ChangePasswordResult = { ok: true, ...(await signSession(reply, user)) };
      return result;
    },
  );

  app.get(
    '/api/auth/session-duration',
    { config: { access: 'signedIn' } },
    async (): Promise<SessionDurationSetting> => ({ duration: getSessionDuration() }),
  );

  // Saved as soon as the select changes, so the strict rate limit of the sign-in endpoints is not applied.
  app.put<{ Body: SessionDurationSetting }>(
    '/api/auth/session-duration',
    {
      attachValidation: true,
      schema: { body: updateSessionDurationBodySchema },
    },
    async (req, reply) => {
      if (req.validationError) {
        return reply.code(400).send(panelErrorBody('server.auth.sessionDurationInvalid'));
      }
      setSessionDuration(req.body.duration);
      // This device gets a token reissued with the new duration, so a longer one takes effect right away too; the token version is kept, and the auth hook has already confirmed it is the current version.
      const token = await signToken(reply, req.user);
      const result: UpdateSessionDurationResult = { duration: getSessionDuration(), token };
      return result;
    },
  );

  app.get('/api/auth/me', { config: { access: 'self' } }, async (req) => ({ user: req.account }));
}
