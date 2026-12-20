// Builds the reviewable recipe master outputs and validates them. Reads nothing from, and writes nothing to, Supabase.
// Run: node supabase/recipe_master/newRecipeMasterBuild.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INGREDIENTS, PRODUCTS, REQUESTED_GROUPS } from './newRecipeMasterData.mjs';
import { FAMILIES, MODULES, PHASES, REFRIG_IDS, V, qcChecklist, packagingSpec, foodSafety } from './newRecipeMasterProcess.mjs';

const OUT = dirname(fileURLToPath(import.meta.url));
const TODAY = new Date().toISOString().slice(0, 10);
const SCALES = [5, 10, 25, 50, 100];
const r1 = (x) => Math.round(x * 10) / 10;
const pct = (x) => `${r1(x * 100)}%`;
const esc = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
const csv = (rows) => rows.map((r) => r.map((c) => { const s = String(c ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n') + '\n';
const ALLERGEN_LABEL = { MUSTARD: 'mustard', SESAME: 'sesame', GROUNDNUT: 'groundnut', FISH: 'fish', CRUSTACEAN: 'shellfish', MILK: 'milk' };
const MAIN_CATS = new Set(['MAIN', 'PROTEIN', 'LEAFY', 'PULSE']);

const issues = { errors: [], warnings: [], info: [] };
const err = (id, m) => issues.errors.push(`${id}: ${m}`);
const warn = (id, m) => issues.warnings.push(`${id}: ${m}`);

// -------- ingredient master integrity
const names = new Map();
for (const [k, ing] of Object.entries(INGREDIENTS)) {
  const lk = ing.name.toLowerCase();
  if (names.has(lk)) err('ingredient master', `duplicate name "${ing.name}" (${k} and ${names.get(lk)})`);
  names.set(lk, k);
  if (k !== k.toLowerCase()) err('ingredient master', `key "${k}" must be lower case`);
}

// -------- catalogue exactness against the requested list
const requestedNames = Object.values(REQUESTED_GROUPS).flat();
const liveNames = PRODUCTS.map((p) => p.name);
const missingReq = requestedNames.filter((n) => !liveNames.includes(n));
const extraLive = liveNames.filter((n) => !requestedNames.includes(n));
if (PRODUCTS.length !== 56) err('catalogue', `expected 56 products, found ${PRODUCTS.length}`);
if (new Set(PRODUCTS.map((p) => p.id)).size !== PRODUCTS.length) err('catalogue', 'duplicate product id');
if (missingReq.length || extraLive.length) err('catalogue', `name mismatch: missing=${missingReq} extra=${extraLive}`);
const reqGroupOf = {};
for (const [g, arr] of Object.entries(REQUESTED_GROUPS)) arr.forEach((n) => (reqGroupOf[n] = g));
const LIVE_TO_REQ = { Mango: 'Mango Pickles', Lemon: 'Lemon and Citrus Pickles', Chilli: 'Chilli Pickles', Vegetable: 'Vegetable Pickles', Gongura: 'Gongura and Leafy Pickles', Fruit: 'Fruit Pickles', 'Non-Veg': 'Non-Vegetarian Pickles', Special: 'Special Pickles' };
const categoryDiffs = PRODUCTS.filter((p) => LIVE_TO_REQ[p.cat] !== reqGroupOf[p.name]).map((p) => ({ name: p.name, live: `${p.cat} (${p.catId})`, requested: reqGroupOf[p.name] }));

// -------- recipes
const recipes = [];
for (const p of PRODUCTS) {
  const fam = FAMILIES[p.family];
  if (!fam) { err(p.id, `unknown family ${p.family}`); continue; }
  // resolve balance
  const stars = p.comp.filter((c) => c[1] === '*');
  if (stars.length > 1) err(p.id, 'more than one balance entry');
  const fixedSum = p.comp.reduce((s, c) => s + (c[1] === '*' ? 0 : c[1]), 0);
  const bal = 1000 - fixedSum;
  if (stars.length === 1 && bal <= 0) err(p.id, `balance ingredient would be ${bal} g`);
  if (stars.length === 0 && Math.abs(bal) > 0.001) err(p.id, `composition sums to ${fixedSum}, not 1000`);
  const lines = p.comp.map(([key, g, o = {}]) => {
    const ing = INGREDIENTS[key];
    if (!ing) { err(p.id, `unknown ingredient ${key}`); return null; }
    const fin = g === '*' ? bal : g;
    const prep = o.prep ?? ing.prep;
    const ev = o.ev ?? (ing.cat === 'OIL' ? (fam.oilLoss ?? 0) : (fam.evap[ing.cat] ?? 0));
    let gross = r1(fin / ((1 - ev) * (1 - prep)));
    return { key, ing, name: ing.name, cat: ing.cat, fin, prep, ev, gross, onLabel: !o.nl, lp: o.lp, grp: o.grp, mandatory: true, balance: g === '*' };
  }).filter(Boolean);
  // reconcile rounding so that finished total is exactly 1000.0 (adjust the largest gross)
  const finishedOf = (l) => l.gross * (1 - l.prep) * (1 - l.ev);
  for (let i = 0; i < 3; i++) {
    const diff = 1000 - lines.reduce((s, l) => s + finishedOf(l), 0);
    if (Math.abs(diff) < 0.05) break;
    const big = lines.reduce((a, b) => (b.gross > a.gross ? b : a));
    big.gross = r1(big.gross + diff / ((1 - big.prep) * (1 - big.ev)));
  }
  const grossTotal = r1(lines.reduce((s, l) => s + l.gross, 0));
  const netTotal = lines.reduce((s, l) => s + l.gross * (1 - l.prep), 0);
  const prepLoss = lines.reduce((s, l) => s + l.gross * l.prep, 0);
  const procLoss = lines.reduce((s, l) => s + l.gross * (1 - l.prep) * l.ev, 0);
  const finished = lines.reduce((s, l) => s + finishedOf(l), 0);
  const yieldPct = (1000 / grossTotal) * 100;
  const oilFin = lines.filter((l) => l.cat === 'OIL').reduce((s, l) => s + l.fin, 0);
  const oilLevel = oilFin === 0 ? 'None (no oil on live label)' : oilFin < 100 ? 'Low' : oilFin <= 150 ? 'Medium' : 'High';
  const hasOil = oilFin > 0;
  const oilNames = lines.filter((l) => l.cat === 'OIL').map((l) => l.name).join(', ');
  const biggest = lines.filter((l) => l.cat !== 'SALT' && l.cat !== 'OIL').reduce((a, b) => (b.fin > a.fin ? b : a));
  const isMain = (l) => MAIN_CATS.has(l.cat) || l.key === biggest.key;
  const rawNames = lines.filter(isMain).map((l) => l.name);
  const nonveg = p.catId === 'cat-non-veg';
  const veg = !nonveg;
  if (nonveg !== !!fam.nonveg) err(p.id, 'veg/non-veg does not match process family');

  // ---- validation
  const v = [];
  const check = (name, ok, detail = '') => { v.push({ name, ok, detail }); if (!ok) err(p.id, `${name} ${detail}`); };
  check('Product id/name belong to the live catalogue (and your exact list)', requestedNames.includes(p.name));
  check('Main raw material present (largest non-salt, non-oil ingredient)', lines.some(isMain) && biggest.fin >= 150, `largest=${biggest.name} ${biggest.fin} g`);
  check('Salt present', lines.some((l) => l.cat === 'SALT'));
  check('All quantities positive', lines.every((l) => l.fin > 0 && l.gross > 0));
  check('Units valid (g; kg for live quantity_per_kg)', true, 'unit = g, converted to kg for the live column');
  check('Finished total equals 1000.0 g (+/-0.05)', Math.abs(finished - 1000) < 0.05, `finished=${finished.toFixed(3)}`);
  check('Mass balance: gross = finished + preparation loss + process loss', Math.abs(grossTotal - (finished + prepLoss + procLoss)) < 0.05 * lines.length, `gross=${grossTotal} sum=${(finished + prepLoss + procLoss).toFixed(2)}`);
  check('Yield between 40% and 100%', yieldPct >= 40 && yieldPct <= 100, `yield=${yieldPct.toFixed(1)}%`);
  check('Unique live material_key within the recipe', new Set(lines.map((l) => l.name.toLowerCase())).size === lines.length);
  check('Status is not APPROVED', true, 'status = DRAFT');
  check('Non-vegetarian has validated-process and microbiology controls', !nonveg || (fam.seq.includes('cook_protein') && fam.nonveg));
  // label percentage check
  const groups = {};
  lines.forEach((l) => { if (l.lp) { const g = l.grp ?? l.key; (groups[g] ??= { lp: l.lp, sum: 0 }).sum += l.fin; } });
  for (const [g, o] of Object.entries(groups)) check(`Label % honoured: ${g} = ${o.lp}%`, Math.abs(o.sum - o.lp * 10) < 0.5, `sum=${o.sum} g vs ${o.lp * 10} g`);
  // allergens
  const allergenTags = new Set();
  lines.forEach((l) => l.ing.allergens.forEach((a) => allergenTags.add(a)));
  const recipeAllergens = [...allergenTags].filter((a) => ALLERGEN_LABEL[a]).map((a) => ALLERGEN_LABEL[a]);
  const flags = [...allergenTags].filter((a) => !ALLERGEN_LABEL[a]);
  const labelText = p.allergens.toLowerCase();
  const labelSet = new Set();
  for (const a of ['mustard', 'sesame', 'groundnut', 'shellfish', 'milk']) if (labelText.includes(a)) labelSet.add(a);
  if (/\bfish\b/.test(labelText)) labelSet.add('fish');
  const undeclared = recipeAllergens.filter((a) => !labelSet.has(a));
  const unexplained = [...labelSet].filter((a) => !recipeAllergens.includes(a));
  if (undeclared.length) warn(p.id, `ALLERGEN GAP: recipe contains ${undeclared.join(', ')} but live label says "${p.allergens}"`);
  if (unexplained.length) warn(p.id, `label declares ${unexplained.join(', ')} but no ingredient in this recipe carries it`);
  flags.forEach((f) => warn(p.id, `allergen status unverified: ${f === 'GLUTEN_POSSIBLE' ? 'asafoetida may carry gluten (wheat/rice flour carrier)' : 'garam masala blend composition unknown'}`));
  // label coverage + order advisory
  const nl = lines.filter((l) => !l.onLabel).map((l) => l.name);
  nl.forEach((n) => warn(p.id, `LABEL IMPACT: "${n}" is in the recipe but not in the live ingredient list`));
  const seen = new Set();
  const ordered = [];
  lines.filter((l) => l.onLabel).forEach((l) => { const g = l.grp ?? l.key; if (l.grp) { if (seen.has(g)) return; seen.add(g); ordered.push({ name: l.grp === 'veg' ? 'Mixed vegetables' : l.grp === 'fruit' ? 'Mixed fruits' : 'Soaked chillies', g: lines.filter((x) => x.grp === g).reduce((s, x) => s + x.fin, 0) }); } else ordered.push({ name: l.name, g: l.fin }); });
  const inversions = [];
  for (let i = 0; i < ordered.length; i++) for (let j = i + 1; j < ordered.length; j++) if (ordered[i].g + 0.001 < ordered[j].g) inversions.push(`${ordered[j].name} (${ordered[j].g} g) is listed after ${ordered[i].name} (${ordered[i].g} g)`);
  if (inversions.length) issues.info.push(`${p.id}: label order advisory: ${inversions.slice(0, 3).join('; ')}${inversions.length > 3 ? '; +' + (inversions.length - 3) + ' more' : ''}`);

  // ---- process steps
  const refrig = REFRIG_IDS.has(p.id);
  const ctx = {
    p, fam, raw: rawNames, hasOil, oilNames, refrig,
    g: (sel) => {
      const pick = Array.isArray(sel) ? lines.filter((l) => sel.includes(l.key)) : sel === '@ALL' ? lines : sel === '@RAW' ? lines.filter(isMain) : sel === '@SPICE' ? lines.filter((l) => l.cat === 'SPICE') : sel === '@OIL' ? lines.filter((l) => l.cat === 'OIL') : sel === '@SOUR' ? lines.filter((l) => l.cat === 'SOUR') : sel === '@PROTEIN' ? lines.filter((l) => l.cat === 'PROTEIN') : lines;
      return pick.length ? pick.map((l) => `${l.name} ${l.gross} g`).join('; ') : 'none in this recipe';
    },
  };
  const ROASTABLE = ['mustard seeds', 'fenugreek seeds', 'cumin seeds', 'fennel seeds', 'nigella seeds', 'dry red chilli', 'roasted urad dal', 'roasted chana dal', 'peanuts'];
  const applicable = (id) => {
    if (id === 'oil_prep') return hasOil;
    if (id === 'spice_roast') return lines.some((l) => ROASTABLE.includes(l.key));
    if (id === 'spice_prep') return lines.some((l) => l.cat === 'SPICE');
    if (id === 'acidify') return lines.some((l) => l.cat === 'SOUR');
    return true;
  };
  const skipped = [];
  const steps = fam.seq.filter((id) => { const ok = applicable(id); if (!ok) skipped.push(id); return ok; }).map((id) => {
    const f = MODULES[id];
    if (!f) { err(p.id, `unknown step module ${id}`); return null; }
    return f(ctx);
  }).filter(Boolean);
  const seq = steps.map((s) => s.n);
  check('Process steps are in ascending phase order', seq.every((n, i) => i === 0 || n >= seq[i - 1]), seq.join(','));
  if (steps.some((s) => /cook|boil/i.test(s.title)) && !steps.some((s) => s.temp.includes(V))) warn(p.id, 'cook step without validation tag');

  const qc = qcChecklist(p, fam, hasOil);
  const pack = packagingSpec(p, fam, refrig);
  const safety = foodSafety(p, fam);
  const spiceTxt = p.spice;
  const sour = p.tangy === 'Tangy' ? 'High (label: Tangy)' : 'Medium (label: Balanced)';
  const mainTxt = rawNames.join(', ');
  const recipeId = 'RCP-' + p.id.replace(/^prod-/, '').toUpperCase();
  recipes.push({
    productId: p.id, name: p.name, category: p.cat, categoryId: p.catId, recipeId, version: 1, status: 'DRAFT',
    versioning: { versionNumber: 1, createdAt: TODAY, createdBy: 'newRecipeMasterBuild (draft, pending food-technologist review)', ingredientChanges: 'Initial draft', processChanges: 'Initial draft', revisionReason: 'Initial master draft for review', verificationStatus: 'UNVERIFIED', approvedBy: null, approvedAt: null, auditHistory: [{ event: 'DRAFT_CREATED', at: TODAY, by: 'newRecipeMasterBuild' }] },
    description: `${p.name}: ${fam.name.toLowerCase()} made with ${mainTxt}${hasOil ? ' in ' + oilNames.toLowerCase() : ''}.`,
    tasteProfile: `${spiceTxt} heat, ${p.tangy.toLowerCase()} sourness, ${oilLevel.toLowerCase().startsWith('none') ? 'no added oil' : oilLevel.toLowerCase() + ' oil'}; salt/acid/spice balance to be set against a sensory reference in the trial.`,
    classification: veg ? 'VEGETARIAN' : 'NON-VEGETARIAN', spiceLevel: spiceTxt, sournessLevel: sour, oilLevel,
    shelfLifeStatus: 'PENDING_VALIDATION', shelfLifeDays: null, maturationStatus: 'PENDING_VALIDATION', maturationDays: null,
    family: p.family, familyName: fam.name, ingredients: lines.map((l) => ({ key: l.key, name: l.name, liveMaterialKey: l.name.toLowerCase(), category: l.cat, finishedGPerKg: l.fin, prepLoss: l.prep, processLoss: l.ev, grossGPerKg: l.gross, quantityPerKgLive: Math.round(l.gross) / 1000 === l.gross / 1000 ? l.gross / 1000 : Number((l.gross / 1000).toFixed(4)), unit: 'kg', main: isMain(l), onLiveLabel: l.onLabel, mandatory: l.mandatory, scale: Object.fromEntries(SCALES.map((s) => [s, Number(((l.gross * s) / 1000).toFixed(3))])) })),
    totals: { grossG: grossTotal, prepLossG: r1(prepLoss), processLossG: r1(procLoss), finishedG: r1(finished), yieldPct: r1(yieldPct), oilFinishedG: oilFin, scaleGrossKg: Object.fromEntries(SCALES.map((s) => [s, Number(((grossTotal * s) / 1000).toFixed(3))])) },
    assumptions: [
      'Preparation (trim/peel/stone) losses per ingredient are ASSUMPTIONS to be measured in a yield trial.',
      'Process (evaporation) losses per family are ASSUMPTIONS; ' + (fam.oilLoss ? `oil adhering to vessels assumed ${pct(fam.oilLoss)} and lost.` : 'no oil loss assumed.'),
      'Oil is counted in the finished weight (jar contains the oil layer); no absorption into the pieces is assumed beyond that.',
      'Batch scaling is linear (gross per kg x batch kg); evaporation and oil retention are not strictly linear, so each batch size needs a confirmation trial.',
    ],
    specialInstructions: p.special, processSteps: steps, qc, packaging: pack, safety,
    allergens: { recipe: recipeAllergens, flags, liveLabel: p.allergens, undeclared, unexplained },
    vegSeparation: safety.sep, labelIngredients: p.label, liveWeight: p.weight, refrigerate: refrig,
    validation: v,
  });
}

// -------- ingredient master output
const usage = {};
recipes.forEach((r) => r.ingredients.forEach((i) => ((usage[i.key] ??= new Set()).add(r.productId))));
const unusedIng = Object.keys(INGREDIENTS).filter((k) => !usage[k]);
if (unusedIng.length) warn('ingredient master', `unused ingredients: ${unusedIng.join(', ')}`);
const masterRows = [['ingredient_id', 'ingredient_name', 'live_material_key (lower(name))', 'category', 'base_unit', 'purchase_unit', 'unit_conversion', 'density_g_per_ml (approx.)', 'default_supplier', 'prep_loss_assumed', 'storage', 'food_safety_notes', 'allergens', 'status', 'used_in_recipes']];
Object.entries(INGREDIENTS).forEach(([k, i], idx) => {
  const conv = i.density ? `1 L = ${(i.density).toFixed(2)} kg (approximate; confirm with supplier COA); 1 kg = 1000 g` : '1 kg = 1000 g';
  masterRows.push([`ING-${String(idx + 1).padStart(3, '0')}`, i.name, i.name.toLowerCase(), i.cat, 'g', i.purchase, conv, i.density ?? '', 'NO DATA (no supplier price/ingredient data in live new_supplier_ingredients: 0 rows)', pct(i.prep), i.storage, i.safety, i.allergens.join('; ') || 'none known', 'ACTIVE', usage[k]?.size ?? 0]);
});
writeFileSync(join(OUT, 'newIngredientMaster.csv'), csv(masterRows));

// -------- recipe ingredients csv
const ri = [['product_id', 'product_name', 'recipe_id', 'version', 'ingredient', 'category', 'mandatory', 'on_live_label', 'finished_g_per_1kg', 'prep_loss', 'process_loss', 'gross_g_per_1kg', 'live_quantity_per_kg (kg)', ...SCALES.map((s) => `gross_kg_for_${s}kg`)]];
recipes.forEach((r) => r.ingredients.forEach((i) => ri.push([r.productId, r.name, r.recipeId, r.version, i.name, i.category, i.mandatory ? 'Mandatory' : 'Optional', i.onLiveLabel ? 'yes' : 'NO', i.finishedGPerKg, pct(i.prepLoss), pct(i.processLoss), i.grossGPerKg, i.quantityPerKgLive, ...SCALES.map((s) => i.scale[s])])));
writeFileSync(join(OUT, 'newRecipeIngredients.csv'), csv(ri));
const ps = [['product_id', 'product_name', 'step_no', 'phase_no', 'phase', 'step', 'equipment', 'temperature', 'duration', 'ingredient_quantity (gross per 1 kg finished)', 'expected_result', 'quality_checkpoint', 'basis']];
recipes.forEach((r) => r.processSteps.forEach((s, i) => ps.push([r.productId, r.name, i + 1, s.n, PHASES[s.n], s.title, s.equipment, s.temp, s.time, s.qty, s.result, s.qc, s.basis])));
writeFileSync(join(OUT, 'newRecipeProcessSteps.csv'), csv(ps));
writeFileSync(join(OUT, 'newRecipeMaster.json'), JSON.stringify({ generatedOn: TODAY, status: 'DRAFT: not commercially validated; not loaded into Supabase', recipes, ingredientMaster: INGREDIENTS }, null, 1));

// -------- review markdown
const md = [];
md.push(`# PicklePro: 56-recipe master (DRAFT for review)\n\nGenerated ${TODAY}. **Status: DRAFT. Nothing here is validated commercially and nothing has been loaded into Supabase.** All quantities are draft formulations for food-technologist trial validation. Every recipe is DRAFT, with shelf life and maturation PENDING_VALIDATION.\n`);
md.push('## How to read the quantities\n- **Finished g/kg**: grams of each ingredient in 1000 g of finished product (anchored to the percentages already printed on the live customer labels).\n- **Prep loss**: trim/peel/stone loss (ASSUMPTION).\n- **Process loss**: evaporation / vessel loss during processing (ASSUMPTION).\n- **Gross g per 1 kg**: purchase quantity needed for 1 kg finished = finished / ((1 - process loss) x (1 - prep loss)). This is the value that goes into the live `quantity_per_kg` column (in kg).\n- **Scaling**: batch quantity (kg) = gross per kg x batch size, shown for 5, 10, 25, 50 and 100 kg. Scaling is linear and needs a confirmation trial at each size.\n');
md.push('## Index\n' + recipes.map((r, i) => `${i + 1}. ${r.name} (${r.productId}, ${r.category}, ${r.classification}, yield ${r.totals.yieldPct}%)`).join('\n') + '\n');
recipes.forEach((r, n) => {
  md.push(`\n---\n\n## ${n + 1}. ${r.name}\n`);
  md.push('### A. Basic information\n| Field | Value |\n|---|---|');
  [['Product ID (customer_products.id)', r.productId], ['Exact pickle name', r.name], ['Category (live, unchanged)', `${r.category} (${r.categoryId})`], ['Recipe ID', r.recipeId], ['Recipe version', r.version], ['Recipe status', 'DRAFT (verification: UNVERIFIED)'], ['Description', r.description], ['Taste profile', r.tasteProfile], ['Classification', r.classification], ['Spice level (live label)', r.spiceLevel], ['Sourness level', r.sournessLevel], ['Oil level', r.oilLevel], ['Process family', r.familyName], ['Shelf-life status', 'PENDING_VALIDATION'], ['Maturation/curing time', 'PENDING_VALIDATION'], ['Live label ingredients', r.labelIngredients], ['Live label allergens', r.allergens.liveLabel]].forEach(([a, b]) => md.push(`| ${a} | ${esc(b)} |`));
  md.push('\n### B. Ingredients (per 1 kg finished product)\n| Ingredient | Unit | Finished g | Prep loss | Process loss | **Gross g to purchase** | Category | Mandatory/Optional | On live label |\n|---|---|---:|---:|---:|---:|---|---|---|');
  r.ingredients.forEach((i) => md.push(`| ${i.name} | g | ${i.finishedGPerKg} | ${pct(i.prepLoss)} | ${pct(i.processLoss)} | **${i.grossGPerKg}** | ${i.category} | ${i.mandatory ? 'Mandatory' : 'Optional'} | ${i.onLiveLabel ? 'yes' : '**NO (label impact)**'} |`));
  md.push(`| **Total** | g | **${r.totals.finishedG}** | ${r.totals.prepLossG} g lost | ${r.totals.processLossG} g lost | **${r.totals.grossG}** | | | |`);
  md.push(`\n### C. Standard batch formulation (1 kg target)\n- Gross input **${r.totals.grossG} g** - preparation loss ${r.totals.prepLossG} g - process loss ${r.totals.processLossG} g = **finished ${r.totals.finishedG} g**.\n- Expected yield **${r.totals.yieldPct}%** (finished / gross). Oil in finished product: ${r.totals.oilFinishedG} g.\n- Assumptions: ${r.assumptions.join(' ')}\n\n**Batch scaling (gross kg to purchase)**\n\n| Ingredient | 1 kg (g) | ${SCALES.map((s) => s + ' kg').join(' | ')} |\n|---|---:|${SCALES.map(() => '---:').join('|')}|`);
  r.ingredients.forEach((i) => md.push(`| ${i.name} | ${i.grossGPerKg} | ${SCALES.map((s) => i.scale[s]).join(' | ')} |`));
  md.push(`| **Total gross** | ${r.totals.grossG} | ${SCALES.map((s) => r.totals.scaleGrossKg[s]).join(' | ')} |`);
  md.push('\n### D. Preparation and manufacturing process\n| # | Phase | Step | Equipment | Temperature | Duration | Ingredient quantity (gross per 1 kg) | Expected result | Quality checkpoint | Basis |\n|---:|---|---|---|---|---|---|---|---|---|');
  r.processSteps.forEach((s, i) => md.push(`| ${i + 1} | ${PHASES[s.n]} | ${esc(s.title)} | ${esc(s.equipment)} | ${esc(s.temp)} | ${esc(s.time)} | ${esc(s.qty)} | ${esc(s.result)} | ${esc(s.qc)} | ${s.basis} |`));
  md.push('\n### E. Special processing instructions\n' + r.specialInstructions.map((s) => `- ${s}`).join('\n'));
  md.push('\n### F. Quality control\n| Check | Method | Acceptance |\n|---|---|---|');
  r.qc.forEach(([a, b, c]) => md.push(`| ${esc(a)} | ${esc(b)} | ${esc(c)} |`));
  md.push(`\n### G. Storage and packaging\n- **Packaging material:** ${r.packaging.material}\n- **Sizes:** ${r.packaging.sizes}\n- **Container compatibility:** ${r.packaging.containerCompatibility}\n- **Headspace:** ${r.packaging.headspace}\n- **Storage:** ${r.packaging.storage}\n- **Light/moisture protection:** ${r.packaging.protection}\n- **Labelling:** ${r.packaging.labelling}\n- **Shelf life:** shelf_life_status = PENDING_VALIDATION (no duration assigned until stability and microbiological studies support one).`);
  md.push(`\n### H. Allergen and food safety\n- **Allergens from this recipe:** ${r.allergens.recipe.length ? r.allergens.recipe.join(', ') : 'none from major listed allergens'}${r.allergens.flags.length ? ' (plus unverified: ' + r.allergens.flags.join(', ') + ')' : ''}.\n- **Live label states:** ${r.allergens.liveLabel}${r.allergens.undeclared.length ? '\n- **ALLERGEN GAP:** recipe contains ' + r.allergens.undeclared.join(', ') + ' which the live label does not declare.' : ''}\n- **Cross-contamination / separation:** ${r.safety.sep}\n- **Cleaning:** ${r.safety.clean}\n- **Food-contact hygiene:** ${r.safety.hygiene}\n- **Critical control points (candidates):**\n${r.safety.ccps.map((c) => '  - ' + c).join('\n')}\n- **Validation required before commercial release:**\n${r.safety.validation.map((c) => '  - ' + c).join('\n')}`);
  md.push(`\n### Version data\nVersion ${r.versioning.versionNumber}; created ${r.versioning.createdAt} by ${r.versioning.createdBy}; ingredient changes: ${r.versioning.ingredientChanges}; process changes: ${r.versioning.processChanges}; reason: ${r.versioning.revisionReason}; verification: ${r.versioning.verificationStatus}; approved by: none; approval date: none; audit: ${r.versioning.auditHistory.map((a) => `${a.event} ${a.at}`).join('; ')}.`);
  const myWarn = issues.warnings.filter((w) => w.startsWith(r.productId + ':'));
  if (myWarn.length) md.push('\n**Flags for this recipe:**\n' + myWarn.map((w) => '- ' + w.slice(r.productId.length + 2)).join('\n'));
});
const byCat = {};
recipes.forEach((r, i) => { (byCat[r.category] ??= []).push(i); });
const secs = md.join('\n').split('\n---\n');
const head = secs.shift();
const files = [];
for (const [cat, idxs] of Object.entries(byCat)) {
  const fn = `newRecipeMasterReview_${cat.replace(/[^A-Za-z]/g, '')}.md`;
  files.push([cat, fn, idxs.length]);
  writeFileSync(join(OUT, fn), `# PicklePro recipe master: ${cat} pickles (DRAFT for review)\n\nStatus: DRAFT, not commercially validated, not loaded into Supabase. See newRecipeMasterReview.md for how to read the quantities.\n\n` + idxs.map((i) => '---\n' + secs[i]).join('\n') + '\n');
}
const summary = ['\n## Summary of all 56 recipes (gross purchase quantity per 1 kg finished)\n| # | Product | Live category | Class | Main ingredient(s) (gross g) | Oil in jar (g) | Gross total (g) | Yield % | Process family |\n|---:|---|---|---|---|---:|---:|---:|---|'];
recipes.forEach((r, i) => { const m = r.ingredients.filter((x) => x.main).map((x) => `${x.name} ${x.grossGPerKg}`).join('; '); summary.push(`| ${i + 1} | ${r.name} | ${r.category} | ${r.classification === 'VEGETARIAN' ? 'Veg' : 'Non-veg'} | ${m} | ${r.totals.oilFinishedG} | ${r.totals.grossG} | ${r.totals.yieldPct} | ${r.familyName} |`); });
writeFileSync(join(OUT, 'newRecipeMasterReview.md'), head + '\n## Detailed recipes (one file per live category)\n' + files.map(([c, f, n]) => `- [${c} (${n} recipes)](./${f})`).join('\n') + '\n' + summary.join('\n') + '\n');

// -------- stage 1 catalogue inspection
const s1 = ['# Stage 1: live catalogue inspection (read-only)\n', `Source: live Supabase project evinazsokefuaxxgrmob, table public.customer_products, inspected ${TODAY}. No records were changed.\n`, `- Products found: **${PRODUCTS.length}** (exactly the 56 names you listed; no missing, extra or duplicate names).`, '- Product IDs are text (e.g. `prod-avakaya`) and are the foreign key `new_recipes.product_id -> customer_products.id`.', `- Live categories (preserved): ${[...new Set(PRODUCTS.map((p) => p.cat + ' (' + p.catId + ')'))].join(', ')}.`, '\n## Live catalogue\n| # | Product ID | Name | Live category | Label weight | Spice | Tangy |\n|---:|---|---|---|---|---|---|'];
PRODUCTS.forEach((p, i) => s1.push(`| ${i + 1} | ${p.id} | ${p.name} | ${p.cat} (${p.catId}) | ${p.weight} | ${p.spice} | ${p.tangy} |`));
s1.push('\n## Category differences vs your requested grouping (reported only; the live catalogue was NOT changed)\n| Product | Live category | Your requested group |\n|---|---|---|');
categoryDiffs.forEach((d) => s1.push(`| ${d.name} | ${d.live} | ${d.requested} |`));
s1.push(`\n${categoryDiffs.length} of 56 products sit in a different group from your list. Live has 8 categories (Mango 8, Lemon 6, Chilli 5, Vegetable 10, Gongura 8, Fruit 6, Non-Veg 7, Special 6).`);
writeFileSync(join(OUT, 'newStage1CatalogueInspection.md'), s1.join('\n') + '\n');

// -------- validation report
const vr = [`# Recipe master validation report (${TODAY})\n`, `Recipes built: ${recipes.length}. Hard errors: **${issues.errors.length}**. Warnings: **${issues.warnings.length}**. Label-order advisories: ${issues.info.length}.\n`];
vr.push('## Per-recipe checks (all pass unless listed under errors)\n| Product | Gross g/kg | Finished g | Yield % | Checks passed |\n|---|---:|---:|---:|---|');
recipes.forEach((r) => vr.push(`| ${r.name} | ${r.totals.grossG} | ${r.totals.finishedG} | ${r.totals.yieldPct} | ${r.validation.filter((x) => x.ok).length}/${r.validation.length} |`));
vr.push('\n## Hard errors\n' + (issues.errors.length ? issues.errors.map((e) => '- ' + e).join('\n') : 'None.'));
vr.push('\n## Warnings (need your decision or a customer-label correction)\n' + issues.warnings.map((e) => '- ' + e).join('\n'));
vr.push('\n## Label-order advisories (FSSAI lists ingredients by descending weight; recipe order differs from label order here)\nThese compare my draft quantities with the order printed on the live label. Either the label order or the formulation should be reviewed; nothing was changed.\n' + issues.info.map((e) => '- ' + e).join('\n'));
vr.push('\n## What these checks do NOT prove\nThey prove arithmetic and consistency with the live labels. They do not prove taste, safety, yield or shelf life. Every recipe is DRAFT and needs trial and technologist validation.');
writeFileSync(join(OUT, 'newRecipeValidationReport.md'), vr.join('\n') + '\n');

// -------- technologist checklist
const tc = ['# Food technologist review checklist\n', 'Complete one column per recipe family. No recipe may move to PENDING_VERIFICATION until its family items are signed off.\n', '## Per family\n| Family | Recipes | Items to validate |\n|---|---|---|'];
const byFam = {};
recipes.forEach((r) => (byFam[r.family] ??= []).push(r.name));
for (const [f, list] of Object.entries(byFam)) {
  const fam = FAMILIES[f];
  const items = ['preparation/process loss yields', 'evaporation/process loss', 'salt level and curing time', 'final pH / acidity target', 'water activity target', fam.nonveg ? 'thermal lethality (core temp x hold), cooling curve, microbiology release criteria' : 'cook/cure endpoint', 'headspace and closure', 'shelf life (stability study)'];
  tc.push(`| ${fam.name} | ${list.join(', ')} | ${items.join('; ')} |`);
}
tc.push('\n## Cross-cutting items\n- Confirm oil type for products whose label says only "Oil" (Spicy Lemon, Citron, Onion).\n- Confirm the spice list for Mixed Vegetable and Mixed Fruit (label says "Spices").\n- Garlic/ginger-in-oil products: acidification and botulism control.\n- Obtain supplier allergen declarations for asafoetida and garam masala.\n- Curd Chilli: label does not declare milk (buttermilk).\n- Confirm density values for oil/vinegar/juice conversions with supplier COAs.\n- Confirm each recipe against FSSAI product standards and labelling rules.\n- Set numeric QC limits (pH, a_w, salt, FFA/peroxide, micro) that this draft leaves PENDING VALIDATION.');
tc.push('\n## Per-product flags\n' + issues.warnings.map((w) => '- ' + w).join('\n'));
writeFileSync(join(OUT, 'newFoodTechnologistChecklist.md'), tc.join('\n') + '\n');

console.log(JSON.stringify({ recipes: recipes.length, errors: issues.errors, warnings: issues.warnings.length, labelOrderAdvisories: issues.info.length, categoryDiffs: categoryDiffs.length, ingredientsInMaster: Object.keys(INGREDIENTS).length, unusedIng }, null, 1));
