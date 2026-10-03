import { buildApp } from './app.js'
import { env } from './config/env.js'

const app = buildApp()

async function start() {
  try {
    await app.listen({
      host: env.HOST,
      port: env.PORT
    })

    app.log.info({
      host: env.HOST,
      port: env.PORT
    }, 'Armada Single System backend started')
  } catch (error) {
    app.log.error(error)
    process.exit(1)
  }
}

async function shutdown(signal) {
  app.log.info({ signal }, 'Graceful shutdown started')

  try {
    await app.close()
    process.exit(0)
  } catch (error) {
    app.log.error(error)
    process.exit(1)
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT')
})

process.on('SIGTERM', () => {
  void shutdown('SIGTERM')
})

void start()