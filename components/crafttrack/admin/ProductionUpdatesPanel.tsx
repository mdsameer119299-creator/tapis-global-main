'use client'

import { upload } from '@vercel/blob/client'
import { useCallback, useEffect, useState } from 'react'
import AdminTextField from './AdminTextField'
import {
  PHOTO_ALLOWED_TYPES,
  PHOTO_MAX_BYTES,
  buildPhotoUploadPath,
  shouldUploadDirectly,
} from '@/lib/crafttrack/private-photo-upload'

type Media = { id: string; caption: string | null; sortOrder: number; isPublished: boolean }
type Update = {
  id: string
  draftTitle: string
  draftBody: string
  draftOccurredAt: string
  draftNextMilestone: string | null
  draftEstimatedAt: string | null
  publishedAt: string | null
  publishedTitle: string | null
  version: number
  media: Media[]
}

function dateInput(value: string | null | undefined) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
}

export default function ProductionUpdatesPanel({ stageId, onChange }: { stageId: string; onChange: () => void }) {
  const [updates, setUpdates] = useState<Update[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [occurredAt, setOccurredAt] = useState(dateInput(new Date().toISOString()))
  const [nextMilestone, setNextMilestone] = useState('')
  const [estimatedAt, setEstimatedAt] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [photoCaption, setPhotoCaption] = useState('')
  const [busy, setBusy] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/crafttrack/stages/${stageId}/updates`, { cache: 'no-store' })
      const data = await res.json() as { ok: boolean; updates?: Update[]; error?: string }
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'Could not load production updates.')
      setUpdates(data.updates ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load production updates.')
    }
  }, [stageId])

  useEffect(() => { refresh() }, [refresh])

  function resetForm() {
    setSelectedId(null)
    setTitle('')
    setBody('')
    setOccurredAt(dateInput(new Date().toISOString()))
    setNextMilestone('')
    setEstimatedAt('')
    setFiles([])
    setPhotoCaption('')
    setError(null)
    setNotice('')
  }

  function edit(update: Update) {
    setSelectedId(update.id)
    setTitle(update.draftTitle)
    setBody(update.draftBody)
    setOccurredAt(dateInput(update.draftOccurredAt))
    setNextMilestone(update.draftNextMilestone ?? '')
    setEstimatedAt(dateInput(update.draftEstimatedAt))
    setFiles([])
    setPhotoCaption('')
    setError(null)
    setNotice('')
  }

  async function saveDraft() {
    if (!title.trim() || !body.trim()) {
      setError('Add an update title and description before saving.')
      return
    }
    setBusy(true)
    setError(null)
    setNotice('')
    try {
      const payload = {
        title: title.trim(),
        body: body.trim(),
        occurredAt: occurredAt ? new Date(`${occurredAt}T12:00:00`).toISOString() : new Date().toISOString(),
        nextMilestone: nextMilestone.trim() || null,
        estimatedAt: estimatedAt ? new Date(`${estimatedAt}T12:00:00`).toISOString() : null,
      }
      const res = await fetch(selectedId
        ? `/api/admin/crafttrack/updates/${selectedId}`
        : `/api/admin/crafttrack/stages/${stageId}/updates`, {
        method: selectedId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json() as { ok: boolean; update?: Update; error?: string }
      if (!res.ok || !data.ok || !data.update) throw new Error(data.error ?? 'Could not save update.')
      const updateId = data.update.id
      setSelectedId(updateId)
      for (const file of files) {
        if (!PHOTO_ALLOWED_TYPES.includes(file.type)) throw new Error(`${file.name}: use a JPG, PNG, WebP, AVIF or GIF image.`)
        if (file.size > PHOTO_MAX_BYTES) throw new Error(`${file.name}: each image must be 8MB or smaller.`)
        if (shouldUploadDirectly(file.size)) {
          // Larger than the 4.5 MB Function body limit: send straight to the private Blob store.
          // The server decides which store and token to use; none is ever available here.
          await upload(
            buildPhotoUploadPath(updateId, file.name),
            file,
            {
              access: 'private',
              handleUploadUrl: `/api/admin/crafttrack/updates/${updateId}/media`,
              clientPayload: JSON.stringify({ caption: photoCaption.trim() }),
            },
          )
        } else {
          const form = new FormData()
          form.append('file', file)
          if (photoCaption.trim()) form.append('caption', photoCaption.trim())
          const response = await fetch(`/api/admin/crafttrack/updates/${updateId}/media`, { method: 'POST', body: form })
          const uploaded = await response.json() as { ok: boolean; error?: string }
          if (!response.ok || !uploaded.ok) throw new Error(uploaded.error ?? `Could not upload ${file.name}.`)
        }
      }
      setSelectedId(updateId)
      setFiles([])
      setNotice('Draft saved. Customer visibility begins only after publishing.')
      await refresh()
      onChange()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save update.')
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    if (!selectedId) return
    setPublishing(true)
    setError(null)
    setNotice('')
    try {
      const res = await fetch(`/api/admin/crafttrack/updates/${selectedId}/publish`, { method: 'POST' })
      const data = await res.json() as { ok: boolean; notification?: string; unchanged?: boolean; error?: string }
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'Could not publish update.')
      if (data.unchanged) {
        // Nothing new to publish (e.g. a double click): no new version or email was created.
        setNotice('Already published. Nothing has changed since the last publish, so no new customer email was sent.')
      } else {
        setNotice(data.notification === 'SENT'
          ? 'Published. The customer notification email was sent.'
          : 'Published. Email delivery needs attention in Notifications.')
      }
      await refresh()
      onChange()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish update.')
    } finally {
      setPublishing(false)
    }
  }

  const selected = updates.find((update) => update.id === selectedId) ?? null
  const hasUnsavedChanges = files.length > 0 || Boolean(selected && (
    title !== selected.draftTitle ||
    body !== selected.draftBody ||
    occurredAt !== dateInput(selected.draftOccurredAt) ||
    nextMilestone !== (selected.draftNextMilestone ?? '') ||
    estimatedAt !== dateInput(selected.draftEstimatedAt)
  ))

  return (
    <section aria-labelledby="production-updates-heading">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h3 id="production-updates-heading" className="font-display text-xl text-ink">Dated production updates</h3>
          <p className="text-xs text-ink-m mt-1">Each update has its own work date, description and photo gallery.</p>
        </div>
        <button type="button" onClick={resetForm} className="text-xs text-ink underline underline-offset-4">+ New update</button>
      </div>

      {updates.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-5">
          {updates.map((update) => (
            <button key={update.id} type="button" onClick={() => edit(update)}
              className={`border rounded-sm px-3 py-2 text-left text-xs ${selectedId === update.id ? 'border-gold bg-ivory-d text-ink' : 'border-ivory-k text-ink-s'}`}>
              <span className="block font-medium">{update.draftTitle}</span>
              <span className="block text-2xs text-ink-m mt-1">{dateInput(update.draftOccurredAt)} · {update.publishedAt ? 'Published' : 'Draft'}</span>
            </button>
          ))}
        </div>
      )}

      <div className="max-w-2xl border border-ivory-k bg-white rounded-sm p-4 sm:p-5">
        <h4 className="text-sm text-ink font-medium mb-4">{selected ? 'Edit production update' : 'Create production update'}</h4>
        {error && <p role="alert" className="text-sm text-red-600 mb-3">{error}</p>}
        {notice && <p role="status" className="text-sm text-emerald-700 mb-3">{notice}</p>}
        <div className="flex flex-col gap-4">
          <AdminTextField label="Update title" name="update-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
          <AdminTextField label="Actual work date" name="update-date" type="date" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} />
          <AdminTextField label="What happened?" name="update-body" value={body} onChange={(e) => setBody(e.target.value)} multiline rows={4} required />
          <AdminTextField label="Next milestone (optional)" name="next-milestone" value={nextMilestone} onChange={(e) => setNextMilestone(e.target.value)} />
          <AdminTextField label="Estimated date (optional)" name="estimated-date" type="date" value={estimatedAt} onChange={(e) => setEstimatedAt(e.target.value)} />
          <div>
            <label className="block text-xs text-ink-m mb-2" htmlFor={`update-photos-${stageId}`}>Progress photographs (up to 8MB each)</label>
            <input id={`update-photos-${stageId}`} type="file" accept="image/*" multiple
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
              className="block w-full text-xs text-ink-s file:mr-3 file:rounded-sm file:border-0 file:bg-ivory-d file:px-3 file:py-2 file:text-xs file:text-ink" />
            {files.length > 0 && <p className="text-2xs text-ink-m mt-2">{files.length} new image(s) selected</p>}
            <div className="mt-3">
              <AdminTextField label="Caption for selected photos (optional)" name="photo-caption" value={photoCaption} onChange={(e) => setPhotoCaption(e.target.value)} />
            </div>
          </div>
          {selected?.media?.length ? (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {selected.media.map((photo) => (
                <div key={photo.id} className="aspect-square bg-ivory-d rounded-sm overflow-hidden">
                  {/* eslint-disable-next-line @next/next/no-img-element -- authenticated admin media proxy */}
                  <img src={`/api/admin/crafttrack/updates/media/${photo.id}`} alt={photo.caption ?? 'Production photo'} className="w-full h-full object-cover" />
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-4 mt-6">
          <button type="button" onClick={saveDraft} disabled={busy || publishing}
            className="text-sm text-ink underline underline-offset-4 disabled:opacity-50">{busy ? 'Saving…' : 'Save draft'}</button>
          <button type="button" onClick={publish} disabled={!selectedId || hasUnsavedChanges || busy || publishing}
            title={hasUnsavedChanges ? 'Save your changes before publishing.' : undefined}
            className="bg-ink text-gold-p rounded-sm px-5 py-2.5 text-sm disabled:opacity-50">{publishing ? 'Publishing…' : hasUnsavedChanges ? 'Save changes before publishing' : selected?.publishedAt ? 'Publish revision' : 'Publish update'}</button>
        </div>
      </div>
    </section>
  )
}
