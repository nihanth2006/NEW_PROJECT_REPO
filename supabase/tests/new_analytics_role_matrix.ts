// Live read-only role matrix for the analytics RPCs (real JWTs over PostgREST). Usage: ANON=<anon key> bun run supabase/tests/new_analytics_role_matrix.ts
const URL_ = 'https://evinazsokefuaxxgrmob.supabase.co';
const ANON = process.env.ANON!;
const PW = 'Phase1Test!234';
const roles = ['customer','manufacturer','supplier','admin','attacker','supplier2','superadmin'];
const tok: Record<string,string> = {};
for (const r of roles) {
  const res = await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method:'POST', headers:{apikey:ANON,'Content-Type':'application/json'}, body: JSON.stringify({email:`p1test.${r}@picklepro.test`,password:PW}) });
  const j:any = await res.json(); tok[r]=j.access_token; if(!tok[r]) console.log('signin fail',r,res.status);
}
const fns = ['new_customer_analytics','new_supplier_analytics','new_manufacturer_sales_analytics','new_admin_analytics'];
// expected: 'ok' or 'deny'
const exp: Record<string,Record<string,string>> = {
  customer:   { new_customer_analytics:'ok', new_supplier_analytics:'deny', new_manufacturer_sales_analytics:'deny', new_admin_analytics:'deny' },
  manufacturer:{ new_customer_analytics:'ok', new_supplier_analytics:'deny', new_manufacturer_sales_analytics:'ok', new_admin_analytics:'deny' },
  supplier:   { new_customer_analytics:'ok', new_supplier_analytics:'ok', new_manufacturer_sales_analytics:'deny', new_admin_analytics:'deny' },
  admin:      { new_customer_analytics:'ok', new_supplier_analytics:'deny', new_manufacturer_sales_analytics:'deny', new_admin_analytics:'deny' },
  attacker:   { new_customer_analytics:'ok', new_supplier_analytics:'deny', new_manufacturer_sales_analytics:'deny', new_admin_analytics:'deny' },
  supplier2:  { new_customer_analytics:'ok', new_supplier_analytics:'deny', new_manufacturer_sales_analytics:'deny', new_admin_analytics:'deny' },
  superadmin: { new_customer_analytics:'ok', new_supplier_analytics:'deny', new_manufacturer_sales_analytics:'deny', new_admin_analytics:'ok' },
  anon:       { new_customer_analytics:'deny', new_supplier_analytics:'deny', new_manufacturer_sales_analytics:'deny', new_admin_analytics:'deny' },
};
const body = JSON.stringify({ p_from: '2026-11-01', p_to: '2026-12-31' });
let pass=0, fail=0; const out:string[]=[]; const data:Record<string,any>={};
for (const [who, m] of Object.entries(exp)) for (const fn of fns) {
  const auth = who==='anon' ? ANON : tok[who];
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method:'POST', headers:{apikey:ANON, Authorization:'Bearer '+auth, 'Content-Type':'application/json'}, body });
  const j:any = await r.json().catch(()=>null);
  const got = r.status===200 ? 'ok' : 'deny';
  const ok = got===m[fn]; ok?pass++:fail++;
  if(!ok) out.push(`FAIL ${who} ${fn} expected ${m[fn]} got ${r.status} ${JSON.stringify(j).slice(0,100)}`);
  if (got==='ok') data[`${who}:${fn}`]=j;
}
// scoping: attacker customer data must not equal customer data; supplier2 denied supplier data
const c = data['customer:new_customer_analytics'], a = data['attacker:new_customer_analytics'];
console.log('customer orders', c?.orders?.count, 'attacker orders', a?.orders?.count, 'manufacturer sales view orders', data['manufacturer:new_manufacturer_sales_analytics']?.orders?.total, 'superadmin orders', data['superadmin:new_admin_analytics']?.orders?.total);
const scopedOk = a?.orders?.count === 0 || a?.orders?.count !== c?.orders?.count || c?.orders?.count === 0;
console.log('scoping check (attacker does not see customer data):', scopedOk ? 'PASS' : 'FAIL');
console.log(out.join('\n')); console.log(`matrix pass=${pass} fail=${fail}`);
