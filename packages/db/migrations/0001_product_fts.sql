-- Full-text index over product.search_text (normalized by @ticketya/search).
-- External-content FTS5 table kept in sync with triggers; queries must join
-- back to `product` on rowid and filter by tenant_id.
CREATE VIRTUAL TABLE `product_fts` USING fts5(
	search_text,
	content='product',
	content_rowid='rowid',
	tokenize='unicode61 remove_diacritics 2',
	prefix='2 3'
);
--> statement-breakpoint
CREATE TRIGGER `product_fts_ai` AFTER INSERT ON `product` BEGIN
	INSERT INTO product_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
--> statement-breakpoint
CREATE TRIGGER `product_fts_ad` AFTER DELETE ON `product` BEGIN
	INSERT INTO product_fts(product_fts, rowid, search_text) VALUES ('delete', old.rowid, old.search_text);
END;
--> statement-breakpoint
CREATE TRIGGER `product_fts_au` AFTER UPDATE OF `search_text` ON `product` BEGIN
	INSERT INTO product_fts(product_fts, rowid, search_text) VALUES ('delete', old.rowid, old.search_text);
	INSERT INTO product_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
