'use client'

import { useEffect, useRef, useState } from 'react'
import { SAMPLE_PHOTO_ACCEPT, validateSamplePhoto } from '@/lib/crafttrack/samples/photo-rules'

const btn2 = 'border border-ink-m text-ink rounded-sm px-3 py-1.5 text-xs disabled:opacity-50'
const on = 'border border-ink bg-ink text-gold-p rounded-sm px-3 py-1.5 text-xs disabled:opacity-50'

/** OPTIONAL photograph for one sample item. Choosing nothing ("Skip for now") is a normal, complete state.
 * Shows a preview of the chosen file, and lets the admin replace or remove it before anything is uploaded.
 * It never uploads by itself: the parent decides when (right after creating the order, or on an "Upload" click). */
export default function ItemPhotoPicker({ file, onChange, disabled, itemLabel, hasExisting }: {
  file: File | null
  onChange: (file: File | null) => void
  disabled?: boolean
  itemLabel: string
  /** The item already has an uploaded photograph: choosing a new one means replacing it. */
  hasExisting?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (!file) { setPreview(null); return }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  function choose(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0]
    e.target.value = '' // lets the same file be chosen again after Remove
    if (!picked) return
    const reason = validateSamplePhoto(picked)
    if (reason) { setProblem(reason); return }
    setProblem(null)
    onChange(picked)
  }
  const open = () => inputRef.current?.click()
  const skip = () => { setProblem(null); onChange(null) }

  return (
    <div className="flex flex-col gap-2" data-testid="item-photo-picker">
      <input ref={inputRef} type="file" accept={SAMPLE_PHOTO_ACCEPT} className="sr-only" tabIndex={-1} aria-label={`Photograph for ${itemLabel}`} disabled={disabled} onChange={choose} />
      {file && preview ? (
        <div className="flex items-start gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- local blob preview of the file just chosen, never uploaded by this component */}
          <img src={preview} alt={`Preview of the photograph for ${itemLabel}`} className="w-28 h-20 object-cover rounded-sm bg-ivory-d" />
          <div className="flex flex-col gap-1.5 text-xs">
            <span className="text-ink-m break-all max-w-[14rem]">{file.name}</span>
            <div className="flex gap-2">
              <button type="button" className={btn2} disabled={disabled} onClick={open}>Replace</button>
              <button type="button" className={btn2} disabled={disabled} onClick={skip}>Remove</button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Photograph for ${itemLabel} (optional)`}>
          <button type="button" className={btn2} disabled={disabled} onClick={open}>{hasExisting ? 'Choose a replacement photograph' : 'Upload photograph'}</button>
          {!hasExisting && <button type="button" className={on} aria-pressed="true" disabled={disabled} onClick={skip}>Skip for now</button>}
          <span className="text-xs text-ink-m">{hasExisting ? 'JPG, JPEG, PNG or WebP · up to 8MB.' : 'Optional · JPG, JPEG, PNG or WebP · up to 8MB. You can add one later.'}</span>
        </div>
      )}
      {problem && <p role="alert" className="text-xs text-red-600">{problem}</p>}
    </div>
  )
}
