import { env } from '../../config/env.js'
import { loginSchema, normalizeLoginIdentifier, changeRequiredPasswordSchema } from './auth.schema.js'
import { login, getMe, refresh, logout, changeRequiredPassword, changeOwnPassword, LoginError } from './auth.service.js'
import { ACCESS_TOKEN_SECONDS, REFRESH_TOKEN_SECONDS } from './auth.tokens.js'

export async function loginController(request, reply) {
  if (!env.JWT_ACCESS_SECRET) {
    return reply.code(503).send({ error: 'AUTH_NOT_CONFIGURED' })
  }

  const parsed = loginSchema.safeParse(request.body)
  if (!parsed.success) {
    return reply.code(400).send({ error: 'INVALID_REQUEST' })
  }
  const email = normalizeLoginIdentifier(parsed.data.identifier)
  if (!email) {
    return reply.code(400).send({ error: 'INVALID_REQUEST' })
  }

  try {
    const result = await login({ email, password: parsed.data.password }, (payload) =>
      reply.jwtSign(payload, { expiresIn: ACCESS_TOKEN_SECONDS }))

    setRefreshCookie(reply, result.refreshToken)

    return { access_token: result.accessToken, token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_SECONDS, user: result.user }
  } catch (error) {
    if (error instanceof LoginError) {
      return reply.code(error.statusCode).send({ error: error.code })
    }
    throw error
  }
}

function setRefreshCookie(reply, rawToken) {
  reply.setCookie(env.REFRESH_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: REFRESH_TOKEN_SECONDS
  })
}

export async function meController(request, reply) {
  try {
    return { user: await getMe(request.authUserId) }
  } catch (error) {
    if (error instanceof LoginError) {
      return reply.code(error.statusCode).send({ error: error.code })
    }
    throw error
  }
}

export async function refreshController(request, reply) {
  if (!env.JWT_ACCESS_SECRET) {
    return reply.code(503).send({ error: 'AUTH_NOT_CONFIGURED' })
  }
  try {
    const result = await refresh(
      request.cookies?.[env.REFRESH_COOKIE_NAME],
      (payload) => reply.jwtSign(payload, { expiresIn: ACCESS_TOKEN_SECONDS })
    )
    setRefreshCookie(reply, result.refreshToken)
    return { access_token: result.accessToken, token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_SECONDS }
  } catch (error) {
    if (error instanceof LoginError) {
      return reply.code(error.statusCode).send({ error: error.code })
    }
    throw error
  }
}

export async function logoutController(request, reply) {
  await logout(request.cookies?.[env.REFRESH_COOKIE_NAME])
  reply.clearCookie(env.REFRESH_COOKIE_NAME, { path: '/api/auth' })
  return reply.code(204).send()
}

export async function changeRequiredPasswordController(request, reply) {
  const parsed = changeRequiredPasswordSchema.safeParse(request.body)
  if (!parsed.success) {
    return reply.code(400).send({ error: 'INVALID_REQUEST' })
  }

  try {
    await changeRequiredPassword(request.authUserId, parsed.data.new_password)
    reply.clearCookie(env.REFRESH_COOKIE_NAME, { path: '/api/auth' })
    return { login_required: true }
  } catch (error) {
    if (error instanceof LoginError) {
      return reply.code(error.statusCode).send({ error: error.code })
    }
    throw error
  }
}

// The refresh cookie is scoped to /api/auth, so it identifies the session to keep.
export async function changeOwnPasswordController(request, reply) {
  const parsed = changeRequiredPasswordSchema.safeParse(request.body)
  if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' })
  try {
    await changeOwnPassword(request.authUserId, parsed.data.new_password, request.cookies?.[env.REFRESH_COOKIE_NAME])
    return { changed: true }
  } catch (error) {
    if (error instanceof LoginError) return reply.code(error.statusCode).send({ error: error.code })
    throw error
  }
}
