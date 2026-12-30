SELECT tenant_id, series, max(number) AS number
FROM (
  SELECT tenant_id, json_extract(status, '$.document.series') AS series, json_extract(status, '$.document.number') AS number
  FROM sale_document
  UNION ALL
  SELECT d.tenant_id, json_extract(note.value, '$.series'), json_extract(note.value, '$.number')
  FROM sale_document d, json_each(d.status, '$.creditNotes') note
)
WHERE number IS NOT NULL
GROUP BY tenant_id, series
