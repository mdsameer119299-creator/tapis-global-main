# Analytics Setup — GA4 + Microsoft Clarity

Both are **optional and env-driven**. With no IDs set, nothing loads and no data is sent — the site is fully functional and privacy-clean.

## Environment variables
| Var | Purpose | Absent behavior |
|---|---|---|
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | GA4 (e.g. `G-XXXXXXXXXX`) | GA4 script not injected; `trackEvent`/`trackPageView` no-op |
| `NEXT_PUBLIC_CLARITY_PROJECT_ID` | Clarity project id | Clarity script not injected |

Set in Vercel project env (Production/Preview) or `.env.local`. These are public IDs by design — **no secrets here**.

## Consent gating (required)
GA4 and Clarity load **only after explicit visitor consent**. A minimal banner
(`components/analytics/Consent.tsx`) offers Accept/Decline and stores the choice
first-party (`lib/consent.ts`, key `tgi_analytics_consent`). Until "Accept",
**no** GA4/Clarity script is injected; on "Decline" nothing loads. Changing the
choice broadcasts a `tgi-consent` event so `Analytics` reacts without a reload.
First-party attribution (no third-party calls) still runs so leads remain
attributable; only the third-party analytics tags are consent-gated.

## How it works (`components/analytics/Analytics.tsx`)
- Loads GA4 + Clarity via `next/script strategy="afterInteractive"` only when the IDs exist (no duplicate injection across renders).
- GA4 `config` sends the initial page_view; App-Router client navigation fires a **manual** `page_view` via `usePathname` (skipping the first effect) — **exactly one initial page_view and exactly one per client navigation; no duplicates**.
- `anonymize_ip: true` on GA4.

## Canonical single dispatch (no double-counting)
`lib/analytics.ts` sends each event through **one** sink, never both:
- **Default (`gtag` mode):** events go through `gtag('event', …)` only. gtag manages `dataLayer` internally, so we **must not** also `dataLayer.push()` the same event — that fixed a double-processing bug.
- **`NEXT_PUBLIC_ANALYTICS_MODE=gtm`:** set **only** if a Google Tag Manager container is installed; then events are pushed to `dataLayer` as GTM custom events and `gtag` is not called directly. The two modes are never mixed. Verified by `npm run test:tara` (one `trackEvent` → one gtag call, zero dataLayer pushes).

## Event taxonomy (`lib/analytics.ts`)
Fire with `trackEvent(EVENTS.x, params)`. Canonical names:
`catalogue_request_open/submit`, `catalogue_delivery_success/failure`, `quotation_start/submit`, `sample_request_start/submit`, `contact_form_start/submit`, `whatsapp_click`, `phone_click`, `email_click`, `product_cta_click`, `industry_cta_click`, `country_enquiry_click`, `india_enquiry_click`, `guide_to_commercial_click`, and TARA: `tara_open/close/message_sent/conversation_started/buyer_type_detected/product_interest/destination_detected/category_selected/material_selected/project_qualified/lead_capture_start/lead_capture_submit/handoff_requested/handoff_completed`.

## TARA visitor and lead-intelligence reporting

TARA's first-party dashboard events are recorded only after the visitor grants the existing analytics consent. GA4 receives its own events only when GA4 is configured and consent is granted:
- `tara_open`: the advisor widget was opened.
- `tara_conversation_started`: the visitor sent the first message in that chat session (not just opened the widget).
- `tara_message_sent`: message volume / engagement.
- `tara_buyer_type_detected`: a buyer segment was recognised (e.g. importer, hotel, architect).
- `tara_product_interest` and `tara_destination_detected`: product category and intended destination detected from the buyer's messages.
- `tara_handoff_requested` / `tara_handoff_completed`: sales handoff funnel.

**Where to review:** In GA4, use Reports → Engagement → Events for counts. In Explore, add Event name, Country, City, Landing page, Page path and Session source/medium to compare where conversations start and which products/buyer segments generate handoffs. GA4's geographic dimensions are approximate country/city reporting, not a visitor's exact address. Page views are already tracked by the App Router integration.

This relies on the existing GA4 integration and does not require a new paid service. If analytics consent is declined, GA4 does not load and those analytics events are not sent. First-party enquiry attribution remains available to submitted leads.

## PII policy (enforced)
- **Never** pass name/email/phone/WhatsApp/chat text/file contents to analytics. Only low-cardinality categorical params (`buyer_type`, `category`, `material`, `source`, `destination`, `lead_temperature`).
- `sanitizeParams()` is a defensive backstop: it drops any value matching an email or phone pattern before sending. Verified by `npm run test:leads`.

## Clarity masking (PII in recordings)
- Clarity attribute masking is applied in code: the **TARA chat panel** and **its lead form** carry `data-clarity-mask="true"`, so chat text and lead fields are masked in session recordings. The **catalogue form** inputs are standard text/email/tel fields; Clarity masks input values by default in Balanced/Strict.
- **Defense-in-depth (manual, required):** in the Clarity dashboard, set masking to **Balanced or Strict** and confirm form inputs + chat text render as masked. Attribute masking in code should not be the only layer — dashboard-level masking must also be enabled manually. Neither GA4 nor Clarity receives name/email/phone/WhatsApp/chat text or PII-bearing attribution (categorical params only; email/phone backstop in `sanitizeParams`).

## Verification
1. **GA4 DebugView**: set the ID, open the site with the GA Debug extension (or `?debug_mode=1`), confirm `page_view` on navigation and lead events fire with **no PII** in parameters.
2. **Clarity dashboard**: confirm sessions record and that lead-form/chat content is masked.
3. Attribution: navigate with `?utm_source=test&gclid=abc`, submit a catalogue/TARA lead, confirm the sales email/lead carries `utm_source`/`gclid`/`landing_page` (server-side only).


## TARA Lead Intelligence dashboard

The protected TARA dashboard is available at `/admin/crafttrack/tara` using the existing CraftTrack admin login.

TARA records a first-party anonymous session when a visitor opens the assistant only after the visitor grants the existing analytics consent. A buyer may still submit a sales enquiry if analytics consent is declined. It records widget opens/closes, conversation starts, message counts, detected buyer type/product/destination categories, lead-form offers and successful lead handoffs. Coarse country/region/city values are captured only when the hosting platform supplies location headers. Location is approximate and may be blank.

Privacy boundaries:
- Visitor activity records do not store IP addresses or raw anonymous chat transcripts.
- The buyer's name, email, phone/WhatsApp, location and recent chat context are stored as a sales lead only after the buyer checks the consent box and submits the form.
- The sales lead includes the latest question and up to eight recent chat messages so the team can understand the request without asking the buyer to repeat it.
- TARA event metadata is restricted to short, non-PII categories. Do not add message text, email addresses, phone numbers or uploaded content to analytics events.
- Email-open tracking is not part of TARA Lead Intelligence. Opens are unreliable; use the dashboard's lead handoffs and existing tracked CraftTrack notifications where applicable.

### Database migration

TARA Lead Intelligence adds three tables: `tara_visitors`, `tara_events` and `tara_leads`. The migration is additive and does not alter CraftTrack order or sample tables.

Before enabling the dashboard in a deployment, apply the committed Prisma migration to the same PostgreSQL database configured by `DATABASE_URL`:

```bash
npm run db:migrate:deploy
```

Then deploy the application normally. Do not run this against a different database or a staging database unless that is the intended target. No new paid AI provider or analytics subscription is required.
