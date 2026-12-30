SELECT tenant_id, status, (
  -- Only those that the ERP gets.
  SELECT count(*)
  FROM domain_event e
  WHERE e.tenant_id = d.tenant_id AND e.aggregate_id = d.sale_note_id AND e.type = 'sale_note.item_linked'
    AND e.delivery_hold IS NULL AND e.delivery_error IS NOT 'invalid'
) AS links
FROM sale_document d
-- A time that cannot be read stops with "malformed JSON" instead of finding nothing.
WHERE updated_at >= coalesce(unixepoch('COPY_STARTED'), json('the time is not like 2026-12-29 04:30:00')) * 1000
ORDER BY tenant_id, sale_note_id
