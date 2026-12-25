-- The job a member does in the dye house (store, planner, kitchen, ...). It decides which work list and menu they open on, never what
-- they may do: access stays with their role. Additive; empty for everyone, which changes nothing.
ALTER TABLE "user_organisations" ADD COLUMN IF NOT EXISTS "work_role" varchar(16);
