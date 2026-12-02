-- When a posting was taken down (the "closed" flag set: by the scraper, the open-posting check, or staff),
-- for the Admin "who applied to what" view. A trigger keeps it in step with "closed" whichever code path
-- writes the row: set when it closes, kept while it stays closed, cleared if it reopens.
ALTER TABLE "Posting" ADD COLUMN "closedAt" TIMESTAMP(3);

-- postings already taken down: the last change to the row is the best record of when that happened
UPDATE "Posting" SET "closedAt" = "updatedAt" WHERE "closed";

CREATE FUNCTION posting_closed_at() RETURNS trigger AS $$
BEGIN
  IF NOT NEW."closed" THEN
    NEW."closedAt" := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW."closedAt" := COALESCE(NEW."closedAt", CURRENT_TIMESTAMP);
  ELSIF NOT OLD."closed" THEN
    NEW."closedAt" := CURRENT_TIMESTAMP;
  ELSE
    NEW."closedAt" := COALESCE(NEW."closedAt", OLD."closedAt", CURRENT_TIMESTAMP);
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE TRIGGER posting_closed_at BEFORE INSERT OR UPDATE OF "closed", "closedAt" ON "Posting"
  FOR EACH ROW EXECUTE FUNCTION posting_closed_at();
