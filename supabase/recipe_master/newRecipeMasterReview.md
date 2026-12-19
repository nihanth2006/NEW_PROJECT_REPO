# PicklePro: 56-recipe master (DRAFT for review)

Generated 2026-12-19. **Status: DRAFT. Nothing here is validated commercially and nothing has been loaded into Supabase.** All quantities are draft formulations for food-technologist trial validation. Every recipe is DRAFT, with shelf life and maturation PENDING_VALIDATION.

## How to read the quantities
- **Finished g/kg**: grams of each ingredient in 1000 g of finished product (anchored to the percentages already printed on the live customer labels).
- **Prep loss**: trim/peel/stone loss (ASSUMPTION).
- **Process loss**: evaporation / vessel loss during processing (ASSUMPTION).
- **Gross g per 1 kg**: purchase quantity needed for 1 kg finished = finished / ((1 - process loss) x (1 - prep loss)). This is the value that goes into the live `quantity_per_kg` column (in kg).
- **Scaling**: batch quantity (kg) = gross per kg x batch size, shown for 5, 10, 25, 50 and 100 kg. Scaling is linear and needs a confirmation trial at each size.

## Index
1. Andhra Avakaya (prod-avakaya, Mango, VEGETARIAN, yield 82.9%)
2. Magaya Pickle (prod-magaya, Mango, VEGETARIAN, yield 74.1%)
3. Sweet Mango Pickle (prod-sweet-mango, Mango, VEGETARIAN, yield 81.8%)
4. Mango Thokku (prod-mango-thokku, Mango, VEGETARIAN, yield 51.5%)
5. Cut Mango Pickle (prod-cut-mango, Mango, VEGETARIAN, yield 83.3%)
6. Garlic Mango Pickle (prod-garlic-mango, Mango, VEGETARIAN, yield 82%)
7. Ripe Mango Pickle (prod-ripe-mango, Mango, VEGETARIAN, yield 68.7%)
8. Mango Ginger Pickle (prod-mango-ginger, Mango, VEGETARIAN, yield 84%)
9. Classic Lemon Pickle (prod-lemon, Lemon, VEGETARIAN, yield 95.8%)
10. Spicy Lemon Pickle (prod-spicy-lemon, Lemon, VEGETARIAN, yield 96%)
11. Sweet Lemon Pickle (prod-sweet-lemon, Lemon, VEGETARIAN, yield 93.3%)
12. Lime Pickle (prod-lime, Lemon, VEGETARIAN, yield 95.7%)
13. Orange Peel Pickle (prod-orange-peel, Lemon, VEGETARIAN, yield 91.1%)
14. Citron Pickle (prod-citron, Lemon, VEGETARIAN, yield 91.5%)
15. Green Chilli Pickle (prod-chilli, Chilli, VEGETARIAN, yield 95%)
16. Red Chilli Pickle (prod-red-chilli, Chilli, VEGETARIAN, yield 90.7%)
17. Pandu Mirchi Pickle (prod-pandu-mirchi, Chilli, VEGETARIAN, yield 83.4%)
18. Stuffed Chilli Pickle (prod-stuffed-chilli, Chilli, VEGETARIAN, yield 94.9%)
19. Curd Chilli Pickle (prod-curd-chilli, Chilli, VEGETARIAN, yield 82.2%)
20. Andhra Tomato Pickle (prod-tomato, Vegetable, VEGETARIAN, yield 66.1%)
21. Carrot Pickle (prod-carrot, Vegetable, VEGETARIAN, yield 84.5%)
22. Garlic Pickle (prod-garlic, Vegetable, VEGETARIAN, yield 77%)
23. Ginger Pickle (prod-ginger, Vegetable, VEGETARIAN, yield 77.4%)
24. Onion Pickle (prod-onion, Vegetable, VEGETARIAN, yield 85.7%)
25. Cucumber Pickle (prod-cucumber, Vegetable, VEGETARIAN, yield 91.4%)
26. Mixed Vegetable Pickle (prod-mixed-veg, Vegetable, VEGETARIAN, yield 78.5%)
27. Beetroot Pickle (prod-beetroot, Vegetable, VEGETARIAN, yield 83%)
28. Radish Pickle (prod-radish, Vegetable, VEGETARIAN, yield 81.5%)
29. Cauliflower Pickle (prod-cauliflower, Vegetable, VEGETARIAN, yield 70.9%)
30. Gongura Pickle (prod-gongura, Gongura, VEGETARIAN, yield 55%)
31. Gongura Garlic Pickle (prod-gongura-garlic, Gongura, VEGETARIAN, yield 57.2%)
32. Gongura Mango Pickle (prod-gongura-mango, Gongura, VEGETARIAN, yield 59%)
33. Curry Leaves Pickle (prod-curry-leaves, Gongura, VEGETARIAN, yield 60%)
34. Coriander Pickle (prod-coriander, Gongura, VEGETARIAN, yield 56.8%)
35. Mint Pickle (prod-mint, Gongura, VEGETARIAN, yield 56.1%)
36. Tamarind Pickle (prod-tamarind, Gongura, VEGETARIAN, yield 89.9%)
37. Drumstick Pickle (prod-drumstick, Gongura, VEGETARIAN, yield 76.9%)
38. Amla Heritage Pickle (prod-amla, Fruit, VEGETARIAN, yield 83.4%)
39. Jackfruit Pickle (prod-jackfruit, Fruit, VEGETARIAN, yield 63.3%)
40. Gooseberry Pickle (prod-gooseberry, Fruit, VEGETARIAN, yield 80.6%)
41. Indian Olive Pickle (prod-indian-olive, Fruit, VEGETARIAN, yield 85.9%)
42. Mixed Fruit Pickle (prod-mixed-fruit, Fruit, VEGETARIAN, yield 84.4%)
43. Wood Apple Pickle (prod-wood-apple, Fruit, VEGETARIAN, yield 48.7%)
44. Chicken Pickle (prod-chicken, Non-Veg, NON-VEGETARIAN, yield 73.8%)
45. Gongura Chicken Pickle (prod-gongura-chicken, Non-Veg, NON-VEGETARIAN, yield 61.3%)
46. Boneless Chicken Pickle (prod-boneless-chicken, Non-Veg, NON-VEGETARIAN, yield 71%)
47. Mutton Pickle (prod-mutton, Non-Veg, NON-VEGETARIAN, yield 70%)
48. Prawn Pickle (prod-prawn, Non-Veg, NON-VEGETARIAN, yield 72.2%)
49. Fish Pickle (prod-fish, Non-Veg, NON-VEGETARIAN, yield 70%)
50. Gongura Prawn Pickle (prod-gongura-prawn, Non-Veg, NON-VEGETARIAN, yield 61.3%)
51. Usirikaya Niluva Pickle (prod-usirikaya-niluva, Special, VEGETARIAN, yield 82.3%)
52. Kakarakaya Pickle (prod-kakarakaya, Special, VEGETARIAN, yield 78.4%)
53. Dosakaya Pickle (prod-dosakaya, Special, VEGETARIAN, yield 84.5%)
54. Pulihora Gongura Pickle (prod-pulihora-gongura, Special, VEGETARIAN, yield 53.8%)
55. Green Mango Thokku (prod-green-mango-thokku, Special, VEGETARIAN, yield 52.6%)
56. Nalla Karam Pickle (prod-nalla-karam, Special, VEGETARIAN, yield 90.4%)


## Detailed recipes (one file per live category)
- [Mango (8 recipes)](./newRecipeMasterReview_Mango.md)
- [Lemon (6 recipes)](./newRecipeMasterReview_Lemon.md)
- [Chilli (5 recipes)](./newRecipeMasterReview_Chilli.md)
- [Vegetable (10 recipes)](./newRecipeMasterReview_Vegetable.md)
- [Gongura (8 recipes)](./newRecipeMasterReview_Gongura.md)
- [Fruit (6 recipes)](./newRecipeMasterReview_Fruit.md)
- [Non-Veg (7 recipes)](./newRecipeMasterReview_NonVeg.md)
- [Special (6 recipes)](./newRecipeMasterReview_Special.md)

## Summary of all 56 recipes (gross purchase quantity per 1 kg finished)
| # | Product | Live category | Class | Main ingredient(s) (gross g) | Oil in jar (g) | Gross total (g) | Yield % | Process family |
|---:|---|---|---|---|---:|---:|---:|---|
| 1 | Andhra Avakaya | Mango | Veg | Raw Mango 826.7 | 180 | 1206.7 | 82.9 | Oil-cured raw mango pickle (no cooking) |
| 2 | Magaya Pickle | Mango | Veg | Raw Mango 1000 | 110 | 1350 | 74.1 | Oil-cured raw mango pickle (no cooking) |
| 3 | Sweet Mango Pickle | Mango | Veg | Raw Mango 771.9 | 0 | 1221.9 | 81.8 | Jaggery-sweetened fruit pickle |
| 4 | Mango Thokku | Mango | Veg | Raw Mango 1619 | 140 | 1943.3 | 51.5 | Cooked grated-mango thokku (paste) |
| 5 | Cut Mango Pickle | Mango | Veg | Raw Mango 800 | 170 | 1200 | 83.3 | Oil-cured raw mango pickle (no cooking) |
| 6 | Garlic Mango Pickle | Mango | Veg | Raw Mango 773.3 | 150 | 1219.8 | 82 | Oil-cured raw mango pickle (no cooking) |
| 7 | Ripe Mango Pickle | Mango | Veg | Ripe Mango 1052.6 | 120 | 1456.3 | 68.7 | Jaggery-sweetened fruit pickle |
| 8 | Mango Ginger Pickle | Mango | Veg | Raw Mango 600; Mango Ginger 340.9 | 130 | 1190.9 | 84 | Oil-cured raw mango pickle (no cooking) |
| 9 | Classic Lemon Pickle | Lemon | Veg | Lemon 723.4 | 110 | 1043.4 | 95.8 | Salt-cured citrus pickle (no cooking) |
| 10 | Spicy Lemon Pickle | Lemon | Veg | Lemon 691.5 | 40 | 1041.5 | 96 | Salt-cured citrus pickle (no cooking) |
| 11 | Sweet Lemon Pickle | Lemon | Veg | Lemon 671.9 | 0 | 1071.9 | 93.3 | Jaggery-sweetened fruit pickle |
| 12 | Lime Pickle | Lemon | Veg | Lime 744.7 | 0 | 1044.7 | 95.7 | Salt-cured citrus pickle (no cooking) |
| 13 | Orange Peel Pickle | Lemon | Veg | Orange Peel 629.3 | 70 | 1097.7 | 91.1 | Jaggery-sweetened fruit pickle |
| 14 | Citron Pickle | Lemon | Veg | Citron 772.7 | 70 | 1092.7 | 91.5 | Salt-cured citrus pickle (no cooking) |
| 15 | Green Chilli Pickle | Chilli | Veg | Green Chilli 652.2 | 0 | 1052.2 | 95 | Fresh chilli pickle (acid-cured, uncooked) |
| 16 | Red Chilli Pickle | Chilli | Veg | Red Chilli (Fresh) 629.4 | 130 | 1102.8 | 90.7 | Red chilli and tamarind pickle |
| 17 | Pandu Mirchi Pickle | Chilli | Veg | Ripe Red Chilli 686.5 | 80 | 1198.6 | 83.4 | Red chilli and tamarind pickle |
| 18 | Stuffed Chilli Pickle | Chilli | Veg | Green Chilli 673.9 | 110 | 1053.9 | 94.9 | Fresh chilli pickle (acid-cured, uncooked) |
| 19 | Curd Chilli Pickle | Chilli | Veg | Green Chilli 716.1 | 150 | 1216.1 | 82.2 | Buttermilk-soaked chilli pickle |
| 20 | Andhra Tomato Pickle | Vegetable | Veg | Tomato 1122.8 | 140 | 1513 | 66.1 | Cooked tomato pickle |
| 21 | Carrot Pickle | Vegetable | Veg | Carrot 883.8 | 120 | 1183.8 | 84.5 | Oil-cured vegetable pickle |
| 22 | Garlic Pickle | Vegetable | Veg | Garlic Cloves 1038.1 | 100 | 1298 | 77 | Cooked tamarind/aromatic pickle |
| 23 | Ginger Pickle | Vegetable | Veg | Ginger 784.3 | 70 | 1292.2 | 77.4 | Cooked tamarind/aromatic pickle |
| 24 | Onion Pickle | Vegetable | Veg | Baby Shallots 866.9 | 75 | 1166.9 | 85.7 | Vinegar-acidified vegetable pickle |
| 25 | Cucumber Pickle | Vegetable | Veg | Cucumber 806.3; Dill 37.5 | 0 | 1093.8 | 91.4 | Vinegar-acidified vegetable pickle |
| 26 | Mixed Vegetable Pickle | Vegetable | Veg | Carrot 315.7; Cauliflower 396.8; Turnip 261.4 | 130 | 1273.9 | 78.5 | Oil-cured vegetable pickle |
| 27 | Beetroot Pickle | Vegetable | Veg | Beetroot 924.3 | 80 | 1204.3 | 83 | Vinegar-acidified vegetable pickle |
| 28 | Radish Pickle | Vegetable | Veg | White Radish 967.3 | 80 | 1227.3 | 81.5 | Oil-cured vegetable pickle |
| 29 | Cauliflower Pickle | Vegetable | Veg | Cauliflower 1111.1 | 130 | 1411.1 | 70.9 | Oil-cured vegetable pickle |
| 30 | Gongura Pickle | Gongura | Veg | Gongura Leaves (Red-stem) 1372.6 | 190 | 1819.2 | 55 | Leafy pickle (sauteed leaf paste) |
| 31 | Gongura Garlic Pickle | Gongura | Veg | Gongura Leaves (Red-stem) 1183.6 | 150 | 1749.6 | 57.2 | Leafy pickle (sauteed leaf paste) |
| 32 | Gongura Mango Pickle | Gongura | Veg | Gongura Leaves (Red-stem) 946.9; Raw Mango 444.4 | 160 | 1696.2 | 59 | Leafy pickle (sauteed leaf paste) |
| 33 | Curry Leaves Pickle | Gongura | Veg | Curry Leaves 1098.9; Roasted Chana Dal 100 | 120 | 1666.9 | 60 | Leafy pickle (sauteed leaf paste) |
| 34 | Coriander Pickle | Gongura | Veg | Coriander Leaves 1318.7; Green Chilli 120.8 | 110 | 1761.3 | 56.8 | Leafy pickle (sauteed leaf paste) |
| 35 | Mint Pickle | Gongura | Veg | Mint Leaves 1318.7; Green Chilli 96.6 | 120 | 1781.9 | 56.1 | Leafy pickle (sauteed leaf paste) |
| 36 | Tamarind Pickle | Gongura | Veg | Tamarind Pulp (seedless) 760.2 | 70 | 1112.4 | 89.9 | Cooked tamarind/aromatic pickle |
| 37 | Drumstick Pickle | Gongura | Veg | Drumstick Pods 830.4 | 0 | 1300.9 | 76.9 | Cooked tamarind/aromatic pickle |
| 38 | Amla Heritage Pickle | Fruit | Veg | Indian Gooseberry (Amla) 849.7 | 160 | 1199.7 | 83.4 | Fruit pickle, pre-cooked and oil/salt cured |
| 39 | Jackfruit Pickle | Fruit | Veg | Raw Jackfruit 1259.3 | 130 | 1579.3 | 63.3 | Fruit pickle, pre-cooked and oil/salt cured |
| 40 | Gooseberry Pickle | Fruit | Veg | Indian Gooseberry (Amla) 980.4; Green Chilli 60.4 | 0 | 1240.8 | 80.6 | Fruit pickle, pre-cooked and oil/salt cured |
| 41 | Indian Olive Pickle | Fruit | Veg | Indian Olive 864.2 | 120 | 1164.2 | 85.9 | Fruit pickle, pre-cooked and oil/salt cured |
| 42 | Mixed Fruit Pickle | Fruit | Veg | Raw Mango 350.8; Indian Gooseberry (Amla) 247.7; Hog Plum 185.8; Jaggery 270 | 0 | 1184.3 | 84.4 | Jaggery-sweetened fruit pickle |
| 43 | Wood Apple Pickle | Fruit | Veg | Wood Apple (Pulp, from whole fruit) 1699.3 | 130 | 2053.3 | 48.7 | Cooked tamarind/aromatic pickle |
| 44 | Chicken Pickle | Non-Veg | Non-veg | Chicken with Bone 977.4 | 180 | 1354.2 | 73.8 | Non-vegetarian pickle (meat/seafood, cooked) |
| 45 | Gongura Chicken Pickle | Non-Veg | Non-veg | Chicken with Bone 827.1; Gongura Leaves (Red-stem) 591.7 | 110 | 1631.4 | 61.3 | Non-vegetarian pickle (meat/seafood, cooked) |
| 46 | Boneless Chicken Pickle | Non-Veg | Non-veg | Boneless Chicken 1087 | 140 | 1407.5 | 71 | Non-vegetarian pickle (meat/seafood, cooked) |
| 47 | Mutton Pickle | Non-Veg | Non-veg | Mutton 1055.1 | 170 | 1429.4 | 70 | Non-vegetarian pickle (meat/seafood, cooked) |
| 48 | Prawn Pickle | Non-Veg | Non-veg | Sea Prawns (peeled, deveined) 977.5 | 150 | 1385.5 | 72.2 | Non-vegetarian pickle (meat/seafood, cooked) |
| 49 | Fish Pickle | Non-Veg | Non-veg | Boneless Fish 1031.7 | 150 | 1428 | 70 | Non-vegetarian pickle (meat/seafood, cooked) |
| 50 | Gongura Prawn Pickle | Non-Veg | Non-veg | Sea Prawns (peeled, deveined) 827.1; Gongura Leaves (Red-stem) 591.7 | 110 | 1631.4 | 61.3 | Non-vegetarian pickle (meat/seafood, cooked) |
| 51 | Usirikaya Niluva Pickle | Special | Veg | Indian Gooseberry (Amla) 915 | 95 | 1215 | 82.3 | Fruit pickle, pre-cooked and oil/salt cured |
| 52 | Kakarakaya Pickle | Special | Veg | Bitter Gourd 802.1 | 100 | 1275.7 | 78.4 | Cooked tamarind/aromatic pickle |
| 53 | Dosakaya Pickle | Special | Veg | Yellow Cucumber (Dosakaya) 883.8 | 115 | 1183.8 | 84.5 | Oil-cured vegetable pickle |
| 54 | Pulihora Gongura Pickle | Special | Veg | Gongura Leaves (Red-stem) 1420.1; Curry Leaves 54.9 | 150 | 1857.8 | 53.8 | Leafy pickle (sauteed leaf paste) |
| 55 | Green Mango Thokku | Special | Veg | Raw Mango 1547.6 | 100 | 1900.7 | 52.6 | Cooked grated-mango thokku (paste) |
| 56 | Nalla Karam Pickle | Special | Veg | Roasted Urad Dal 255.1 | 210 | 1106.7 | 90.4 | Roasted dal-chilli karam pickle (paste) |
