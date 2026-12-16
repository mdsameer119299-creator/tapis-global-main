-- TARA Lead Intelligence. Additive only; no CraftTrack tables are modified.
CREATE TYPE "TaraLeadStatus" AS ENUM ('NEW', 'CONTACTED', 'QUALIFIED', 'WON', 'LOST');

CREATE TABLE "tara_visitors" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "country" TEXT,
  "region" TEXT,
  "city" TEXT,
  "device" TEXT,
  "landingPage" TEXT,
  "referrer" TEXT,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tara_visitors_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tara_visitors_sessionId_key" ON "tara_visitors"("sessionId");
CREATE INDEX "tara_visitors_country_lastSeenAt_idx" ON "tara_visitors"("country", "lastSeenAt");
CREATE INDEX "tara_visitors_lastSeenAt_idx" ON "tara_visitors"("lastSeenAt");

CREATE TABLE "tara_events" (
  "id" TEXT NOT NULL,
  "visitorId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "pagePath" TEXT,
  "category" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tara_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tara_events_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "tara_visitors"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "tara_events_type_createdAt_idx" ON "tara_events"("type", "createdAt");
CREATE INDEX "tara_events_visitorId_createdAt_idx" ON "tara_events"("visitorId", "createdAt");

CREATE TABLE "tara_leads" (
  "id" TEXT NOT NULL,
  "visitorId" TEXT,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "mobile" TEXT NOT NULL,
  "country" TEXT NOT NULL,
  "location" TEXT,
  "buyerType" TEXT,
  "company" TEXT,
  "product" TEXT,
  "dimensions" TEXT,
  "quantity" TEXT,
  "destination" TEXT,
  "timeline" TEXT,
  "sampleRequirement" TEXT,
  "inquiryType" TEXT,
  "question" TEXT,
  "conversationSummary" TEXT,
  "leadScore" INTEGER NOT NULL DEFAULT 0,
  "leadTemperature" TEXT,
  "status" "TaraLeadStatus" NOT NULL DEFAULT 'NEW',
  "attribution" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tara_leads_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tara_leads_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "tara_visitors"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "tara_leads_createdAt_idx" ON "tara_leads"("createdAt");
CREATE INDEX "tara_leads_status_createdAt_idx" ON "tara_leads"("status", "createdAt");
CREATE INDEX "tara_leads_leadTemperature_createdAt_idx" ON "tara_leads"("leadTemperature", "createdAt");
CREATE INDEX "tara_leads_country_createdAt_idx" ON "tara_leads"("country", "createdAt");

-- These tables are accessed by the server through the existing Prisma connection only.
REVOKE ALL ON TABLE "tara_visitors", "tara_events", "tara_leads" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "tara_visitors", "tara_events", "tara_leads" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "tara_visitors", "tara_events", "tara_leads" FROM authenticated;
  END IF;
END $$;
ALTER TABLE "tara_visitors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tara_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tara_leads" ENABLE ROW LEVEL SECURITY;
