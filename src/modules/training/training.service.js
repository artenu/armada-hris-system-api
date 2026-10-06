import { call as defaultCall } from './training.repository.js'
import { storage as defaultStorage, safeFileName } from '../../storage/storage.js'
import { signedFileUrl } from '../../shared/files.js'

const BUCKET = 'training-materials'
const sessionValues = (id, b) => [id, b.category_id, b.topic, b.description, b.target_audience, b.session_date,
  b.start_time, b.end_time, b.location, b.trainer_name, b.status, b.notes]

export function trainingService(call = defaultCall, storage = defaultStorage, now = () => Date.now()) {
  return {
    mine: ({ client }) => call(client, 'myWorkspace'),
    workspace: ({ client }) => call(client, 'workspace'),
    detail: ({ client, params }) => call(client, 'detail', [params.id]),
    createSession: async ({ client, body }) => ({ id: await call(client, 'saveSession', sessionValues(null, body)) }),
    updateSession: async ({ client, params, body }) => ({ id: await call(client, 'saveSession', sessionValues(params.id, body)) }),
    deleteSession: ({ client, params }) => call(client, 'deleteSession', [params.id]),
    employeeOptions: async ({ client }) => ({ items: await call(client, 'employeeOptions') }),
    addParticipants: ({ client, params, body }) => call(client, 'addParticipants', [params.id, body.employee_ids]),
    removeParticipant: ({ client, params }) => call(client, 'removeParticipant', [params.id]),
    attendance: ({ client, params, body }) => call(client, 'attendance', [params.id, body.status]),
    visibility: ({ client, params, body }) => call(client, 'visibility', [params.id, body.visible]),
    // Same object naming as the legacy client upload: <session>/<ms>_<name>.
    upload: async ({ client, params, file, cleanup }) => {
      const path = `${params.id}/${now()}_${safeFileName(file.name)}`
      await storage.put(BUCKET, path, file.buffer)
      cleanup.push(() => storage.remove(BUCKET, path))
      const id = await call(client, 'recordMaterial', [params.id, file.name, path, file.type, file.buffer.length])
      return { id, file_name: file.name }
    },
    // Metadata is deleted in the transaction; the object is removed afterwards.
    deleteMaterial: async ({ client, params, afterCommit }) => {
      const material = await call(client, 'materialFile', [params.id])
      await call(client, 'deleteMaterial', [params.id])
      afterCommit.push(() => storage.remove(BUCKET, material.file_path))
      return { deleted: true }
    },
    link: async ({ client, params, request }) => {
      const material = await call(client, 'materialFile', [params.id])
      return { ...signedFileUrl(request, { bucket: BUCKET, path: material.file_path, fileName: material.file_name,
        contentType: material.file_type, ttlSeconds: 3600 }), file_name: material.file_name }
    }
  }
}

export const training = trainingService()
