# Applied live migration names (new_recipe_master)

The repo files in this folder were applied to the live Supabase project in smaller pieces,
because the MCP migration call has a payload limit. The SQL is identical; only the splitting differs.

| Repo file | Applied live as |
|---|---|
| ../new_recipe_master_01_schema.sql | new_recipe_master_01_schema |
| ../new_recipe_master_02_seed.sql (ingredient-master part) | new_recipe_master_02a_ingredient_master_seed |
| new_recipe_master_02b_seed_dictionary.sql | new_recipe_master_02b_seed_dictionary |
| new_recipe_master_02c_01_templates.sql | 02c_01a, 02c_01b |
| new_recipe_master_02c_02_templates.sql | 02c_02a, 02c_02b |
| new_recipe_master_02c_03_templates.sql | 02c_03a, 02c_03b, 02c_03c |
| new_recipe_master_02c_04_templates.sql | 02c_04a, 02c_04b, 02c_04c |
| new_recipe_master_02c_05_templates.sql | 02c_05 |
| new_recipe_master_02z_drop_seed_dictionary.sql | new_recipe_master_02z_drop_seed_dictionary |

Verification: per-template and global md5 of live data equals the shadow database loaded from these files
(56 templates, 338 ingredients, 71 ingredient-master rows, 0 recipes).
