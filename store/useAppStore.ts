import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  INITIAL_AUDIT_LOGS,
  INITIAL_BATCHES,
  INITIAL_CHAT_MESSAGES,
  INITIAL_CONVERSATIONS,
  INITIAL_CUSTOMER_COMPLAINTS,
  INITIAL_CUSTOMER_ORDERS,
  INITIAL_CUSTOMER_PRODUCTS,
  INITIAL_FINISHED_GOODS,
  INITIAL_INVOICES,
  INITIAL_MANUFACTURER_COMPLAINTS,
  INITIAL_NOTIFICATIONS,
  INITIAL_QUALITY_RECORDS,
  INITIAL_QUOTATIONS,
  INITIAL_RETURNS,
  INITIAL_SHIPMENTS,
  INITIAL_SUPPLIER_COMPARISON,
  INITIAL_SUPPLIER_INGREDIENTS,
  INITIAL_SUPPLIER_ORDERS,
  INITIAL_TASTE_PROFILE,
  INITIAL_TASTE_FEEDBACK,
  IMAGES,
} from '@/data/mock/pickleData';
import { ComboOffer, createComboCartItem } from '@/data/mock/comboOffers';
import { b2bSupabaseRepository } from '@/data/repositories/b2bSupabaseRepository';
import {
  applyI18nLanguage,
  persistLanguageLocally,
  syncLanguagePreferenceToUserMetadata,
} from '@/lib/i18n';
import {
  CustomerAuthUser,
  customerSupabaseRepository,
} from '@/data/repositories/customerSupabaseRepository';
import { manufacturerSupabaseRepository } from '@/data/repositories/manufacturerSupabaseRepository';
import { parseTasteProfile } from '@/services/tasteMatcher';
import {
  evaluateFposForRequirement,
  matchListingToOpenRequests,
} from '@/services/fpoRankingEngine';
import {
  dedupeById,
  mergeNotificationsWithProcurement,
  validateProcurementRequirementInput,
} from '@/services/procurementWorkflow';
import {
  INITIAL_MANUFACTURER_INVENTORY_LOTS,
  INITIAL_PICKLE_RECIPES,
  INITIAL_PLANT_EMPLOYEES,
  createInitialBatchDraft,
} from '@/data/mock/productionSeed';
import {
  addDaysToIsoDate,
  allocateFefoDeductions,
  buildInitialDateHistory,
  buildScaledAllocations,
  calculateExpectedCuringCompletion,
  calculatePackagedKgFromLines,
  computeBatchReconciliation,
  computeCuringMetrics,
  createTimelineEvent,
  deriveBatchDatesFromPackaging,
  estimatePlannedJars,
  evaluateBatchReleaseReadiness,
  evaluateLotEligibility,
  formatQtyWithUnit,
  getRemainingJarsInLot,
  getSellableLotsForProductSize,
  getTodayIsoDate,
  isAuthorizedQaApprover,
  parseJarGrams,
  roundQty,
} from '@/services/productionBatchEngine';
import { computeNotebookSummary } from '@/services/notebookExcelService';
import { computeNotebookFingerprint } from '@/services/demandForecastingEngine';
import {
  AppNotification,
  AuditLogEntry,
  BatchCreationDraft,
  BatchDateHistoryEntry,
  BatchMaterialReturn,
  BatchPackagingLine,
  BatchPackagingPlan,
  BatchProcessStage,
  BatchQualityCheckItem,
  BatchReconciliationRecord,
  BatchReleaseDecision,
  BatchReleaseDecisionRecord,
  BatchStatusHistoryEntry,
  CartItem,
  CategoryRecord,
  ChatMessage,
  ComplaintRecord,
  Conversation,
  CustomerOrder,
  CustomerProduct,
  CuringObservationEntry,
  FinishedBatchInventoryLot,
  FinishedGoodSku,
  FinishedInventoryLotStatus,
  FpoMarketplaceQuote,
  FpoProductListing,
  FpoRankingResult,
  FpoRequestRecipient,
  InvoiceRecord,
  LanguageCode,
  ManufacturerAuditLog,
  ManufacturerBankDetails,
  ManufacturerComplaint,
  ManufacturerDocument,
  ManufacturerInventoryLot,
  ManufacturerListingMatch,
  ManufacturerProduct,
  ManufacturerProfile,
  NotebookApprovalEvent,
  NotebookApprovalStatus,
  NotebookDigitizationRecord,
  PickleRecipe,
  PlantEmployee,
  ProcurementNotification,
  ProcurementRequirement,
  ProductionBatch,
  QualityCheckApprovalStatus,
  QualityCheckResultStatus,
  QualityRecord,
  QuotationRequest,
  RegisteredFpoRecord,
  ReturnRequest,
  Role,
  ShipmentTracking,
  SplitAllocationPlan,
  SupplierComparisonItem,
  SupplierIngredient,
  SupplierOrder,
  SupplierProfile,
  TasteProfile,
  DeliveryAddress,
  TasteFeedbackSubmission,
  InvestigationStatus,
  TasteComplaintCategory,
  WholesaleShopProspect,
  RepackagingJob,
  WholesaleOffer,
  WholesaleOrder,
  ShopOwnerProfile,
  ManufacturerOutletShop,
  OutletStockOffer,
  OutletShopRequest,
  OutletOrder,
  OutletOrderStatus,
} from '@/types';
import {
  INITIAL_WHOLESALE_SHOPS,
  INITIAL_REPACKAGING_JOBS,
  INITIAL_WHOLESALE_OFFERS,
  INITIAL_WHOLESALE_ORDERS,
} from '@/data/mock/slowStockSeed';

interface AppState {
  _hasHydrated: boolean;
  authSessionStatus: 'idle' | 'hydrating' | 'authenticated' | 'unauthenticated';
  role: Role;
  authorizedRoles: Role[];
  language: LanguageCode;
  hasCompletedOnboarding: boolean;
  isAuthenticated: boolean;
  customerUser: CustomerAuthUser | null;
  supplierProfile: SupplierProfile | null;
  passwordRecoveryActive: boolean;
  toastMessage: string | null;

  // Customer
  categories: CategoryRecord[];
  customerProducts: CustomerProduct[];
  cart: CartItem[];
  wishlistIds: string[];
  customerOrders: CustomerOrder[];
  returns: ReturnRequest[];
  customerComplaints: ComplaintRecord[];
  tasteFeedbacks: TasteFeedbackSubmission[];
  tasteProfile: TasteProfile;
  selectedAddress: string;
  addresses: DeliveryAddress[];
  promoCode: string;
  exploreCarouselIndex: number;
  stockAlertProductIds: string[];
  localAvailabilityOverrides: Record<string, { isAvailable: boolean; manualOutOfStock: boolean }>;

  // Supplier
  supplierIngredients: SupplierIngredient[];
  quotations: QuotationRequest[];
  supplierOrders: SupplierOrder[];
  shipments: ShipmentTracking[];
  qualityRecords: QualityRecord[];
  invoices: InvoiceRecord[];

  // Manufacturer
  batches: ProductionBatch[];
  pickleRecipes: PickleRecipe[];
  inventoryLots: ManufacturerInventoryLot[];
  plantEmployees: PlantEmployee[];
  activePlantStaffId: string;
  batchCreationDraft: BatchCreationDraft | null;
  finishedGoods: FinishedGoodSku[];
  finishedInventoryLots: FinishedBatchInventoryLot[];
  releaseLocks: Record<string, boolean>;
  supplierComparisons: SupplierComparisonItem[];
  procurementRequests: ProcurementRequirement[];
  registeredFpos: RegisteredFpoRecord[];
  fpoRankingsByRequest: Record<string, FpoRankingResult[]>;
  fpoDataError: string | null;
  fpoMigrationPending: boolean;
  fpoLoading: boolean;
  manufacturerComplaints: ManufacturerComplaint[];
  auditLogs: AuditLogEntry[];
  manufacturerProfile: ManufacturerProfile | null;
  manufacturerBankDetails: ManufacturerBankDetails | null;
  manufacturerDocuments: ManufacturerDocument[];
  manufacturerProducts: ManufacturerProduct[];
  manufacturerOnboardingAuditLogs: ManufacturerAuditLog[];
  digitizedNotebooks: NotebookDigitizationRecord[];
  wholesaleShops: WholesaleShopProspect[];
  repackagingJobs: RepackagingJob[];
  wholesaleOffers: WholesaleOffer[];
  wholesaleOrders: WholesaleOrder[];
  shopProfile: ShopOwnerProfile | null;
  outletShops: ManufacturerOutletShop[];
  outletOffers: OutletStockOffer[];
  outletRequests: OutletShopRequest[];
  outletOrders: OutletOrder[];

  // Two-Way Marketplace
  myFpoListings: FpoProductListing[];
  marketplaceListings: FpoProductListing[];
  incomingRequests: FpoRequestRecipient[];
  listingMatches: ManufacturerListingMatch[];
  fpoQuotes: FpoMarketplaceQuote[];
  procurementNotifications: ProcurementNotification[];
  marketplaceLoading: boolean;
  marketplaceDataError: string | null;
  marketplaceMigrationPending: boolean;

  // Shared
  notifications: AppNotification[];
  conversations: Conversation[];
  chatMessages: ChatMessage[];
  activeConversationId: string;

  // Actions
  setHasHydrated: (hydrated: boolean) => void;
  setAuthSessionStatus: (status: 'idle' | 'hydrating' | 'authenticated' | 'unauthenticated') => void;
  setRole: (role: Role) => void;
  setLanguage: (lang: LanguageCode) => void;
  completeOnboarding: () => void;
  signIn: (role: Role) => void;
  signOut: () => void;
  clearLocalAuthSession: () => void;
  setReturns: (returns: ReturnRequest[]) => void;
  setCustomerUser: (user: CustomerAuthUser | null) => void;
  updateCustomerAvatarUrl: (avatarUrl: string | null) => Promise<void>;
  setAuthorizedRoles: (roles: Role[]) => void;
  setSupplierProfile: (profile: SupplierProfile | null) => void;
  setManufacturerProfile: (profile: ManufacturerProfile | null) => void;
  setPasswordRecoveryActive: (active: boolean) => void;
  hydrateCustomerFromSupabase: () => Promise<void>;
  hydrateManufacturerFromSupabase: () => Promise<void>;
  hydrateB2BFromSupabase: () => Promise<void>;
  upsertManufacturerProduct: (input: {
    id?: string;
    name: string;
    category: string;
    packagingSizes: string[];
    shelfLife: string;
    sellingPrice: number;
    isActive: boolean;
    imageUrl: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  deleteManufacturerProduct: (productId: string) => Promise<{ ok: boolean; error?: string }>;
  showToast: (message: string) => void;
  clearToast: () => void;

  // Customer actions
  setExploreCarouselIndex: (index: number) => void;
  addToCart: (product: CustomerProduct, sizeLabel?: string, unitPrice?: number, quantity?: number) => void;
  addComboToCart: (offer: ComboOffer, products: CustomerProduct[]) => void;
  updateCartQty: (productId: string, sizeLabel: string, delta: number) => void;
  removeFromCart: (productId: string, sizeLabel: string) => void;
  applyPromoCode: (code: string) => boolean;
  clearPromoCode: () => void;
  setAddress: (address: string) => void;
  addAddress: (addr: Omit<DeliveryAddress, 'id'>) => void;
  updateAddress: (id: string, patch: Partial<DeliveryAddress>) => void;
  deleteAddress: (id: string) => void;
  setDefaultAddress: (id: string) => void;
  toggleWishlist: (productId: string) => void;
  setProductAvailabilityLocal: (
    productId: string,
    isAvailable: boolean,
    manualOutOfStock?: boolean,
    isLocalDemoOverride?: boolean
  ) => void;
  syncLiveProductAvailability: (updates: Array<{ id: string; isAvailable: boolean; manualOutOfStock?: boolean }>) => void;
  setStockAlertProductIds: (ids: string[]) => void;
  addStockAlertProductId: (productId: string) => void;
  removeStockAlertProductId: (productId: string) => void;
  saveTasteProfile: (profile: TasteProfile) => Promise<{ ok: boolean; error?: string }>;
  placeCustomerOrder: (paymentMethod: string) => CustomerOrder | null;
  cancelCustomerOrder: (orderId: string) => void;
  advanceCustomerOrderStep: (orderId: string) => void;
  submitReturnRequest: (req: Omit<ReturnRequest, 'id' | 'status' | 'createdAt'>) => ReturnRequest;
  submitCustomerComplaint: (c: Omit<ComplaintRecord, 'id' | 'status' | 'createdAt'>) => ComplaintRecord;
  submitTasteFeedback: (feedback: Omit<TasteFeedbackSubmission, 'id' | 'createdAt' | 'investigationStatus' | 'categories'> & { categories?: TasteFeedbackSubmission['categories'] }) => TasteFeedbackSubmission;
  updateTasteInvestigationStatus: (id: string, status: InvestigationStatus, assignedOwner?: string, findings?: string, possibleCauses?: string[], correctiveActions?: string[]) => void;
  addTasteInternalNote: (id: string, author: string, note: string) => void;

  // Supplier actions

  // Manufacturer actions
  saveDigitizedNotebookRecord: (
    input: Omit<
      NotebookDigitizationRecord,
      | 'id'
      | 'createdAt'
      | 'calculatedTotalQty'
      | 'calculatedTotalSales'
      | 'approvalStatus'
      | 'approvalHistory'
      | 'sourceFingerprint'
    > & {
      approveImmediately?: boolean;
      approvalNote?: string;
    }
  ) => NotebookDigitizationRecord;
  updateNotebookApprovalStatus: (
    recordId: string,
    status: NotebookApprovalStatus,
    note?: string
  ) => { ok: boolean; error?: string };
  prefillBatchDraftFromForecast: (params: {
    productId: string;
    recipeId: string;
    recommendedKg: number;
    forecastSummaryNote: string;
  }) => { ok: boolean; error?: string };
  updateComplaintSeverity: (id: string, severity: ManufacturerComplaint['severity'], category?: string) => void;

  // Two-Way Marketplace actions
  loadMarketplaceData: () => Promise<void>;
  publishFpoListingAction: (
    listing: Omit<
      FpoProductListing,
      'id' | 'fpoId' | 'fpoName' | 'reservedQuantity' | 'status' | 'createdAt' | 'updatedAt'
    > & { id?: string; fallbackImage?: string }
  ) => Promise<{ ok: boolean; listing?: FpoProductListing; notifiedCount: number; error?: string }>;

  // Slow Stock & Redistribution actions
  addWholesaleShop: (shop: Omit<WholesaleShopProspect, 'id' | 'contactHistory'>) => WholesaleShopProspect;
  updateWholesaleShop: (id: string, patch: Partial<WholesaleShopProspect>) => void;
  addWholesaleShopContactNote: (shopId: string, actor: string, action: string, note: string) => void;
  executeRepackagingJob: (job: Omit<RepackagingJob, 'id' | 'createdAt'>) => RepackagingJob;
  createWholesaleOffer: (offer: Omit<WholesaleOffer, 'id' | 'createdAt'>) => WholesaleOffer;
  updateWholesaleOfferStatus: (offerId: string, status: WholesaleOffer['status']) => void;
  createWholesaleOrderFromOffer: (offerId: string, agreedPrice: number, paymentTerms: string) => WholesaleOrder;
  updateWholesaleOrderStatus: (orderId: string, status: WholesaleOrder['status']) => void;

  saveShopProfile: (profile: ShopOwnerProfile) => void;
  addOutletShop: (shop: ManufacturerOutletShop) => void;
  createOutletOffer: (offer: OutletStockOffer) => void;
  createOutletRequest: (req: OutletShopRequest) => void;
  respondOutletRequest: (id: string, status: OutletShopRequest['status'], revised?: Partial<OutletShopRequest>) => void;
  convertOutletRequestToOrder: (requestId: string) => OutletOrder | null;
  updateOutletOrderStatus: (orderId: string, status: OutletOrderStatus) => void;

  // Shared actions
  setActiveConversation: (id: string) => void;
  sendChatMessage: (conversationId: string, text: string, attachment?: Partial<ChatMessage>) => void;
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: (role: Role) => void;
  resetDemoData: () => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      _hasHydrated: false,
      authSessionStatus: 'idle',
      role: 'customer',
      authorizedRoles: [],
      language: 'en',
      hasCompletedOnboarding: false,
      isAuthenticated: false,
      customerUser: null,
      supplierProfile: null,
      passwordRecoveryActive: false,
      toastMessage: null,

      categories: [],
      customerProducts: INITIAL_CUSTOMER_PRODUCTS,
      cart: [
        {
          productId: 'prod-avakaya',
          name: 'Andhra Avakaya',
          maker: 'Amma’s Pantry · Andhra Pradesh',
          sizeLabel: '500 g',
          unitPrice: 249,
          quantity: 1,
          image: IMAGES.pickle,
        },
        {
          productId: 'prod-lemon',
          name: 'Classic Lemon Pickle',
          maker: 'Sri Lakshmi Foods · Telangana',
          sizeLabel: '500 g',
          unitPrice: 199,
          quantity: 1,
          image: IMAGES.pickleJar,
        },
      ],
      wishlistIds: ['prod-avakaya', 'prod-gongura', 'prod-amla'],
      customerOrders: INITIAL_CUSTOMER_ORDERS,
      returns: INITIAL_RETURNS,
      customerComplaints: INITIAL_CUSTOMER_COMPLAINTS,
      tasteFeedbacks: INITIAL_TASTE_FEEDBACK,
      tasteProfile: INITIAL_TASTE_PROFILE,
      selectedAddress: 'Road No. 12, Banjara Hills, Hyderabad 500034',
      addresses: [
        { id: 'addr-1', label: 'Home', line1: 'Road No. 12, Banjara Hills', line2: 'Hyderabad, Telangana 500034', isDefault: true },
        { id: 'addr-2', label: 'Work', line1: 'HITEC City, Cyber Towers Floor 4', line2: 'Madhapur, Hyderabad 500081', isDefault: false },
        { id: 'addr-3', label: 'Friend', line1: 'Jubilee Hills Check Post', line2: 'Hyderabad, Telangana 500033', isDefault: false },
      ],
      promoCode: '',
      exploreCarouselIndex: 0,
      stockAlertProductIds: [],
      localAvailabilityOverrides: {},

      supplierIngredients: INITIAL_SUPPLIER_INGREDIENTS,
      quotations: INITIAL_QUOTATIONS,
      supplierOrders: INITIAL_SUPPLIER_ORDERS,
      shipments: INITIAL_SHIPMENTS,
      qualityRecords: INITIAL_QUALITY_RECORDS,
      invoices: INITIAL_INVOICES,

      batches: INITIAL_BATCHES,
      pickleRecipes: INITIAL_PICKLE_RECIPES,
      inventoryLots: INITIAL_MANUFACTURER_INVENTORY_LOTS,
      plantEmployees: INITIAL_PLANT_EMPLOYEES,
      activePlantStaffId: 'emp-8',
      batchCreationDraft: null,
      finishedGoods: INITIAL_FINISHED_GOODS,
      finishedInventoryLots: [],
      releaseLocks: {},
      supplierComparisons: INITIAL_SUPPLIER_COMPARISON,
      procurementRequests: [],
      registeredFpos: [],
      fpoRankingsByRequest: {},
      fpoDataError: null,
      fpoMigrationPending: false,
      fpoLoading: false,
      manufacturerComplaints: INITIAL_MANUFACTURER_COMPLAINTS,
      auditLogs: INITIAL_AUDIT_LOGS,
      manufacturerProfile: null,
      manufacturerBankDetails: null,
      manufacturerDocuments: [],
      manufacturerProducts: [],
      manufacturerOnboardingAuditLogs: [],
      digitizedNotebooks: [],
      wholesaleShops: INITIAL_WHOLESALE_SHOPS,
      repackagingJobs: INITIAL_REPACKAGING_JOBS,
      wholesaleOffers: INITIAL_WHOLESALE_OFFERS,
      wholesaleOrders: INITIAL_WHOLESALE_ORDERS,
      shopProfile: null,
      outletShops: [],
      outletOffers: [],
      outletRequests: [],
      outletOrders: [],

      myFpoListings: [],
      marketplaceListings: [],
      incomingRequests: [],
      listingMatches: [],
      fpoQuotes: [],
      procurementNotifications: [],
      marketplaceLoading: false,
      marketplaceDataError: null,
      marketplaceMigrationPending: false,

      notifications: INITIAL_NOTIFICATIONS,
      conversations: INITIAL_CONVERSATIONS,
      chatMessages: INITIAL_CHAT_MESSAGES,
      activeConversationId: 'conv-1',

      setHasHydrated: (_hasHydrated) => set({ _hasHydrated }),
      setAuthSessionStatus: (authSessionStatus) => set({ authSessionStatus }),
      setRole: (role) => set({ role }),
      setLanguage: (language) => {
        set({ language });
        applyI18nLanguage(language).catch(() => {});
        persistLanguageLocally(language).catch(() => {});
        syncLanguagePreferenceToUserMetadata(language).catch(() => {});
      },
      completeOnboarding: () => set({ hasCompletedOnboarding: true }),
      signIn: (role) => set({ role, isAuthenticated: true, authSessionStatus: 'authenticated' }),
      clearLocalAuthSession: () => {
        const isLive = customerSupabaseRepository.isConfigured();
        set({
          authSessionStatus: 'unauthenticated',
          isAuthenticated: false,
          customerUser: null,
          authorizedRoles: [],
          supplierProfile: null,
          tasteProfile: INITIAL_TASTE_PROFILE,
          manufacturerProfile: null,
          manufacturerBankDetails: null,
          manufacturerDocuments: [],
          manufacturerProducts: [],
          manufacturerOnboardingAuditLogs: [],
          procurementRequests: [],
          registeredFpos: [],
          fpoRankingsByRequest: {},
          fpoDataError: null,
          fpoMigrationPending: false,
          myFpoListings: [],
          marketplaceListings: [],
          incomingRequests: [],
          listingMatches: [],
          fpoQuotes: [],
          procurementNotifications: [],
          notifications: isLive ? [] : INITIAL_NOTIFICATIONS,
          marketplaceLoading: false,
          marketplaceDataError: null,
          marketplaceMigrationPending: false,
          ...(isLive
            ? {
                customerOrders: [],
                returns: [],
                customerComplaints: [],
                cart: [],
                wishlistIds: [],
              }
            : {}),
        });
      },
      signOut: () => {
        if (customerSupabaseRepository.isConfigured()) {
          customerSupabaseRepository.signOutCustomer().catch(() => {});
        }
        get().clearLocalAuthSession();
      },
      setReturns: (returns) => set({ returns }),
      setCustomerUser: (customerUser) => set({ customerUser }),
      updateCustomerAvatarUrl: async (avatarUrl) => {
        const current = get().customerUser;
        if (current) {
          set({
            customerUser: {
              ...current,
              avatarUrl,
            },
          });
        }
        if (customerSupabaseRepository.isConfigured()) {
          await customerSupabaseRepository.updateCustomerProfile({ avatarUrl }).catch(() => {});
        }
      },
      setAuthorizedRoles: (authorizedRoles) => set({ authorizedRoles }),
      setSupplierProfile: (supplierProfile) => set({ supplierProfile }),
      setManufacturerProfile: (manufacturerProfile) => set({ manufacturerProfile }),
      setPasswordRecoveryActive: (passwordRecoveryActive) => set({ passwordRecoveryActive }),
      hydrateManufacturerFromSupabase: async () => {
        if (!manufacturerSupabaseRepository.isConfigured()) return;
        const detail = await manufacturerSupabaseRepository.fetchOwnOnboardingState();
        if (detail) {
          set({
            manufacturerProfile: detail.profile,
            manufacturerBankDetails: detail.bankDetails,
            manufacturerDocuments: detail.documents,
            manufacturerProducts: detail.products,
            manufacturerOnboardingAuditLogs: detail.auditLogs,
          });
        }
      },
      hydrateCustomerFromSupabase: async () => {
        if (!customerSupabaseRepository.isConfigured()) {
          set({
            authSessionStatus:
              get().isAuthenticated && get().customerUser ? 'authenticated' : 'unauthenticated',
          });
          return;
        }
        if (get().authSessionStatus === 'idle') {
          set({ authSessionStatus: 'hydrating' });
        }
        const payload = await customerSupabaseRepository.hydrateCustomerState();
        const updates: Partial<AppState> = {};
        if (payload.categories && payload.categories.length > 0) {
          updates.categories = payload.categories;
        }
        if (payload.products && payload.products.length > 0) {
          updates.customerProducts = payload.products;
        }
        if (payload.user) {
          const nextAuthorizedRoles =
            payload.authorizedRoles ?? payload.user.authorizedRoles ?? ['customer'];
          updates.customerUser = payload.user;
          updates.authorizedRoles = nextAuthorizedRoles;
          if (nextAuthorizedRoles.length > 0 && !nextAuthorizedRoles.includes(get().role)) {
            updates.role = nextAuthorizedRoles[0];
          }
          updates.supplierProfile = payload.supplierProfile ?? null;
          updates.isAuthenticated = true;
          updates.authSessionStatus = 'authenticated';
          updates.tasteProfile = payload.tasteProfile ?? INITIAL_TASTE_PROFILE;
          if (payload.preferredLanguage && payload.preferredLanguage !== get().language) {
            updates.language = payload.preferredLanguage;
            applyI18nLanguage(payload.preferredLanguage).catch(() => {});
            persistLanguageLocally(payload.preferredLanguage).catch(() => {});
          }
          if (payload.addresses) {
            updates.addresses = payload.addresses;
            const def = payload.addresses.find((a) => a.isDefault) ?? payload.addresses[0];
            if (def) updates.selectedAddress = `${def.line1}, ${def.line2}`;
          }
          if (payload.wishlistIds) updates.wishlistIds = payload.wishlistIds;
          if (payload.cart && payload.cart.length > 0) updates.cart = payload.cart;
          if (payload.orders) updates.customerOrders = payload.orders;
          if (payload.returns) updates.returns = payload.returns;
          if (payload.complaints) updates.customerComplaints = payload.complaints;
          const remoteNotifs = await b2bSupabaseRepository.hydrateNotifications();
          if (remoteNotifs !== null) {
            updates.notifications = mergeNotificationsWithProcurement(
              remoteNotifs,
              get().procurementNotifications
            );
          }
          if (Object.keys(updates).length > 0) {
            set(updates);
          }

          const rolesList = payload.authorizedRoles ?? payload.user.authorizedRoles ?? [];
          if (rolesList.includes('manufacturer') || payload.user.role === 'manufacturer' || payload.user.isAdmin) {
            await get().hydrateManufacturerFromSupabase();
          }

          const currentMfgStatus = get().manufacturerProfile?.status;
          const canAccessB2B =
            Boolean(payload.user.isAdmin) ||
            payload.user.role === 'admin' ||
            rolesList.includes('verification_admin') ||
            // Suppliers reach B2B data only after admin approval (RLS enforces the same server-side).
            ((rolesList.includes('supplier') || payload.user.role === 'supplier') &&
              payload.supplierProfile?.verificationStatus === 'Verified') ||
            ((rolesList.includes('manufacturer') || payload.user.role === 'manufacturer') &&
              currentMfgStatus === 'Approved');

          if (canAccessB2B) {
            await get().hydrateB2BFromSupabase();
          }
          return;
        }
        if (payload.sessionState === 'unauthenticated') {
          if (Object.keys(updates).length > 0) {
            set(updates);
          }
          get().clearLocalAuthSession();
          return;
        }
        // Transient network error while a session may still be valid locally: preserve existing auth state
        updates.authSessionStatus =
          get().isAuthenticated && get().customerUser ? 'authenticated' : 'unauthenticated';
        if (Object.keys(updates).length > 0) {
          set(updates);
        }
      },
      upsertManufacturerProduct: async (input) => {
        if (!manufacturerSupabaseRepository.isConfigured()) {
          return { ok: false, error: 'Supabase is not configured' };
        }
        const res = await manufacturerSupabaseRepository.upsertOwnProduct(input);
        if (res.error || !res.product) {
          return { ok: false, error: res.error ?? 'Unable to save product' };
        }
        const saved = res.product;
        const exists = get().manufacturerProducts.some((p) => p.id === saved.id);
        set({
          manufacturerProducts: exists
            ? get().manufacturerProducts.map((p) => (p.id === saved.id ? saved : p))
            : [saved, ...get().manufacturerProducts],
          toastMessage: exists ? `${saved.name} updated` : `${saved.name} added`,
        });
        return { ok: true };
      },
      deleteManufacturerProduct: async (productId) => {
        if (!manufacturerSupabaseRepository.isConfigured()) {
          return { ok: false, error: 'Supabase is not configured' };
        }
        const res = await manufacturerSupabaseRepository.deleteOwnProduct(productId);
        if (!res.ok) {
          return { ok: false, error: res.error ?? 'Unable to delete product' };
        }
        set({
          manufacturerProducts: get().manufacturerProducts.filter((p) => p.id !== productId),
          toastMessage: 'Product removed',
        });
        return { ok: true };
      },
      hydrateB2BFromSupabase: async () => {
        if (!b2bSupabaseRepository.isConfigured()) return;
        const payload = await b2bSupabaseRepository.hydrateB2BState();
        const updates: Partial<AppState> = {};
        if (payload.supplierIngredients) updates.supplierIngredients = payload.supplierIngredients;
        if (payload.quotations) updates.quotations = payload.quotations;
        if (payload.supplierOrders) updates.supplierOrders = payload.supplierOrders;
        if (payload.shipments) updates.shipments = payload.shipments;
        if (payload.qualityRecords) updates.qualityRecords = payload.qualityRecords;
        if (payload.invoices) updates.invoices = payload.invoices;
        if (payload.batches) updates.batches = payload.batches;
        if (payload.pickleRecipes) updates.pickleRecipes = payload.pickleRecipes;
        if (payload.inventoryLots) updates.inventoryLots = payload.inventoryLots;
        if (payload.plantEmployees) updates.plantEmployees = payload.plantEmployees;
        if (payload.finishedGoods) updates.finishedGoods = payload.finishedGoods;
        if (payload.finishedInventoryLots) updates.finishedInventoryLots = payload.finishedInventoryLots;
        if (payload.digitizedNotebooks) updates.digitizedNotebooks = payload.digitizedNotebooks;
        if (payload.manufacturerComplaints) updates.manufacturerComplaints = payload.manufacturerComplaints;
        if (payload.auditLogs) updates.auditLogs = payload.auditLogs;
        if (payload.conversations) updates.conversations = payload.conversations;
        if (payload.chatMessages) updates.chatMessages = payload.chatMessages;
        if (payload.notifications !== undefined) {
          updates.notifications = mergeNotificationsWithProcurement(
            payload.notifications,
            get().procurementNotifications
          );
        }
        if (payload.procurementRequests) updates.procurementRequests = payload.procurementRequests;
        if (Object.keys(updates).length > 0) {
          set(updates);
        }
        await get().loadMarketplaceData();
      },
      showToast: (toastMessage) => set({ toastMessage }),
      clearToast: () => set({ toastMessage: null }),

      setExploreCarouselIndex: (exploreCarouselIndex) => set({ exploreCarouselIndex }),

      addToCart: (product, sizeLabel, unitPrice, quantity = 1) => {
        const liveProduct = get().customerProducts.find((p) => p.id === product.id) ?? product;
        if (liveProduct.isAvailable === false || liveProduct.manualOutOfStock === true) {
          set({
            toastMessage: `${liveProduct.name} is currently Out of Stock and cannot be added to cart.`,
          });
          return;
        }

        const addQty = Math.max(1, Math.round(quantity));
        const chosenSize = sizeLabel ?? product.weightLabel;
        const chosenPrice = unitPrice ?? product.price;
        const current = get().cart;
        const idx = current.findIndex(
          (i) => i.productId === product.id && i.sizeLabel === chosenSize
        );
        const existingQty = idx >= 0 ? current[idx].quantity : 0;

        // Strict FEFO cap when product is batch-managed via released inventory lots
        const allLots = get().finishedInventoryLots;
        const hasBatchLotsForProduct = allLots.some((l) => l.productId === product.id);
        if (hasBatchLotsForProduct) {
          const sellable = getSellableLotsForProductSize(allLots, product.id, chosenSize);
          const maxAvail = sellable.reduce((s, l) => s + getRemainingJarsInLot(l), 0);
          if (maxAvail <= 0) {
            set({ toastMessage: `${product.name} (${chosenSize}) has no published released jars available.` });
            return;
          }
          if (existingQty + addQty > maxAvail) {
            set({ toastMessage: `Only ${maxAvail} released jar(s) available for ${product.name} (${chosenSize}).` });
            return;
          }
        }

        let syncedItem: CartItem;
        if (idx >= 0) {
          const updated = [...current];
          syncedItem = { ...updated[idx], quantity: updated[idx].quantity + addQty };
          updated[idx] = syncedItem;
          set({
            cart: updated,
            toastMessage:
              addQty > 1
                ? `Added ${addQty} × ${product.name} (${chosenSize})`
                : `Added another ${product.name} (${chosenSize})`,
          });
        } else {
          syncedItem = {
            productId: product.id,
            name: product.name,
            maker: product.maker,
            sizeLabel: chosenSize,
            unitPrice: chosenPrice,
            quantity: addQty,
            image: product.image,
          };
          set({
            cart: [...current, syncedItem],
            toastMessage:
              addQty > 1
                ? `${addQty} × ${product.name} added to cart`
                : `${product.name} added to cart`,
          });
        }
        customerSupabaseRepository.upsertCartItem(syncedItem).catch(() => {});
      },

      addComboToCart: (offer, products) => {
        const storeProducts = get().customerProducts;
        const unavailableComponent = offer.items.find((comp) => {
          const matched = storeProducts.find((p) => p.id === comp.productId) ?? products.find((p) => p.id === comp.productId);
          return matched ? matched.isAvailable === false || matched.manualOutOfStock === true : false;
        });
        if (unavailableComponent) {
          set({
            toastMessage: `${offer.title} cannot be added because ${unavailableComponent.name} is currently Out of Stock.`,
          });
          return;
        }
        const comboItem = createComboCartItem(offer, products);
        const current = get().cart;
        const existing = current.find(
          (item) =>
            item.productId === comboItem.productId && item.sizeLabel === comboItem.sizeLabel
        );
        const updatedItem = existing
          ? { ...existing, quantity: existing.quantity + 1 }
          : comboItem;
        const next = existing
          ? current.map((item) =>
              item.productId === comboItem.productId && item.sizeLabel === comboItem.sizeLabel
                ? updatedItem
                : item
            )
          : [...current, updatedItem];

        set({
          cart: next,
          toastMessage: `${offer.title} added to cart`,
        });
        customerSupabaseRepository.upsertCartItem(updatedItem).catch(() => {});
      },

      updateCartQty: (productId, sizeLabel, delta) => {
        if (delta > 0) {
          const allLots = get().finishedInventoryLots;
          if (allLots.some((l) => l.productId === productId)) {
            const currentItem = get().cart.find((i) => i.productId === productId && i.sizeLabel === sizeLabel);
            const nextQty = (currentItem?.quantity ?? 0) + delta;
            const sellable = getSellableLotsForProductSize(allLots, productId, sizeLabel);
            const maxAvail = sellable.reduce((s, l) => s + getRemainingJarsInLot(l), 0);
            if (nextQty > maxAvail) {
              set({ toastMessage: `Cannot exceed ${maxAvail} released jar(s) in stock.` });
              return;
            }
          }
        }
        const next = get()
          .cart.map((item) =>
            item.productId === productId && item.sizeLabel === sizeLabel
              ? { ...item, quantity: item.quantity + delta }
              : item
          )
          .filter((item) => item.quantity > 0);
        set({ cart: next });
        const updated = next.find((i) => i.productId === productId && i.sizeLabel === sizeLabel);
        if (updated) {
          customerSupabaseRepository.upsertCartItem(updated).catch(() => {});
        } else {
          customerSupabaseRepository.removeCartItem(productId, sizeLabel).catch(() => {});
        }
      },

      removeFromCart: (productId, sizeLabel) => {
        set({
          cart: get().cart.filter(
            (i) => !(i.productId === productId && i.sizeLabel === sizeLabel)
          ),
          toastMessage: 'Item removed from cart',
        });
        customerSupabaseRepository.removeCartItem(productId, sizeLabel).catch(() => {});
      },

      applyPromoCode: (code) => {
        const normalized = code.trim().toUpperCase();
        if (normalized === 'AVAKAYA10' || normalized === 'PICKLE10') {
          set({ promoCode: normalized, toastMessage: `Promo ${normalized} applied (10% off)` });
          return true;
        }
        set({ toastMessage: 'Try promo code AVAKAYA10 for 10% demo discount' });
        return false;
      },

      clearPromoCode: () => {
        set({ promoCode: '', toastMessage: 'Promo code removed' });
      },

      setAddress: (selectedAddress) =>
        set({ selectedAddress, toastMessage: 'Delivery address updated' }),

      addAddress: (addr) => {
        const newAddr: DeliveryAddress = { ...addr, id: `addr-${Date.now()}` };
        const next = addr.isDefault
          ? get().addresses.map((a) => ({ ...a, isDefault: false })).concat(newAddr)
          : [...get().addresses, newAddr];
        const def = next.find((a) => a.isDefault) ?? next[0];
        set({
          addresses: next,
          selectedAddress: def ? `${def.line1}, ${def.line2}` : get().selectedAddress,
          toastMessage: 'New address added',
        });
        customerSupabaseRepository.syncAddresses(next).catch(() => {});
      },

      updateAddress: (id, patch) => {
        const next = get().addresses.map((a) => {
          if (a.id !== id) return a;
          return { ...a, ...patch };
        });
        const normalized = patch.isDefault
          ? next.map((a) => (a.id === id ? a : { ...a, isDefault: false }))
          : next;
        const def = normalized.find((a) => a.isDefault) ?? normalized[0];
        set({
          addresses: normalized,
          selectedAddress: def ? `${def.line1}, ${def.line2}` : get().selectedAddress,
          toastMessage: 'Address updated',
        });
        customerSupabaseRepository.syncAddresses(normalized).catch(() => {});
      },

      deleteAddress: (id) => {
        const remaining = get().addresses.filter((a) => a.id !== id);
        if (remaining.length > 0 && !remaining.some((a) => a.isDefault)) {
          remaining[0].isDefault = true;
        }
        const def = remaining.find((a) => a.isDefault) ?? remaining[0];
        set({
          addresses: remaining,
          selectedAddress: def ? `${def.line1}, ${def.line2}` : '',
          toastMessage: 'Address deleted',
        });
        customerSupabaseRepository.syncAddresses(remaining).catch(() => {});
      },

      setDefaultAddress: (id) => {
        const next = get().addresses.map((a) => ({ ...a, isDefault: a.id === id }));
        const def = next.find((a) => a.id === id);
        set({
          addresses: next,
          selectedAddress: def ? `${def.line1}, ${def.line2}` : get().selectedAddress,
          toastMessage: 'Delivery address selected',
        });
        customerSupabaseRepository.syncAddresses(next).catch(() => {});
      },

      toggleWishlist: (productId) => {
        const exists = get().wishlistIds.includes(productId);
        const next = exists
          ? get().wishlistIds.filter((id) => id !== productId)
          : [...get().wishlistIds, productId];
        set({
          wishlistIds: next,
          toastMessage: exists ? 'Removed from wishlist' : 'Saved to wishlist',
        });
        customerSupabaseRepository.setWishlistItem(productId, !exists).catch(() => {});
      },

      setProductAvailabilityLocal: (
        productId,
        isAvailable,
        manualOutOfStock,
        isLocalDemoOverride = false
      ) =>
        set((state) => {
          const nextManual = manualOutOfStock !== undefined ? manualOutOfStock : !isAvailable;
          const nextOverrides = { ...(state.localAvailabilityOverrides || {}) };
          if (isLocalDemoOverride) {
            nextOverrides[productId] = { isAvailable, manualOutOfStock: nextManual };
          } else {
            delete nextOverrides[productId];
          }
          return {
            localAvailabilityOverrides: nextOverrides,
            customerProducts: state.customerProducts.map((p) =>
              p.id === productId
                ? {
                    ...p,
                    isAvailable,
                    manualOutOfStock: nextManual,
                  }
                : p
            ),
          };
        }),

      syncLiveProductAvailability: (updates) => {
        if (!updates.length) return;
        const map = new Map(updates.map((u) => [u.id, u]));
        set((state) => {
          const overrides = state.localAvailabilityOverrides || {};
          return {
            customerProducts: state.customerProducts.map((p) => {
              const override = overrides[p.id];
              if (override) {
                return {
                  ...p,
                  isAvailable: override.isAvailable,
                  manualOutOfStock: override.manualOutOfStock,
                };
              }
              const match = map.get(p.id);
              if (!match) return p;
              return {
                ...p,
                isAvailable: match.isAvailable,
                manualOutOfStock:
                  match.manualOutOfStock !== undefined
                    ? match.manualOutOfStock
                    : p.manualOutOfStock,
              };
            }),
          };
        });
      },

      setStockAlertProductIds: (stockAlertProductIds) =>
        set({ stockAlertProductIds: Array.from(new Set(stockAlertProductIds)) }),

      addStockAlertProductId: (productId) =>
        set((state) => ({
          stockAlertProductIds: state.stockAlertProductIds.includes(productId)
            ? state.stockAlertProductIds
            : [...state.stockAlertProductIds, productId],
        })),

      removeStockAlertProductId: (productId) =>
        set((state) => ({
          stockAlertProductIds: state.stockAlertProductIds.filter((id) => id !== productId),
        })),

      saveTasteProfile: async (tasteProfile) => {
        const result = await customerSupabaseRepository.saveTasteProfile(tasteProfile);
        if (!result.ok) return result;
        set({
          tasteProfile,
          toastMessage: 'Taste profile saved · Personalised matches updated',
        });
        return result;
      },

      placeCustomerOrder: (paymentMethod) => {
        const { cart, promoCode, selectedAddress, customerOrders, finishedInventoryLots, customerProducts } = get();
        const unavailableCartItem = cart.find((item) => {
          const prod = customerProducts.find((p) => p.id === item.productId);
          return prod ? prod.isAvailable === false || prod.manualOutOfStock === true : false;
        });
        if (unavailableCartItem) {
          set({
            toastMessage: `${unavailableCartItem.name} is currently Out of Stock. Remove it from your cart before ordering.`,
          });
          return null;
        }
        const fefoCheck = allocateFefoDeductions(finishedInventoryLots, cart);
        if (!fefoCheck.ok) {
          set({ toastMessage: fefoCheck.error || 'Selected items exceed released stock.' });
          return null;
        }

        const subtotal = cart.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
        const discount = promoCode ? Math.round(subtotal * 0.1) : 0;
        const tax = Math.round((subtotal - discount) * 0.085);
        const total = subtotal - discount + tax;
        const orderId = `PP-C-${Math.floor(290000 + Math.random() * 90000)}`;
        const newOrder: CustomerOrder = {
          id: orderId,
          date: getTodayIsoDate(),
          status: 'CONFIRMED',
          expectedDate: addDaysToIsoDate(getTodayIsoDate(), 5),
          items: [...cart],
          subtotal,
          discount,
          tax,
          total,
          address: selectedAddress,
          paymentMethod,
          timeline: [
            { label: 'Order placed', timestamp: 'Just now', completed: true },
            { label: 'Order confirmed', timestamp: 'Just now', completed: true, current: true },
            { label: 'Packed', timestamp: 'Scheduled tomorrow', completed: false },
            { label: 'Dispatched', timestamp: 'Pending', completed: false },
            { label: 'Out for delivery', timestamp: 'Pending', completed: false },
            { label: 'Delivered', timestamp: 'Expected in 5 days', completed: false },
          ],
        };
        // Automatic stock-zero rule: if any purchased product's tracked finished stock hits 0, mark Out of Stock
        const updatedProducts = customerProducts.map((p) => {
          const lotsForProd = fefoCheck.updatedLots.filter((l) => l.productId === p.id);
          if (lotsForProd.length === 0) return p;
          const remainingTotal = lotsForProd.reduce((sum, l) => sum + getRemainingJarsInLot(l), 0);
          if (remainingTotal <= 0) {
            return { ...p, isAvailable: false };
          }
          return p;
        });

        set({
          customerProducts: updatedProducts,
          customerOrders: [newOrder, ...customerOrders],
          finishedInventoryLots: fefoCheck.updatedLots,
          cart: [],
          promoCode: '',
          toastMessage: `Order #${orderId} confirmed`,
        });
        customerSupabaseRepository.createOrder(newOrder).catch(() => {});
        customerSupabaseRepository.clearCart().catch(() => {});
        if (fefoCheck.deductions.length > 0) {
          b2bSupabaseRepository
            .consumeShopInventoryFefoRemote(
              fefoCheck.deductions.map((d) => ({
                productId: d.productId,
                sizeLabel: d.jarSize,
                quantity: d.qty,
              }))
            )
            .catch(() => {});
        }
        return newOrder;
      },

      cancelCustomerOrder: (orderId) => {
        let updatedOrder: CustomerOrder | undefined;
        set({
          customerOrders: get().customerOrders.map((order) => {
            if (order.id !== orderId) return order;
            updatedOrder = {
              ...order,
              status: 'CANCELLED',
              expectedDate: 'Cancelled',
              timeline: [
                ...order.timeline.map((t) => ({ ...t, current: false })),
                {
                  label: 'Order cancelled',
                  timestamp: 'Just now',
                  completed: true,
                  current: true,
                  note: 'Cancelled by customer.',
                },
              ],
            };
            return updatedOrder;
          }),
          toastMessage: `Order #${orderId} cancelled`,
        });
        if (updatedOrder) {
          customerSupabaseRepository.updateOrder(updatedOrder).catch(() => {});
        }
      },

      advanceCustomerOrderStep: (orderId) => {
        let updatedOrder: CustomerOrder | undefined;
        set({
          customerOrders: get().customerOrders.map((order) => {
            if (order.id !== orderId || order.status === 'DELIVERED' || order.status === 'CANCELLED') {
              return order;
            }
            const nextIndex = order.timeline.findIndex((s) => !s.completed);
            if (nextIndex === -1) {
              updatedOrder = { ...order, status: 'DELIVERED' };
              return updatedOrder;
            }
            const updatedTimeline = order.timeline.map((step, idx) => {
              if (idx < nextIndex) {
                return { ...step, completed: true, current: false };
              }
              if (idx === nextIndex) {
                return {
                  ...step,
                  completed: true,
                  current: true,
                  timestamp: 'Just updated',
                };
              }
              return { ...step, current: false };
            });
            const isLast = nextIndex >= order.timeline.length - 1;
            const nextStatus: CustomerOrder['status'] = isLast
              ? 'DELIVERED'
              : nextIndex >= 3
              ? 'IN TRANSIT'
              : 'DISPATCHED';
            updatedOrder = {
              ...order,
              status: nextStatus,
              timeline: updatedTimeline,
            };
            return updatedOrder;
          }),
          toastMessage: `Tracking updated for #${orderId}`,
        });
        if (updatedOrder) {
          customerSupabaseRepository.updateOrder(updatedOrder).catch(() => {});
        }
      },

      submitReturnRequest: (req) => {
        const entry: ReturnRequest = {
          ...req,
          id: `RET-2026-${Math.floor(1000 + Math.random() * 9000)}`,
          status: 'UNDER REVIEW',
          createdAt: '16 Jun 2026',
        };
        set({
          returns: [entry, ...get().returns],
          toastMessage: `Return request ${entry.id} submitted`,
        });
        customerSupabaseRepository.createReturnRequest(entry).catch(() => {});
        return entry;
      },

      submitCustomerComplaint: (c) => {
        const entry: ComplaintRecord = {
          ...c,
          id: `CR-2026-${Math.floor(1050 + Math.random() * 8900)}`,
          status: 'UNDER REVIEW',
          createdAt: '16 Jun 2026',
        };
        set({
          customerComplaints: [entry, ...get().customerComplaints],
          toastMessage: `Complaint ${entry.id} recorded for review`,
        });
        customerSupabaseRepository.createComplaint(entry).catch(() => {});
        return entry;
      },

      submitTasteFeedback: (feedbackData) => {
        const autoCategories: { category: TasteComplaintCategory; subcategory: string; confidence: number }[] = [];

        if (feedbackData.spiceFeedback !== 'Just right') {
          autoCategories.push({ category: 'Spice Level', subcategory: feedbackData.spiceFeedback, confidence: 0.95 });
        }
        if (feedbackData.sournessFeedback !== 'Just right') {
          autoCategories.push({ category: 'Sourness', subcategory: feedbackData.sournessFeedback, confidence: 0.95 });
        }
        if (feedbackData.saltinessFeedback !== 'Just right') {
          autoCategories.push({ category: 'Saltiness', subcategory: feedbackData.saltinessFeedback, confidence: 0.95 });
        }
        if (feedbackData.oilFeedback !== 'Just right') {
          autoCategories.push({ category: 'Oil Level', subcategory: feedbackData.oilFeedback, confidence: 0.92 });
        }
        if (feedbackData.sweetnessFeedback !== 'Balanced') {
          autoCategories.push({ category: 'Sweetness', subcategory: feedbackData.sweetnessFeedback, confidence: 0.90 });
        }

        (feedbackData.additionalIssues ?? []).forEach((issue) => {
          let cat: TasteComplaintCategory = 'Other Taste Issues';
          if (issue === 'Bitter taste') cat = 'Bitterness';
          else if (issue === 'Unusual smell' || issue === 'Unusual taste') cat = 'Aroma and Smell';
          else if (issue === 'Unpleasant mango texture' || issue === 'Hard mango pieces') cat = 'Texture';
          else if (issue === 'Too much chilli flavour') cat = 'Spice Level';
          else if (issue === 'Too much salt flavour') cat = 'Saltiness';

          if (!autoCategories.some((c) => c.category === cat && c.subcategory === issue)) {
            autoCategories.push({ category: cat, subcategory: issue, confidence: 0.90 });
          }
        });

        // Optional intelligent text analysis on writtenComment
        const comment = (feedbackData.writtenComment ?? '').toLowerCase();
        if (comment) {
          if ((comment.includes('smell') || comment.includes('aroma') || comment.includes('odour')) && !autoCategories.some((c) => c.category === 'Aroma and Smell')) {
            autoCategories.push({ category: 'Aroma and Smell', subcategory: 'Comment analysis: Aroma / Smell concern', confidence: 0.85 });
          }
          if ((comment.includes('bitter') || comment.includes('kauda')) && !autoCategories.some((c) => c.category === 'Bitterness')) {
            autoCategories.push({ category: 'Bitterness', subcategory: 'Comment analysis: Bitterness reported', confidence: 0.88 });
          }
          if ((comment.includes('hard') || comment.includes('tough') || comment.includes('mushy') || comment.includes('texture')) && !autoCategories.some((c) => c.category === 'Texture')) {
            autoCategories.push({ category: 'Texture', subcategory: 'Comment analysis: Texture concern', confidence: 0.86 });
          }
        }

        if (autoCategories.length === 0 && feedbackData.overallRating <= 3) {
          autoCategories.push({ category: 'Other Taste Issues', subcategory: 'General taste dissatisfaction', confidence: 0.80 });
        }

        const newSubmission: TasteFeedbackSubmission = {
          ...feedbackData,
          id: `tf-${Date.now()}`,
          categories: feedbackData.categories && feedbackData.categories.length > 0 ? feedbackData.categories : autoCategories,
          investigationStatus: 'New',
          internalNotes: [],
          createdAt: new Date().toISOString().replace('T', ' ').slice(0, 16),
        };

        set({
          tasteFeedbacks: [newSubmission, ...get().tasteFeedbacks],
          toastMessage: 'Taste feedback submitted and automatically classified for manufacturer review!',
        });
        return newSubmission;
      },

      updateTasteInvestigationStatus: (id, status, assignedOwner, findings, possibleCauses, correctiveActions) => {
        set({
          tasteFeedbacks: get().tasteFeedbacks.map((tf) => {
            if (tf.id !== id) return tf;
            return {
              ...tf,
              investigationStatus: status,
              assignedOwner: assignedOwner ?? tf.assignedOwner,
              findings: findings ?? tf.findings,
              possibleCauses: possibleCauses ?? tf.possibleCauses,
              correctiveActions: correctiveActions ?? tf.correctiveActions,
              completedAt: status === 'Investigation Completed' || status === 'Closed' ? new Date().toISOString().replace('T', ' ').slice(0, 16) : tf.completedAt,
            };
          }),
          toastMessage: 'Taste complaint investigation updated',
        });
      },

      addTasteInternalNote: (id, author, note) => {
        set({
          tasteFeedbacks: get().tasteFeedbacks.map((tf) => {
            if (tf.id !== id) return tf;
            const newNote = {
              id: `tn-${Date.now()}`,
              author,
              note,
              createdAt: new Date().toISOString().replace('T', ' ').slice(0, 16),
            };
            return {
              ...tf,
              internalNotes: [...(tf.internalNotes ?? []), newNote],
            };
          }),
          toastMessage: 'Internal QA note recorded',
        });
      },


























      saveDigitizedNotebookRecord: (input) => {
        const { approveImmediately, approvalNote, ...baseInput } = input;
        const summary = computeNotebookSummary(baseInput.entries);
        const nowIso = new Date().toISOString();
        const actor =
          baseInput.confirmedBy ||
          get().customerUser?.fullName ||
          get().manufacturerProfile?.contactPersonName ||
          'Manufacturer';
        const approvalStatus: NotebookApprovalStatus = approveImmediately
          ? 'Approved'
          : 'Pending Approval';
        const initialEvent: NotebookApprovalEvent = {
          id: `nba-${Date.now()}`,
          status: approvalStatus,
          actorName: actor,
          note:
            approvalNote?.trim() ||
            (approveImmediately
              ? 'Confirmed & approved by manufacturer for Demand Forecasting'
              : 'Saved OCR extraction pending manufacturer approval'),
          recordedAt: nowIso,
        };
        const sourceFingerprint = computeNotebookFingerprint(
          baseInput.entries,
          nowIso.slice(0, 10)
        );
        const saved: NotebookDigitizationRecord = {
          ...baseInput,
          id: `nb-${Date.now()}`,
          calculatedTotalQty: summary.totalQty,
          calculatedTotalSales: summary.totalSales,
          createdAt: nowIso,
          approvalStatus,
          approvedBy: approveImmediately ? actor : undefined,
          approvedAt: approveImmediately ? nowIso : undefined,
          approvalNote: initialEvent.note,
          approvalHistory: [initialEvent],
          sourceFingerprint,
        };
        const audit: AuditLogEntry = {
          id: `aud-${Date.now()}`,
          actor,
          action: `${approveImmediately ? 'Approved' : 'Saved pending'} digitized notebook "${saved.title}" (${saved.entries.length} rows, ₹${summary.totalSales.toLocaleString('en-IN')})`,
          targetId: saved.id,
          timestamp: 'Just now',
        };
        set({
          digitizedNotebooks: [saved, ...get().digitizedNotebooks],
          auditLogs: [audit, ...get().auditLogs],
          toastMessage: approveImmediately
            ? `Approved "${saved.title}" (${saved.entries.length} rows) for Demand Forecasting.`
            : `Saved "${saved.title}" as Pending Approval (excluded from forecast until approved).`,
        });
        b2bSupabaseRepository.upsertNotebookDigitization(saved).catch(() => {});
        return saved;
      },

      updateNotebookApprovalStatus: (recordId, status, note) => {
        const existing = get().digitizedNotebooks.find((n) => n.id === recordId);
        if (!existing) {
          return { ok: false, error: 'Digitized notebook record not found.' };
        }
        const nowIso = new Date().toISOString();
        const actor =
          get().customerUser?.fullName ||
          get().manufacturerProfile?.contactPersonName ||
          get().manufacturerProfile?.companyName ||
          'Manufacturer Owner';
        const cleanNote =
          note?.trim() ||
          (status === 'Approved'
            ? 'Manufacturer verified & approved for Demand Forecasting'
            : status === 'Rejected'
            ? 'Rejected and excluded from Demand Forecasting'
            : 'Reverted to Pending Approval');
        const nextEvent: NotebookApprovalEvent = {
          id: `nba-${Date.now()}`,
          status,
          actorName: actor,
          note: cleanNote,
          recordedAt: nowIso,
        };
        const updated: NotebookDigitizationRecord = {
          ...existing,
          approvalStatus: status,
          approvedBy: status === 'Approved' ? actor : existing.approvedBy,
          approvedAt: status === 'Approved' ? nowIso : existing.approvedAt,
          approvalNote: cleanNote,
          approvalHistory: [nextEvent, ...(existing.approvalHistory ?? [])],
        };
        const audit: AuditLogEntry = {
          id: `aud-${Date.now()}`,
          actor,
          action: `Set notebook "${existing.title}" approval status to ${status}`,
          targetId: recordId,
          timestamp: 'Just now',
        };
        set({
          digitizedNotebooks: get().digitizedNotebooks.map((n) =>
            n.id === recordId ? updated : n
          ),
          auditLogs: [audit, ...get().auditLogs],
          toastMessage:
            status === 'Approved'
              ? `"${existing.title}" approved for Demand Forecasting.`
              : `"${existing.title}" marked ${status}.`,
        });
        b2bSupabaseRepository.upsertNotebookDigitization(updated).catch(() => {});
        return { ok: true };
      },

      prefillBatchDraftFromForecast: ({
        productId,
        recipeId,
        recommendedKg,
        forecastSummaryNote,
      }) => {
        const recipes = get().pickleRecipes;
        const recipe =
          recipes.find((r) => r.id === recipeId && r.approvalStatus === 'Approved') ??
          recipes.find((r) => r.productId === productId && r.approvalStatus === 'Approved');
        if (!recipe) {
          return {
            ok: false,
            error: 'No Approved recipe found for this product. Approve a recipe before creating a batch.',
          };
        }
        const safeTargetKg = Math.max(1, roundQty(recommendedKg));
        const lots = get().inventoryLots;
        const fresh = createInitialBatchDraft(
          get().batches.map((b) => b.id),
          recipe,
          lots
        );
        const scaledAllocations = buildScaledAllocations(
          recipe,
          safeTargetKg,
          fresh.lotPicksByIngredient,
          [],
          lots
        );
        const plannedJars = estimatePlannedJars(
          safeTargetKg,
          fresh.packaging.jarSize
        );
        const prefilled: BatchCreationDraft = {
          ...fresh,
          currentStep: 1,
          targetKg: safeTargetKg,
          allocations: scaledAllocations,
          productionNotes: forecastSummaryNote,
          packaging: {
            ...fresh.packaging,
            plannedJars,
          },
        };
        set({
          batchCreationDraft: prefilled,
          toastMessage: `Prefilled 6-step batch wizard for ${recipe.productName} (${safeTargetKg} kg). Review and submit when ready.`,
        });
        return { ok: true };
      },

      updateComplaintSeverity: (id, severity, category) => {
        set({
          manufacturerComplaints: get().manufacturerComplaints.map((c) =>
            c.id === id
              ? {
                  ...c,
                  severity,
                  suggestedCategory: category ?? c.suggestedCategory,
                }
              : c
          ),
          toastMessage: `Complaint ${id} updated`,
        });
        b2bSupabaseRepository.updateComplaintSeverity(id, severity, category).catch(() => {});
      },

      loadMarketplaceData: async () => {
        if (!b2bSupabaseRepository.isConfigured()) return;
        set({ marketplaceLoading: true, marketplaceDataError: null });
        try {
          // Legacy marketplace/procurement tables are retired (see the supplier module plan). Only the live notification feed loads.
          const baseNotifs = await b2bSupabaseRepository.hydrateNotifications();
          set({
            myFpoListings: [],
            marketplaceListings: [],
            incomingRequests: [],
            listingMatches: [],
            fpoQuotes: [],
            procurementNotifications: [],
            notifications: baseNotifs !== null ? baseNotifs : get().notifications,
            marketplaceDataError: null,
            marketplaceMigrationPending: false,
            marketplaceLoading: false,
          });
        } catch (e: any) {
          set({
            marketplaceLoading: false,
            marketplaceDataError: e?.message ?? 'Unable to synchronize marketplace data',
          });
        }
      },

      publishFpoListingAction: async () => {
        return {
          ok: false,
          notifiedCount: 0,
          error: 'Publish Raw Materials feature has been removed.',
        };
      },

      setActiveConversation: (activeConversationId) => set({ activeConversationId }),

      sendChatMessage: (conversationId, text, attachment) => {
        const msg: ChatMessage = {
          id: `msg-${Date.now()}`,
          conversationId,
          from: 'me',
          text,
          time: 'Now',
          state: 'Sent',
          ...attachment,
        };
        set({
          chatMessages: [...get().chatMessages, msg],
          conversations: get().conversations.map((c) =>
            c.id === conversationId
              ? { ...c, lastMessage: text, timestamp: 'Now', unreadCount: 0 }
              : c
          ),
        });
        b2bSupabaseRepository.sendChatMessage(msg).catch(() => {});
      },

      markNotificationRead: (id) => {
        set({
          notifications: get().notifications.map((n) =>
            n.id === id ? { ...n, unread: false } : n
          ),
          procurementNotifications: get().procurementNotifications.map((n) =>
            n.id === id ? { ...n, isRead: true } : n
          ),
        });
        b2bSupabaseRepository.markNotificationRead(id).catch(() => {});
      },

      markAllNotificationsRead: (role) => {
        set({
          notifications: get().notifications.map((n) =>
            n.role === role ? { ...n, unread: false } : n
          ),
          procurementNotifications: get().procurementNotifications.map((n) =>
            n.recipientRole === role ? { ...n, isRead: true } : n
          ),
          toastMessage: 'All notifications marked as read',
        });
        b2bSupabaseRepository.markAllNotificationsRead(role).catch(() => {});
      },

      addWholesaleShop: (input) => {
        const newShop: WholesaleShopProspect = {
          ...input,
          id: `shop-${Date.now()}`,
          contactHistory: [],
        };
        set({
          wholesaleShops: [newShop, ...get().wholesaleShops],
          toastMessage: `Saved shop prospect: ${newShop.shopName}`,
        });
        b2bSupabaseRepository.upsertWholesaleShop(newShop).catch(() => {});
        return newShop;
      },
      updateWholesaleShop: (id, patch) => {
        const updatedShops = get().wholesaleShops.map((s) => (s.id === id ? { ...s, ...patch } : s));
        set({
          wholesaleShops: updatedShops,
          toastMessage: 'Updated shop details',
        });
        const target = updatedShops.find((s) => s.id === id);
        if (target) b2bSupabaseRepository.upsertWholesaleShop(target).catch(() => {});
      },
      addWholesaleShopContactNote: (shopId, actor, action, note) => {
        const log = { id: `log-${Date.now()}`, date: getTodayIsoDate(), actor, action, note };
        const updatedShops = get().wholesaleShops.map((s) =>
          s.id === shopId ? { ...s, lastContactDate: getTodayIsoDate(), contactHistory: [log, ...s.contactHistory] } : s
        );
        set({
          wholesaleShops: updatedShops,
          toastMessage: 'Added contact log note',
        });
        const target = updatedShops.find((s) => s.id === shopId);
        if (target) b2bSupabaseRepository.upsertWholesaleShop(target).catch(() => {});
      },
      executeRepackagingJob: (input) => {
        const job: RepackagingJob = {
          ...input,
          id: `repack-${Date.now()}`,
          createdAt: new Date().toISOString(),
          status: 'Completed',
        };
        set({
          repackagingJobs: [job, ...get().repackagingJobs],
          toastMessage: `Repackaging completed: ${job.actualPackets} packets of ${job.packetSizeGrams}g`,
        });
        b2bSupabaseRepository.upsertRepackagingJob(job).catch(() => {});
        return job;
      },
      createWholesaleOffer: (input) => {
        const offer: WholesaleOffer = {
          ...input,
          id: `offer-${Date.now()}`,
          createdAt: new Date().toISOString(),
          status: 'Offer Sent',
        };
        set({
          wholesaleOffers: [offer, ...get().wholesaleOffers],
          toastMessage: `Wholesale offer sent to ${offer.shopName}`,
        });
        b2bSupabaseRepository.upsertWholesaleOffer(offer).catch(() => {});
        return offer;
      },
      updateWholesaleOfferStatus: (offerId, status) => {
        const updatedOffers = get().wholesaleOffers.map((o) => (o.id === offerId ? { ...o, status } : o));
        set({
          wholesaleOffers: updatedOffers,
          toastMessage: `Updated offer status to ${status}`,
        });
        const target = updatedOffers.find((o) => o.id === offerId);
        if (target) b2bSupabaseRepository.upsertWholesaleOffer(target).catch(() => {});
      },

      saveShopProfile: (profile) => set({ shopProfile: profile, toastMessage: 'Shop profile saved' }),
      addOutletShop: (shop) => set({ outletShops: [shop, ...get().outletShops], toastMessage: `Registered shop ${shop.shopName} added` }),
      createOutletOffer: (offer) => set({ outletOffers: [offer, ...get().outletOffers], toastMessage: 'Outlet offer published' }),
      createOutletRequest: (req) => set({ outletRequests: [req, ...get().outletRequests], toastMessage: 'Stock request sent to manufacturer' }),
      respondOutletRequest: (id, status, revised) => set({
        outletRequests: get().outletRequests.map((r) => r.id === id ? { ...r, status, ...(revised || {}) } : r),
        toastMessage: `Request ${status.toLowerCase()}`,
      }),
      convertOutletRequestToOrder: (requestId) => {
        const req = get().outletRequests.find((r) => r.id === requestId);
        if (!req) return null;
        const subtotal = req.estimatedAmountInr;
        const order: OutletOrder = {
          id: `OR-${Date.now().toString().slice(-6)}`,
          requestId: req.id,
          shopId: req.shopId,
          shopName: req.shopName,
          manufacturerId: req.manufacturerId,
          productId: req.productId,
          productName: req.productName,
          batchId: 'BATCH-2026-042',
          packetSize: req.packetSize,
          packetCount: req.revisedPacketCount ?? req.packetCount,
          totalQuantityKg: ((req.revisedPacketCount ?? req.packetCount) * 100) / 1000,
          unitPricePerPacket: req.revisedPricePerPacket ?? Math.round(req.estimatedAmountInr / req.packetCount),
          subtotalInr: subtotal,
          taxInr: Math.round(subtotal * 0.05),
          deliveryChargeInr: req.revisedDeliveryCharge ?? 100,
          grandTotalInr: subtotal + Math.round(subtotal * 0.05) + (req.revisedDeliveryCharge ?? 100),
          expectedDeliveryDate: req.revisedDeliveryDate ?? req.preferredDeliveryDate,
          status: 'Confirmed',
          paymentStatus: 'Unpaid',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          timeline: [
            { label: 'Order Confirmed', timestamp: 'Just now', completed: true, current: true },
            { label: 'Processing', timestamp: 'Pending', completed: false },
            { label: 'Packing', timestamp: 'Pending', completed: false },
            { label: 'Dispatched', timestamp: 'Pending', completed: false },
            { label: 'Delivered', timestamp: 'Pending', completed: false },
          ],
        };
        set({
          outletOrders: [order, ...get().outletOrders],
          outletRequests: get().outletRequests.map((r) => r.id === requestId ? { ...r, status: 'CONVERTED_TO_ORDER' } : r),
          toastMessage: `Order ${order.id} confirmed and stock reserved`,
        });
        return order;
      },
      updateOutletOrderStatus: (orderId, status) => set({
        outletOrders: get().outletOrders.map((o) => o.id === orderId ? { ...o, status, updatedAt: new Date().toISOString() } : o),
        toastMessage: `Order status updated to ${status}`,
      }),
      createWholesaleOrderFromOffer: (offerId, agreedPrice, paymentTerms) => {
        const offer = get().wholesaleOffers.find((o) => o.id === offerId);
        const shopName = offer ? offer.shopName : 'Wholesale Retailer';
        const order: WholesaleOrder = {
          id: `WSO-${Date.now().toString().slice(-6)}`,
          offerId,
          shopId: offer?.shopId || 'shop-1',
          shopName,
          productId: offer?.productId || 'prod-avakaya',
          productName: offer?.productName || 'Pickle Product',
          batchId: offer?.batchId || 'BATCH-2026-001',
          packetSize: offer?.packetSize || '50 g',
          packetCount: offer?.packetCount || 50,
          totalQuantityKg: offer?.totalQuantityKg || 5,
          agreedPricePerPacket: agreedPrice,
          totalValueInr: roundQty(agreedPrice * (offer?.packetCount || 50)),
          expectedDeliveryDate: addDaysToIsoDate(getTodayIsoDate(), 3),
          status: 'Order Confirmed',
          paymentTerms,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          timeline: [
            { label: 'Order Confirmed', timestamp: 'Just now', completed: true, current: true },
            { label: 'Repackaged & Packed', timestamp: 'Pending', completed: false },
            { label: 'Ready for Dispatch', timestamp: 'Pending', completed: false },
            { label: 'Dispatched', timestamp: 'Pending', completed: false },
            { label: 'Delivered', timestamp: 'Pending', completed: false },
          ],
        };
        set({
          wholesaleOrders: [order, ...get().wholesaleOrders],
          wholesaleOffers: get().wholesaleOffers.map((o) => (o.id === offerId ? { ...o, status: 'Accepted' } : o)),
          toastMessage: `Created confirmed wholesale order ${order.id}`,
        });
        b2bSupabaseRepository.upsertWholesaleOrder(order).catch(() => {});
        const acceptedOffer = get().wholesaleOffers.find((o) => o.id === offerId);
        if (acceptedOffer) b2bSupabaseRepository.upsertWholesaleOffer(acceptedOffer).catch(() => {});
        return order;
      },
      updateWholesaleOrderStatus: (orderId, status) => {
        const updatedOrders = get().wholesaleOrders.map((o) =>
          o.id === orderId ? { ...o, status, updatedAt: new Date().toISOString() } : o
        );
        set({
          wholesaleOrders: updatedOrders,
          toastMessage: `Updated wholesale order status to ${status}`,
        });
        const target = updatedOrders.find((o) => o.id === orderId);
        if (target) b2bSupabaseRepository.upsertWholesaleOrder(target).catch(() => {});
      },

      resetDemoData: () => {
        set({
          customerProducts: INITIAL_CUSTOMER_PRODUCTS,
          customerOrders: INITIAL_CUSTOMER_ORDERS,
          returns: INITIAL_RETURNS,
          customerComplaints: INITIAL_CUSTOMER_COMPLAINTS,
          tasteProfile: INITIAL_TASTE_PROFILE,
          supplierIngredients: INITIAL_SUPPLIER_INGREDIENTS,
          quotations: INITIAL_QUOTATIONS,
          supplierOrders: INITIAL_SUPPLIER_ORDERS,
          shipments: INITIAL_SHIPMENTS,
          qualityRecords: INITIAL_QUALITY_RECORDS,
          invoices: INITIAL_INVOICES,
          batches: INITIAL_BATCHES,
          finishedGoods: INITIAL_FINISHED_GOODS,
          finishedInventoryLots: [],
          activePlantStaffId: 'emp-8',
          manufacturerComplaints: INITIAL_MANUFACTURER_COMPLAINTS,
          auditLogs: INITIAL_AUDIT_LOGS,
          notifications: INITIAL_NOTIFICATIONS,
          conversations: INITIAL_CONVERSATIONS,
          chatMessages: INITIAL_CHAT_MESSAGES,
          toastMessage: 'Demo data restored to defaults',
        });
      },
    }),
    {
      name: 'picklepro-demo-storage-v1',
      version: 1,
      storage: createJSONStorage(() => AsyncStorage),
      migrate: (persistedState: unknown, _version: number) => {
        const persisted =
          persistedState && typeof persistedState === 'object'
            ? (persistedState as Partial<AppState>)
            : {};
        return {
          ...persisted,
          tasteProfile:
            parseTasteProfile(persisted.tasteProfile) ?? INITIAL_TASTE_PROFILE,
        } as AppState;
      },
      partialize: (state) => ({
        role: state.role,
        authorizedRoles: state.authorizedRoles,
        language: state.language,
        hasCompletedOnboarding: state.hasCompletedOnboarding,
        isAuthenticated: state.isAuthenticated,
        customerUser: state.customerUser,
        supplierProfile: state.supplierProfile,
        manufacturerProfile: state.manufacturerProfile,
        cart: state.cart,
        wishlistIds: state.wishlistIds,
        stockAlertProductIds: state.stockAlertProductIds,
        localAvailabilityOverrides: state.localAvailabilityOverrides,
        customerOrders: state.customerOrders,
        returns: state.returns,
        customerComplaints: state.customerComplaints,
        tasteProfile: state.tasteProfile,
        selectedAddress: state.selectedAddress,
        addresses: state.addresses,
        supplierIngredients: state.supplierIngredients,
        quotations: state.quotations,
        supplierOrders: state.supplierOrders,
        shipments: state.shipments,
        qualityRecords: state.qualityRecords,
        invoices: state.invoices,
        batches: state.batches,
        pickleRecipes: state.pickleRecipes,
        inventoryLots: state.inventoryLots,
        plantEmployees: state.plantEmployees,
        activePlantStaffId: state.activePlantStaffId,
        batchCreationDraft: state.batchCreationDraft,
        finishedGoods: state.finishedGoods,
        finishedInventoryLots: state.finishedInventoryLots,
        digitizedNotebooks: state.digitizedNotebooks,
        manufacturerComplaints: state.manufacturerComplaints,
        auditLogs: state.auditLogs,
        notifications: state.notifications,
        conversations: state.conversations,
        chatMessages: state.chatMessages,
      }),
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
    }
  )
);
