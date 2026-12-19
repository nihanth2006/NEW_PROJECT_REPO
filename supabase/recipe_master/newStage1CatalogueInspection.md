# Stage 1: live catalogue inspection (read-only)

Source: live Supabase project evinazsokefuaxxgrmob, table public.customer_products, inspected 2026-12-19. No records were changed.

- Products found: **56** (exactly the 56 names you listed; no missing, extra or duplicate names).
- Product IDs are text (e.g. `prod-avakaya`) and are the foreign key `new_recipes.product_id -> customer_products.id`.
- Live categories (preserved): Mango (cat-mango), Lemon (cat-lemon), Chilli (cat-chilli), Vegetable (cat-vegetable), Gongura (cat-gongura), Fruit (cat-fruit), Non-Veg (cat-non-veg), Special (cat-special).

## Live catalogue
| # | Product ID | Name | Live category | Label weight | Spice | Tangy |
|---:|---|---|---|---|---|---|
| 1 | prod-avakaya | Andhra Avakaya | Mango (cat-mango) | 500 g | Spicy | Tangy |
| 2 | prod-magaya | Magaya Pickle | Mango (cat-mango) | 500 g | Medium | Tangy |
| 3 | prod-sweet-mango | Sweet Mango Pickle | Mango (cat-mango) | 500 g | Mild | Balanced |
| 4 | prod-mango-thokku | Mango Thokku | Mango (cat-mango) | 500 g | Spicy | Tangy |
| 5 | prod-cut-mango | Cut Mango Pickle | Mango (cat-mango) | 500 g | Spicy | Tangy |
| 6 | prod-garlic-mango | Garlic Mango Pickle | Mango (cat-mango) | 500 g | Spicy | Tangy |
| 7 | prod-ripe-mango | Ripe Mango Pickle | Mango (cat-mango) | 500 g | Medium | Balanced |
| 8 | prod-mango-ginger | Mango Ginger Pickle | Mango (cat-mango) | 500 g | Spicy | Tangy |
| 9 | prod-lemon | Classic Lemon Pickle | Lemon (cat-lemon) | 500 g | Medium | Tangy |
| 10 | prod-spicy-lemon | Spicy Lemon Pickle | Lemon (cat-lemon) | 500 g | Spicy | Tangy |
| 11 | prod-sweet-lemon | Sweet Lemon Pickle | Lemon (cat-lemon) | 500 g | Mild | Balanced |
| 12 | prod-lime | Lime Pickle | Lemon (cat-lemon) | 500 g | Medium | Tangy |
| 13 | prod-orange-peel | Orange Peel Pickle | Lemon (cat-lemon) | 250 g | Medium | Tangy |
| 14 | prod-citron | Citron Pickle | Lemon (cat-lemon) | 500 g | Spicy | Tangy |
| 15 | prod-chilli | Green Chilli Pickle | Chilli (cat-chilli) | 250 g | Extra spicy | Balanced |
| 16 | prod-red-chilli | Red Chilli Pickle | Chilli (cat-chilli) | 250 g | Extra spicy | Tangy |
| 17 | prod-pandu-mirchi | Pandu Mirchi Pickle | Chilli (cat-chilli) | 250 g | Extra spicy | Tangy |
| 18 | prod-stuffed-chilli | Stuffed Chilli Pickle | Chilli (cat-chilli) | 250 g | Spicy | Tangy |
| 19 | prod-curd-chilli | Curd Chilli Pickle | Chilli (cat-chilli) | 250 g | Medium | Balanced |
| 20 | prod-tomato | Andhra Tomato Pickle | Vegetable (cat-vegetable) | 500 g | Medium | Tangy |
| 21 | prod-carrot | Carrot Pickle | Vegetable (cat-vegetable) | 500 g | Medium | Balanced |
| 22 | prod-garlic | Garlic Pickle | Vegetable (cat-vegetable) | 250 g | Spicy | Tangy |
| 23 | prod-ginger | Ginger Pickle | Vegetable (cat-vegetable) | 250 g | Spicy | Tangy |
| 24 | prod-onion | Onion Pickle | Vegetable (cat-vegetable) | 250 g | Medium | Tangy |
| 25 | prod-cucumber | Cucumber Pickle | Vegetable (cat-vegetable) | 500 g | Mild | Balanced |
| 26 | prod-mixed-veg | Mixed Vegetable Pickle | Vegetable (cat-vegetable) | 500 g | Medium | Balanced |
| 27 | prod-beetroot | Beetroot Pickle | Vegetable (cat-vegetable) | 500 g | Mild | Balanced |
| 28 | prod-radish | Radish Pickle | Vegetable (cat-vegetable) | 500 g | Medium | Tangy |
| 29 | prod-cauliflower | Cauliflower Pickle | Vegetable (cat-vegetable) | 500 g | Medium | Balanced |
| 30 | prod-gongura | Gongura Pickle | Gongura (cat-gongura) | 250 g | Spicy | Tangy |
| 31 | prod-gongura-garlic | Gongura Garlic Pickle | Gongura (cat-gongura) | 250 g | Spicy | Tangy |
| 32 | prod-gongura-mango | Gongura Mango Pickle | Gongura (cat-gongura) | 250 g | Spicy | Tangy |
| 33 | prod-curry-leaves | Curry Leaves Pickle | Gongura (cat-gongura) | 250 g | Medium | Balanced |
| 34 | prod-coriander | Coriander Pickle | Gongura (cat-gongura) | 250 g | Medium | Tangy |
| 35 | prod-mint | Mint Pickle | Gongura (cat-gongura) | 250 g | Spicy | Tangy |
| 36 | prod-tamarind | Tamarind Pickle | Gongura (cat-gongura) | 500 g | Medium | Tangy |
| 37 | prod-drumstick | Drumstick Pickle | Gongura (cat-gongura) | 250 g | Medium | Balanced |
| 38 | prod-amla | Amla Heritage Pickle | Fruit (cat-fruit) | 500 g | Mild | Tangy |
| 39 | prod-jackfruit | Jackfruit Pickle | Fruit (cat-fruit) | 500 g | Spicy | Tangy |
| 40 | prod-gooseberry | Gooseberry Pickle | Fruit (cat-fruit) | 500 g | Medium | Tangy |
| 41 | prod-indian-olive | Indian Olive Pickle | Fruit (cat-fruit) | 500 g | Medium | Tangy |
| 42 | prod-mixed-fruit | Mixed Fruit Pickle | Fruit (cat-fruit) | 500 g | Mild | Balanced |
| 43 | prod-wood-apple | Wood Apple Pickle | Fruit (cat-fruit) | 250 g | Medium | Tangy |
| 44 | prod-chicken | Chicken Pickle | Non-Veg (cat-non-veg) | 250 g | Extra spicy | Tangy |
| 45 | prod-gongura-chicken | Gongura Chicken Pickle | Non-Veg (cat-non-veg) | 250 g | Extra spicy | Tangy |
| 46 | prod-boneless-chicken | Boneless Chicken Pickle | Non-Veg (cat-non-veg) | 250 g | Spicy | Tangy |
| 47 | prod-mutton | Mutton Pickle | Non-Veg (cat-non-veg) | 250 g | Extra spicy | Tangy |
| 48 | prod-prawn | Prawn Pickle | Non-Veg (cat-non-veg) | 250 g | Spicy | Tangy |
| 49 | prod-fish | Fish Pickle | Non-Veg (cat-non-veg) | 250 g | Spicy | Tangy |
| 50 | prod-gongura-prawn | Gongura Prawn Pickle | Non-Veg (cat-non-veg) | 250 g | Extra spicy | Tangy |
| 51 | prod-usirikaya-niluva | Usirikaya Niluva Pickle | Special (cat-special) | 500 g | Medium | Tangy |
| 52 | prod-kakarakaya | Kakarakaya Pickle | Special (cat-special) | 250 g | Spicy | Tangy |
| 53 | prod-dosakaya | Dosakaya Pickle | Special (cat-special) | 500 g | Medium | Tangy |
| 54 | prod-pulihora-gongura | Pulihora Gongura Pickle | Special (cat-special) | 250 g | Spicy | Tangy |
| 55 | prod-green-mango-thokku | Green Mango Thokku | Special (cat-special) | 500 g | Medium | Balanced |
| 56 | prod-nalla-karam | Nalla Karam Pickle | Special (cat-special) | 250 g | Extra spicy | Balanced |

## Category differences vs your requested grouping (reported only; the live catalogue was NOT changed)
| Product | Live category | Your requested group |
|---|---|---|
| Sweet Mango Pickle | Mango (cat-mango) | Special Pickles |
| Drumstick Pickle | Gongura (cat-gongura) | Special Pickles |
| Usirikaya Niluva Pickle | Special (cat-special) | Fruit Pickles |
| Kakarakaya Pickle | Special (cat-special) | Vegetable Pickles |
| Dosakaya Pickle | Special (cat-special) | Vegetable Pickles |
| Pulihora Gongura Pickle | Special (cat-special) | Gongura and Leafy Pickles |
| Green Mango Thokku | Special (cat-special) | Mango Pickles |
| Nalla Karam Pickle | Special (cat-special) | Chilli Pickles |

8 of 56 products sit in a different group from your list. Live has 8 categories (Mango 8, Lemon 6, Chilli 5, Vegetable 10, Gongura 8, Fruit 6, Non-Veg 7, Special 6).
