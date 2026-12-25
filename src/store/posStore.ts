import { create } from 'zustand';
import type {
  CatalogItem,
  Category,
  OrderDetail,
  OrderRecord,
  OutletProfile,
    PaymentInput,
  Shift,
  TaxMode,
  User,
  VerticalPreset,
} from '../shared/types';
import { type CartTotalsSummary } from '../shared/pricing';
import { computeCartTotals } from '../shared/rules';

export interface CartLine {
  localId: string;
  item: CatalogItem;
  quantity: number;
  discountMinor: number;
  assignedStaffId: string | null;
  notes: string;
  kitchenStatus: 'NONE' | 'PENDING' | 'PRINTED';
  serialNumbers?: string[];
  modifiers: Array<{ modifier_id: string | null; modifier_name: string; price_delta_minor: number }>;
}

interface PosState {
  profile: OutletProfile | null;
  activeUser: User | null;
  activeShift: Shift | null;
  users: User[];
  categories: Category[];
  catalog: CatalogItem[];
  heldOrders: OrderRecord[];

  // Active Cart Context
  cart: CartLine[];
  existingOrderId: string | null;
  tableTag: string;
  customerName: string;
  customerPhone: string;
  orderNotes: string;
  lastCompletedOrder: OrderDetail | null;

  // Actions
  bootstrap: () => Promise<void>;
  switchVertical: (preset: VerticalPreset, managerPin?: string) => Promise<void>;
  setVatConfig: (vatRegistered: boolean, defaultTaxMode: TaxMode, defaultVatRateBps: number, managerPin?: string) => Promise<void>;
  loginWithPin: (pin: string) => Promise<User | null>;
  logout: () => void;
  openShift: (openingFloatMinor: number) => Promise<Shift>;
  refreshCatalogAndHeld: () => Promise<void>;

  addToCart: (item: CatalogItem) => void;
  updateCartQty: (localId: string, quantity: number) => void;
  updateCartDiscount: (localId: string, discountMinor: number) => void;
  assignLineStaff: (localId: string, staffId: string | null) => void;
  updateLineNotes: (localId: string, notes: string) => void;
  updateLineSerials: (localId: string, serials: string[]) => void;
  updateLineModifiers: (localId: string, modifiers: CartLine['modifiers']) => void;
  removeCartLine: (localId: string) => void;
  setCartMeta: (meta: Partial<{ tableTag: string; customerName: string; customerPhone: string; orderNotes: string }>) => void;
  clearCart: () => void;

  parkCurrentOrder: () => Promise<OrderDetail>;
  loadHeldOrder: (orderId: string) => Promise<void>;
  checkoutCart: (
    payments: PaymentInput[],
    orderType: 'DIRECT_SALE' | 'DINE_IN' | 'TAKEAWAY' | 'SERVICE_CHECKOUT',
    customerId?: string | null
  ) => Promise<OrderDetail>;
  getCartTotals: () => CartTotalsSummary;
}

function pushPresence(user: User | null, shift: Shift | null): void {
  const presence = user
    ? {
        user_id: user.id,
        user_name: user.full_name,
        role: user.role,
        shift_id: shift && shift.status === 'OPEN' ? shift.id : null,
      }
    : null;
  void window.posApi.setTerminalPresence(presence).catch(() => {});
}

export const usePosStore = create<PosState>((set, get) => ({
  profile: null,
  activeUser: null,
  activeShift: null,
  users: [],
  categories: [],
  catalog: [],
  heldOrders: [],

  cart: [],
  existingOrderId: null,
  tableTag: '',
  customerName: '',
  customerPhone: '',
  orderNotes: '',
  lastCompletedOrder: null,

  bootstrap: async () => {
    const profile = await window.posApi.getProfile();
    const [users, activeShift, categories, catalog, heldOrders] = await Promise.all([
      window.posApi.listUsers(),
      window.posApi.getActiveShift(),
      window.posApi.listCategories(profile.vertical_preset),
      window.posApi.listCatalog(profile.vertical_preset),
      window.posApi.listOrders('HELD'),
    ]);
    set({ profile, users, activeShift, categories, catalog, heldOrders });
  },

  switchVertical: async (preset, managerPin) => {
    const profile = await window.posApi.switchVerticalPreset(preset, undefined, managerPin);
    const [categories, catalog] = await Promise.all([
      window.posApi.listCategories(preset),
      window.posApi.listCatalog(preset),
    ]);
    set({
      profile,
      categories,
      catalog,
      cart: [],
      existingOrderId: null,
      tableTag: '',
      customerName: '',
      customerPhone: '',
      orderNotes: '',
    });
  },

  setVatConfig: async (vatRegistered, defaultTaxMode, defaultVatRateBps, managerPin) => {
    const profile = await window.posApi.setVatConfig(vatRegistered, defaultTaxMode, defaultVatRateBps, managerPin);
    set({ profile });
  },

  loginWithPin: async (pin) => {
    const user = await window.posApi.verifyPin(pin);
    if (user) {
      const activeShift = await window.posApi.getActiveShift();
      set({ activeUser: user, activeShift });
      pushPresence(user, activeShift);
    }
    return user;
  },

  logout: () => {
    set({ activeUser: null });
    pushPresence(null, null);
  },

  openShift: async (openingFloatMinor) => {
    const { activeUser } = get();
    if (!activeUser) throw new Error('Login required before opening shift.');
    const shift = await window.posApi.openShift(activeUser.id, openingFloatMinor);
    set({ activeShift: shift });
    pushPresence(activeUser, shift);
    return shift;
  },

  refreshCatalogAndHeld: async () => {
    const { profile } = get();
    if (!profile) return;
    const [catalog, heldOrders, activeShift] = await Promise.all([
      window.posApi.listCatalog(profile.vertical_preset),
      window.posApi.listOrders('HELD'),
      window.posApi.getActiveShift(),
    ]);
    set({ catalog, heldOrders, activeShift });
    pushPresence(get().activeUser, activeShift);
  },

  addToCart: (item) => {
    const { cart, profile } = get();
    const isRestaurant = profile?.feature_flags.enableKitchenTicket ?? false;
    const isSerialized = (item.is_serialized ?? 0) === 1;

    // Serialized items are tracked one unit per line; never merge or increment.
    if (isSerialized) {
      const kitchenStatus = isRestaurant && item.printer_route !== 'RECEIPT' ? 'PENDING' : 'NONE';
      set({
        cart: [
          ...cart,
          {
            localId: crypto.randomUUID(),
            item,
            quantity: 1,
            discountMinor: 0,
            assignedStaffId: null,
            notes: '',
            kitchenStatus,
            serialNumbers: [],
            modifiers: [],
          },
        ],
      });
      return;
    }

    // For restaurant kitchen items, keep separate line if previous line was already printed
    const existing = cart.find(
      (c) => c.item.id === item.id && (c.kitchenStatus === 'NONE' || c.kitchenStatus === 'PENDING')
    );

    if (existing) {
      set({
        cart: cart.map((c) =>
          c.localId === existing.localId ? { ...c, quantity: c.quantity + 1 } : c
        ),
      });
      return;
    }

    const kitchenStatus = isRestaurant && item.printer_route !== 'RECEIPT' ? 'PENDING' : 'NONE';
    set({
      cart: [
        ...cart,
        {
          localId: crypto.randomUUID(),
          item,
          quantity: 1,
          discountMinor: 0,
          assignedStaffId: null,
          notes: '',
          kitchenStatus,
          modifiers: [],
        },
      ],
    });
  },

  updateCartQty: (localId, quantity) => {
    if (quantity <= 0) {
      get().removeCartLine(localId);
      return;
    }
    set({
      cart: get().cart.map((c) => (c.localId === localId ? { ...c, quantity } : c)),
    });
  },

  updateCartDiscount: (localId, discountMinor) => {
    set({
      cart: get().cart.map((c) =>
        c.localId === localId ? { ...c, discountMinor: Math.max(0, Math.round(discountMinor)) } : c
      ),
    });
  },

  assignLineStaff: (localId, staffId) => {
    set({
      cart: get().cart.map((c) => (c.localId === localId ? { ...c, assignedStaffId: staffId } : c)),
    });
  },

  updateLineNotes: (localId, notes) => {
    set({
      cart: get().cart.map((c) => (c.localId === localId ? { ...c, notes } : c)),
    });
  },

  updateLineSerials: (localId, serials) => {
    set({
      cart: get().cart.map((c) => (c.localId === localId ? { ...c, serialNumbers: serials } : c)),
    });
  },

  updateLineModifiers: (localId, modifiers) => {
    set({
      cart: get().cart.map((c) => (c.localId === localId ? { ...c, modifiers } : c)),
    });
  },

  removeCartLine: (localId) => {
    set({ cart: get().cart.filter((c) => c.localId !== localId) });
  },

  setCartMeta: (meta) => set(meta),

  clearCart: () =>
    set({
      cart: [],
      existingOrderId: null,
      tableTag: '',
      customerName: '',
      customerPhone: '',
      orderNotes: '',
      lastCompletedOrder: null,
    }),

  parkCurrentOrder: async () => {
    const { activeUser, cart, existingOrderId, tableTag, customerName, customerPhone, orderNotes } = get();
    if (!activeUser) throw new Error('User login required.');
    const detail = await window.posApi.parkOrder({
      existing_order_id: existingOrderId,
      user_id: activeUser.id,
      table_tag: tableTag || null,
      customer_name: customerName || null,
      customer_phone: customerPhone || null,
      notes: orderNotes || null,
      items: cart.map((c) => ({
        item_id: c.item.id,
        quantity: c.quantity,
        discount_minor: c.discountMinor,
        assigned_staff_id: c.assignedStaffId,
        notes: c.notes || null,
        kitchen_status: c.kitchenStatus,
        modifiers: c.modifiers.length > 0 ? c.modifiers : null,
      })),
    });
    await get().refreshCatalogAndHeld();
    get().clearCart();
    return detail;
  },

  loadHeldOrder: async (orderId) => {
    const detail = await window.posApi.getOrderDetail(orderId);
    if (!detail) throw new Error('Held order not found.');
    const { catalog } = get();

    const lines: CartLine[] = detail.items.map((oi) => {
      const catItem = catalog.find((c) => c.id === oi.item_id)!;
      return {
        localId: crypto.randomUUID(),
        item: catItem,
        quantity: oi.quantity,
        discountMinor: oi.discount_minor,
        assignedStaffId: oi.assigned_staff_id,
        notes: oi.notes ?? '',
        kitchenStatus: oi.kitchen_status,
        modifiers: (oi.modifiers ?? []).map((m) => ({
          modifier_id: m.modifier_id ?? null,
          modifier_name: m.modifier_name,
          price_delta_minor: m.price_delta_minor,
        })),
      };
    });

    set({
      cart: lines,
      existingOrderId: detail.order.id,
      tableTag: detail.order.table_tag ?? '',
      customerName: detail.order.customer_name ?? '',
      customerPhone: detail.order.customer_phone ?? '',
      orderNotes: detail.order.notes ?? '',
    });
  },

  checkoutCart: async (payments, orderType, customerId) => {
    const { activeUser, cart, existingOrderId, tableTag, customerName, customerPhone, orderNotes } = get();
    if (!activeUser) throw new Error('User login required.');

    const detail = await window.posApi.completeCheckout({
      existing_order_id: existingOrderId,
      user_id: activeUser.id,
      customer_id: customerId ?? null,
      order_type: orderType,
      table_tag: tableTag || null,
      customer_name: customerName || null,
      customer_phone: customerPhone || null,
      notes: orderNotes || null,
      items: cart.map((c) => ({
        item_id: c.item.id,
        quantity: c.quantity,
        discount_minor: c.discountMinor,
        assigned_staff_id: c.assignedStaffId,
        notes: c.notes || null,
        kitchen_status: c.kitchenStatus,
        serial_numbers: c.serialNumbers ?? null,
        modifiers: c.modifiers.length > 0 ? c.modifiers : null,
      })),
      payments,
    });

    set({ lastCompletedOrder: detail });
    get().clearCart();
    set({ lastCompletedOrder: detail });
    await get().refreshCatalogAndHeld();
    return detail;
  },

  getCartTotals: () => {
    const { cart, profile, users } = get();
    return computeCartTotals({
      cart: cart.map((line) => ({
        item: { selling_price_minor: line.item.selling_price_minor, tax_rate_bps: line.item.tax_rate_bps },
        quantity: line.quantity,
        discountMinor: line.discountMinor,
        assignedStaffId: line.assignedStaffId,
        modifiers: line.modifiers,
      })),
      profile,
      users,
    });
  },
}));