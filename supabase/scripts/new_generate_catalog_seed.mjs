// Generates supabase/new_customer_02_catalog_seed.sql from the existing 56 pickle records
// (data/mock/pickleList.ts, exported to JSON first) — see supabase/NEW_CUSTOMER_MODULE_DEPLOYMENT.md.
// Usage: node supabase/scripts/new_generate_catalog_seed.mjs <products.json> <supabaseUrl> > supabase/new_customer_02_catalog_seed.sql
// Honesty rules: ratings/reviews are 0 (no real reviews yet); invented maker brands, FSSAI numbers and
// batch/lot codes are NOT copied; stock is 0 until an approved manufacturer records real stock.
import { readFileSync } from 'node:fs';

const [, , jsonPath, supabaseUrl, mode] = process.argv;
const payload = { categories: [], products: [], images: [], combos: [], comboItems: [], promos: [{ code: 'AVAKAYA10', discount_percent: 10 }] };
const products = JSON.parse(readFileSync(jsonPath, 'utf8'));
const q = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const CATEGORY_ORDER = ['Mango', 'Lemon', 'Gongura', 'Chilli', 'Vegetable', 'Fruit', 'Non-Veg', 'Special'];
const categories = [...new Set(products.map((p) => p.category))].sort(
  (a, b) => (CATEGORY_ORDER.indexOf(a) + 99) % 99 - (CATEGORY_ORDER.indexOf(b) + 99) % 99
);

// Deterministic, documented derivation of taste attributes from the product's own text.
// verificationStatus is 'suggested' (derived), never 'verified'.
function tasteAttributes(p) {
  const text = `${p.name} ${p.subtitle} ${p.ingredients}`.toLowerCase();
  const ing = p.ingredients.toLowerCase();
  let oilBase = null;
  if (ing.includes('sesame')) oilBase = 'Sesame';
  else if (ing.includes('groundnut')) oilBase = 'Groundnut';
  else if (ing.includes('mustard oil')) oilBase = 'Mustard';
  else if (ing.includes('mustard')) oilBase = 'Mustard';
  const oilInferred = oilBase === null;
  if (!oilBase) oilBase = 'Sesame';
  const hero = new Set();
  const map = { mango: 'Mango', gongura: 'Gongura', lemon: 'Lemon', lime: 'Lemon', amla: 'Amla', gooseberry: 'Amla', usirikaya: 'Amla', chilli: 'Chilli', mirchi: 'Chilli', mirapakaya: 'Chilli', tomato: 'Tomato' };
  for (const [k, v] of Object.entries(map)) if (`${p.name} ${p.subtitle}`.toLowerCase().includes(k)) hero.add(v);
  if (hero.size === 0) hero.add(p.category);
  return {
    spiceLevel: p.spiceLevel,
    tanginess: p.tangyLevel === 'Low' ? 'Mild' : p.tangyLevel === 'Tangy' ? 'Sharp' : 'Balanced',
    oilBase,
    heroIngredients: [...hero],
    containsGarlic: /garlic|vellulli/.test(text),
    verificationStatus: 'suggested',
    derivation: oilInferred ? 'derived-from-ingredients; no oil listed, oilBase defaulted to Sesame' : 'derived-from-ingredients',
  };
}

const out = [];
out.push('-- PicklePro Customer Module — Migration 02: catalogue seed (generated; do not hand-edit)');
out.push('-- Source: existing 56 pickle varieties in data/mock/pickleList.ts. Idempotent upserts.');
categories.forEach((c, i) => {
  payload.categories.push({ id: 'cat-' + slugify(c), name: c, slug: slugify(c), description: c + ' pickles', display_order: i + 1 });
  out.push(`insert into public.categories (id,name,slug,description,display_order) values (${q('cat-' + slugify(c))},${q(c)},${q(slugify(c))},${q(c + ' pickles')},${i + 1}) on conflict (id) do update set name=excluded.name, display_order=excluded.display_order;`);
});
products.forEach((p, i) => {
  const file = p.image.split('/').pop();
  const url = `${supabaseUrl}/storage/v1/object/public/product-images/products/${file}`;
  const cols = {
    id: q(p.id), name: q(p.name), subtitle: q(p.subtitle), category: q(p.category), category_id: q('cat-' + slugify(p.category)),
    spice_level: q(p.spiceLevel), tangy_level: q(p.tangyLevel), price: Number(p.price), weight_label: q(p.weightLabel),
    rating: 0, reviews_count: 0, maker: q('PicklePro Marketplace'), origin: q(p.origin), fssai: q(''), image: q(url),
    description: q(p.description), ingredients: q(p.ingredients), storage: q(p.storage), allergens: q(p.allergens),
    traceability: q(''), sizes: `${q(JSON.stringify(p.sizes))}::jsonb`, taste_attributes: `${q(JSON.stringify(tasteAttributes(p)))}::jsonb`,
    display_order: i + 1,
  };
  const ta = tasteAttributes(p);
  payload.products.push({ id: p.id, name: p.name, subtitle: p.subtitle, category: p.category, category_id: 'cat-' + slugify(p.category),
    spice_level: p.spiceLevel, tangy_level: p.tangyLevel, price: Number(p.price), weight_label: p.weightLabel, maker: 'PicklePro Marketplace',
    origin: p.origin, fssai: '', image: url, description: p.description, ingredients: p.ingredients, storage: p.storage,
    allergens: p.allergens, traceability: '', sizes: p.sizes, taste_attributes: ta, display_order: i + 1 });
  payload.images.push({ id: p.id + '-img-0', product_id: p.id, image_url: url, storage_path: 'products/' + file, label: 'Product jar', sort_order: 0, is_primary: true, localFile: p.image });
  const keys = Object.keys(cols);
  const upd = keys.filter((k) => !['id', 'rating', 'reviews_count', 'maker'].includes(k)).map((k) => `${k}=excluded.${k}`).join(', ');
  out.push(`insert into public.customer_products (${keys.join(',')}) values (${keys.map((k) => cols[k]).join(',')}) on conflict (id) do update set ${upd};`);
  out.push(`insert into public.product_images (id,product_id,image_url,storage_path,label,sort_order,is_primary) values (${q(p.id + '-img-0')},${q(p.id)},${q(url)},${q('products/' + file)},'Product jar',0,true) on conflict (id) do update set image_url=excluded.image_url, storage_path=excluded.storage_path;`);
});
out.push(`insert into public.new_promo_codes (code, discount_percent) values ('AVAKAYA10', 10) on conflict (code) do nothing;`);
const combos = [
  ['combo-andhra-classics', 'Andhra Classics Combo Pack', 'A traditional trio of our most loved pickles', 849, 749, ['prod-avakaya', 'prod-gongura', 'prod-tomato']],
  ['combo-tangy-favourites', 'Tangy Favourites Combo Pack', 'A tangy and flavourful mix for everyday meals', 879, 749, ['prod-mango-thokku', 'prod-lemon', 'prod-garlic']],
];
for (const [id, title, desc, orig, offer, items] of combos) {
  out.push(`insert into public.new_combo_offers (id,title,description,size_label,original_price,offer_price) values (${q(id)},${q(title)},${q(desc)},'3 × 250 g jars',${orig},${offer}) on conflict (id) do update set title=excluded.title, original_price=excluded.original_price, offer_price=excluded.offer_price;`);
  payload.combos.push({ id, title, description: desc, size_label: '3 × 250 g jars', original_price: orig, offer_price: offer });
  for (const pid of items) payload.comboItems.push({ combo_id: id, product_id: pid, size_label: '250 g', quantity: 1 });
  for (const pid of items) out.push(`insert into public.new_combo_offer_items (combo_id,product_id,size_label,quantity) values (${q(id)},${q(pid)},'250 g',1) on conflict do nothing;`);
}
console.log(mode === '--json' ? JSON.stringify(payload) : out.join('\n'));
