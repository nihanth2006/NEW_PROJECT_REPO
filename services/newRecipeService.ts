// Recipe types shared by the manufacturer recipe screens. The former in-memory mock recipe
// generator (56 invented recipes) has been removed; recipes come from new_recipes.

export interface RecipeIngredient {
  id: string;
  name: string;
  category: 'Meat' | 'Vegetable' | 'Oil' | 'Spice' | 'Seasoning' | 'Preservative';
  quantity: number;
  unit: 'kg' | 'g' | 'L' | 'ml';
  qualityGrade: string;
  specification: string;
  mandatory: boolean;
  allergenInfo: string;
  oilType?: string; // e.g. Groundnut oil, Sesame oil
}

export interface RecipeVersion {
  versionNumber: string; // e.g. '1.0'
  recipeName: string;
  ingredients: RecipeIngredient[];
  preparationInstructions: string[];
  preservationRequirements: {
    method: string;
    durationDays: number | null;
    storageConditions: string;
    shelfLifeMonths: number | null;
  };
  // null = not recorded in the database. Never a placeholder zero.
  expectedYieldKg: number | null;
  batchSizeKg: number | null;
  preparationDurationHours: number | null;
  status: 'Draft' | 'Pending Approval' | 'Approved' | 'Active' | 'Archived' | 'Rejected';
  createdBy: string;
  createdDate: string;
  modificationReason: string;
  approvedBy?: string;
  approvalDate?: string;
}

export interface PickleRecipeRecord {
  productId: string;
  pickleName: string;
  category: string;
  recipeId: string;
  currentVersion: string;
  versions: RecipeVersion[];
  hasRecipe: boolean;
}
