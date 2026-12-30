SELECT tenant_id, status
FROM sale_document
WHERE updated_at >= unixepoch('COPY_STARTED') * 1000
ORDER BY tenant_id, sale_note_id
