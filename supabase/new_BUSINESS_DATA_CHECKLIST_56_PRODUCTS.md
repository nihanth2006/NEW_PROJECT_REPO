# PicklePro — what business information is needed for each of the 56 products

Nothing here is pre-filled. A blank means *not yet supplied*, and the system will keep it NULL / PENDING_VALIDATION and keep production, MRP and finished-stock release locked for that product. Fill `new_business_data_input_template.csv` (one row per product) and/or send the details in any format; each value is then entered through the authorised screens with its evidence.

## Needed for EVERY product (10 readiness items)

| # | Item | Who supplies | Where it is entered | Rule |
|---|---|---|---|---|
| 1 | Shelf life (days) | Food technologist / lab | Recipe Review & Validation | validated value only, 1–1095 days; never a default |
| 2 | Maturation period (days) | Food technologist / lab | Recipe Review & Validation | validated value only, 0–365 days |
| 3 | Evidence reference + validator name | Lab / food technologist | Recipe Review & Validation | report number/title/date (≥10 chars) and name of validator (≥3 chars) |
| 4 | Template verification | Super Admin | Recipe Review & Validation | after items 1–3 and process/yield details are reviewed |
| 5 | Approved manufacturer | Super Admin decision | Product Assignments (Super Admin only) | manufacturer must already be APPROVED; history kept |
| 6 | Manufacturer recipe (quantities per kg) | Manufacturer | Recipe Management → submit → Super Admin approves | cannot be submitted/approved with unvalidated shelf life/maturation |
| 7 | Packaging cost (₹, basis, pack size, evidence) | Manufacturer / Super Admin | Packaging & Labour Costs | actual value + invoice/quotation reference; Super Admin approves a value someone else entered |
| 8 | Labour cost (₹, basis, evidence) | Manufacturer / Super Admin | Packaging & Labour Costs | actual value + payroll/contract reference; same approval rule |
| 9 | Ingredient prices for every ingredient | Manufacturer (from supplier invoices/receipts) | Procurement receipts, or Opening Stock | price may stay blank = "price data missing"; never zero |
| 10 | Raw-material stock on hand | Manufacturer (physical count) | Opening Stock, or Receiving | counted quantity + count evidence (≥10 chars); expired stock refused |

Also needed once (not per product): supplier onboarding documents and supplier price lists (suppliers publish prices through the Supplier Hub listing screen), other overheads if you want them in cost (OTHER), and the safety-stock policy (0/10/15/20 %) per product group.

## Product checklist (56 products, 8 categories)

Each product needs all 10 items above. The ingredient list shows what the stored template already lists (names only — no quantities are assumed). Tick as you supply.

### Chilli (5)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Curd Chilli Pickle** (`prod-curd-chilli`) | Green Chilli; Buttermilk; Salt (Iodised/Non-iodised, food grade); Rice Flour; Mustard Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Green Chilli Pickle** (`prod-chilli`) | Green Chilli; Lemon Juice; Mustard Powder (ground seed / flour); Turmeric Powder; Fenugreek Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Pandu Mirchi Pickle** (`prod-pandu-mirchi`) | Ripe Red Chilli; Tamarind (seeded block); Garlic Cloves; Salt (Iodised/Non-iodised, food grade); Groundnut Oil; Turmeric Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Red Chilli Pickle** (`prod-red-chilli`) | Red Chilli (Fresh); Tamarind Pulp (seedless); Mustard Seeds; Fenugreek Seeds; Sesame Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Stuffed Chilli Pickle** (`prod-stuffed-chilli`) | Green Chilli; Mustard Powder (ground seed / flour); Fennel Seeds; Nigella Seeds (Kalonji); Lemon Juice; Salt (Iodised/Non-iodised, food grade); Sesame Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

### Fruit (6)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Amla Heritage Pickle** (`prod-amla`) | Indian Gooseberry (Amla); Groundnut Oil; Fennel Seeds; Nigella Seeds (Kalonji); Turmeric Powder; Rock Salt | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Gooseberry Pickle** (`prod-gooseberry`) | Indian Gooseberry (Amla); Rock Salt; Green Chilli; Lemon Juice; Turmeric Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Indian Olive Pickle** (`prod-indian-olive`) | Indian Olive; Mustard Oil; Mustard Powder (ground seed / flour); Fennel Seeds; Salt (Iodised/Non-iodised, food grade); Turmeric Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Jackfruit Pickle** (`prod-jackfruit`) | Raw Jackfruit; Groundnut Oil; Mustard Powder (ground seed / flour); Red Chilli Powder; Fenugreek Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Mixed Fruit Pickle** (`prod-mixed-fruit`) | Raw Mango; Indian Gooseberry (Amla); Hog Plum; Jaggery; Red Chilli Powder; Fennel Seeds; Cumin Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Wood Apple Pickle** (`prod-wood-apple`) | Wood Apple (Pulp, from whole fruit); Sesame Oil; Red Chilli Powder; Mustard Seeds; Salt (Iodised/Non-iodised, food grade); Asafoetida (Hing) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

### Gongura & Leaf (8)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Coriander Pickle** (`prod-coriander`) | Coriander Leaves; Green Chilli; Garlic Cloves; Lemon Juice; Groundnut Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Curry Leaves Pickle** (`prod-curry-leaves`) | Curry Leaves; Tamarind (seeded block); Roasted Chana Dal; Red Chilli Powder; Sesame Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Drumstick Pickle** (`prod-drumstick`) | Drumstick Pods; Tamarind (seeded block); Sesame Paste; Red Chilli Powder; Turmeric Powder; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Gongura Garlic Pickle** (`prod-gongura-garlic`) | Gongura Leaves (Red-stem); Garlic Cloves; Sesame Oil; Red Chilli Powder; Fenugreek Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Gongura Mango Pickle** (`prod-gongura-mango`) | Gongura Leaves (Red-stem); Raw Mango; Groundnut Oil; Red Chilli Powder; Mustard Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Gongura Pickle** (`prod-gongura`) | Gongura Leaves (Red-stem); Groundnut Oil; Dry Red Chilli (whole); Garlic Cloves; Mustard Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Mint Pickle** (`prod-mint`) | Mint Leaves; Tamarind (seeded block); Green Chilli; Cumin Seeds; Sesame Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Tamarind Pickle** (`prod-tamarind`) | Tamarind Pulp (seedless); Jaggery; Mustard Seeds; Fenugreek Seeds; Sesame Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

### Lemon & Citrus (6)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Citron Pickle** (`prod-citron`) | Citron; Rock Salt; Red Chilli Powder; Mustard Seeds; Turmeric Powder; Mustard Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Classic Lemon Pickle** (`prod-lemon`) | Lemon; Rock Salt; Turmeric Powder; Red Chilli Powder; Fenugreek Seeds; Groundnut Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Lime Pickle** (`prod-lime`) | Lime; Salt (Iodised/Non-iodised, food grade); Turmeric Powder; Red Chilli Powder; Fenugreek Seeds | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Orange Peel Pickle** (`prod-orange-peel`) | Orange Peel; Tamarind Pulp (seedless); Jaggery; Red Chilli Powder; Sesame Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Spicy Lemon Pickle** (`prod-spicy-lemon`) | Lemon; Guntur Red Chilli Powder; Salt (Iodised/Non-iodised, food grade); Mustard Seeds; Fenugreek Seeds; Groundnut Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Sweet Lemon Pickle** (`prod-sweet-lemon`) | Lemon; Jaggery; Black Salt (Kala Namak); Cumin Seeds; Ginger Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

### Mango (8)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Andhra Avakaya** (`prod-avakaya`) | Raw Mango; Sesame Oil; Guntur Red Chilli Powder; Mustard Powder (ground seed / flour); Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Cut Mango Pickle** (`prod-cut-mango`) | Raw Mango; Groundnut Oil; Red Chilli Powder; Mustard Seeds; Fenugreek Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Garlic Mango Pickle** (`prod-garlic-mango`) | Raw Mango; Garlic Cloves; Sesame Oil; Red Chilli Powder; Mustard Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Magaya Pickle** (`prod-magaya`) | Raw Mango; Salt (Iodised/Non-iodised, food grade); Mustard Powder (ground seed / flour); Fenugreek Seeds; Groundnut Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Mango Ginger Pickle** (`prod-mango-ginger`) | Raw Mango; Mango Ginger; Groundnut Oil; Red Chilli Powder; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Mango Thokku** (`prod-mango-thokku`) | Raw Mango; Sesame Oil; Red Chilli Powder; Mustard Powder (ground seed / flour); Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Ripe Mango Pickle** (`prod-ripe-mango`) | Ripe Mango; Jaggery; Red Chilli Powder; Sesame Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Sweet Mango Pickle** (`prod-sweet-mango`) | Raw Mango; Jaggery; Rock Salt; Cardamom; Clove | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

### Non-Veg (7)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Boneless Chicken Pickle** (`prod-boneless-chicken`) | Boneless Chicken; Groundnut Oil; Ginger; Garlic Cloves; Red Chilli Powder; Garam Masala; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Chicken Pickle** (`prod-chicken`) | Chicken with Bone; Groundnut Oil; Ginger; Garlic Cloves; Guntur Red Chilli Powder; Lemon Juice; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Fish Pickle** (`prod-fish`) | Boneless Fish; Groundnut Oil; Mustard Seeds; Garlic Cloves; Red Chilli Powder; Tamarind (seeded block); Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Gongura Chicken Pickle** (`prod-gongura-chicken`) | Chicken with Bone; Gongura Leaves (Red-stem); Groundnut Oil; Garlic Cloves; Red Chilli Powder; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Gongura Prawn Pickle** (`prod-gongura-prawn`) | Sea Prawns (peeled, deveined); Gongura Leaves (Red-stem); Sesame Oil; Garlic Cloves; Red Chilli Powder; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Mutton Pickle** (`prod-mutton`) | Mutton; Groundnut Oil; Ginger; Garlic Cloves; Black Pepper; Red Chilli Powder; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Prawn Pickle** (`prod-prawn`) | Sea Prawns (peeled, deveined); Sesame Oil; Garlic Cloves; Red Chilli Powder; Tamarind (seeded block); Salt (Iodised/Non-iodised, food grade); Turmeric Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

### Special (6)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Dosakaya Pickle** (`prod-dosakaya`) | Yellow Cucumber (Dosakaya); Mustard Powder (ground seed / flour); Salt (Iodised/Non-iodised, food grade); Fenugreek Seeds; Sesame Oil; Turmeric Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Green Mango Thokku** (`prod-green-mango-thokku`) | Raw Mango; Jaggery; Sesame Oil; Red Chilli Powder; Salt (Iodised/Non-iodised, food grade); Fenugreek Seeds | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Kakarakaya Pickle** (`prod-kakarakaya`) | Bitter Gourd; Tamarind (seeded block); Jaggery; Red Chilli Powder; Sesame Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Nalla Karam Pickle** (`prod-nalla-karam`) | Roasted Urad Dal; Garlic Cloves; Dry Red Chilli (whole); Tamarind (seeded block); Cumin Seeds; Salt (Iodised/Non-iodised, food grade); Sesame Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Pulihora Gongura Pickle** (`prod-pulihora-gongura`) | Gongura Leaves (Red-stem); Groundnut Oil; Peanuts; Mustard Seeds; Dry Red Chilli (whole); Curry Leaves; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Usirikaya Niluva Pickle** (`prod-usirikaya-niluva`) | Indian Gooseberry (Amla); Mustard Powder (ground seed / flour); Fenugreek Seeds; Turmeric Powder; Salt (Iodised/Non-iodised, food grade); Groundnut Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

### Vegetable (10)

| Product | Ingredients to price & stock-count (from template) | Shelf life | Maturation | Evidence | Manufacturer | Packaging ₹ | Labour ₹ |
|---|---|---|---|---|---|---|---|
| **Andhra Tomato Pickle** (`prod-tomato`) | Tomato; Groundnut Oil; Tamarind Pulp (seedless); Red Chilli Powder; Garlic Cloves; Mustard Seeds; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Beetroot Pickle** (`prod-beetroot`) | Beetroot; Vinegar (food grade); Black Pepper; Mustard Seeds; Salt (Iodised/Non-iodised, food grade); Groundnut Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Carrot Pickle** (`prod-carrot`) | Carrot; Mustard Oil; Mustard Powder (ground seed / flour); Fennel Seeds; Salt (Iodised/Non-iodised, food grade); Turmeric Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Cauliflower Pickle** (`prod-cauliflower`) | Cauliflower; Mustard Oil; Fennel Seeds; Nigella Seeds (Kalonji); Red Chilli Powder; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Cucumber Pickle** (`prod-cucumber`) | Cucumber; Vinegar (food grade); Mustard Seeds; Dill; Salt (Iodised/Non-iodised, food grade); Turmeric Powder | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Garlic Pickle** (`prod-garlic`) | Garlic Cloves; Sesame Oil; Red Chilli Powder; Tamarind Pulp (seedless); Salt (Iodised/Non-iodised, food grade); Fenugreek Seeds | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Ginger Pickle** (`prod-ginger`) | Ginger; Tamarind (seeded block); Jaggery; Red Chilli Powder; Groundnut Oil; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Mixed Vegetable Pickle** (`prod-mixed-veg`) | Carrot; Cauliflower; Turnip; Mustard Oil; Red Chilli Powder; Fennel Seeds; Turmeric Powder; Salt (Iodised/Non-iodised, food grade) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Onion Pickle** (`prod-onion`) | Baby Shallots; Vinegar (food grade); Red Chilli Powder; Mustard Seeds; Salt (Iodised/Non-iodised, food grade); Mustard Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| **Radish Pickle** (`prod-radish`) | White Radish; Mustard Powder (ground seed / flour); Turmeric Powder; Salt (Iodised/Non-iodised, food grade); Groundnut Oil | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

## After you supply data

1. Send the filled CSV (or the values). Entering them is a live-data change, so it will be done only with your go-ahead.
2. The Business Data Readiness screen shows each product's 10 items as done/missing and which are awaiting approval.
3. Production unlocks for a product only when its manufacturer is approved and assigned, its recipe is approved (needs validated shelf life + maturation), and its ingredients are in stock; finished stock is released only after completed maturation and QC approval.
