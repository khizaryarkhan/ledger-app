-- A result may be saved before anybody knows which fabric it is, so a test no longer has to name one.
ALTER TABLE "fabric_tests" ALTER COLUMN "item_after" DROP NOT NULL;
