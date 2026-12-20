-- =============================================================================
-- SHADOW ACCESS MATRIX for new_supplier_ingredients / new_supplier_godowns.
-- Usage (local shadow only):  psql -v ON_ERROR_STOP=1 -v phase=before -v expect=old -f this_file
--                              psql -v ON_ERROR_STOP=1 -v phase=after  -v expect=new -f this_file
-- Records what each identity can SELECT, then asserts it against the expected table.
-- Expectations are written from the requirements, not copied from the output:
--   old = policy live today (supplier can read any ACTIVE supplier listing)
--   new = policy after new_supplier_02 (only approved manufacturers read other suppliers' listings)
-- =============================================================================
\set ON_ERROR_STOP 1
begin;

create table if not exists public.shadow_matrix (phase text not null, who text not null, listings int not null, godowns int not null);
delete from public.shadow_matrix where phase = :'phase';

create or replace function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', '11111111-0000-4000-8000-00000000000' || p, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '{}', true);
  execute 'set local role anon';
end $$;

create or replace function pg_temp.count_visible(p_who text) returns void language plpgsql as $$
declare l int; g int;
begin
  if p_who = 'anon' then perform pg_temp.as_anon(); else perform pg_temp.as_user(p_who); end if;
  begin select count(*) into l from public.new_supplier_ingredients where ingredient_name like 'PRIV-%';
  exception when others then l := -1; end;
  begin select count(*) into g from public.new_supplier_godowns where godown_name like 'Priv%';
  exception when others then g := -1; end;
  execute 'reset role';
  insert into public.shadow_matrix values (current_setting('shadow.phase'), p_who, l, g);
end $$;

select set_config('shadow.phase', :'phase', false);
select set_config('shadow.expect', :'expect', false);
do $$ declare w text; begin
  foreach w in array array['anon', '1', '2', '3', '4', '5', '6', '7', '8'] loop
    perform pg_temp.count_visible(w);
  end loop;
end $$;

-- Expected visibility (listings, godowns) for each identity.
create temp table t_expect (who text primary key, old_l int, old_g int, new_l int, new_g int) on commit drop;
insert into t_expect values
  ('anon', -1, -1, -1, -1),
  ('1',     0,  0,  0,  0),   -- customer: no listing access, no godown access
  ('2',     2,  2,  2,  2),   -- approved manufacturer: discovers ACTIVE listings (A and B), never inactive
  ('3',     3,  1,  2,  1),   -- supplier A: old saw B's active listing too
  ('4',     3,  2,  3,  2),   -- verification admin: oversight, unchanged
  ('5',     0,  0,  0,  0),   -- signed in, no role
  ('6',     2,  1,  1,  1),   -- supplier B: old saw A's active listing too
  ('7',     3,  2,  3,  2),   -- super admin: oversight, unchanged
  ('8',     0,  0,  0,  0);   -- supplier with PENDING profile


do $$ declare r record; ok boolean; wantl int; wantg int; begin
  for r in select m.who, m.listings, m.godowns, e.old_l, e.old_g, e.new_l, e.new_g
           from public.shadow_matrix m join t_expect e using (who)
           where m.phase = current_setting('shadow.phase') loop
    if current_setting('shadow.expect') = 'old' then wantl := r.old_l; wantg := r.old_g;
    else wantl := r.new_l; wantg := r.new_g; end if;
    if r.listings is distinct from wantl or r.godowns is distinct from wantg then
      raise exception 'MATRIX FAIL phase=% who=% listings=% (want %) godowns=% (want %)',
        current_setting('shadow.phase'), r.who, r.listings, wantl, r.godowns, wantg;
    end if;
  end loop;
  raise notice 'MATRIX OK phase=% expect=%', current_setting('shadow.phase'), current_setting('shadow.expect');
end $$;

commit;
