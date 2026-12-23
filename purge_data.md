# Purge MDpedia data (start from an empty library)

Clears all documents from the database and the files directories. Stop the app first.

By default this keeps `admin_users`, `sessions`, `categories`, `schema_migrations` and `audit_log`, so you don't have to re-create the admin user or the category tree.

## 1. Clear the document data

Open a DB shell:

```bash
make db-shell
```

Then run:

```sql
SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE doc_categories;
TRUNCATE doc_terms;
TRUNCATE doc_links;
TRUNCATE doc_category_suggestions;
TRUNCATE category_proposals;
TRUNCATE import_batch_items;
TRUNCATE import_batches;
TRUNCATE jobs;
TRUNCATE file_issues;
TRUNCATE docs;
SET FOREIGN_KEY_CHECKS = 1;
```

Optional extra resets:

- `search_log`, `search_daily`: truncate for clean search stats.
- `ai_usage_daily`, `ai_state`: truncate to reset AI call counts and the one-time allowance.
- `categories`: truncate (with foreign key checks off) only if you want to re-seed the tree with `make seed-categories`.

## 2. Delete the files

The paths come from `.env` (`DOCS_DIR`, `STAGING_DIR`). Check them first; the `.env.example` values are:

```bash
rm -rf /srv/MDpedia-data/docs/* /srv/MDpedia-data/staging/*
```

Do not delete `DATA_DIR` itself (`/srv/MDpedia-data` in the example). It may also hold backups.

## Full reset (including admin user and categories)

Only needed if the schema itself is in a bad state.

1. Drop and recreate the database.
2. Run `make migrate`.
3. Run `make admin` to create the admin user.
4. Run `make seed-categories` to restore the category tree.

`make migrate-status` shows which migrations have been applied.
