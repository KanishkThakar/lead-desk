CREATE INDEX notes_by_lead ON notes(lead_id, created_at);
CREATE INDEX leads_by_date ON leads(created_at);
