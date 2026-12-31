-- What people said about an answer. The question and answer are kept only when somebody presses the button.
CREATE TABLE IF NOT EXISTS "pax_feedback" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "conversation_id" uuid REFERENCES "pax_conversations"("id") ON DELETE SET NULL,
  "verdict" varchar(8) NOT NULL,
  "note" varchar(1000),
  "question" text NOT NULL,
  "answer" text NOT NULL,
  "requests" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pax_feedback_org_idx" ON "pax_feedback" ("org_id","created_at");
