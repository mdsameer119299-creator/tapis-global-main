/** Product categories — real slugs + real repository images (link to product pages). */
import type { TaraCategory } from './types'

export const TARA_CATEGORIES: TaraCategory[] = [
  { slug: 'hand-knotted-carpet', name: 'Hand-Knotted Rugs', image: '/images/knotted/knotted-02.webp', blurb: 'Traditional knot-by-knot rugs for premium and heritage projects.', tags: ['hand knotted', 'hand-knotted', 'handknotted', 'premium', 'wool', 'silk', 'knotted rug'] },
  { slug: 'hand-tufted-carpet', name: 'Hand-Tufted Rugs', image: '/images/handtufted/handtufted-floral-carved-room.webp', blurb: 'Design-flexible tufted rugs and carved textures, made to your artwork.', tags: ['hand tufted', 'hand-tufted', 'handtufted', 'custom design', 'carving', 'tufted rug'] },
  { slug: 'wall-to-wall-carpets', name: 'Hotel & Wall-to-Wall Carpets', image: '/images/wall-to-wall/w2w-03.webp', blurb: 'Broadloom and wall-to-wall carpet, commonly specified for hospitality and commercial interiors.', tags: ['hotel', 'hotel carpet', 'hospitality', 'hospitality carpet', 'broadloom', 'broadloom carpet', 'wall to wall', 'wall-to-wall', 'commercial'] },
  { slug: 'flat-weaves', name: 'Flatweave Rugs', image: '/images/flatweave/flatweave-06.webp', blurb: 'Reversible, low-pile flatweaves in wool and natural fibres.', tags: ['flatweave', 'flat weave', 'wool', 'natural fibre', 'natural fiber', 'flat woven'] },
  { slug: 'dhurrie-rugs', name: 'Dhurries', image: '/images/rug3.webp', blurb: 'Handwoven cotton or wool dhurries, commonly used in residential and institutional interiors.', tags: ['dhurrie', 'dhurries', 'dhurry', 'durry', 'durries', 'cotton', 'institutional', 'flatweave'] },
  { slug: 'kilim-rugs', name: 'Kilims', image: '/images/kilim/kilim-tribal-diamond-room.webp', blurb: 'Flatwoven kilims with geometric and tribal motifs.', tags: ['kilim', 'kilims', 'geometric', 'flatweave', 'flat weave', 'flatwoven'] },
  { slug: 'jute-sisal-rugs', name: 'Jute & Sisal Rugs', image: '/images/jute/jute-bordered-flatlay.webp', blurb: 'Natural-fibre rugs with a relaxed, organic look.', tags: ['jute', 'jute rug', 'jute carpet', 'sisal', 'natural fibre', 'natural fiber'] },
  { slug: 'leather-carpets', name: 'Leather Rugs', image: '/images/leather/leather-chevron-patchwork-room.webp', blurb: 'Patchwork and woven leather rugs for statement spaces.', tags: ['leather', 'leather rug', 'leather carpet', 'leather patchwork', 'statement'] },
  { slug: 'shaggy-rugs', name: 'Shaggy Rugs', image: '/images/shaggy/shaggy-blue-3d-wave.webp', blurb: 'High-pile, tactile rugs for residential interiors.', tags: ['shaggy', 'shag', 'shaggy rug', 'shaggy carpet', 'high pile', 'long pile', 'plush', 'residential'] },
  { slug: 'area-rugs', name: 'Custom Area Rugs', image: '/images/rug1.webp', blurb: 'Made-to-size area rugs in your design, colour and material.', tags: ['area rug', 'custom size'] },
]
