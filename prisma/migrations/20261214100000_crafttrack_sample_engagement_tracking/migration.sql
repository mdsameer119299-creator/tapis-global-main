-- Customer sample tracking page views are recorded in the existing sample event timeline.
ALTER TYPE "SampleEventType" ADD VALUE IF NOT EXISTS 'CUSTOMER_TRACKING_VIEWED';
ALTER TYPE "SampleEventType" ADD VALUE IF NOT EXISTS 'WORKFLOW_CHANGED';
