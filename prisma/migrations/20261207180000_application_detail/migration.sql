-- A copy of the posting's text, kept with each application, so staff can still read a role after it has closed
-- or been deleted for good (the Admin "Student applications" role view), and a student's own applied roles can
-- still be shown after they leave the board. Written whenever someone marks a role applied.
ALTER TABLE "Application" ADD COLUMN "detail" JSONB;

-- applications made before this existed: copy from the posting while it's still there
UPDATE "Application" a SET "detail" = jsonb_build_object(
  'kind', p."kind",
  'summary', p."summary",
  'resp', to_jsonb(p."resp"),
  'quals', to_jsonb(p."quals"),
  'term', p."term",
  'mode', p."mode",
  'pay', p."pay",
  'reqId', p."reqId",
  'posted', to_char(p."posted", 'YYYY-MM-DD'),
  'locations', to_jsonb(p."locations")
) FROM "Posting" p WHERE p."id" = a."postingId";
