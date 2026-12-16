# TARA Lead Intelligence

## Dashboard

Open `/admin/crafttrack/tara` from the existing CraftTrack admin session. The dashboard shows unique TARA sessions, conversations started, captured leads, hot leads, pricing/MOQ requests, sample requests, completed handoffs, visitor locations, buyer types, product interests and recent enquiries.

## Buyer experience

For MOQ, pricing, sample and production-timeline questions, TARA provides its general verified guidance and then offers an optional short sales form. The form requires name, business email, country, phone/WhatsApp and consent. City/region and project specifications are optional. Details already detected in the conversation are prefilled where available.

The buyer's latest question and up to eight recent chat messages are included with the enquiry after the buyer consents. The enquiry is stored in PostgreSQL first; the existing sales email notification is then attempted. A temporary SMTP failure does not delete a saved lead.

## What is recorded

- A first-party anonymous visitor session when TARA is opened, but only after the visitor grants the site's existing analytics consent.
- Widget opens/closes, first conversation start, message count, detected buyer type, product category and destination, lead-form offers and successful lead handoffs.
- Coarse device category and approximate country/region/city when hosting headers provide them.
- Submitted lead details, intent, score/temperature, attribution and consented recent chat context.

## Privacy and limitations

- No IP address is stored by TARA analytics.
- No anonymous raw chat transcript is stored. Recent chat context is stored only when the buyer submits the consent form.
- Country/city are approximate and may be unavailable. They are not a precise address or a guaranteed geolocation.
- Email opens are not tracked in this dashboard.
- TARA event metadata must remain categorical and non-PII.

## Database deployment

The migration `20261217100000_tara_lead_intelligence` creates the three TARA tables and a lead-status enum. It is additive and separate from CraftTrack order/sample data.

Apply it against the intended `DATABASE_URL` before using the dashboard:

```bash
npm run db:migrate:deploy
```

No paid AI API or new paid analytics service is required. The existing Prisma/PostgreSQL database, CraftTrack admin authentication and SMTP notification setup are reused.
