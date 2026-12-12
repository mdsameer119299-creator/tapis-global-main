-- Additive: a dedicated notification type for the customer's confirmation email after a review decision.
-- Must be applied after 20261212120000_crafttrack_sample_tracking. No table, data or constraint changes.
ALTER TYPE "SampleNotificationType" ADD VALUE IF NOT EXISTS 'EVALUATION_SUBMITTED_CUSTOMER';
