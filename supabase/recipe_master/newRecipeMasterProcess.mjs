// DRAFT process, QC, packaging and food-safety templates for the 56-recipe master. REVIEW ONLY.
// Rule: no temperature, time, pH, salt level or shelf life is stated as validated. Anything safety-critical
// carries the tag V and must be set by a qualified food technologist from trials and lab results.
export const V = 'REQUIRES FOOD TECHNOLOGIST VALIDATION';
const IND = 'INDICATIVE (trial required)';

export const PHASES = {
  1: 'Raw material procurement', 2: 'Raw material inspection', 3: 'Washing and cleaning', 4: 'Sorting and grading',
  5: 'Cutting / peeling / chopping', 6: 'Drying / moisture removal', 7: 'Spice preparation', 8: 'Roasting / frying',
  9: 'Oil preparation', 10: 'Ingredient mixing', 11: 'Cooking / curing', 12: 'Cooling', 13: 'Final seasoning',
  14: 'Filling and packaging', 15: 'Batch quality inspection', 16: 'Storage and dispatch',
};

// ---------------------------------------------------------------- families
// evap: process (evaporation) loss as a fraction of the net weight of each ingredient category (ASSUMPTIONS, trial required).
export const FAMILIES = {
  mango_cure: { name: 'Oil-cured raw mango pickle (no cooking)', veg: true, evap: {}, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'dry_surface', 'spice_prep', 'spice_roast', 'oil_prep', 'mix', 'cure', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'natural fruit acid + salt', dry: false },
  citrus_cure: { name: 'Salt-cured citrus pickle (no cooking)', veg: true, evap: {}, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'dry_surface', 'spice_prep', 'spice_roast', 'oil_prep', 'mix', 'cure', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'natural citrus acid + salt' },
  jaggery_sweet: { name: 'Jaggery-sweetened fruit pickle', veg: true, evap: { MAIN: 0.05, SOUR: 0.05 }, oilLoss: 0.03, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'dry_surface', 'spice_prep', 'spice_roast', 'oil_prep', 'mix', 'cook_sweet', 'cool', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'fruit acid + sugar + salt' },
  thokku: { name: 'Cooked grated-mango thokku (paste)', veg: true, evap: { MAIN: 0.30, SOUR: 0.10 }, oilLoss: 0.03, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'spice_prep', 'spice_roast', 'oil_prep', 'cook_paste', 'cool', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'fruit acid + salt + cooking' },
  chilli_acid: { name: 'Fresh chilli pickle (acid-cured, uncooked)', veg: true, evap: {}, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'dry_surface', 'spice_prep', 'spice_roast', 'oil_prep', 'mix', 'cure', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'lemon juice + salt' },
  chilli_tamarind: { name: 'Red chilli and tamarind pickle', veg: true, evap: { MAIN: 0.05, SOUR: 0.05 }, oilLoss: 0.03, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'dry_surface', 'spice_prep', 'spice_roast', 'oil_prep', 'mix', 'cure', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'tamarind + salt' },
  curd_chilli: { name: 'Buttermilk-soaked chilli pickle', veg: true, evap: { MAIN: 0.15, LIQUID: 0.30 }, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'soak_dry', 'spice_prep', 'oil_prep', 'mix', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'buttermilk acid + salt + drying' },
  veg_oil: { name: 'Oil-cured vegetable pickle', veg: true, evap: { MAIN: 0.10 }, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'blanch_dry', 'spice_prep', 'spice_roast', 'oil_prep', 'mix', 'cure', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'salt only (low-acid vegetable): VALIDATE' },
  veg_vinegar: { name: 'Vinegar-acidified vegetable pickle', veg: true, evap: { MAIN: 0.05 }, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'blanch_dry', 'spice_prep', 'oil_prep', 'acidify', 'mix', 'cure', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'vinegar + salt', acidified: true },
  tomato_cooked: { name: 'Cooked tomato pickle', veg: true, evap: { MAIN: 0.40, AROMATIC: 0.10, SOUR: 0.10 }, oilLoss: 0.03, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'spice_prep', 'spice_roast', 'oil_prep', 'cook_paste', 'cool', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'tamarind + cooking + salt' },
  cooked_paste: { name: 'Cooked tamarind/aromatic pickle', veg: true, evap: { MAIN: 0.15, AROMATIC: 0.15, SOUR: 0.10 }, oilLoss: 0.03, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'blanch_dry', 'spice_prep', 'spice_roast', 'oil_prep', 'cook_paste', 'cool', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'tamarind + salt + cooking' },
  leafy_saute: { name: 'Leafy pickle (sauteed leaf paste)', veg: true, evap: { LEAFY: 0.35, MAIN: 0.10, AROMATIC: 0.10 }, oilLoss: 0.03, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'dry_surface', 'spice_prep', 'spice_roast', 'oil_prep', 'cook_leafy', 'cool', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'leaf/tamarind acid + salt + cooking' },
  fibrous_oil: { name: 'Fruit pickle, pre-cooked and oil/salt cured', veg: true, evap: { MAIN: 0.10 }, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'blanch_dry', 'spice_prep', 'spice_roast', 'oil_prep', 'mix', 'cure', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'fruit acid + salt' },
  nonveg: { name: 'Non-vegetarian pickle (meat/seafood, cooked)', veg: false, evap: { PROTEIN: 0.30, LEAFY: 0.35, AROMATIC: 0.10, SOUR: 0.10 }, oilLoss: 0.03, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'spice_prep', 'spice_roast', 'oil_prep', 'marinate', 'cook_protein', 'cool', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'acid + salt + validated thermal process', nonveg: true },
  karam: { name: 'Roasted dal-chilli karam pickle (paste)', veg: true, evap: { PULSE: 0.02, SPICE: 0.02, AROMATIC: 0.05, SOUR: 0.05 }, seq: ['procure', 'inspect', 'wash', 'sort', 'cut', 'dry_surface', 'roast_grind', 'oil_prep', 'mix', 'season', 'fill', 'qc', 'store'], moisture: true, acid: 'tamarind + salt' },
};

// ---------------------------------------------------------------- step modules
// ctx: { p, fam, raw[], g(catOrKeys) -> "name Xg; ..." gross quantity per 1 kg finished }
const nvTemp = 'Cold chain; receipt/holding temperature ' + V;
export const MODULES = {
  procure: (c) => ({ n: 1, title: 'Procure raw materials from approved suppliers', equipment: 'Receiving scale, supplier COA file', temp: c.fam.nonveg ? nvTemp : 'Ambient (per ingredient storage note)', time: '-', qty: c.g('@ALL'), result: 'Lots received with supplier COA/vendor declaration and recorded lot numbers', qc: 'Approved-supplier check; COA on file; lot recorded', basis: IND }),
  inspect: (c) => ({ n: 2, title: `Inspect ${c.raw.join(', ')} and all ingredients on receipt`, equipment: 'Inspection table, thermometer (cold-chain items), torch', temp: c.fam.nonveg ? nvTemp : '-', time: '-', qty: 'Whole lot', result: 'Only conforming lots released to production; non-conforming lots quarantined', qc: 'Freshness, colour, odour, foreign matter, damage; numeric limits PENDING VALIDATION', basis: IND }),
  wash: (c) => ({ n: 3, title: 'Wash and clean raw material', equipment: 'Wash tanks, potable water, perforated crates', temp: c.fam.nonveg ? 'Chilled potable water (' + V + ')' : 'Potable water, ambient', time: IND + ': until visibly clean', qty: c.g('@RAW'), result: 'Soil, grit and surface contaminants removed', qc: 'Water potability record; no visible grit', basis: IND }),
  sort: (c) => ({ n: 4, title: 'Sort and grade', equipment: 'Sorting table', temp: '-', time: '-', qty: c.g('@RAW'), result: 'Uniform, sound raw material; defective material discarded', qc: 'Reject spoiled, damaged or off-spec pieces; record reject weight', basis: IND }),
  cut: (c) => ({ n: 5, title: `Cut / peel / prepare: ${c.p.cut}`, equipment: 'Stainless knives, cutting boards (colour-coded), peelers/grater as needed', temp: c.fam.nonveg ? 'Keep chilled (' + V + ')' : 'Ambient', time: '-', qty: c.g('@RAW'), result: 'Uniform pieces of the specified size; unusable parts removed (see preparation loss)', qc: 'Piece size uniformity; no seeds/stones/stems where removal is specified', basis: IND }),
  dry_surface: (c) => ({ n: 6, title: 'Remove surface moisture', equipment: 'Clean cloth, perforated trays, fan or shade/sun drying area', temp: 'Ambient', time: IND + ': about 1 to 4 h', qty: c.g('@RAW'), result: 'Surface-dry pieces; no free water', qc: 'No visible water film; drying endpoint (moisture) ' + V, basis: IND }),
  blanch_dry: (c) => ({ n: 6, title: 'Pre-treat (salt-draw / steam / blanch as required) and remove moisture', equipment: 'Steam kettle or cooker, perforated trays, press/cloth', temp: V, time: V, qty: c.g('@RAW'), result: 'Tender, drained material with reduced free water', qc: 'Texture check; drained weight recorded; pre-treatment parameters ' + V, basis: 'VALIDATE' }),
  soak_dry: (c) => ({ n: 6, title: 'Soak chillies in salted buttermilk and dry', equipment: 'Food-grade tubs, drying trays', temp: 'Ambient or chilled soak (' + V + ')', time: V, qty: c.g(['green chilli', 'buttermilk', 'salt']), result: 'Chillies saturated with buttermilk and partly dried', qc: 'Dairy handled hygienically; drying endpoint (moisture) ' + V, basis: 'VALIDATE' }),
  spice_prep: (c) => ({ n: 7, title: 'Prepare spices (clean, sieve, grind to specified fineness)', equipment: 'Spice grinder/pulveriser, sieve (cleaned between products)', temp: 'Ambient; avoid heat build-up while grinding', time: IND + ': minutes per lot', qty: c.g('@SPICE'), result: 'Free-flowing, uniformly ground spice mix', qc: 'Aroma, colour, particle size; no lumps or insects', basis: IND }),
  spice_roast: (c) => ({ n: 8, title: 'Dry-roast whole spices (where used)', equipment: 'Heavy-bottom pan or roaster', temp: 'Low to medium heat, set point ' + IND, time: IND + ': 2 to 5 min until aromatic, not scorched', qty: c.g(['mustard seeds', 'fenugreek seeds', 'cumin seeds', 'fennel seeds', 'nigella seeds', 'dry red chilli', 'roasted urad dal', 'roasted chana dal', 'peanuts']), result: 'Aromatic roasted spices; no burnt seeds', qc: 'Aroma and colour; burnt batches rejected', basis: IND }),
  roast_grind: (c) => ({ n: 8, title: 'Dry-roast dal, chilli and cumin, cool, then grind to a coarse powder', equipment: 'Heavy-bottom roasting pan or roaster, spice grinder', temp: 'Low to medium heat, set point ' + IND, time: IND + ': until aromatic and evenly coloured, not burnt; cool fully before grinding', qty: c.g(['roasted urad dal', 'dry red chilli', 'cumin seeds']), result: 'Evenly roasted, cooled, coarsely ground base', qc: 'Aroma and colour; no burnt pieces; grinder cleaned between products', basis: IND }),
  oil_prep: (c) => ({ n: 9, title: c.hasOil ? `Prepare oil (${c.oilNames})` : 'Oil preparation: not applicable (no oil on the live label)', equipment: 'Oil filter, stainless vessel', temp: c.hasOil ? 'Heating/pre-heating temperature ' + V : '-', time: c.hasOil ? V : '-', qty: c.hasOil ? c.g('@OIL') : '-', result: c.hasOil ? 'Filtered oil; if heated, cooled before mixing with raw material' : 'Step skipped', qc: c.hasOil ? 'Oil clear, no rancid smell; incoming oil quality limits PENDING VALIDATION' : '-', basis: c.hasOil ? 'VALIDATE' : IND }),
  acidify: (c) => ({ n: 10, title: 'Acidify (vinegar / lemon) and verify pH', equipment: 'Calibrated pH meter, acid dosing measure', temp: 'Ambient', time: V, qty: c.g('@SOUR'), result: 'Final equilibrium pH within the validated range', qc: 'pH of finished brine/oil-water phase per batch; target and limit PENDING VALIDATION (acidified-food pH 4.6 is a commonly cited reference only)', basis: 'VALIDATE' }),
  mix: (c) => ({ n: 10, title: 'Mix ingredients', equipment: 'Clean dry stainless mixing vessel, scoops (dry)', temp: 'Ambient (oil cooled if heated)', time: IND + ': until uniform coating', qty: c.g('@ALL'), result: 'Uniform coating of salt, spice and oil on the pieces; no water added', qc: 'Uniformity of coating; scales verified; allergen line clearance', basis: IND }),
  cure: (c) => ({ n: 11, title: 'Cure / mature (salt-acid-spice equilibration)', equipment: 'Clean dry food-grade container with lid', temp: 'Ambient or controlled room (' + V + ')', time: V, qty: 'Batch', result: 'Brine/oil released and absorbed; flavour develops; texture set', qc: 'Daily visual check for mould/gas/off-odour; pH and salt check at end; curing parameters ' + V, basis: 'VALIDATE' }),
  cook_sweet: (c) => ({ n: 11, title: 'Combine with jaggery and cook/cure gently', equipment: 'Steam-jacketed kettle or heavy pan with stirrer', temp: V, time: V, qty: c.g(['jaggery']) + '; ' + c.g('@RAW') + '; ' + c.g('@SOUR'), result: 'Jaggery dissolved, pieces tender but intact, thick syrup coating', qc: 'No crystals/scorching; Brix/water-activity target ' + V, basis: 'VALIDATE' }),
  cook_paste: (c) => ({ n: 11, title: 'Cook to a thick paste with oil and spices', equipment: 'Steam-jacketed kettle or heavy pan with stirrer', temp: V, time: V + ' (until moisture endpoint)', qty: c.g('@ALL'), result: 'Thick paste with oil separation at the edge; no raw smell', qc: 'No scorching; moisture/Brix/consistency endpoint ' + V, basis: 'VALIDATE' }),
  cook_leafy: (c) => ({ n: 11, title: 'Saute leaves/aromatics in oil, then combine with spice paste', equipment: 'Wide pan or kettle, stirrer', temp: V, time: V + ' (until leaf moisture is cooked off)', qty: c.g('@ALL'), result: 'Dark, thick leafy paste; no free water; oil separates', qc: 'No raw green smell; moisture endpoint ' + V + '; no scorching', basis: 'VALIDATE' }),
  marinate: (c) => ({ n: 10, title: 'Marinate with salt, turmeric/acid (as applicable)', equipment: 'Food-grade stainless/plastic tubs, covered, in chilled room', temp: 'Chilled; ' + V, time: V, qty: c.g('@PROTEIN') + '; ' + c.g(['salt', 'turmeric powder', 'lemon juice']), result: 'Protein evenly coated', qc: 'Temperature log; utensils dedicated to non-vegetarian line', basis: 'VALIDATE' }),
  cook_protein: (c) => ({ n: 11, title: 'Cook protein in oil with spices (thermal process)', equipment: 'Steam-jacketed kettle with calibrated probe thermometer', temp: 'Core temperature and hold time ' + V, time: V, qty: c.g('@ALL'), result: 'Fully cooked product that has met the validated lethality target', qc: 'Critical limit (temperature x time) logged each batch; probe calibrated; non-conforming batches reprocessed or rejected per SOP', basis: 'VALIDATE' }),
  cool: (c) => ({ n: 12, title: 'Cool before filling', equipment: 'Stainless trays or chilled water jacket, covered', temp: 'Cooling curve (hot hold to safe temperature) ' + V, time: V, qty: 'Batch', result: 'Cooled product with no condensation inside the jar', qc: 'Cooling time-temperature logged; no re-contamination during cooling', basis: 'VALIDATE' }),
  season: (c) => ({ n: 13, title: 'Final taste and salt adjustment', equipment: 'Clean tasting spoons, calibrated scale', temp: 'Ambient', time: '-', qty: c.g(['salt', 'red chilli powder', 'guntur red chilli powder']), result: 'Taste, salt and heat within the sensory reference', qc: 'Panel tasting vs reference sample; in-process salt check; adjustments recorded (do not exceed the formulation range)', basis: IND }),
  fill: (c) => ({ n: 14, title: c.fam.nonveg ? 'Fill and seal (hot-fill or cool-fill per validated process)' : 'Fill, cover with oil layer where applicable, and seal', equipment: 'Clean dry jars, filling spoon/filler, cap sealer', temp: c.fam.nonveg ? 'Fill temperature ' + V : 'Ambient', time: '-', qty: c.g('@ALL'), result: `Jar filled to labelled net weight (${c.p.weight}); headspace ${V}`, qc: 'Net weight check; closure torque; headspace; leak test; batch/mfg date printed', basis: c.fam.nonveg ? 'VALIDATE' : IND }),
  qc: (c) => ({ n: 15, title: 'Batch quality inspection and release hold', equipment: 'pH meter, refractometer/titration kit, water-activity meter (where required), sensory panel', temp: 'Ambient', time: '-', qty: 'Retained sample', result: 'Batch released, held or rejected', qc: 'See the quality-control checklist for this recipe; microbiology per validation plan' + (c.fam.nonveg ? ' (MANDATORY before release)' : ''), basis: 'VALIDATE' }),
  store: (c) => ({ n: 16, title: 'Store and dispatch', equipment: c.refrig ? 'Chilled store' : 'Cool, dry store with pest control', temp: c.refrig ? 'Refrigerated per live label; set point ' + V : 'Cool, dry; set point ' + V, time: 'FEFO rotation', qty: 'Finished jars', result: 'Released stock dispatched oldest-first; hold stock segregated', qc: 'Storage temperature log; seal and label check at dispatch', basis: 'VALIDATE' }),
};

// ---------------------------------------------------------------- product sets
// Live labels that say "refrigerate" (from the customer_products.storage text inspected in Stage 1).
export const REFRIG_IDS = new Set(['prod-sweet-mango', 'prod-garlic-mango', 'prod-orange-peel', 'prod-stuffed-chilli', 'prod-onion', 'prod-cucumber', 'prod-gongura', 'prod-coriander', 'prod-mixed-fruit', 'prod-chicken', 'prod-gongura-chicken', 'prod-boneless-chicken', 'prod-mutton', 'prod-prawn', 'prod-fish', 'prod-gongura-prawn']);

export function qcChecklist(p, fam, hasOil) {
  const L = [];
  const pend = 'numeric limit PENDING VALIDATION';
  L.push(['Raw material quality', 'Incoming inspection against supplier spec; COA review', `Freshness, odour, colour, damage per spec; ${pend}`]);
  L.push(['Appearance', 'Visual against retained reference sample/photo', 'Uniform pieces/paste; no mould, slime or gas bubbles; oil layer clear (where oil present)']);
  L.push(['Colour', 'Visual vs reference', 'Characteristic colour; reference standard to be set in the trial']);
  L.push(['Aroma', 'Sensory', 'Characteristic, no rancid, fermented or burnt notes']);
  L.push(['Texture', 'Sensory / texture', fam.name.includes('paste') || fam.name.includes('karam') || fam.name.includes('thokku') ? 'Characteristic paste consistency; no free water; ' + pend : 'Pieces firm, not mushy; characteristic bite; ' + pend]);
  L.push(['Taste', 'Trained panel vs reference', 'Salt, sourness, heat and sweetness in balance with reference']);
  L.push(['Salt consistency', 'Salt % (titration/refractometer) on each batch, 3 jars/batch', 'Within the validated salt range; ' + pend]);
  if (hasOil) L.push(['Oil quality', 'Incoming oil: FFA/peroxide per supplier COA; finished: odour/clarity', 'No rancid odour; ' + pend]);
  L.push(['Moisture / water activity', 'Water-activity meter; moisture where applicable', 'Within the validated range; ' + pend]);
  L.push(['Acidity / pH', 'Calibrated pH meter on finished product', fam.acidified || p.id === 'prod-garlic' || p.id === 'prod-gongura-garlic' || fam.nonveg ? 'CRITICAL: pH target and limit ' + V + ' (acidified-food pH 4.6 is a commonly cited reference; applicability to be confirmed)' : 'pH within validated range; ' + pend]);
  L.push(['Foreign matter', 'Visual; metal detector/sieve where available', 'None permitted']);
  L.push(['Packaging integrity', 'Seal, closure torque, leak and label check', 'Intact seal, no leakage, legible batch/date and allergen statement']);
  L.push(['Allergen label verification', 'Compare finished label with recipe allergen list', 'Label declares every allergen of the approved recipe']);
  if (fam.nonveg) L.push(['Microbiology (MANDATORY before release)', 'Accredited laboratory per validation plan (e.g. aerobic count, Salmonella, S. aureus, Listeria, yeasts/moulds, C. botulinum risk assessment)', 'Limits per applicable FSSAI standards as confirmed by the technologist; ' + pend]);
  else L.push(['Microbiology (stability study)', 'Accredited laboratory during shelf-life validation', pend]);
  return L;
}

export function packagingSpec(p, fam, refrig) {
  return {
    material: 'Food-grade glass jar with lined cap (preferred for acidic/oily pickles); food-grade PET/PP jar only if compatibility is proven in the trial. Avoid unlined metal contact with acidic pickle.',
    sizes: `Catalogue size for this product: ${p.weight}. Other sizes follow the live customer_products.sizes data (not altered).`,
    containerCompatibility: 'Compatibility of container, liner and induction seal with oil/acid/salt ' + V,
    headspace: V,
    storage: refrig ? 'Refrigerated (live label says refrigerate); set point ' + V : 'Cool, dry place away from direct light; set point ' + V,
    protection: 'Opaque or dark storage cartons; keep dry; use dry spoon (live label guidance)',
    labelling: 'Batch number, manufacturing date, best-before (ONLY after validation), net weight, ingredient list, allergen statement, FSSAI licence number, veg/non-veg mark',
  };
}

export function foodSafety(p, fam) {
  const ccps = fam.nonveg ? [
    'Raw material receipt and cold chain (temperature at receipt/holding)',
    'Thermal process: core temperature and hold time (lethality target) (' + V + ')',
    'Cooling: time and temperature to the safe range (' + V + ')',
    'Acidification / pH of the finished product (' + V + ')',
    'Foreign body control (bone fragments, shell, metal)',
    'Cross-contamination between raw and cooked product',
    'Sealing/headspace and storage temperature of finished jars',
  ] : [
    'Raw material receipt (spoilage, mould, foreign matter)',
    (fam.acidified ? 'Acidification: vinegar dose and final pH (' + V + ')' : 'Salt / acid / water-activity level at the end of curing (' + V + ')'),
    'Moisture control (drying endpoint; no added water)',
    'Foreign body control (stones, stems, metal)',
    'Seal integrity and storage',
  ];
  if (p.id === 'prod-garlic' || p.id === 'prod-gongura-garlic' || p.id === 'prod-garlic-mango' || p.id === 'prod-ginger') ccps.push('Garlic/ginger in oil: acidification and validated holding conditions to control Clostridium botulinum (' + V + ')');
  const sep = fam.nonveg
    ? 'Non-vegetarian line: dedicated area, colour-coded boards, knives and containers; no shared equipment with vegetarian products unless a validated cleaning and changeover is documented; separate staff flow and hand-wash stations.'
    : 'Vegetarian line: must not share equipment with non-vegetarian products without validated cleaning; allergen changeover cleaning between products.';
  const clean = 'Clean-in-place/wash with detergent and sanitiser per SOP; swab/ATP verification after allergen changeover; food-contact surfaces stainless steel or food-grade plastic; potable water only.';
  const hygiene = 'Personal hygiene, hair/beard nets, gloves for chillies/raw protein, health checks, no jewellery, footbath/hand-wash at entry, dry utensils (water entering the jar causes spoilage).';
  return { ccps, sep, clean, hygiene, validation: ['Shelf-life study (accelerated + real time) before any best-before claim', 'Process validation (thermal, acidification, curing) by a qualified food technologist', 'Microbiological challenge/stability testing at an accredited laboratory', 'Review of FSSAI standards and labelling applicable to the product category', 'Mandatory pre-release microbiology for every non-vegetarian batch until validation shows otherwise'] };
}
