import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import fp from 'fastify-plugin'
import fastifyJwt, { type TokenOrHeader } from '@fastify/jwt'
import buildGetJwks from 'get-jwks'

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>
    authenticateInternal: (request: FastifyRequest, reply: FastifyReply) => Promise<void>
  }
}

// @fastify/jwt owns request.user; tell it the shape of our Auth0 tokens instead of
// redeclaring the property (which conflicts with its own declaration).
declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; [key: string]: unknown }
    user: { sub: string; [key: string]: unknown }
  }
}

const IS_DEV = process.env.NODE_ENV !== 'production'
const AUTH0_CONFIGURED =
  process.env.AUTH0_DOMAIN && !process.env.AUTH0_DOMAIN.startsWith('your-tenant')

async function authPlugin(fastify: FastifyInstance) {
  if (AUTH0_CONFIGURED) {
    // @fastify/jwt can't take a JWKS URL; look up Auth0's signing key by the token's kid.
    // The domain is pinned to our tenant, so tokens claiming another issuer can't pick the key source.
    const issuer = `https://${process.env.AUTH0_DOMAIN}/`
    const getJwks = buildGetJwks({ issuersWhitelist: [issuer], providerDiscovery: false })
    await fastify.register(fastifyJwt, {
      secret: async (_request: FastifyRequest, token: TokenOrHeader) => {
        const { kid, alg } = 'header' in token ? token.header : token
        return getJwks.getPublicKey({ kid, alg, domain: issuer })
      },
      decode: { complete: true },
      verify: {
        // fast-jwt's names; the old audience/issuer keys were silently ignored.
        allowedAud: process.env.AUTH0_AUDIENCE,
        allowedIss: issuer,
        algorithms: ['RS256'],
      },
    })

    fastify.decorate('authenticate', async function (request: FastifyRequest, reply: FastifyReply) {
      try {
        await request.jwtVerify()
      } catch {
        reply.code(401).send({ error: 'Unauthorized' })
      }
    })
  } else {
    // Dev mode: auth disabled — all protected routes pass through
    if (IS_DEV) {
      fastify.log.warn('Auth0 not configured — protected routes are OPEN (dev mode only)')
    }
    fastify.decorate('authenticate', async function (_request: FastifyRequest, _reply: FastifyReply) {
      // noop in dev
    })
  }

  // Internal API key auth for scraper → API calls
  fastify.decorate('authenticateInternal', async function (request: FastifyRequest, reply: FastifyReply) {
    const apiKey = request.headers['x-api-key'] as string | undefined
    if (!apiKey || apiKey !== process.env.INTERNAL_API_KEY) {
      reply.code(401).send({ error: 'Unauthorized' })
      return
    }
  })
}

export default fp(authPlugin)
