-- PicklePro Stage 5 — read-only check: no MAINTAIN privilege for client roles on any public relation, and no other privilege was lost.
-- Works on any Postgres version (on 16 the MAINTAIN count is trivially 0). Run on live after the migration. Changes nothing.
select 'maintain_grants_to_clients' as check, count(*) as value, 'expect 0' as expectation
  from pg_class c, aclexplode(c.relacl) a
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
   and a.privilege_type = 'MAINTAIN' and a.grantee::regrole::text in ('anon','authenticated')
union all
select 'dangerous_grants_truncate_references_trigger', count(*), 'expect 0'
  from pg_class c, aclexplode(c.relacl) a
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
   and a.privilege_type in ('TRUNCATE','REFERENCES','TRIGGER') and a.grantee::regrole::text in ('anon','authenticated')
union all
select 'authenticated_has_select_on_four_views', count(*), 'expect 4'
  from pg_class c, aclexplode(c.relacl) a
 where c.relnamespace = 'public'::regnamespace and c.relname in ('new_document_alerts','new_raw_material_stock','new_recipe_coverage','new_sales_monthly')
   and a.privilege_type = 'SELECT' and a.grantee::regrole::text = 'authenticated'
union all
select 'anon_select_tables_unchanged', count(distinct c.relname), 'expect 7 (categories, customer_products, new_checkout_settings, new_combo_offer_items, new_combo_offers, new_delivery_slots, product_images)'
  from pg_class c, aclexplode(c.relacl) a
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
   and a.privilege_type = 'SELECT' and a.grantee::regrole::text = 'anon';
