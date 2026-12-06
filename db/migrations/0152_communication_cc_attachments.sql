-- Email History: an email records WHO was copied and WHAT was included, so a
-- person can answer "did the customer get the statement? was the rep copied?"
-- months later. Additive and nullable: rows sent before this have neither, and
-- the screen says "not recorded" rather than guessing.
ALTER TABLE "communications" ADD COLUMN "cc" text;
--> statement-breakpoint
ALTER TABLE "communications" ADD COLUMN "attachments" varchar(64);
