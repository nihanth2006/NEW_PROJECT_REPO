// Live Realtime test: supplier-scoped notifications are delivered only to the owning supplier.
// Two authenticated subscribers (approved supplier A and supplier B). A labelled test notification
// for supplier A must reach A and must not reach B.
//
// Run: TEST_PASSWORD=... SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... TEST_MARKER=<marker> node supabase/tests/new_supplier_realtime_test.mjs
// The marker must match the title of the test notification inserted for supplier A.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createClient } = require('@supabase/supabase-js');

const URL_BASE = process.env.SUPABASE_URL;
const PUB_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const PASSWORD = process.env.TEST_PASSWORD;
const MARKER = process.env.TEST_MARKER;
if (!URL_BASE || !PUB_KEY || !PASSWORD || !MARKER) {
  console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, TEST_PASSWORD or TEST_MARKER.');
  process.exit(2);
}
const WINDOW_MS = Number(process.env.TEST_WINDOW_MS || 90000);

async function signIn(email) {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: PUB_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = await res.json();
  if (!body.access_token) throw new Error(`sign-in failed: ${res.status}`);
  return { token: body.access_token, id: body.user.id };
}

function subscriber(label, sess, onEvent) {
  const client = createClient(URL_BASE, PUB_KEY, {
    global: { headers: { Authorization: `Bearer ${sess.token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Realtime RLS uses the socket's JWT, not the REST header: set it explicitly or events are filtered out.
  client.realtime.setAuth(sess.token);
  const channel = client.channel(`rt-test-${label}-${Date.now()}`);
  channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${sess.id}` },
    (payload) => onEvent(payload.new));
  const subscribed = new Promise((resolve, reject) => {
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') resolve();
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new Error(`${label}: ${status}`));
    });
  });
  return { client, channel, subscribed };
}

const supA = await signIn('p1test.supplier@picklepro.test');
const supB = await signIn('p1test.supplier2@picklepro.test');

const received = { A: [], B: [] };
const a = subscriber('A', supA, (row) => received.A.push(row.title));
const b = subscriber('B', supB, (row) => received.B.push(row.title));
await Promise.all([a.subscribed, b.subscribed]);
console.log('READY both subscribers SUBSCRIBED');

// Wait for the test insert (performed externally) for the window.
const deadline = Date.now() + WINDOW_MS;
while (Date.now() < deadline && !received.A.some((t) => String(t).includes(MARKER))) {
  await new Promise((r) => setTimeout(r, 500));
}
// Keep listening briefly so a misrouted event for B would also be caught.
await new Promise((r) => setTimeout(r, 4000));

const aGot = received.A.some((t) => String(t).includes(MARKER));
const bGot = received.B.some((t) => String(t).includes(MARKER));
console.log(JSON.stringify({ supplierA_received_own_event: aGot, supplierB_received_A_event: bGot }));
await a.client.removeAllChannels();
await b.client.removeAllChannels();
process.exit(aGot && !bGot ? 0 : 1);
