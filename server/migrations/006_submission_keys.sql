-- Keep all historical rows and their notes. Only the first receipt owns the retry key.
UPDATE leads SET submission_id = NULL
WHERE submission_id IS NOT NULL AND id NOT IN (
  SELECT MIN(id) FROM leads WHERE submission_id IS NOT NULL GROUP BY submission_id
);
CREATE UNIQUE INDEX leads_by_submission ON leads(submission_id);
