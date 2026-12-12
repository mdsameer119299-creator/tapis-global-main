'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import AdminTextField from '@/components/crafttrack/admin/AdminTextField'
import AdminSelect from '@/components/crafttrack/admin/AdminSelect'
import AdminCombobox, { type CustomerRefValue } from '@/components/crafttrack/admin/AdminCombobox'
import ItemPhotoPicker from '@/components/crafttrack/samples/ItemPhotoPicker'
import { INITIAL_READY_ITEM_SLOTS, SAMPLE_TYPES, SAMPLE_TYPE_LABELS, SAMPLE_WORKFLOW_LABELS, type SampleTypeName, type SampleWorkflowName } from '@/lib/crafttrack/samples/constants'

type ItemDraft = { sampleType: SampleTypeName; customTypeLabel: string; productName: string; specifications: string; quantity: string; photo: File | null }
const blank = (): ItemDraft => ({ sampleType: 'HAND_TUFTED', customTypeLabel: '', productName: '', specifications: '', quantity: '1', photo: null })

export default function NewSampleForm() {
  const router = useRouter()
  const [workflow, setWorkflow] = useState<SampleWorkflowName>('READY_DISPATCH')
  const [customer, setCustomer] = useState<CustomerRefValue>(null)
  const [reference, setReference] = useState('')
  const [notes, setNotes] = useState('')
  const [items, setItems] = useState<ItemDraft[]>(Array.from({ length: INITIAL_READY_ITEM_SLOTS }, blank))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Set once the order exists but some optional photographs could not be uploaded: the order is NOT created again.
  const [created, setCreated] = useState<{ id: string; sampleNumber: string; failed: string[] } | null>(null)

  function changeWorkflow(next: SampleWorkflowName) {
    setWorkflow(next)
    setItems((cur) => (next === 'READY_DISPATCH' ? Array.from({ length: Math.max(INITIAL_READY_ITEM_SLOTS, cur.length) }, (_, i) => cur[i] ?? blank()) : cur.slice(0, Math.max(1, cur.filter((i) => i.productName.trim()).length)) ))
  }
  const setItem = (i: number, patch: Partial<ItemDraft>) => setItems((cur) => cur.map((it, idx) => (idx === i ? { ...it, ...patch } : it)))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!customer) return setError('Choose an existing customer or create a new one.')
    if (customer.mode === 'new' && (!customer.name.trim() || !customer.email.trim())) return setError('Enter the new customer’s name and email.')
    // Empty slots are ignored; a slot that has anything in it must be complete.
    const filled = items.filter((i) => i.productName.trim() || i.specifications.trim() || i.photo)
    if (filled.length === 0) return setError('Add at least one sample item.')
    for (const i of filled) if (!i.productName.trim()) return setError('Give every item a name.')
    setBusy(true)
    const payload = {
      workflow,
      customer: customer.mode === 'existing' ? { mode: 'existing' as const, customerId: customer.customerId } : { mode: 'new' as const, name: customer.name, email: customer.email },
      customerReference: reference.trim() || null,
      notes: notes.trim() || null,
      items: filled.map((i) => ({
        sampleType: i.sampleType,
        customTypeLabel: i.sampleType === 'CUSTOM' ? i.customTypeLabel.trim() || null : null,
        productName: i.productName.trim(),
        specifications: i.specifications.trim() || null,
        quantityRequested: Math.max(1, Number.parseInt(i.quantity, 10) || 1),
      })),
    }
    try {
      const res = await fetch('/api/admin/crafttrack/samples', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const data = (await res.json()) as { ok: boolean; error?: string; sample?: { id: string; sampleNumber: string }; items?: Array<{ id: string }> }
      if (!res.ok || !data.ok || !data.sample) { setError(data.error ?? 'Could not create the sample order.'); setBusy(false); return }
      // The order exists now. Photographs are optional extras: any that fail never undo or block the order.
      const failed: string[] = []
      for (let n = 0; n < filled.length; n++) {
        const photo = filled[n].photo
        const itemId = data.items?.[n]?.id
        if (!photo) continue
        let ok = false
        if (itemId) {
          try {
            const fd = new FormData(); fd.set('file', photo); fd.set('kind', 'ITEM_PHOTO'); fd.set('targetId', itemId)
            ok = (await fetch(`/api/admin/crafttrack/samples/${data.sample.id}/media`, { method: 'POST', body: fd })).ok
          } catch { ok = false }
        }
        if (!ok) failed.push(filled[n].productName.trim())
      }
      if (failed.length) { setCreated({ id: data.sample.id, sampleNumber: data.sample.sampleNumber, failed }); setBusy(false); return }
      router.push(`/admin/crafttrack/samples/${data.sample.id}`)
    } catch {
      setError('Could not create the sample order.')
      setBusy(false)
    }
  }

  if (created) {
    return (
      <div className="flex flex-col gap-4" role="status">
        <p className="text-sm text-ink">Sample order <strong>{created.sampleNumber}</strong> was created. {created.failed.length === 1 ? 'One photograph' : `${created.failed.length} photographs`} could not be uploaded ({created.failed.join(', ')}). Photographs are optional: you can add them from the order page.</p>
        <button type="button" onClick={() => router.push(`/admin/crafttrack/samples/${created.id}`)} className="self-start bg-ink text-gold-p rounded-sm px-5 py-2.5 text-sm">Open the order</button>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <AdminSelect
        label="Workflow"
        name="workflow"
        value={workflow}
        onChange={(e) => changeWorkflow(e.target.value as SampleWorkflowName)}
        options={[
          { value: 'READY_DISPATCH', label: `${SAMPLE_WORKFLOW_LABELS.READY_DISPATCH} — send samples that already exist` },
          { value: 'CUSTOMER_REQUEST', label: `${SAMPLE_WORKFLOW_LABELS.CUSTOMER_REQUEST} — prepare new samples` },
        ]}
      />
      <AdminCombobox label="Customer" value={customer} onChange={setCustomer} />
      <AdminTextField label="Customer reference (optional)" name="reference" value={reference} onChange={(e) => setReference(e.target.value)} />
      <AdminTextField label="Internal notes (never shown to the customer)" name="notes" value={notes} onChange={(e) => setNotes(e.target.value)} multiline rows={2} />

      <div className="border-t border-ivory-k pt-5 flex flex-col gap-6">
        <div>
          <h2 className="font-display text-lg text-ink">Sample items</h2>
          <p className="text-xs text-ink-m">Name, short description and quantity. A photograph of each sample is optional: add it now, or choose Skip for now and add it later from the order page.</p>
        </div>
        {items.map((it, i) => (
          <fieldset key={i} className="flex flex-col gap-4 border border-ivory-k rounded-sm p-4">
            <legend className="text-2xs uppercase tracking-wide text-ink-m px-1">Item {i + 1}</legend>
            <AdminTextField label="Sample name" name={`name-${i}`} value={it.productName} onChange={(e) => setItem(i, { productName: e.target.value })} />
            <AdminSelect label="Type" name={`type-${i}`} value={it.sampleType} onChange={(e) => setItem(i, { sampleType: e.target.value as SampleTypeName })} options={SAMPLE_TYPES.map((t) => ({ value: t, label: SAMPLE_TYPE_LABELS[t] }))} />
            {it.sampleType === 'CUSTOM' && <AdminTextField label="Custom type" name={`custom-${i}`} value={it.customTypeLabel} onChange={(e) => setItem(i, { customTypeLabel: e.target.value })} />}
            <AdminTextField label="Short description" name={`desc-${i}`} value={it.specifications} onChange={(e) => setItem(i, { specifications: e.target.value })} multiline rows={2} />
            <AdminTextField label="Quantity" name={`qty-${i}`} type="number" value={it.quantity} onChange={(e) => setItem(i, { quantity: e.target.value })} />
            <ItemPhotoPicker itemLabel={it.productName.trim() || `item ${i + 1}`} file={it.photo} onChange={(f) => setItem(i, { photo: f })} disabled={busy} />
          </fieldset>
        ))}
        <button type="button" onClick={() => setItems((c) => [...c, blank()])} className="self-start text-sm underline underline-offset-4 text-ink-s">+ Add another item</button>
      </div>
      <button type="submit" disabled={busy} className="self-start bg-ink text-gold-p rounded-sm px-5 py-2.5 text-sm disabled:opacity-60">{busy ? 'Creating…' : 'Create sample order'}</button>
      <p className="text-xs text-ink-m">Creating a sample order sends no email.</p>
    </form>
  )
}
