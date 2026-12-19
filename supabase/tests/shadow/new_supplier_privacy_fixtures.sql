-- =============================================================================
-- SHADOW FIXTURES (local PostgreSQL only). Run as the database owner.
-- Accounts (fixture ids, never real users):
--   1 customer                     2 approved manufacturer      3 approved supplier A
--   4 verification admin           5 signed-in, no role         6 approved supplier B
--   7 super admin                  8 supplier with PENDING profile
-- Listings: A active "PRIV-A-active", A inactive "PRIV-A-inactive", B active "PRIV-B-active".
-- =============================================================================
insert into auth.users (id) values
  ('11111111-0000-4000-8000-000000000001'), ('11111111-0000-4000-8000-000000000002'),
  ('11111111-0000-4000-8000-000000000003'), ('11111111-0000-4000-8000-000000000004'),
  ('11111111-0000-4000-8000-000000000005'), ('11111111-0000-4000-8000-000000000006'),
  ('11111111-0000-4000-8000-000000000007'), ('11111111-0000-4000-8000-000000000008');

insert into public.platform_user_roles (user_id, role_id) values
  ('11111111-0000-4000-8000-000000000001', 'customer'),
  ('11111111-0000-4000-8000-000000000002', 'manufacturer'),
  ('11111111-0000-4000-8000-000000000003', 'supplier'),
  ('11111111-0000-4000-8000-000000000004', 'verification_admin'),
  ('11111111-0000-4000-8000-000000000006', 'supplier'),
  ('11111111-0000-4000-8000-000000000007', 'super_admin'),
  ('11111111-0000-4000-8000-000000000008', 'supplier');

insert into public.manufacturer_profiles (id, company_name, status) values
  ('11111111-0000-4000-8000-000000000002', 'Approved Mfg', 'APPROVED');

insert into public.supplier_profiles (id, org_name, contact_person, email, mobile, city, verification_status) values
  ('11111111-0000-4000-8000-000000000003', 'Supplier A FPO', 'A', 'a@shadow.test', '9000000003', 'Guntur', 'APPROVED'),
  ('11111111-0000-4000-8000-000000000006', 'Supplier B FPO', 'B', 'b@shadow.test', '9000000006', 'Guntur', 'APPROVED'),
  ('11111111-0000-4000-8000-000000000008', 'Pending Supplier', 'P', 'p@shadow.test', '9000000008', 'Guntur', 'SUBMITTED');

insert into public.new_supplier_godowns (id, supplier_user_id, godown_name, city, state, postal_code) values
  ('22222222-0000-4000-8000-00000000000a', '11111111-0000-4000-8000-000000000003', 'PrivA', 'Guntur', 'AP', '522001'),
  ('22222222-0000-4000-8000-00000000000b', '11111111-0000-4000-8000-000000000006', 'PrivB', 'Guntur', 'AP', '522001');

insert into public.new_supplier_ingredients
  (supplier_user_id, godown_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg, is_active, supplier_business_name) values
  ('11111111-0000-4000-8000-000000000003', '22222222-0000-4000-8000-00000000000a', 'PRIV-A-active', 'Vegetables', 10, 10, 5, true, 'Supplier A FPO'),
  ('11111111-0000-4000-8000-000000000003', '22222222-0000-4000-8000-00000000000a', 'PRIV-A-inactive', 'Vegetables', 10, 10, 5, false, 'Supplier A FPO'),
  ('11111111-0000-4000-8000-000000000006', '22222222-0000-4000-8000-00000000000b', 'PRIV-B-active', 'Vegetables', 10, 10, 5, true, 'Supplier B FPO');
