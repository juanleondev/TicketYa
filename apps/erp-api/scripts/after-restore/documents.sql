SELECT tenant_id, status
FROM sale_document
-- A time that cannot be read stops with "malformed JSON" instead of finding nothing.
WHERE updated_at >= coalesce(unixepoch('COPY_STARTED'), json('the time is not like 2026-12-29 04:30:00')) * 1000
ORDER BY tenant_id, sale_note_id
