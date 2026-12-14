'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import ItemPhotoPicker from '@/components/crafttrack/samples/ItemPhotoPicker'
import { SAMPLE_PHOTO_ACCEPT } from '@/lib/crafttrack/samples/photo-rules'
import {
  nextSampleStage, reviewTitle, SAMPLE_TYPE_LABELS, SAMPLE_WORKFLOW_LABELS, sampleStageLabel, stagesFor,
  type SampleStageName, type SampleTypeName, type SampleWorkflowName,
} from '@/lib/crafttrack/samples/constants'

type Sample = any

const card = 'bg-white border border-ivory-k rounded-sm p-5 mb-6'
const h2 = 'font-display text-lg text-ink mb-3'
const btn = 'bg-ink text-gold-p rounded-sm px-4 py-2 text-sm disabled:opacity-50'
const btn2 = 'border border-ink-m text-ink rounded-sm px-3 py-1.5 text-xs disabled:opacity-50'
const input = 'border border-ivory-k rounded-sm px-2 py-1.5 text-sm w-full bg-white'
const day = (v?: string | null) => (v ? new Date(v).toISOString().slice(0, 10) : '—')
const stamp = (v?: string | null) => (v ? `${new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })} IST` : '—')

export default function AdminSampleWorkspace({ sample }: { sample: Sample }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)
  const workflow = sample.workflow as SampleWorkflowName
  const stage = sample.currentStage as SampleStageName
  const closed = Boolean(sample.closedAt)
  const locked = closed || Boolean(sample.evaluationRequestedAt)
  const sixStage = workflow === 'CUSTOMER_REQUEST'
  const next = nextSampleStage(workflow, stage)
  const dispatchStages = sixStage ? ['READY_FOR_DISPATCH', 'DISPATCHED'] : ['READY_TO_DISPATCH', 'DISPATCHED']
  const canDispatch = !locked && dispatchStages.includes(stage)

  async function call(url: string, method: string, body?: unknown, ok?: string) {
    setBusy(true); setMessage(null)
    try {
      const res = await fetch(url, { method, headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' }, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.ok === false) { setMessage({ kind: 'error', text: data.error ?? 'Something went wrong.' }); return false }
      setMessage({ kind: 'ok', text: ok ?? 'Saved.' }); router.refresh(); return true
    } finally { setBusy(false) }
  }
  const base = `/api/admin/crafttrack/samples/${sample.id}`

  const upload = (kind: 'UPDATE_PHOTO' | 'ITEM_PHOTO' | 'COURIER_DOCUMENT', targetId: string) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return
    const fd = new FormData(); fd.set('file', file); fd.set('kind', kind); fd.set('targetId', targetId)
    void call(`${base}/media`, 'POST', fd, 'Uploaded (private until you publish it).'); e.target.value = ''
  }
  // Optional item photographs: a chosen-but-not-yet-uploaded file per item, and which photograph is awaiting a remove confirmation.
  const [pending, setPending] = useState<Record<string, File | null>>({})
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  async function uploadItemPhoto(itemId: string, replaceIds: string[]) {
    const file = pending[itemId]; if (!file) return
    const fd = new FormData(); fd.set('file', file); fd.set('kind', 'ITEM_PHOTO'); fd.set('targetId', itemId)
    const done = replaceIds.length ? 'Replaced. The new photograph is private until you publish it.' : 'Uploaded (private until you publish it).'
    // Upload the new file first; only then remove the old one, so a failed upload never leaves the item without its photograph.
    if (!(await call(`${base}/media`, 'POST', fd, done))) return
    for (const id of replaceIds) await call(`${base}/media/${id}`, 'DELETE', undefined, done)
    setPending((p) => ({ ...p, [itemId]: null }))
  }
  const MediaList = ({ media, removable }: { media: any[]; removable?: boolean }) => (
    <ul className="flex flex-wrap gap-3 mt-2">
      {media.map((m) => (
        <li key={m.id} className="text-xs w-28">
          {/* eslint-disable-next-line @next/next/no-img-element -- private admin preview streamed by an authenticated route */}
          <img src={`${base}/media/${m.id}`} alt={m.caption ?? ''} className="w-28 h-20 object-cover rounded-sm bg-ivory-d" />
          <button disabled={busy} className={`${btn2} mt-1 w-full`} onClick={() => call(`${base}/media/${m.id}`, 'PATCH', { published: !m.isPublished }, m.isPublished ? 'Hidden from the customer.' : 'Now visible to the customer.')}>
            {m.isPublished ? 'Visible · hide' : 'Private · publish'}
          </button>
          {removable && (confirmRemove === m.id ? (
            <div className="flex gap-1 mt-1">
              <button disabled={busy} className={`${btn2} flex-1`} onClick={async () => { setConfirmRemove(null); await call(`${base}/media/${m.id}`, 'DELETE', undefined, 'Photograph removed.') }}>Confirm</button>
              <button disabled={busy} className={`${btn2} flex-1`} onClick={() => setConfirmRemove(null)}>Keep</button>
            </div>
          ) : (
            <button disabled={busy} className={`${btn2} mt-1 w-full`} onClick={() => setConfirmRemove(m.id)}>Remove</button>
          ))}
        </li>
      ))}
    </ul>
  )

  // forms
  const [item, setItem] = useState({ productName: '', sampleType: 'HAND_TUFTED', customTypeLabel: '', specifications: '', quantity: '1' })
  const [qc, setQc] = useState({ result: 'PASS', notes: '' })
  const [upd, setUpd] = useState({ title: '', body: '' })
  const [disp, setDisp] = useState({ courierName: '', trackingNumber: '', trackingUrl: '', dispatchedAt: new Date().toISOString().slice(0, 10), expectedDeliveryAt: '', customerNote: '' })
  const [qty, setQty] = useState<Record<string, string>>({})
  const [deliveredOn, setDeliveredOn] = useState<Record<string, string>>({})
  const [customerReference, setCustomerReference] = useState(sample.customerReference ?? '')
  const [internalNotes, setInternalNotes] = useState(sample.notes ?? '')
  const [workflowDraft, setWorkflowDraft] = useState<SampleWorkflowName>(sample.workflow as SampleWorkflowName)
  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  const [itemDraft, setItemDraft] = useState({ productName: '', specifications: '', quantityRequested: '1' })

  const lines = Object.entries(qty).map(([sampleItemId, q]) => ({ sampleItemId, quantity: Number.parseInt(q, 10) })).filter((l) => l.quantity > 0)
  const latestQc = sample.qualityChecks?.[0]

  return (
    <div>
      <div className="mb-6">
        <h1 className="font-display text-2xl text-ink">{sample.sampleNumber}</h1>
        <p className="text-sm text-ink-m">{SAMPLE_WORKFLOW_LABELS[workflow]} · {sample.customer.name} ({sample.customer.email})</p>
      </div>
      {message && <p role="status" className={`mb-4 text-sm ${message.kind === 'error' ? 'text-red-600' : 'text-ink-s'}`}>{message.text}</p>}

      <section className={card} aria-labelledby="details-h">
        <h2 id="details-h" className={h2}>Sample details</h2>
        <p className="text-xs text-ink-m mb-3">Correct an internal reference or note. Customer name and email remain managed in the customer record.</p>
        <form className="grid gap-3" onSubmit={async (e) => {
          e.preventDefault()
          if (await call(base, 'PATCH', { customerReference: customerReference.trim() || null, notes: internalNotes.trim() || null, workflow: workflowDraft }, 'Sample details updated.')) router.refresh()
        }}>
          <label className="grid gap-1 text-xs text-ink-m">Sample workflow
            <select className={input} value={workflowDraft} onChange={(e) => setWorkflowDraft(e.target.value as SampleWorkflowName)} disabled={locked}>
              <option value="READY_DISPATCH">Ready Sample Dispatch — 3 stages</option>
              <option value="CUSTOMER_REQUEST">Sample Making — 6 stages</option>
            </select>
            <span className="text-2xs text-ink-m">You can correct the workflow before progress, updates, quality checks or dispatches are recorded.</span>
          </label>
          <label className="grid gap-1 text-xs text-ink-m">Customer reference
            <input className={input} value={customerReference} onChange={(e) => setCustomerReference(e.target.value)} disabled={locked} maxLength={200} />
          </label>
          <label className="grid gap-1 text-xs text-ink-m">Internal notes (never shown to the customer)
            <textarea className={input} rows={2} value={internalNotes} onChange={(e) => setInternalNotes(e.target.value)} disabled={locked} maxLength={2000} />
          </label>
          <button type="submit" className={btn2 + ' self-start'} disabled={busy || locked}>Save sample details</button>
          {locked && <p className="text-xs text-ink-m">Details are locked once customer evaluation has been enabled or submitted.</p>}
        </form>
      </section>

      <section className={card} aria-labelledby="stage-h">
        <h2 id="stage-h" className={h2}>Stage</h2>
        <ol className="flex flex-wrap gap-2 mb-4 text-xs">
          {stagesFor(workflow).map((s) => {
            const row = sample.stages.find((x: any) => x.stage === s.key)
            const status = row?.status ?? 'PENDING'
            return <li key={s.key} className={`rounded-full px-3 py-1 ${status === 'COMPLETE' ? 'bg-ink text-gold-p' : status === 'IN_PROGRESS' ? 'bg-gold text-ink' : 'bg-ivory-d text-ink-m'}`}>{s.sequence}. {s.label}</li>
          })}
        </ol>
        {closed ? (
          <p className="text-sm">Closed — customer decision: <strong>{sample.outcome === 'APPROVED' ? 'Approved' : 'Not approved'}</strong>.</p>
        ) : next && next !== 'CLIENT_EVALUATION' ? (
          <button disabled={busy} className={btn} onClick={() => call(`${base}/stage`, 'POST', { toStage: next }, `Moved to ${sampleStageLabel(workflow, next)}.`)}>Move to {sampleStageLabel(workflow, next)}</button>
        ) : (
          <p className="text-sm text-ink-m">{sample.evaluationRequestedAt ? `${reviewTitle(workflow)} is enabled — waiting for the customer.` : 'Use “Enable ' + reviewTitle(workflow).toLowerCase() + '” below once everything is dispatched and delivered.'}</p>
        )}
        {!sixStage && <p className="text-xs text-ink-m mt-2">Ready Sample Dispatch has three stages only — no preparation or quality check.</p>}
      </section>

      <section className={card} aria-labelledby="items-h">
        <h2 id="items-h" className={h2}>Sample items</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm mb-2">
            <thead className="text-left text-2xs uppercase tracking-wide text-ink-m"><tr><th className="py-2 pr-3">Item</th><th className="pr-3">Type</th><th className="pr-3">Requested</th><th className="pr-3">Dispatched</th><th>Remaining</th><th>Actions</th></tr></thead>
            <tbody>
              {sample.items.map((i: any) => (
                <tr key={i.id} className="border-t border-ivory-k align-top">
                  <td className="py-2 pr-3">
                    <div>{i.productName}</div><div className="text-xs text-ink-m">{i.specifications}</div>
                    <div className="mt-2 flex flex-col gap-2">
                      <MediaList media={i.media} removable={!closed} />
                      {!closed && (
                        <>
                          <ItemPhotoPicker itemLabel={i.productName} file={pending[i.id] ?? null} onChange={(f) => setPending((p) => ({ ...p, [i.id]: f }))} disabled={busy} hasExisting={i.media.length > 0} />
                          {pending[i.id] && (
                            <button type="button" disabled={busy} className={`${btn2} self-start`} onClick={() => uploadItemPhoto(i.id, i.media.map((m: any) => m.id))}>
                              {i.media.length > 0 ? 'Replace current photograph' : 'Upload this photograph'}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                  <td className="pr-3">{i.sampleType === 'CUSTOM' ? i.customTypeLabel : SAMPLE_TYPE_LABELS[i.sampleType as SampleTypeName]}</td>
                  <td className="pr-3">{i.quantityRequested}</td><td className="pr-3">{i.quantityDispatched}</td><td>{i.quantityRequested - i.quantityDispatched}</td>
                  <td className="py-2 pl-2">
                    {!locked && (editingItemId === i.id ? (
                      <div className="min-w-44 space-y-1">
                        <input aria-label="Edit sample name" className={input} value={itemDraft.productName} onChange={(e) => setItemDraft({ ...itemDraft, productName: e.target.value })} />
                        <input aria-label="Edit sample description" className={input} value={itemDraft.specifications} onChange={(e) => setItemDraft({ ...itemDraft, specifications: e.target.value })} placeholder="Description" />
                        <input aria-label="Edit requested quantity" type="number" min={Math.max(1, i.quantityDispatched)} className={input} value={itemDraft.quantityRequested} onChange={(e) => setItemDraft({ ...itemDraft, quantityRequested: e.target.value })} />
                        <div className="flex gap-2">
                          <button type="button" className={btn2} disabled={busy} onClick={async () => {
                            const ok = await call(`${base}/items/${i.id}`, 'PATCH', { productName: itemDraft.productName, specifications: itemDraft.specifications.trim() || null, quantityRequested: Number.parseInt(itemDraft.quantityRequested, 10) }, 'Sample item updated.')
                            if (ok) setEditingItemId(null)
                          }}>Save</button>
                          <button type="button" className={btn2} disabled={busy} onClick={() => setEditingItemId(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <button type="button" className="text-xs underline underline-offset-4" disabled={busy} onClick={() => {
                        setEditingItemId(i.id)
                        setItemDraft({ productName: i.productName, specifications: i.specifications ?? '', quantityRequested: String(i.quantityRequested) })
                      }}>Edit</button>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!locked && (
          <form className="grid sm:grid-cols-5 gap-2 mt-3 items-end" onSubmit={async (e) => { e.preventDefault(); if (await call(`${base}/items`, 'POST', { sampleType: item.sampleType, customTypeLabel: item.sampleType === 'CUSTOM' ? item.customTypeLabel : null, productName: item.productName, specifications: item.specifications || null, quantityRequested: Math.max(1, Number.parseInt(item.quantity, 10) || 1) }, 'Item added.')) setItem({ ...item, productName: '', specifications: '', quantity: '1' }) }}>
            <input aria-label="Sample name" placeholder="Sample name" className={input} value={item.productName} onChange={(e) => setItem({ ...item, productName: e.target.value })} required />
            <select aria-label="Type" className={input} value={item.sampleType} onChange={(e) => setItem({ ...item, sampleType: e.target.value })}>{Object.entries(SAMPLE_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input aria-label="Short description" placeholder="Short description" className={input} value={item.specifications} onChange={(e) => setItem({ ...item, specifications: e.target.value })} />
            <input aria-label="Quantity" type="number" min={1} className={input} value={item.quantity} onChange={(e) => setItem({ ...item, quantity: e.target.value })} />
            <button disabled={busy} className={btn}>Add item</button>
            {item.sampleType === 'CUSTOM' && <input aria-label="Custom type" placeholder="Custom type" className={`${input} sm:col-span-5`} value={item.customTypeLabel} onChange={(e) => setItem({ ...item, customTypeLabel: e.target.value })} />}
          </form>
        )}
      </section>

      {sixStage && (
        <section className={card} aria-labelledby="qc-h">
          <h2 id="qc-h" className={h2}>Quality check</h2>
          <p className="text-xs text-ink-m mb-2">A basic Pass / Fail. Internal only — the customer never sees it. The latest result counts.</p>
          {latestQc && <p className="text-sm mb-2">Latest: <strong>{latestQc.result === 'PASS' ? 'Pass' : 'Fail'}</strong> · {day(latestQc.checkedAt)} {latestQc.notes ? `· ${latestQc.notes}` : ''}</p>}
          {stage === 'QUALITY_CHECK' && !locked ? (
            <form className="flex flex-wrap gap-2 items-end" onSubmit={(e) => { e.preventDefault(); void call(`${base}/quality-checks`, 'POST', { result: qc.result, notes: qc.notes || null }, 'Quality check recorded.') }}>
              <select aria-label="Result" className={`${input} max-w-[8rem]`} value={qc.result} onChange={(e) => setQc({ ...qc, result: e.target.value })}><option value="PASS">Pass</option><option value="FAIL">Fail</option></select>
              <input aria-label="Note" placeholder="Note (optional)" className={`${input} max-w-xs`} value={qc.notes} onChange={(e) => setQc({ ...qc, notes: e.target.value })} />
              <button disabled={busy} className={btn}>Record result</button>
            </form>
          ) : <p className="text-xs text-ink-m">Recorded while the sample is at the Quality Check stage.</p>}
        </section>
      )}

      {sixStage && (
        <section className={card} aria-labelledby="upd-h">
          <h2 id="upd-h" className={h2}>Progress updates and photos</h2>
          <p className="text-xs text-ink-m mb-3">Drafts and uploaded photos stay private until you publish. Publishing emails the customer once.</p>
          {sample.updates.map((u: any) => (
            <div key={u.id} className="border-t border-ivory-k py-3 text-sm">
              <div className="flex justify-between gap-3"><strong>{u.title}</strong><span className="text-xs text-ink-m">{u.publishedAt ? `Published ${day(u.publishedAt)}` : 'Draft'}</span></div>
              <p className="text-ink-s">{u.body}</p>
              {!u.publishedAt && !closed && (
                <div className="flex gap-3 mt-2 items-center">
                  <label className="text-xs underline underline-offset-4 cursor-pointer">Add photo<input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={upload('UPDATE_PHOTO', u.id)} /></label>
                  <button disabled={busy} className={btn2} onClick={() => call(`${base}/updates/${u.id}/publish`, 'POST', undefined, 'Published and customer notified.')}>Publish</button>
                </div>
              )}
              <MediaList media={u.media} />
            </div>
          ))}
          {!closed && (
            <form className="grid gap-2 mt-3" onSubmit={async (e) => { e.preventDefault(); if (await call(`${base}/updates`, 'POST', upd, 'Draft saved.')) setUpd({ title: '', body: '' }) }}>
              <input aria-label="Update title" placeholder="Title" className={input} value={upd.title} onChange={(e) => setUpd({ ...upd, title: e.target.value })} required />
              <textarea aria-label="Update message" placeholder="Message for the customer" rows={3} className={input} value={upd.body} onChange={(e) => setUpd({ ...upd, body: e.target.value })} required />
              <button disabled={busy} className={`${btn} self-start`}>Save draft</button>
            </form>
          )}
        </section>
      )}

      <section className={card} aria-labelledby="disp-h">
        <h2 id="disp-h" className={h2}>Dispatches</h2>
        {sample.dispatches.length === 0 && <p className="text-sm text-ink-m mb-2">No dispatch recorded yet.</p>}
        {sample.dispatches.map((d: any) => (
          <div key={d.id} className="border-t border-ivory-k py-3 text-sm">
            <div className="flex justify-between gap-3"><strong>{d.reference}</strong><span className="text-xs text-ink-m">{d.actualDeliveryAt ? `Delivered ${day(d.actualDeliveryAt)}` : 'Not delivered yet'}</span></div>
            <p className="text-ink-s">{d.courierName} · AWB {d.trackingNumber} · sent {day(d.dispatchedAt)} · expected {day(d.expectedDeliveryAt)}</p>
            <p className="text-xs text-ink-m">{d.items.map((l: any) => `${l.quantity} × ${l.sampleItem.productName}`).join(', ')}</p>
            <div className="mt-2 flex flex-wrap gap-3 items-center">
              {!closed && <label className="text-xs underline underline-offset-4 cursor-pointer">Attach courier receipt / AWB slip (optional)<input type="file" accept={SAMPLE_PHOTO_ACCEPT} className="sr-only" disabled={busy} onChange={upload('COURIER_DOCUMENT', d.id)} /></label>}
              {!d.actualDeliveryAt && !closed && (stage === 'DISPATCHED' || stage === 'CLIENT_EVALUATION') && (
                <span className="flex gap-2 items-center"><input aria-label="Delivered on" type="date" className={`${input} w-40`} value={deliveredOn[d.id] ?? new Date().toISOString().slice(0, 10)} onChange={(e) => setDeliveredOn({ ...deliveredOn, [d.id]: e.target.value })} /><button disabled={busy} className={btn2} onClick={() => call(`${base}/dispatches/${d.id}/delivered`, 'POST', { actualDeliveryAt: deliveredOn[d.id] ?? new Date().toISOString().slice(0, 10) }, 'Marked delivered.')}>Mark delivered</button></span>
              )}
            </div>
            <MediaList media={d.media} />
          </div>
        ))}
        {canDispatch ? (
          <form className="grid gap-3 mt-4 border-t border-ivory-k pt-4" onSubmit={async (e) => { e.preventDefault(); if (await call(`${base}/dispatches`, 'POST', { ...disp, trackingUrl: disp.trackingUrl || null, expectedDeliveryAt: disp.expectedDeliveryAt || null, customerNote: disp.customerNote || null, lines }, 'Dispatch recorded.')) setQty({}) }}>
            <h3 className="text-sm font-medium text-ink">Record a dispatch</h3>
            <div className="grid sm:grid-cols-2 gap-2">
              <input aria-label="Courier company" placeholder="Courier company" className={input} value={disp.courierName} onChange={(e) => setDisp({ ...disp, courierName: e.target.value })} required />
              <input aria-label="AWB / tracking number" placeholder="AWB / tracking number" className={input} value={disp.trackingNumber} onChange={(e) => setDisp({ ...disp, trackingNumber: e.target.value })} required />
              <input aria-label="Tracking URL" placeholder="Tracking URL (https://…)" className={input} value={disp.trackingUrl} onChange={(e) => setDisp({ ...disp, trackingUrl: e.target.value })} />
              <input aria-label="Dispatch date" type="date" className={input} value={disp.dispatchedAt} onChange={(e) => setDisp({ ...disp, dispatchedAt: e.target.value })} required />
              <input aria-label="Expected delivery" type="date" className={input} value={disp.expectedDeliveryAt} onChange={(e) => setDisp({ ...disp, expectedDeliveryAt: e.target.value })} />
              <input aria-label="Note for the customer" placeholder="Note for the customer (optional)" className={input} value={disp.customerNote} onChange={(e) => setDisp({ ...disp, customerNote: e.target.value })} />
            </div>
            <div>
              <p className="text-xs text-ink-m mb-1">Quantity in this dispatch (cannot exceed what is left):</p>
              {sample.items.filter((i: any) => i.quantityRequested - i.quantityDispatched > 0).map((i: any) => (
                <label key={i.id} className="flex items-center gap-3 text-sm py-1"><input type="number" min={0} max={i.quantityRequested - i.quantityDispatched} className={`${input} w-24`} value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} aria-label={`Quantity of ${i.productName}`} /> {i.productName} <span className="text-xs text-ink-m">(left: {i.quantityRequested - i.quantityDispatched})</span></label>
              ))}
              {sample.items.every((i: any) => i.quantityRequested - i.quantityDispatched === 0) && <p className="text-sm text-ink-m">Everything requested has been dispatched.</p>}
            </div>
            <button disabled={busy || lines.length === 0} className={`${btn} self-start`}>Record dispatch</button>
          </form>
        ) : !closed && <p className="text-xs text-ink-m mt-2">Dispatches can be recorded once the sample is {sixStage ? 'Ready for Dispatch' : 'Ready to Dispatch'}, and until {reviewTitle(workflow).toLowerCase()} is enabled.</p>}
      </section>

      <section className={card} aria-labelledby="eval-h">
        <h2 id="eval-h" className={h2}>{reviewTitle(workflow)}</h2>
        {sample.evaluation ? (
          <div className="text-sm"><p>Decision: <strong>{sample.evaluation.decision === 'APPROVED' ? 'Approved' : 'Not approved'}</strong>{sample.evaluation.rating ? ` · ${sample.evaluation.rating}/5` : ''}</p>{sample.evaluation.feedback && <p className="mt-2 whitespace-pre-wrap text-ink-s">“{sample.evaluation.feedback}”</p>}<p className="text-xs text-ink-m mt-1">Submitted {day(sample.evaluation.submittedAt)}</p></div>
        ) : sample.evaluationRequestedAt ? (
          <p className="text-sm text-ink-m">Enabled {day(sample.evaluationRequestedAt)} — waiting for the customer’s decision.</p>
        ) : (
          <>
            {sample.readiness.ready ? <p className="text-sm mb-2">All quantities are dispatched and delivered.</p> : <ul className="list-disc pl-5 text-sm text-ink-s mb-2">{sample.readiness.reasons.map((r: string) => <li key={r}>{r}</li>)}</ul>}
            <button disabled={busy || !sample.readiness.ready || stage !== 'DISPATCHED'} className={btn} onClick={() => call(`${base}/evaluation/enable`, 'POST', undefined, `${reviewTitle(workflow)} enabled and customer notified.`)}>Enable {reviewTitle(workflow).toLowerCase()}</button>
            <p className="text-xs text-ink-m mt-2">The customer chooses Approved or Not approved (rating and feedback optional), once. There is no revision option.</p>
          </>
        )}
      </section>

      <section className={card} aria-labelledby="log-h">
        <h2 id="log-h" className={h2}>Internal log</h2>
        <ul className="text-xs text-ink-s space-y-1 mb-4">{sample.events.map((e: any) => <li key={e.id}>{day(e.occurredAt)} · {e.summary} <span className="text-ink-m">({e.actor})</span></li>)}</ul>
        <div className="border-t border-ivory-k pt-4 mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <div><h3 className="text-sm text-ink font-medium">Customer email notifications</h3><p className="text-xs text-ink-m">Welcome and password setup can be sent again if the customer did not receive the message.</p></div>
            <button className={btn2} disabled={busy} onClick={() => call(`${base}/welcome`, 'POST', undefined, 'Welcome and password setup email accepted by the email provider.')}>Send / Resend welcome email</button>
          </div>
          {sample.notifications.length === 0 ? <p className="text-xs text-ink-m">No email attempts recorded yet.</p> : (
            <ul className="text-xs text-ink-s space-y-2">{sample.notifications.map((n: any) => (
              <li key={n.id} className="border-t border-ivory-k pt-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><strong>{n.type.replaceAll('_', ' ')}</strong><span>→ {n.recipientEmail}</span><span className={n.status === 'SENT' ? 'text-green-700' : n.status === 'FAILED' ? 'text-red-600' : 'text-amber-700'}>{n.status}</span><span className="text-ink-m">{n.sentAt ? `Sent ${day(n.sentAt)}` : `Attempted ${day(n.attemptedAt)}`}</span>
                {n.status === 'FAILED' && <button className="underline" disabled={busy} onClick={() => call(`${base}/notifications/${n.id}/retry`, 'POST', undefined, 'Retry completed. Refresh to confirm delivery status.')}>Retry</button>}</div>
                {n.type === 'EVALUATION_SUBMITTED_ADMIN' ? null : (
                  <p className="mt-1 text-2xs text-ink-m">
                    {n.openedAt ? <strong className="text-green-700">Open detected</strong> : 'No open detected'}
                    {n.openedAt ? ` · first ${stamp(n.openedAt)}` : ''}
                    {n.openedAt && n.openCount > 1 && n.lastOpenedAt ? ` · latest ${stamp(n.lastOpenedAt)}` : ''}
                    {` · ${n.openCount ?? 0} image request${n.openCount === 1 ? '' : 's'}`}
                    {n.adminOpenNotifiedAt ? ` · admin notice queued ${stamp(n.adminOpenNotifiedAt)}` : ''}
                    {` · ${n.clickCount ?? 0} click event${n.clickCount === 1 ? '' : 's'}${n.clickedAt ? ` · first clicked ${day(n.clickedAt)}` : ' · no tracked clicks'}`}
                  </p>
                )}
                {n.errorMessage && <p className="mt-1 text-red-600">Provider error: {n.errorMessage}</p>}
              </li>
            ))}</ul>
          )}
        </div>
      </section>
    </div>
  )
}
