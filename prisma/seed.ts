// Creates the FIRST admin account, reading credentials from env so they're
// controlled by whoever deploys this (never invented/hardcoded here). Safe
// to re-run — upserts on email, so it won't create duplicates or clobber a
// password that's already been changed via the admin UI after first login.
//
// Seeds the general manufacturing template plus category-specific rug
// manufacturing templates. Existing templates and existing journeys are
// never rewritten; new templates are created only when missing.
//
// Run with: npx prisma db seed

import { PrismaClient } from '@prisma/client'
import { hashPassword } from '../lib/crafttrack/password'

const prisma = new PrismaClient()

const STANDARD_TEMPLATE_NAME = 'Standard Luxury Manufacturing Journey'

const STANDARD_TEMPLATE_STAGES = [
  { name: 'Order Confirmed', description: 'Your order has been confirmed and production is being scheduled.' },
  { name: 'Preparation Underway', description: 'Materials are being sourced and prepared for your piece.' },
  { name: 'Handcrafting in Progress', description: 'Skilled artisans are hand-crafting your piece, following your approved specification.' },
  { name: 'Finishing & Quality Inspection', description: 'Your piece is undergoing finishing work and a full quality inspection.' },
  { name: 'Ready for Dispatch', description: 'Your piece has passed inspection and is being prepared for export.' },
  { name: 'Dispatched', description: 'Your piece is on its way to you.' },
]

async function seedAdminUser() {
  // Normalized so the seed can never create a second admin that differs from
  // an existing one only by case (see docs/CRAFTTRACK-SETUP.md → Duplicate emails).
  const email = process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase()
  const password = process.env.ADMIN_SEED_PASSWORD

  if (!email || !password) {
    const existingAdmins = await prisma.adminUser.count()
    if (existingAdmins > 0) {
      console.log('An admin account already exists — skipping admin creation and continuing with journey templates.')
      return
    }
    throw new Error(
      'ADMIN_SEED_EMAIL and ADMIN_SEED_PASSWORD must be set (see docs/CRAFTTRACK-SETUP.md) before creating the first admin.',
    )
  }

  const existing = await prisma.adminUser.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })
  if (existing) {
    console.log(`Admin user ${email} already exists — skipping (change the password via the admin UI, not this script).`)
    return
  }

  const passwordHash = await hashPassword(password)
  await prisma.adminUser.create({
    data: { email, passwordHash, name: 'CraftTrack Admin' },
  })
  console.log(`Created first admin user: ${email}`)
}

async function seedStandardJourneyTemplate() {
  const existing = await prisma.journeyTemplate.findUnique({ where: { name: STANDARD_TEMPLATE_NAME } })
  if (existing) {
    console.log(`Journey template "${STANDARD_TEMPLATE_NAME}" already exists — skipping.`)
    return
  }

  await prisma.journeyTemplate.create({
    data: {
      name: STANDARD_TEMPLATE_NAME,
      description: 'The default six-stage production journey used for every order until a second template is needed.',
      stages: {
        create: STANDARD_TEMPLATE_STAGES.map((stage, index) => ({
          name: stage.name,
          description: stage.description,
          sequence: index + 1,
        })),
      },
    },
  })
  console.log(`Created journey template "${STANDARD_TEMPLATE_NAME}" with ${STANDARD_TEMPLATE_STAGES.length} stages.`)
}


const ADDITIONAL_TEMPLATES = [
  {
    name: 'Hand Tufted Manufacturing Journey',
    description: 'Category-specific journey for hand-tufted carpets and rugs.',
    stages: [
      { name: 'Order Confirmed', description: 'Your order and approved specifications have been confirmed.' },
      { name: 'Material & Yarn Preparation', description: 'The selected yarns, backing and materials are prepared for production.' },
      { name: 'Design Mapping & Colour Approval', description: 'The design is mapped and yarn colours are checked against the approved references.' },
      { name: 'Hand Tufting in Progress', description: 'Artisans are hand-tufting the design onto the prepared backing.' },
      { name: 'Carving & Finishing', description: 'The pile is refined, carved where required, and finished by hand.' },
      { name: 'Quality Inspection', description: 'The carpet is checked for dimensions, surface consistency, edges and finish.' },
      { name: 'Packing', description: 'The inspected carpet is carefully packed for safe handling.' },
      { name: 'Ready for Dispatch', description: 'Your carpet is packed and awaiting dispatch arrangements.' },
      { name: 'Dispatched', description: 'Your carpet has been handed over for delivery.' },
    ],
  },
  {
    name: 'Hand Knotted Manufacturing Journey',
    description: 'Category-specific journey for hand-knotted rugs and carpets.',
    stages: [
      { name: 'Order Confirmed', description: 'Your order and approved specifications have been confirmed.' },
      { name: 'Yarn Preparation & Dyeing', description: 'Yarns are prepared and dyed to the approved colour references.' },
      { name: 'Loom Setup', description: 'The loom is prepared according to the design, dimensions and construction.' },
      { name: 'Hand Knotting in Progress', description: 'Artisans are tying the design knot by knot on the loom.' },
      { name: 'Washing & Drying', description: 'The woven carpet is washed and dried using the appropriate finishing process.' },
      { name: 'Stretching & Finishing', description: 'The carpet is stretched, trimmed and finished to the required dimensions.' },
      { name: 'Quality Inspection', description: 'The carpet is checked for construction, dimensions, colour and finish.' },
      { name: 'Packing', description: 'The inspected carpet is carefully packed for safe handling.' },
      { name: 'Ready for Dispatch', description: 'Your carpet is packed and awaiting dispatch arrangements.' },
      { name: 'Dispatched', description: 'Your carpet has been handed over for delivery.' },
    ],
  },
  {
    name: 'Kilim & Dhurrie Manufacturing Journey',
    description: 'Category-specific journey for flatweave kilims and dhurries.',
    stages: [
      { name: 'Order Confirmed', description: 'Your order and approved specifications have been confirmed.' },
      { name: 'Yarn Preparation & Colouring', description: 'Yarns are prepared and coloured according to the approved design.' },
      { name: 'Loom Setup', description: 'The loom is set up for the required flatweave construction and dimensions.' },
      { name: 'Flatweaving in Progress', description: 'Artisans are weaving the pattern and structure on the loom.' },
      { name: 'Edge Finishing', description: 'Edges, fringes and finishing details are completed.' },
      { name: 'Quality Inspection', description: 'The flatweave is checked for dimensions, pattern alignment and finishing.' },
      { name: 'Packing', description: 'The inspected piece is carefully packed.' },
      { name: 'Ready for Dispatch', description: 'Your piece is packed and awaiting dispatch arrangements.' },
      { name: 'Dispatched', description: 'Your piece has been handed over for delivery.' },
    ],
  },
  {
    name: 'Jute & Coir Manufacturing Journey',
    description: 'Category-specific journey for natural-fibre jute rugs and coir mats.',
    stages: [
      { name: 'Order Confirmed', description: 'Your order and approved specifications have been confirmed.' },
      { name: 'Natural Fibre Preparation', description: 'Jute or coir fibres are selected and prepared for the required construction.' },
      { name: 'Weaving & Construction', description: 'The rug or mat is woven and assembled to the approved size and design.' },
      { name: 'Trimming & Finishing', description: 'Edges and surface details are trimmed and finished.' },
      { name: 'Quality Inspection', description: 'The piece is checked for dimensions, construction and finishing.' },
      { name: 'Packing', description: 'The inspected piece is packed for safe handling.' },
      { name: 'Ready for Dispatch', description: 'Your piece is packed and awaiting dispatch arrangements.' },
      { name: 'Dispatched', description: 'Your piece has been handed over for delivery.' },
    ],
  },
  {
    name: 'Custom Project Manufacturing Journey',
    description: 'Flexible journey for bespoke rugs, multi-piece projects and special constructions.',
    stages: [
      { name: 'Order Confirmed', description: 'Your project scope and order details have been confirmed.' },
      { name: 'Design & Specification Review', description: 'The project design, dimensions, materials and agreed specifications are reviewed.' },
      { name: 'Material Preparation', description: 'Materials are prepared according to the approved project requirements.' },
      { name: 'Production in Progress', description: 'The project is being produced by the relevant specialist craft team.' },
      { name: 'Finishing & Quality Inspection', description: 'The finished piece is inspected against the approved project specifications.' },
      { name: 'Packing', description: 'The approved project pieces are carefully packed.' },
      { name: 'Ready for Dispatch', description: 'The project is packed and awaiting dispatch arrangements.' },
      { name: 'Dispatched', description: 'The project shipment has been handed over for delivery.' },
    ],
  },
]

async function seedAdditionalJourneyTemplates() {
  for (const template of ADDITIONAL_TEMPLATES) {
    const existing = await prisma.journeyTemplate.findUnique({ where: { name: template.name } })
    if (existing) continue

    await prisma.journeyTemplate.create({
      data: {
        name: template.name,
        description: template.description,
        stages: {
          create: template.stages.map((stage, index) => ({
            name: stage.name,
            description: stage.description,
            sequence: index + 1,
          })),
        },
      },
    })
    console.log(`Created journey template "${template.name}" with ${template.stages.length} stages.`)
  }
}

async function main() {
  await seedAdminUser()
  await seedStandardJourneyTemplate()
  await seedAdditionalJourneyTemplates()
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
