# Food technologist review checklist

Complete one column per recipe family. No recipe may move to PENDING_VERIFICATION until its family items are signed off.

## Per family
| Family | Recipes | Items to validate |
|---|---|---|
| Oil-cured raw mango pickle (no cooking) | Andhra Avakaya, Magaya Pickle, Cut Mango Pickle, Garlic Mango Pickle, Mango Ginger Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Jaggery-sweetened fruit pickle | Sweet Mango Pickle, Ripe Mango Pickle, Sweet Lemon Pickle, Orange Peel Pickle, Mixed Fruit Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Cooked grated-mango thokku (paste) | Mango Thokku, Green Mango Thokku | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Salt-cured citrus pickle (no cooking) | Classic Lemon Pickle, Spicy Lemon Pickle, Lime Pickle, Citron Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Fresh chilli pickle (acid-cured, uncooked) | Green Chilli Pickle, Stuffed Chilli Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Red chilli and tamarind pickle | Red Chilli Pickle, Pandu Mirchi Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Buttermilk-soaked chilli pickle | Curd Chilli Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Cooked tomato pickle | Andhra Tomato Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Oil-cured vegetable pickle | Carrot Pickle, Mixed Vegetable Pickle, Radish Pickle, Cauliflower Pickle, Dosakaya Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Cooked tamarind/aromatic pickle | Garlic Pickle, Ginger Pickle, Tamarind Pickle, Drumstick Pickle, Wood Apple Pickle, Kakarakaya Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Vinegar-acidified vegetable pickle | Onion Pickle, Cucumber Pickle, Beetroot Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Leafy pickle (sauteed leaf paste) | Gongura Pickle, Gongura Garlic Pickle, Gongura Mango Pickle, Curry Leaves Pickle, Coriander Pickle, Mint Pickle, Pulihora Gongura Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Fruit pickle, pre-cooked and oil/salt cured | Amla Heritage Pickle, Jackfruit Pickle, Gooseberry Pickle, Indian Olive Pickle, Usirikaya Niluva Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |
| Non-vegetarian pickle (meat/seafood, cooked) | Chicken Pickle, Gongura Chicken Pickle, Boneless Chicken Pickle, Mutton Pickle, Prawn Pickle, Fish Pickle, Gongura Prawn Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; thermal lethality (core temp x hold), cooling curve, microbiology release criteria; headspace and closure; shelf life (stability study) |
| Roasted dal-chilli karam pickle (paste) | Nalla Karam Pickle | preparation/process loss yields; evaporation/process loss; salt level and curing time; final pH / acidity target; water activity target; cook/cure endpoint; headspace and closure; shelf life (stability study) |

## Cross-cutting items
- Confirm oil type for products whose label says only "Oil" (Spicy Lemon, Citron, Onion).
- Confirm the spice list for Mixed Vegetable and Mixed Fruit (label says "Spices").
- Garlic/ginger-in-oil products: acidification and botulism control.
- Obtain supplier allergen declarations for asafoetida and garam masala.
- Curd Chilli: label does not declare milk (buttermilk).
- Confirm density values for oil/vinegar/juice conversions with supplier COAs.
- Confirm each recipe against FSSAI product standards and labelling rules.
- Set numeric QC limits (pH, a_w, salt, FFA/peroxide, micro) that this draft leaves PENDING VALIDATION.

## Per-product flags
- prod-stuffed-chilli: LABEL IMPACT: "Salt (Iodised/Non-iodised, food grade)" is in the recipe but not in the live ingredient list
- prod-curd-chilli: ALLERGEN GAP: recipe contains milk but live label says "Contains Mustard."
- prod-tomato: LABEL IMPACT: "Mustard Seeds" is in the recipe but not in the live ingredient list
- prod-wood-apple: allergen status unverified: asafoetida may carry gluten (wheat/rice flour carrier)
- prod-boneless-chicken: allergen status unverified: garam masala blend composition unknown
