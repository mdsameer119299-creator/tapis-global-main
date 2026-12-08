'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import AdminTextField from '@/components/crafttrack/admin/AdminTextField'
import AdminSelect from '@/components/crafttrack/admin/AdminSelect'
import AdminCombobox, { type CustomerRefValue } from '@/components/crafttrack/admin/AdminCombobox'

type Props = {
  templates: { id: string; name: string }[]
  products: { slug: string; name: string }[]
}

export default function NewOrderForm({ templates, products }: Props) {
  const router = useRouter()
  const [customer, setCustomer] = useState<CustomerRefValue>(null)
  const [productName, setProductName] = useState('')
  const [productSlug, setProductSlug] = useState('')
  const [category, setCategory] = useState('Hand Tufted Rug')
  const [size, setSize] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [material, setMaterial] = useState('')
  const [colour, setColour] = useState('')
  const [designReference, setDesignReference] = useState('')
  const [specificationNotes, setSpecificationNotes] = useState('')
  // Keep the general template as a safe default; selecting a rug category
  // below switches to its seeded manufacturing journey when available.
  const [journeyTemplateId, setJourneyTemplateId] = useState(
    templates.find((template) => template.name === 'Hand Tufted Manufacturing Journey')?.id ??
    templates.find((template) => template.name === 'Standard Luxury Manufacturing Journey')?.id ??
    templates[0]?.id ?? '',
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    if (!customer) {
      setError('Choose an existing customer or create a new one.')
      return
    }
    if (customer.mode === 'new' && (!customer.name.trim() || !customer.email.trim())) {
      setError('Enter the new customer’s name and email.')
      return
    }
    if (!productName.trim()) {
      setError('Enter the product name.')
      return
    }
    if (!journeyTemplateId) {
      setError('Select a journey template.')
      return
    }

    setBusy(true)

    const payload = {
      customer:
        customer.mode === 'existing'
          ? { mode: 'existing' as const, customerId: customer.customerId }
          : { mode: 'new' as const, name: customer.name, email: customer.email },
      productName: productName.trim(),
      productSlug: productSlug || null,
      journeyTemplateId,
      category: category || null,
      size: size.trim() || null,
      quantity: Math.max(1, Number.parseInt(quantity, 10) || 1),
      material: material.trim() || null,
      colour: colour.trim() || null,
      designReference: designReference.trim() || null,
      specificationNotes: specificationNotes.trim() || null,
    }

    try {
      const res = await fetch('/api/admin/crafttrack/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as { ok: boolean; error?: string; order?: { id: string } }

      if (!res.ok || !data.ok || !data.order) {
        setError(data.error ?? 'Could not create the order. Please try again.')
        setBusy(false)
        return
      }

      router.push(`/admin/crafttrack/orders/${data.order.id}`)
    } catch {
      setError('Could not create the order. Please try again.')
      setBusy(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6" noValidate>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <AdminCombobox label="Customer" value={customer} onChange={setCustomer} />

      <AdminTextField
        label="Product name"
        name="productName"
        value={productName}
        onChange={(e) => setProductName(e.target.value)}
        placeholder="e.g. Premium Hand Tufted Carpet"
        required
      />

      <div className="border-t border-ivory-k pt-5">
        <h2 className="font-display text-lg text-ink mb-1">Carpet specifications</h2>
        <p className="text-xs text-ink-m mb-4">Enter only confirmed details. These will appear in the customer&apos;s order email.</p>
        <div className="flex flex-col gap-4">
          <AdminSelect
            label="Product category"
            name="category"
            value={category}
            onChange={(e) => {
              const value = e.target.value
              setCategory(value)
              const templateName =
                value === 'Hand Tufted Rug' ? 'Hand Tufted Manufacturing Journey' :
                value === 'Hand Knotted Rug' ? 'Hand Knotted Manufacturing Journey' :
                value === 'Kilim' || value === 'Dhurrie' ? 'Kilim & Dhurrie Manufacturing Journey' :
                value === 'Jute Rug' || value === 'Coir Mat' ? 'Jute & Coir Manufacturing Journey' :
                value === 'Custom Project' ? 'Custom Project Manufacturing Journey' :
                'Standard Luxury Manufacturing Journey'
              const matchingTemplate = templates.find((template) => template.name === templateName)
              if (matchingTemplate) setJourneyTemplateId(matchingTemplate.id)
            }}
            options={[
              { value: 'Hand Tufted Rug', label: 'Hand Tufted Rug' },
              { value: 'Hand Knotted Rug', label: 'Hand Knotted Rug' },
              { value: 'Kilim', label: 'Kilim' },
              { value: 'Dhurrie', label: 'Dhurrie' },
              { value: 'Jute Rug', label: 'Jute Rug' },
              { value: 'Coir Mat', label: 'Coir Mat' },
              { value: 'Wool Carpet', label: 'Wool Carpet' },
              { value: 'Custom Project', label: 'Custom Project' },
            ]}
          />
          <AdminTextField label="Size / dimensions" name="size" value={size} onChange={(e) => setSize(e.target.value)} placeholder="e.g. 8 × 10 ft" />
          <AdminTextField label="Quantity" name="quantity" type="number" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          <AdminTextField label="Material / fibre" name="material" value={material} onChange={(e) => setMaterial(e.target.value)} placeholder="e.g. New Zealand wool" />
          <AdminTextField label="Colour" name="colour" value={colour} onChange={(e) => setColour(e.target.value)} placeholder="e.g. Ivory / natural beige" />
          <AdminTextField label="Design reference (optional)" name="designReference" value={designReference} onChange={(e) => setDesignReference(e.target.value)} />
          <AdminTextField label="Additional specifications (optional)" name="specificationNotes" value={specificationNotes} onChange={(e) => setSpecificationNotes(e.target.value)} multiline rows={3} />
        </div>
      </div>

      <AdminSelect
        label="Catalogue link (optional)"
        name="productSlug"
        value={productSlug}
        onChange={(e) => setProductSlug(e.target.value)}
        placeholder="None — custom / bespoke piece"
        options={products.map((p) => ({ value: p.slug, label: p.name }))}
      />

      <AdminSelect
        label="Journey template"
        name="journeyTemplateId"
        value={journeyTemplateId}
        onChange={(e) => setJourneyTemplateId(e.target.value)}
        options={templates.map((t) => ({ value: t.id, label: t.name }))}
        required
      />

      <button
        type="submit"
        disabled={busy}
        aria-busy={busy}
        className="mt-2 bg-ink text-gold-p rounded-sm px-5 py-3 text-sm tracking-wide self-start disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-gold/50"
      >
        {busy ? 'Creating order…' : 'Create order'}
      </button>
    </form>
  )
}
