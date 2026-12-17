-- Phase 6 (unification roadmap): move crm.* into public with ERP's own
-- snake_case convention, convert Prisma enum types to plain text columns,
-- then drop the crm schema. THIS IS NOT YET APPLIED TO THE LIVE DATABASE.
-- It depends on: (a) phase3-sales (Phases 3-5) merged to main and deployed,
-- (b) the CRM app (D:\urvar-crm) stopped and crm.urvarindia.com repointed,
-- (c) migration 0012 applied, then scripts/phase6-copy-auditlog.mjs run —
--     it copies crm."AuditLog" rows into audit_log (its userId/entityId are
--     CRM-only text-cuid refs, not this table's shape) AND drops
--     crm."AuditLog" itself once every row is verified copied. This file
--     does NOT touch AuditLog at all — its own closing DROP SCHEMA crm
--     fails with "other objects depend on it" if that script hasn't been
--     run first; confirmed by an actual rehearsal run hitting exactly that
--     error, which is what caught this ordering requirement needing to be
--     spelled out here precisely rather than left implicit. Apply directly
--     (drizzle-kit migrate doesn't work here — see AGENTS.md); split on the
--     usual statement-breakpoint marker between each "--" comment line
--     below (not spelled out literally here on purpose, so this sentence
--     can't be mistaken for one of the markers itself).
-- Rehearsed against a disposable scratch clone, 2026-12-17 (see commit
-- history for the full rehearsal record, including this file's own
-- AuditLog-ordering fix).

-- Better-auth / Prisma internals: CRM's own login system is retired with
-- CRM itself. ERP has always had its own separate users table and never
-- read these.
DROP TABLE IF EXISTS crm."Account";--> statement-breakpoint
DROP TABLE IF EXISTS crm."Session";--> statement-breakpoint
DROP TABLE IF EXISTS crm."Verification";--> statement-breakpoint
DROP TABLE IF EXISTS crm."_prisma_migrations";

--> statement-breakpoint
-- User -> public.crm_users
ALTER TABLE crm."User" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."User" RENAME TO "crm_users";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "emailVerified" TO "email_verified";
--> statement-breakpoint
ALTER TABLE "crm_users" ALTER COLUMN "role" TYPE text USING "role"::text;
--> statement-breakpoint
ALTER TABLE "crm_users" ALTER COLUMN "role" SET DEFAULT 'SALES_EXECUTIVE';
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "territoryStates" TO "territory_states";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "isActive" TO "is_active";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "lastLoginAt" TO "last_login_at";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "plivoEndpointId" TO "plivo_endpoint_id";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "plivoPasswordEncrypted" TO "plivo_password_encrypted";
--> statement-breakpoint
ALTER TABLE "crm_users" RENAME COLUMN "plivoUsername" TO "plivo_username";

--> statement-breakpoint
-- Customer -> public.crm_customers
ALTER TABLE crm."Customer" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Customer" RENAME TO "crm_customers";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "customerNumber" TO "customer_number";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "companyName" TO "company_name";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "contactPerson" TO "contact_person";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "customerType" TO "customer_type";
--> statement-breakpoint
ALTER TABLE "crm_customers" ALTER COLUMN "customer_type" TYPE text USING "customer_type"::text;
--> statement-breakpoint
ALTER TABLE "crm_customers" ALTER COLUMN "customer_type" SET DEFAULT 'B2C_FARMER';
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "altPhone" TO "alt_phone";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "gstNumber" TO "gst_number";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "panNumber" TO "pan_number";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "creditLimit" TO "credit_limit";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "outstandingAmount" TO "outstanding_amount";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "annualPurchase" TO "annual_purchase";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "dealerTier" TO "dealer_tier";
--> statement-breakpoint
ALTER TABLE "crm_customers" ALTER COLUMN "dealer_tier" TYPE text USING "dealer_tier"::text;
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "territoryAssigned" TO "territory_assigned";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "annualTargetValue" TO "annual_target_value";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "preferredLanguage" TO "preferred_language";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "assignedToId" TO "assigned_to_id";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "sourceLeadId" TO "source_lead_id";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "isActive" TO "is_active";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_customers" RENAME COLUMN "deletedAt" TO "deleted_at";

--> statement-breakpoint
-- Lead -> public.crm_leads
ALTER TABLE crm."Lead" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Lead" RENAME TO "crm_leads";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "leadNumber" TO "lead_number";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "companyName" TO "company_name";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "contactPerson" TO "contact_person";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "altPhone" TO "alt_phone";
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "source" TYPE text USING "source"::text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "source" SET DEFAULT 'DIRECT_CALL';
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "status" SET DEFAULT 'NEW';
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "customerType" TO "customer_type";
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "customer_type" TYPE text USING "customer_type"::text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "customer_type" SET DEFAULT 'B2C_FARMER';
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "interestedProducts" TO "interested_products";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "expectedQuantity" TO "expected_quantity";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "expectedMonthlyValue" TO "expected_monthly_value";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "estimatedValue" TO "estimated_value";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "cropInterest" TO "crop_interest";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "isGovernmentTender" TO "is_government_tender";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "lostReason" TO "lost_reason";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "whatsappOptIn" TO "whatsapp_opt_in";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "leadScore" TO "lead_score";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "assignedToId" TO "assigned_to_id";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "convertedAt" TO "converted_at";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "doNotCall" TO "do_not_call";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "doNotCallReason" TO "do_not_call_reason";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "preferredLanguage" TO "preferred_language";
--> statement-breakpoint
ALTER TABLE "crm_leads" RENAME COLUMN "deletedAt" TO "deleted_at";

--> statement-breakpoint
-- Pipeline -> public.crm_pipelines
ALTER TABLE crm."Pipeline" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Pipeline" RENAME TO "crm_pipelines";
--> statement-breakpoint
ALTER TABLE "crm_pipelines" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_pipelines" ALTER COLUMN "stage" TYPE text USING "stage"::text;
--> statement-breakpoint
ALTER TABLE "crm_pipelines" ALTER COLUMN "stage" SET DEFAULT 'NEW_LEAD';
--> statement-breakpoint
ALTER TABLE "crm_pipelines" RENAME COLUMN "enteredStageAt" TO "entered_stage_at";
--> statement-breakpoint
ALTER TABLE "crm_pipelines" RENAME COLUMN "expectedCloseDate" TO "expected_close_date";
--> statement-breakpoint
ALTER TABLE "crm_pipelines" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_pipelines" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- PipelineStageHistory -> public.crm_pipeline_stage_history
ALTER TABLE crm."PipelineStageHistory" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."PipelineStageHistory" RENAME TO "crm_pipeline_stage_history";
--> statement-breakpoint
ALTER TABLE "crm_pipeline_stage_history" RENAME COLUMN "pipelineId" TO "pipeline_id";
--> statement-breakpoint
ALTER TABLE "crm_pipeline_stage_history" RENAME COLUMN "fromStage" TO "from_stage";
--> statement-breakpoint
ALTER TABLE "crm_pipeline_stage_history" ALTER COLUMN "from_stage" TYPE text USING "from_stage"::text;
--> statement-breakpoint
ALTER TABLE "crm_pipeline_stage_history" RENAME COLUMN "toStage" TO "to_stage";
--> statement-breakpoint
ALTER TABLE "crm_pipeline_stage_history" ALTER COLUMN "to_stage" TYPE text USING "to_stage"::text;
--> statement-breakpoint
ALTER TABLE "crm_pipeline_stage_history" RENAME COLUMN "movedById" TO "moved_by_id";
--> statement-breakpoint
ALTER TABLE "crm_pipeline_stage_history" RENAME COLUMN "movedAt" TO "moved_at";

--> statement-breakpoint
-- LeadActivity -> public.crm_lead_activities
ALTER TABLE crm."LeadActivity" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."LeadActivity" RENAME TO "crm_lead_activities";
--> statement-breakpoint
ALTER TABLE "crm_lead_activities" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_lead_activities" ALTER COLUMN "type" TYPE text USING "type"::text;
--> statement-breakpoint
ALTER TABLE "crm_lead_activities" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_lead_activities" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- FollowUp -> public.crm_follow_ups
ALTER TABLE crm."FollowUp" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."FollowUp" RENAME TO "crm_follow_ups";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "assignedToId" TO "assigned_to_id";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "dueAt" TO "due_at";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" ALTER COLUMN "priority" TYPE text USING "priority"::text;
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" ALTER COLUMN "priority" SET DEFAULT 'MEDIUM';
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" ALTER COLUMN "status" SET DEFAULT 'PENDING';
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "completedAt" TO "completed_at";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "reminderSentAt" TO "reminder_sent_at";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_follow_ups" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- Task -> public.crm_tasks
ALTER TABLE crm."Task" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Task" RENAME TO "crm_tasks";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "assignedToId" TO "assigned_to_id";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "assignedById" TO "assigned_by_id";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "relatedLeadId" TO "related_lead_id";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "relatedCustomerId" TO "related_customer_id";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "dueAt" TO "due_at";
--> statement-breakpoint
ALTER TABLE "crm_tasks" ALTER COLUMN "priority" TYPE text USING "priority"::text;
--> statement-breakpoint
ALTER TABLE "crm_tasks" ALTER COLUMN "priority" SET DEFAULT 'MEDIUM';
--> statement-breakpoint
ALTER TABLE "crm_tasks" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_tasks" ALTER COLUMN "status" SET DEFAULT 'OPEN';
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "completedAt" TO "completed_at";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_tasks" RENAME COLUMN "reminderSentAt" TO "reminder_sent_at";

--> statement-breakpoint
-- Notification -> public.crm_notifications
ALTER TABLE crm."Notification" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Notification" RENAME TO "crm_notifications";
--> statement-breakpoint
ALTER TABLE "crm_notifications" RENAME COLUMN "userId" TO "user_id";
--> statement-breakpoint
ALTER TABLE "crm_notifications" ALTER COLUMN "type" TYPE text USING "type"::text;
--> statement-breakpoint
ALTER TABLE "crm_notifications" ALTER COLUMN "channel" TYPE text USING "channel"::text;
--> statement-breakpoint
ALTER TABLE "crm_notifications" ALTER COLUMN "channel" SET DEFAULT 'IN_APP';
--> statement-breakpoint
ALTER TABLE "crm_notifications" RENAME COLUMN "relatedLeadId" TO "related_lead_id";
--> statement-breakpoint
ALTER TABLE "crm_notifications" RENAME COLUMN "relatedCustomerId" TO "related_customer_id";
--> statement-breakpoint
ALTER TABLE "crm_notifications" RENAME COLUMN "isRead" TO "is_read";
--> statement-breakpoint
ALTER TABLE "crm_notifications" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- Product -> public.crm_products
ALTER TABLE crm."Product" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Product" RENAME TO "crm_products";
--> statement-breakpoint
ALTER TABLE "crm_products" ALTER COLUMN "category" TYPE text USING "category"::text;
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "hsnCode" TO "hsn_code";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "packSize" TO "pack_size";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "dealerPrice" TO "dealer_price";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "distributorPrice" TO "distributor_price";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "gstPercent" TO "gst_percent";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "isActive" TO "is_active";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "applicationMethod" TO "application_method";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "nutrientContent" TO "nutrient_content";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "objectionNotes" TO "objection_notes";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "problemSolved" TO "problem_solved";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "targetCrops" TO "target_crops";
--> statement-breakpoint
ALTER TABLE "crm_products" RENAME COLUMN "productId" TO "product_id";

--> statement-breakpoint
-- Quotation -> public.crm_quotations
ALTER TABLE crm."Quotation" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Quotation" RENAME TO "crm_quotations";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "quotationNumber" TO "quotation_number";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_quotations" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_quotations" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "validUntil" TO "valid_until";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "discountPercent" TO "discount_percent";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "discountAmount" TO "discount_amount";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "freightAmount" TO "freight_amount";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "taxAmount" TO "tax_amount";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "totalAmount" TO "total_amount";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "termsAndConditions" TO "terms_and_conditions";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "sentAt" TO "sent_at";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "respondedAt" TO "responded_at";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_quotations" RENAME COLUMN "acceptToken" TO "accept_token";

--> statement-breakpoint
-- QuotationItem -> public.crm_quotation_items
ALTER TABLE crm."QuotationItem" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."QuotationItem" RENAME TO "crm_quotation_items";
--> statement-breakpoint
ALTER TABLE "crm_quotation_items" RENAME COLUMN "quotationId" TO "quotation_id";
--> statement-breakpoint
ALTER TABLE "crm_quotation_items" RENAME COLUMN "productId" TO "product_id";
--> statement-breakpoint
ALTER TABLE "crm_quotation_items" RENAME COLUMN "unitPrice" TO "unit_price";
--> statement-breakpoint
ALTER TABLE "crm_quotation_items" RENAME COLUMN "discountPercent" TO "discount_percent";
--> statement-breakpoint
ALTER TABLE "crm_quotation_items" RENAME COLUMN "lineTotal" TO "line_total";

--> statement-breakpoint
-- Order -> public.crm_orders
ALTER TABLE crm."Order" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Order" RENAME TO "crm_orders";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "orderNumber" TO "order_number";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "quotationId" TO "quotation_id";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "totalAmount" TO "total_amount";
--> statement-breakpoint
ALTER TABLE "crm_orders" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_orders" ALTER COLUMN "status" SET DEFAULT 'CONFIRMED';
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "paymentStatus" TO "payment_status";
--> statement-breakpoint
ALTER TABLE "crm_orders" ALTER COLUMN "payment_status" TYPE text USING "payment_status"::text;
--> statement-breakpoint
ALTER TABLE "crm_orders" ALTER COLUMN "payment_status" SET DEFAULT 'PENDING';
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "orderedAt" TO "ordered_at";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "deliveredAt" TO "delivered_at";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_orders" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- OrderItem -> public.crm_order_items
ALTER TABLE crm."OrderItem" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."OrderItem" RENAME TO "crm_order_items";
--> statement-breakpoint
ALTER TABLE "crm_order_items" RENAME COLUMN "orderId" TO "order_id";
--> statement-breakpoint
ALTER TABLE "crm_order_items" RENAME COLUMN "productId" TO "product_id";
--> statement-breakpoint
ALTER TABLE "crm_order_items" RENAME COLUMN "unitPrice" TO "unit_price";
--> statement-breakpoint
ALTER TABLE "crm_order_items" RENAME COLUMN "lineTotal" TO "line_total";
--> statement-breakpoint
ALTER TABLE "crm_order_items" RENAME COLUMN "quantityInvoiced" TO "quantity_invoiced";
--> statement-breakpoint
ALTER TABLE "crm_order_items" RENAME COLUMN "lineNumber" TO "line_number";

--> statement-breakpoint
-- FieldVisit -> public.crm_field_visits
ALTER TABLE crm."FieldVisit" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."FieldVisit" RENAME TO "crm_field_visits";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "userId" TO "user_id";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkInAt" TO "check_in_at";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkInLat" TO "check_in_lat";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkInLng" TO "check_in_lng";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkInAccuracy" TO "check_in_accuracy";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkOutAt" TO "check_out_at";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkOutLat" TO "check_out_lat";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkOutLng" TO "check_out_lng";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "checkOutAccuracy" TO "check_out_accuracy";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_field_visits" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- Call -> public.crm_calls
ALTER TABLE crm."Call" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Call" RENAME TO "crm_calls";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "userId" TO "user_id";
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "direction" TYPE text USING "direction"::text;
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "direction" SET DEFAULT 'OUTBOUND';
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "outcome" TYPE text USING "outcome"::text;
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "durationSeconds" TO "duration_seconds";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "calledAt" TO "called_at";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "fromNumber" TO "from_number";
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "provider" TYPE text USING "provider"::text;
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "provider" SET DEFAULT 'MANUAL';
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "providerCallSid" TO "provider_call_sid";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "providerStatus" TO "provider_status";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "recordingSid" TO "recording_sid";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "recordingUrl" TO "recording_url";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "toNumber" TO "to_number";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "aiAgentVersion" TO "ai_agent_version";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "aiIntentTags" TO "ai_intent_tags";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "aiSentiment" TO "ai_sentiment";
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "ai_sentiment" TYPE text USING "ai_sentiment"::text;
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "aiSummary" TO "ai_summary";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "callMode" TO "call_mode";
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "call_mode" TYPE text USING "call_mode"::text;
--> statement-breakpoint
ALTER TABLE "crm_calls" ALTER COLUMN "call_mode" SET DEFAULT 'HUMAN';
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "followUpId" TO "follow_up_id";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "transferredToUserId" TO "transferred_to_user_id";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "aiMetrics" TO "ai_metrics";
--> statement-breakpoint
ALTER TABLE "crm_calls" RENAME COLUMN "aiStructured" TO "ai_structured";

--> statement-breakpoint
-- MessageLog -> public.crm_message_logs
ALTER TABLE crm."MessageLog" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."MessageLog" RENAME TO "crm_message_logs";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "leadId" TO "lead_id";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "quotationId" TO "quotation_id";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "sentById" TO "sent_by_id";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" ALTER COLUMN "channel" TYPE text USING "channel"::text;
--> statement-breakpoint
ALTER TABLE "crm_message_logs" ALTER COLUMN "purpose" TYPE text USING "purpose"::text;
--> statement-breakpoint
ALTER TABLE "crm_message_logs" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_message_logs" ALTER COLUMN "status" SET DEFAULT 'QUEUED';
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "providerMessageId" TO "provider_message_id";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "errorMessage" TO "error_message";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_message_logs" RENAME COLUMN "deliveredAt" TO "delivered_at";

--> statement-breakpoint
-- File -> public.crm_files
ALTER TABLE crm."File" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."File" RENAME TO "crm_files";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "fileName" TO "file_name";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "filePath" TO "file_path";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "mimeType" TO "mime_type";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "sizeBytes" TO "size_bytes";
--> statement-breakpoint
ALTER TABLE "crm_files" ALTER COLUMN "category" TYPE text USING "category"::text;
--> statement-breakpoint
ALTER TABLE "crm_files" ALTER COLUMN "category" SET DEFAULT 'ATTACHMENT';
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "relatedLeadId" TO "related_lead_id";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "relatedCustomerId" TO "related_customer_id";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "relatedQuotationId" TO "related_quotation_id";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "uploadedById" TO "uploaded_by_id";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "relatedPurchaseInvoiceId" TO "related_purchase_invoice_id";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "relatedFieldVisitId" TO "related_field_visit_id";
--> statement-breakpoint
ALTER TABLE "crm_files" RENAME COLUMN "relatedExpenseId" TO "related_expense_id";

--> statement-breakpoint
-- Company -> public.crm_company
ALTER TABLE crm."Company" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Company" RENAME TO "crm_company";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "legalName" TO "legal_name";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "tradeName" TO "trade_name";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "addressLine1" TO "address_line1";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "addressLine2" TO "address_line2";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "stateCode" TO "state_code";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "bankName" TO "bank_name";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "bankAccountNo" TO "bank_account_no";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "bankIfsc" TO "bank_ifsc";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "bankBranch" TO "bank_branch";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "fyStartMonth" TO "fy_start_month";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "isActive" TO "is_active";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_company" RENAME COLUMN "tdsCaptureEnabled" TO "tds_capture_enabled";

--> statement-breakpoint
-- LedgerAccount -> public.crm_ledger_accounts
ALTER TABLE crm."LedgerAccount" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."LedgerAccount" RENAME TO "crm_ledger_accounts";
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" ALTER COLUMN "type" TYPE text USING "type"::text;
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" RENAME COLUMN "normalBalance" TO "normal_balance";
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" ALTER COLUMN "normal_balance" TYPE text USING "normal_balance"::text;
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" RENAME COLUMN "parentId" TO "parent_id";
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" RENAME COLUMN "isPostable" TO "is_postable";
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" RENAME COLUMN "isSystem" TO "is_system";
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" RENAME COLUMN "isActive" TO "is_active";
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_ledger_accounts" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- FinancialPeriod -> public.crm_financial_periods
ALTER TABLE crm."FinancialPeriod" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."FinancialPeriod" RENAME TO "crm_financial_periods";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "financialYear" TO "financial_year";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "periodNumber" TO "period_number";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "startDate" TO "start_date";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "endDate" TO "end_date";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" ALTER COLUMN "status" SET DEFAULT 'OPEN';
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "closedAt" TO "closed_at";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "closedById" TO "closed_by_id";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_financial_periods" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- JournalEntry -> public.crm_journal_entries
ALTER TABLE crm."JournalEntry" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."JournalEntry" RENAME TO "crm_journal_entries";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "entryNumber" TO "entry_number";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "entryDate" TO "entry_date";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "periodId" TO "period_id";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" ALTER COLUMN "status" SET DEFAULT 'POSTED';
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "sourceType" TO "source_type";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" ALTER COLUMN "source_type" TYPE text USING "source_type"::text;
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "sourceId" TO "source_id";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "idempotencyKey" TO "idempotency_key";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "reversesEntryId" TO "reverses_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "postedById" TO "posted_by_id";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "postedAt" TO "posted_at";
--> statement-breakpoint
ALTER TABLE "crm_journal_entries" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- JournalLine -> public.crm_journal_lines
ALTER TABLE crm."JournalLine" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."JournalLine" RENAME TO "crm_journal_lines";
--> statement-breakpoint
ALTER TABLE "crm_journal_lines" RENAME COLUMN "entryId" TO "entry_id";
--> statement-breakpoint
ALTER TABLE "crm_journal_lines" RENAME COLUMN "lineNumber" TO "line_number";
--> statement-breakpoint
ALTER TABLE "crm_journal_lines" RENAME COLUMN "accountId" TO "account_id";
--> statement-breakpoint
ALTER TABLE "crm_journal_lines" RENAME COLUMN "partyType" TO "party_type";
--> statement-breakpoint
ALTER TABLE "crm_journal_lines" ALTER COLUMN "party_type" TYPE text USING "party_type"::text;
--> statement-breakpoint
ALTER TABLE "crm_journal_lines" RENAME COLUMN "partyId" TO "party_id";
--> statement-breakpoint
ALTER TABLE "crm_journal_lines" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- AccountMapping -> public.crm_account_mappings
ALTER TABLE crm."AccountMapping" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."AccountMapping" RENAME TO "crm_account_mappings";
--> statement-breakpoint
ALTER TABLE "crm_account_mappings" RENAME COLUMN "accountId" TO "account_id";
--> statement-breakpoint
ALTER TABLE "crm_account_mappings" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_account_mappings" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- TaxRate -> public.crm_tax_rates
ALTER TABLE crm."TaxRate" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."TaxRate" RENAME TO "crm_tax_rates";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "hsnCode" TO "hsn_code";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" ALTER COLUMN "treatment" TYPE text USING "treatment"::text;
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" ALTER COLUMN "treatment" SET DEFAULT 'TAXABLE';
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "ratePercent" TO "rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "cessPercent" TO "cess_percent";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "effectiveFrom" TO "effective_from";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "effectiveTo" TO "effective_to";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "isVerified" TO "is_verified";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "verifiedNote" TO "verified_note";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_tax_rates" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- SalesInvoice -> public.crm_sales_invoices
ALTER TABLE crm."SalesInvoice" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."SalesInvoice" RENAME TO "crm_sales_invoices";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "invoiceNumber" TO "invoice_number";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "orderId" TO "order_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "quotationId" TO "quotation_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "invoiceDate" TO "invoice_date";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "dueDate" TO "due_date";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "placeOfSupply" TO "place_of_supply";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "isInterState" TO "is_inter_state";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "customerGstin" TO "customer_gstin";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "sellerGstin" TO "seller_gstin";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "sellerState" TO "seller_state";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "reverseCharge" TO "reverse_charge";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "discountAmount" TO "discount_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "freightAmount" TO "freight_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "cessAmount" TO "cess_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "roundOff" TO "round_off";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "totalAmount" TO "total_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "isOpeningItem" TO "is_opening_item";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "termsAndConditions" TO "terms_and_conditions";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "postedAt" TO "posted_at";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoices" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- SalesInvoiceItem -> public.crm_sales_invoice_items
ALTER TABLE crm."SalesInvoiceItem" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."SalesInvoiceItem" RENAME TO "crm_sales_invoice_items";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "invoiceId" TO "invoice_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "productId" TO "product_id";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "hsnCode" TO "hsn_code";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "unitPrice" TO "unit_price";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "discountPercent" TO "discount_percent";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "taxableValue" TO "taxable_value";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "taxRatePercent" TO "tax_rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "cessAmount" TO "cess_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "lineTotal" TO "line_total";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "lineNumber" TO "line_number";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "estimatedCostAmount" TO "estimated_cost_amount";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "estimatedUnitCost" TO "estimated_unit_cost";
--> statement-breakpoint
ALTER TABLE "crm_sales_invoice_items" RENAME COLUMN "quantityCredited" TO "quantity_credited";

--> statement-breakpoint
-- Receipt -> public.crm_receipts
ALTER TABLE crm."Receipt" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Receipt" RENAME TO "crm_receipts";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "receiptNumber" TO "receipt_number";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "receiptDate" TO "receipt_date";
--> statement-breakpoint
ALTER TABLE "crm_receipts" ALTER COLUMN "method" TYPE text USING "method"::text;
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "depositAccountId" TO "deposit_account_id";
--> statement-breakpoint
ALTER TABLE "crm_receipts" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_receipts" ALTER COLUMN "status" SET DEFAULT 'POSTED';
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_receipts" RENAME COLUMN "tdsDeducted" TO "tds_deducted";

--> statement-breakpoint
-- ReceiptAllocation -> public.crm_receipt_allocations
ALTER TABLE crm."ReceiptAllocation" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."ReceiptAllocation" RENAME TO "crm_receipt_allocations";
--> statement-breakpoint
ALTER TABLE "crm_receipt_allocations" RENAME COLUMN "receiptId" TO "receipt_id";
--> statement-breakpoint
ALTER TABLE "crm_receipt_allocations" RENAME COLUMN "invoiceId" TO "invoice_id";
--> statement-breakpoint
ALTER TABLE "crm_receipt_allocations" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- CreditNote -> public.crm_credit_notes
ALTER TABLE crm."CreditNote" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."CreditNote" RENAME TO "crm_credit_notes";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "creditNoteNumber" TO "credit_note_number";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "customerId" TO "customer_id";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "invoiceId" TO "invoice_id";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "noteDate" TO "note_date";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" ALTER COLUMN "reason" TYPE text USING "reason"::text;
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "placeOfSupply" TO "place_of_supply";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "isInterState" TO "is_inter_state";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "cessAmount" TO "cess_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "roundOff" TO "round_off";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "totalAmount" TO "total_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "postedAt" TO "posted_at";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_credit_notes" RENAME COLUMN "cancelledAt" TO "cancelled_at";

--> statement-breakpoint
-- CreditNoteItem -> public.crm_credit_note_items
ALTER TABLE crm."CreditNoteItem" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."CreditNoteItem" RENAME TO "crm_credit_note_items";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "creditNoteId" TO "credit_note_id";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "productId" TO "product_id";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "hsnCode" TO "hsn_code";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "unitPrice" TO "unit_price";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "taxableValue" TO "taxable_value";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "taxRatePercent" TO "tax_rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "cessAmount" TO "cess_amount";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "lineTotal" TO "line_total";
--> statement-breakpoint
ALTER TABLE "crm_credit_note_items" RENAME COLUMN "lineNumber" TO "line_number";

--> statement-breakpoint
-- Supplier -> public.crm_suppliers
ALTER TABLE crm."Supplier" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Supplier" RENAME TO "crm_suppliers";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "supplierCode" TO "supplier_code";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "contactPerson" TO "contact_person";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "gstNumber" TO "gst_number";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "isActive" TO "is_active";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_suppliers" RENAME COLUMN "vendorId" TO "vendor_id";

--> statement-breakpoint
-- PurchaseInvoice -> public.crm_purchase_invoices
ALTER TABLE crm."PurchaseInvoice" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."PurchaseInvoice" RENAME TO "crm_purchase_invoices";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "invoiceNumber" TO "invoice_number";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "supplierId" TO "supplier_id";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "invoiceDate" TO "invoice_date";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "taxAmount" TO "tax_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "totalAmount" TO "total_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "isInterState" TO "is_inter_state";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "postedAt" TO "posted_at";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "isOpeningItem" TO "is_opening_item";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "cessAmount" TO "cess_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "isReverseCharge" TO "is_reverse_charge";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "itcEligibility" TO "itc_eligibility";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" ALTER COLUMN "itc_eligibility" TYPE text USING "itc_eligibility"::text;
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" ALTER COLUMN "itc_eligibility" SET DEFAULT 'INPUTS';
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "placeOfSupply" TO "place_of_supply";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "supplierGstin" TO "supplier_gstin";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "purchaseOrderId" TO "purchase_order_id";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoices" RENAME COLUMN "lotId" TO "lot_id";

--> statement-breakpoint
-- PurchaseInvoiceItem -> public.crm_purchase_invoice_items
ALTER TABLE crm."PurchaseInvoiceItem" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."PurchaseInvoiceItem" RENAME TO "crm_purchase_invoice_items";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "invoiceId" TO "invoice_id";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "productId" TO "product_id";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "unitPrice" TO "unit_price";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "lineTotal" TO "line_total";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "cessAmount" TO "cess_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "hsnCode" TO "hsn_code";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "taxRatePercent" TO "tax_rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_purchase_invoice_items" RENAME COLUMN "taxableValue" TO "taxable_value";

--> statement-breakpoint
-- SupplierPayment -> public.crm_supplier_payments
ALTER TABLE crm."SupplierPayment" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."SupplierPayment" RENAME TO "crm_supplier_payments";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "paymentNumber" TO "payment_number";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "supplierId" TO "supplier_id";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "paymentDate" TO "payment_date";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" ALTER COLUMN "method" TYPE text USING "method"::text;
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "paymentAccountId" TO "payment_account_id";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" ALTER COLUMN "status" SET DEFAULT 'POSTED';
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payments" RENAME COLUMN "tdsDeducted" TO "tds_deducted";

--> statement-breakpoint
-- SupplierPaymentAllocation -> public.crm_supplier_payment_allocations
ALTER TABLE crm."SupplierPaymentAllocation" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."SupplierPaymentAllocation" RENAME TO "crm_supplier_payment_allocations";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payment_allocations" RENAME COLUMN "paymentId" TO "payment_id";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payment_allocations" RENAME COLUMN "invoiceId" TO "invoice_id";
--> statement-breakpoint
ALTER TABLE "crm_supplier_payment_allocations" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- Expense -> public.crm_expenses
ALTER TABLE crm."Expense" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Expense" RENAME TO "crm_expenses";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "expenseNumber" TO "expense_number";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "expenseDate" TO "expense_date";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "categoryAccountId" TO "category_account_id";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "payeeName" TO "payee_name";
--> statement-breakpoint
ALTER TABLE "crm_expenses" ALTER COLUMN "method" TYPE text USING "method"::text;
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "paymentAccountId" TO "payment_account_id";
--> statement-breakpoint
ALTER TABLE "crm_expenses" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_expenses" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "submittedAt" TO "submitted_at";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "approvedById" TO "approved_by_id";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "approvedAt" TO "approved_at";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "rejectedReason" TO "rejected_reason";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "claimInputCredit" TO "claim_input_credit";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "isGstApplicable" TO "is_gst_applicable";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "roundOff" TO "round_off";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_expenses" RENAME COLUMN "transportAmount" TO "transport_amount";

--> statement-breakpoint
-- ExpenseItem -> public.crm_expense_items
ALTER TABLE crm."ExpenseItem" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."ExpenseItem" RENAME TO "crm_expense_items";
--> statement-breakpoint
ALTER TABLE "crm_expense_items" RENAME COLUMN "expenseId" TO "expense_id";
--> statement-breakpoint
ALTER TABLE "crm_expense_items" RENAME COLUMN "unitPrice" TO "unit_price";
--> statement-breakpoint
ALTER TABLE "crm_expense_items" RENAME COLUMN "taxRatePercent" TO "tax_rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_expense_items" RENAME COLUMN "taxableValue" TO "taxable_value";
--> statement-breakpoint
ALTER TABLE "crm_expense_items" RENAME COLUMN "taxAmount" TO "tax_amount";
--> statement-breakpoint
ALTER TABLE "crm_expense_items" RENAME COLUMN "lineTotal" TO "line_total";
--> statement-breakpoint
ALTER TABLE "crm_expense_items" RENAME COLUMN "lineNumber" TO "line_number";

--> statement-breakpoint
-- OtherIncome -> public.crm_other_income
ALTER TABLE crm."OtherIncome" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."OtherIncome" RENAME TO "crm_other_income";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "incomeNumber" TO "income_number";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "incomeDate" TO "income_date";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "categoryAccountId" TO "category_account_id";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "payerName" TO "payer_name";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "isGstApplicable" TO "is_gst_applicable";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "cgstAmount" TO "cgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "sgstAmount" TO "sgst_amount";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "igstAmount" TO "igst_amount";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "roundOff" TO "round_off";
--> statement-breakpoint
ALTER TABLE "crm_other_income" ALTER COLUMN "method" TYPE text USING "method"::text;
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "depositAccountId" TO "deposit_account_id";
--> statement-breakpoint
ALTER TABLE "crm_other_income" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_other_income" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "submittedAt" TO "submitted_at";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "approvedById" TO "approved_by_id";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "approvedAt" TO "approved_at";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "rejectedReason" TO "rejected_reason";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_other_income" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- OtherIncomeItem -> public.crm_other_income_items
ALTER TABLE crm."OtherIncomeItem" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."OtherIncomeItem" RENAME TO "crm_other_income_items";
--> statement-breakpoint
ALTER TABLE "crm_other_income_items" RENAME COLUMN "otherIncomeId" TO "other_income_id";
--> statement-breakpoint
ALTER TABLE "crm_other_income_items" RENAME COLUMN "unitPrice" TO "unit_price";
--> statement-breakpoint
ALTER TABLE "crm_other_income_items" RENAME COLUMN "taxRatePercent" TO "tax_rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_other_income_items" RENAME COLUMN "taxableValue" TO "taxable_value";
--> statement-breakpoint
ALTER TABLE "crm_other_income_items" RENAME COLUMN "taxAmount" TO "tax_amount";
--> statement-breakpoint
ALTER TABLE "crm_other_income_items" RENAME COLUMN "lineTotal" TO "line_total";
--> statement-breakpoint
ALTER TABLE "crm_other_income_items" RENAME COLUMN "lineNumber" TO "line_number";

--> statement-breakpoint
-- BankAccount -> public.crm_bank_accounts
ALTER TABLE crm."BankAccount" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."BankAccount" RENAME TO "crm_bank_accounts";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "ledgerAccountId" TO "ledger_account_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "displayName" TO "display_name";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "bankName" TO "bank_name";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "accountNumber" TO "account_number";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "accountHolderName" TO "account_holder_name";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "upiId" TO "upi_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "isOverdraft" TO "is_overdraft";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "printOnInvoice" TO "print_on_invoice";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "openingBalance" TO "opening_balance";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "openingDate" TO "opening_date";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "openingEntryId" TO "opening_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "openingRevision" TO "opening_revision";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "linkedExistingLedger" TO "linked_existing_ledger";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "isActive" TO "is_active";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "updatedAt" TO "updated_at";
--> statement-breakpoint
ALTER TABLE "crm_bank_accounts" RENAME COLUMN "statementColumnMap" TO "statement_column_map";

--> statement-breakpoint
-- Cheque -> public.crm_cheques
ALTER TABLE crm."Cheque" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Cheque" RENAME TO "crm_cheques";
--> statement-breakpoint
ALTER TABLE "crm_cheques" ALTER COLUMN "direction" TYPE text USING "direction"::text;
--> statement-breakpoint
ALTER TABLE "crm_cheques" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_cheques" ALTER COLUMN "status" SET DEFAULT 'OPEN';
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "chequeNumber" TO "cheque_number";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "chequeDate" TO "cheque_date";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "receiptId" TO "receipt_id";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "supplierPaymentId" TO "supplier_payment_id";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "bankLedgerAccountId" TO "bank_ledger_account_id";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "transferDate" TO "transfer_date";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "transferEntryId" TO "transfer_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "transferRevision" TO "transfer_revision";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_cheques" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- BankStatementLine -> public.crm_bank_statement_lines
ALTER TABLE crm."BankStatementLine" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."BankStatementLine" RENAME TO "crm_bank_statement_lines";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "bankAccountId" TO "bank_account_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "importBatch" TO "import_batch";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "txnDate" TO "txn_date";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" ALTER COLUMN "status" SET DEFAULT 'UNMATCHED';
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "matchedJournalLineId" TO "matched_journal_line_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "matchedAt" TO "matched_at";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "matchedById" TO "matched_by_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_bank_statement_lines" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- CashBankTransaction -> public.crm_cash_bank_transactions
ALTER TABLE crm."CashBankTransaction" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."CashBankTransaction" RENAME TO "crm_cash_bank_transactions";
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" ALTER COLUMN "type" TYPE text USING "type"::text;
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" RENAME COLUMN "txnDate" TO "txn_date";
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" RENAME COLUMN "debitAccountId" TO "debit_account_id";
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" RENAME COLUMN "creditAccountId" TO "credit_account_id";
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_cash_bank_transactions" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- Loan -> public.crm_loans
ALTER TABLE crm."Loan" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."Loan" RENAME TO "crm_loans";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "lenderName" TO "lender_name";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "lenderReference" TO "lender_reference";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "loanAccountId" TO "loan_account_id";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "disbursedToAccountId" TO "disbursed_to_account_id";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "annualRatePercent" TO "annual_rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "tenureMonths" TO "tenure_months";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "startDate" TO "start_date";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "emiAmount" TO "emi_amount";
--> statement-breakpoint
ALTER TABLE "crm_loans" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_loans" ALTER COLUMN "status" SET DEFAULT 'ACTIVE';
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "disbursementEntryId" TO "disbursement_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "closedAt" TO "closed_at";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_loans" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- LoanRepayment -> public.crm_loan_repayments
ALTER TABLE crm."LoanRepayment" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."LoanRepayment" RENAME TO "crm_loan_repayments";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "loanId" TO "loan_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "installmentNumber" TO "installment_number";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "paidDate" TO "paid_date";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "totalPaid" TO "total_paid";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "principalPortion" TO "principal_portion";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "interestPortion" TO "interest_portion";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "paidFromAccountId" TO "paid_from_account_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_repayments" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- LoanTransaction -> public.crm_loan_transactions
ALTER TABLE crm."LoanTransaction" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."LoanTransaction" RENAME TO "crm_loan_transactions";
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" RENAME COLUMN "loanId" TO "loan_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" ALTER COLUMN "type" TYPE text USING "type"::text;
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" RENAME COLUMN "txnDate" TO "txn_date";
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" RENAME COLUMN "accountId" TO "account_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_loan_transactions" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- FixedAsset -> public.crm_fixed_assets
ALTER TABLE crm."FixedAsset" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."FixedAsset" RENAME TO "crm_fixed_assets";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "assetAccountId" TO "asset_account_id";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "purchaseDate" TO "purchase_date";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "depreciationRatePercent" TO "depreciation_rate_percent";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "salvageValue" TO "salvage_value";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "paidFromAccountId" TO "paid_from_account_id";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "sourcePurchaseInvoiceId" TO "source_purchase_invoice_id";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" ALTER COLUMN "status" SET DEFAULT 'ACTIVE';
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "disposalDate" TO "disposal_date";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "disposalProceeds" TO "disposal_proceeds";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "disposalEntryId" TO "disposal_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "disposalNotes" TO "disposal_notes";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_fixed_assets" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- DepreciationEntry -> public.crm_depreciation_entries
ALTER TABLE crm."DepreciationEntry" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."DepreciationEntry" RENAME TO "crm_depreciation_entries";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "fixedAssetId" TO "fixed_asset_id";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "financialYear" TO "financial_year";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "openingWdv" TO "opening_wdv";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "closingWdv" TO "closing_wdv";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_depreciation_entries" RENAME COLUMN "createdAt" TO "created_at";

--> statement-breakpoint
-- StockValuation -> public.crm_stock_valuations
ALTER TABLE crm."StockValuation" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."StockValuation" RENAME TO "crm_stock_valuations";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "periodId" TO "period_id";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "valuationDate" TO "valuation_date";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "totalValue" TO "total_value";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" ALTER COLUMN "status" TYPE text USING "status"::text;
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "postedEntryId" TO "posted_entry_id";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "postedAt" TO "posted_at";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "cancelledAt" TO "cancelled_at";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuations" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- StockValuationLine -> public.crm_stock_valuation_lines
ALTER TABLE crm."StockValuationLine" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."StockValuationLine" RENAME TO "crm_stock_valuation_lines";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuation_lines" RENAME COLUMN "valuationId" TO "valuation_id";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuation_lines" RENAME COLUMN "productId" TO "product_id";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuation_lines" RENAME COLUMN "quantityOnHand" TO "quantity_on_hand";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuation_lines" RENAME COLUMN "unitCost" TO "unit_cost";
--> statement-breakpoint
ALTER TABLE "crm_stock_valuation_lines" RENAME COLUMN "costSource" TO "cost_source";

--> statement-breakpoint
-- CustomReportDefinition -> public.crm_custom_report_definitions
ALTER TABLE crm."CustomReportDefinition" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."CustomReportDefinition" RENAME TO "crm_custom_report_definitions";
--> statement-breakpoint
ALTER TABLE "crm_custom_report_definitions" RENAME COLUMN "transactionTypes" TO "transaction_types";
--> statement-breakpoint
ALTER TABLE "crm_custom_report_definitions" RENAME COLUMN "partyContains" TO "party_contains";
--> statement-breakpoint
ALTER TABLE "crm_custom_report_definitions" RENAME COLUMN "minAmount" TO "min_amount";
--> statement-breakpoint
ALTER TABLE "crm_custom_report_definitions" RENAME COLUMN "maxAmount" TO "max_amount";
--> statement-breakpoint
ALTER TABLE "crm_custom_report_definitions" RENAME COLUMN "createdById" TO "created_by_id";
--> statement-breakpoint
ALTER TABLE "crm_custom_report_definitions" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_custom_report_definitions" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- DocumentSeries -> public.crm_document_series
ALTER TABLE crm."DocumentSeries" SET SCHEMA public;--> statement-breakpoint
ALTER TABLE public."DocumentSeries" RENAME TO "crm_document_series";
--> statement-breakpoint
ALTER TABLE "crm_document_series" RENAME COLUMN "companyId" TO "company_id";
--> statement-breakpoint
ALTER TABLE "crm_document_series" RENAME COLUMN "documentType" TO "document_type";
--> statement-breakpoint
ALTER TABLE "crm_document_series" RENAME COLUMN "financialYear" TO "financial_year";
--> statement-breakpoint
ALTER TABLE "crm_document_series" RENAME COLUMN "nextNumber" TO "next_number";
--> statement-breakpoint
ALTER TABLE "crm_document_series" RENAME COLUMN "createdAt" TO "created_at";
--> statement-breakpoint
ALTER TABLE "crm_document_series" RENAME COLUMN "updatedAt" TO "updated_at";

--> statement-breakpoint
-- Orphaned native enum types, now unused.
DROP TYPE IF EXISTS crm."ActivityType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."BankStatementLineStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CallDirection";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CallMode";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CallOutcome";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CallProvider";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CallSentiment";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CashBankTxnType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."ChequeDirection";--> statement-breakpoint
DROP TYPE IF EXISTS crm."ChequeStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CreditNoteReason";--> statement-breakpoint
DROP TYPE IF EXISTS crm."CustomerType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."DealerTier";--> statement-breakpoint
DROP TYPE IF EXISTS crm."ExpenseStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."FileCategory";--> statement-breakpoint
DROP TYPE IF EXISTS crm."FinancialPeriodStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."FixedAssetStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."FollowUpStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."ItcEligibility";--> statement-breakpoint
DROP TYPE IF EXISTS crm."JournalEntryStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."JournalSourceType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."LeadSource";--> statement-breakpoint
DROP TYPE IF EXISTS crm."LeadStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."LedgerAccountType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."LoanStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."LoanTransactionType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."MessageDeliveryStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."MessagePurpose";--> statement-breakpoint
DROP TYPE IF EXISTS crm."NormalBalance";--> statement-breakpoint
DROP TYPE IF EXISTS crm."NotificationChannel";--> statement-breakpoint
DROP TYPE IF EXISTS crm."NotificationType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."OrderStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."OtherIncomeStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."PartyType";--> statement-breakpoint
DROP TYPE IF EXISTS crm."PaymentMethod";--> statement-breakpoint
DROP TYPE IF EXISTS crm."PaymentStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."PipelineStage";--> statement-breakpoint
DROP TYPE IF EXISTS crm."ProductCategory";--> statement-breakpoint
DROP TYPE IF EXISTS crm."PurchaseInvoiceStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."QuotationStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."ReceiptStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."Role";--> statement-breakpoint
DROP TYPE IF EXISTS crm."SalesInvoiceStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."StockValuationStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."TaskPriority";--> statement-breakpoint
DROP TYPE IF EXISTS crm."TaskStatus";--> statement-breakpoint
DROP TYPE IF EXISTS crm."TaxTreatment";--> statement-breakpoint
-- Schema is now empty (AuditLog must already be copied + dropped — see header).
DROP SCHEMA crm;
