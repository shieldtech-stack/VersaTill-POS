import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  CatalogItemInput,
  CheckoutRequest,
  CreateCustomerInput,
  CreateSupplierInput,
  CreatePurchaseRequest,
  ReceivePurchaseRequest,
  CustomerDisplayState,
  CustomerPaymentRequest,
  UpdateCustomerInput,
  CashMovementRequest,
  ExpenseRequest,
  OrderStatus,
  ParkOrderRequest,
  ReturnRequest,
  PosApi,
  PrinterConfig,
  StockAdjustmentRequest,
  StartStocktakeRequest,
  RecordStocktakeCountRequest,
  FinaliseStocktakeRequest,
  LocalServerConfig,
  LocalServerRegistrationInput,
  LocalServerTestInput,
  BackupStatus,
  BackupFileInfo,
  BackupVerificationResult,
  BackupResult,
  RestoreResult,
  SyncConfig,
  TerminalPresence,
  VerticalPreset,
} from '../src/shared/types';

const posApi: PosApi = {
  getDbPath: () => ipcRenderer.invoke('pos:getDbPath'),
  getProfile: () => ipcRenderer.invoke('pos:getProfile'),
  switchVerticalPreset: (preset: VerticalPreset, businessName?: string, managerPin?: string) =>
    ipcRenderer.invoke('pos:switchVerticalPreset', preset, businessName, managerPin),
  setVatConfig: (vatRegistered: boolean, defaultTaxMode: import('../src/shared/types').TaxMode, defaultVatRateBps: number, managerPin?: string) =>
    ipcRenderer.invoke('pos:setVatConfig', vatRegistered, defaultTaxMode, defaultVatRateBps, managerPin),
  updateBusinessCapabilities: (capabilities: import('../src/shared/types').BusinessCapability[], managerPin?: string) =>
    ipcRenderer.invoke('pos:updateBusinessCapabilities', capabilities, managerPin),
  updateBusinessProfile: (input: import('../src/shared/types').BusinessProfileInput, managerPin?: string) =>
    ipcRenderer.invoke('pos:updateBusinessProfile', input, managerPin),
  getPayHeroConfig: () => ipcRenderer.invoke('pos:getPayHeroConfig'),
  savePayHeroConfig: (config: import('../src/shared/types').PayHeroConfig, managerPin?: string) =>
    ipcRenderer.invoke('pos:savePayHeroConfig', config, managerPin),
  initiateMpesaStkPush: (input: { amountMinor: number; phone: string; merchantReference: string; customerName?: string }) =>
    ipcRenderer.invoke('pos:initiateMpesaStkPush', input),
  getMpesaPaymentStatus: (reference: string) => ipcRenderer.invoke('pos:getMpesaPaymentStatus', reference),
  listMpesaPayments: (status?: import('../src/shared/types').PaymentProviderTransactionStatus | 'ALL') =>
    ipcRenderer.invoke('pos:listMpesaPayments', status),
  getSetupStatus: () => ipcRenderer.invoke('pos:getSetupStatus'),
  saveSetupDraft: (draft: Partial<import('../src/shared/types').SetupDraft>) =>
    ipcRenderer.invoke('pos:saveSetupDraft', draft),
  completeSetup: (input: import('../src/shared/types').CompleteSetupInput) =>
    ipcRenderer.invoke('pos:completeSetup', input),
  listUsers: () => ipcRenderer.invoke('pos:listUsers'),
  verifyPin: (pin: string) => ipcRenderer.invoke('pos:verifyPin', pin),
  getActiveShift: () => ipcRenderer.invoke('pos:getActiveShift'),
  openShift: (userId: string, openingFloatMinor: number) =>
    ipcRenderer.invoke('pos:openShift', userId, openingFloatMinor),
  getZReportPreview: (shiftId: string) => ipcRenderer.invoke('pos:getZReportPreview', shiftId),
  closeShift: (shiftId: string, closedByUserId: string, countedCashMinor: number, countedFloatMinor: number) =>
    ipcRenderer.invoke('pos:closeShift', shiftId, closedByUserId, countedCashMinor, countedFloatMinor),
  listCatalog: (verticalFilter) => ipcRenderer.invoke('pos:listCatalog', verticalFilter),
  listCategories: (verticalFilter) => ipcRenderer.invoke('pos:listCategories', verticalFilter),
  listAuditLog: (limit?: number, actorUserId?: string, action?: string) =>
    ipcRenderer.invoke('pos:listAuditLog', limit, actorUserId, action),
  createAppointment: (input: any) => ipcRenderer.invoke('pos:createAppointment', input),
  getAppointment: (id: string) => ipcRenderer.invoke('pos:getAppointment', id),
  listAppointments: (opts?: any) => ipcRenderer.invoke('pos:listAppointments', opts),
  updateAppointmentStatus: (id: string, status: string, orderId?: string | null) =>
    ipcRenderer.invoke('pos:updateAppointmentStatus', id, status, orderId),
  cancelAppointment: (id: string) => ipcRenderer.invoke('pos:cancelAppointment', id),
  deleteAppointment: (id: string) => ipcRenderer.invoke('pos:deleteAppointment', id),
  linkAppointmentToOrder: (appointmentId: string, orderId: string) =>
    ipcRenderer.invoke('pos:linkAppointmentToOrder', appointmentId, orderId),
  getCustomerVisitHistory: (customerId: string, limit?: number) =>
    ipcRenderer.invoke('pos:getCustomerVisitHistory', customerId, limit),
  createCategory: (name: string, verticalScope: string, colorHex: string | null, managerPin: string) =>
    ipcRenderer.invoke('pos:createCategory', name, verticalScope, colorHex, managerPin),
  deleteCategory: (id: string, managerPin: string) => ipcRenderer.invoke('pos:deleteCategory', id, managerPin),
  parkOrder: (req: ParkOrderRequest) => ipcRenderer.invoke('pos:parkOrder', req),
  completeCheckout: (req: CheckoutRequest) => ipcRenderer.invoke('pos:completeCheckout', req),
  listOrders: (status?: OrderStatus | 'ALL', shiftId?: string) =>
    ipcRenderer.invoke('pos:listOrders', status, shiftId),
  getOrderDetail: (orderId: string) => ipcRenderer.invoke('pos:getOrderDetail', orderId),
  markKitchenPrinted: (orderId: string) => ipcRenderer.invoke('pos:markKitchenPrinted', orderId),
  voidOrder: (orderId: string, managerPin: string, reason: string) =>
    ipcRenderer.invoke('pos:voidOrder', orderId, managerPin, reason),
  processReturn: (req: ReturnRequest) => ipcRenderer.invoke('pos:processReturn', req),
  returnOrder: (req: ReturnRequest) => ipcRenderer.invoke('pos:returnOrder', req),
  getReturnDetail: (id: string) => ipcRenderer.invoke('pos:getReturnDetail', id),
  listReturns: (originalOrderId?: string) => ipcRenderer.invoke('pos:listReturns', originalOrderId),
  adjustStock: (req: StockAdjustmentRequest, managerPin?: string) => ipcRenderer.invoke('pos:adjustStock', req, managerPin),
  listSuppliers: (activeOnly?: boolean) => ipcRenderer.invoke('pos:listSuppliers', activeOnly),
  getSupplier: (id: string) => ipcRenderer.invoke('pos:getSupplier', id),
  searchSuppliers: (query: string) => ipcRenderer.invoke('pos:searchSuppliers', query),
  getSupplierHistory: (supplierId: string) => ipcRenderer.invoke('pos:getSupplierHistory', supplierId),
  createSupplier: (input: CreateSupplierInput, managerPin?: string) => ipcRenderer.invoke('pos:createSupplier', input, managerPin),
  updateSupplier: (id: string, input: CreateSupplierInput, managerPin?: string) => ipcRenderer.invoke('pos:updateSupplier', id, input, managerPin),
  deactivateSupplier: (id: string, managerPin?: string) => ipcRenderer.invoke('pos:deactivateSupplier', id, managerPin),
  createPurchase: (req: CreatePurchaseRequest) => ipcRenderer.invoke('pos:createPurchase', req),
  getPurchaseDetail: (id: string) => ipcRenderer.invoke('pos:getPurchaseDetail', id),
  listPurchases: (supplierId?: string) => ipcRenderer.invoke('pos:listPurchases', supplierId),
  receivePurchase: (req: ReceivePurchaseRequest) => ipcRenderer.invoke('pos:receivePurchase', req),
  cancelPurchase: (purchaseId: string, managerPin: string) => ipcRenderer.invoke('pos:cancelPurchase', purchaseId, managerPin),
  startStocktake: (req: StartStocktakeRequest) => ipcRenderer.invoke('pos:startStocktake', req),
  recordStocktakeCount: (req: RecordStocktakeCountRequest) => ipcRenderer.invoke('pos:recordStocktakeCount', req),
  finaliseStocktake: (req: FinaliseStocktakeRequest) => ipcRenderer.invoke('pos:finaliseStocktake', req),
  cancelStocktake: (sessionId: string, userId?: string) => ipcRenderer.invoke('pos:cancelStocktake', sessionId, userId),
  getStocktakeDetail: (sessionId: string) => ipcRenderer.invoke('pos:getStocktakeDetail', sessionId),
  listStocktakeSessions: () => ipcRenderer.invoke('pos:listStocktakeSessions'),
  transferTableTag: (orderId: string, newTableTag: string | null, managerPin?: string) => ipcRenderer.invoke('pos:transferTableTag', orderId, newTableTag, managerPin),
  splitOrder: (originalOrderId: string, itemIds: string[], newTableTag: string | null, userId: string) => ipcRenderer.invoke('pos:splitOrder', originalOrderId, itemIds, newTableTag, userId),
  // WO-VT-044: modifiers and recipes
  listModifierGroups: () => ipcRenderer.invoke('pos:listModifierGroups'),
  createModifierGroup: (input: any, managerPin: string) => ipcRenderer.invoke('pos:createModifierGroup', input, managerPin),
  updateModifierGroup: (id: string, input: any, managerPin: string) => ipcRenderer.invoke('pos:updateModifierGroup', id, input, managerPin),
  deleteModifierGroup: (id: string, managerPin: string) => ipcRenderer.invoke('pos:deleteModifierGroup', id, managerPin),
  listModifiers: (groupId?: string) => ipcRenderer.invoke('pos:listModifiers', groupId),
  createModifier: (input: any, managerPin: string) => ipcRenderer.invoke('pos:createModifier', input, managerPin),
  updateModifier: (id: string, input: any, managerPin: string) => ipcRenderer.invoke('pos:updateModifier', id, input, managerPin),
  deleteModifier: (id: string, managerPin: string) => ipcRenderer.invoke('pos:deleteModifier', id, managerPin),
  listItemModifierGroups: (itemId: string) => ipcRenderer.invoke('pos:listItemModifierGroups', itemId),
  setItemModifierGroups: (itemId: string, groupIds: string[], managerPin: string) => ipcRenderer.invoke('pos:setItemModifierGroups', itemId, groupIds, managerPin),
  listRecipes: (parentItemId?: string) => ipcRenderer.invoke('pos:listRecipes', parentItemId),
  createRecipe: (input: any, managerPin: string) => ipcRenderer.invoke('pos:createRecipe', input, managerPin),
  deleteRecipe: (id: string, managerPin: string) => ipcRenderer.invoke('pos:deleteRecipe', id, managerPin),
  createCatalogItem: (input: CatalogItemInput, managerPin: string) =>
    ipcRenderer.invoke('pos:createCatalogItem', input, managerPin),
  updateCatalogItem: (id: string, input: CatalogItemInput, managerPin: string) =>
    ipcRenderer.invoke('pos:updateCatalogItem', id, input, managerPin),
  deactivateCatalogItem: (id: string, managerPin: string) =>
    ipcRenderer.invoke('pos:deactivateCatalogItem', id, managerPin),
  listSerialUnits: (itemId?: string) => ipcRenderer.invoke('pos:listSerialUnits', itemId),
  createSerialUnit: (input: { item_id: string; serial_number: string; notes?: string | null }, managerPin: string) =>
    ipcRenderer.invoke('pos:createSerialUnit', input, managerPin),
  deleteSerialUnit: (id: string, managerPin: string) => ipcRenderer.invoke('pos:deleteSerialUnit', id, managerPin),
  setCatalogItemActive: (id: string, active: boolean, managerPin: string) =>
    ipcRenderer.invoke('pos:setCatalogItemActive', id, active, managerPin),
  listCustomers: () => ipcRenderer.invoke('pos:listCustomers'),
  getCustomer: (id: string) => ipcRenderer.invoke('pos:getCustomer', id),
  createCustomer: (input: CreateCustomerInput) => ipcRenderer.invoke('pos:createCustomer', input),
  updateCustomer: (id: string, input: UpdateCustomerInput) => ipcRenderer.invoke('pos:updateCustomer', id, input),
  getCustomerBalance: (customerId: string) => ipcRenderer.invoke('pos:getCustomerBalance', customerId),
  searchCustomers: (query: string) => ipcRenderer.invoke('pos:searchCustomers', query),
  getCustomerHistory: (customerId: string) => ipcRenderer.invoke('pos:getCustomerHistory', customerId),
  listCustomerLedger: (customerId: string) => ipcRenderer.invoke('pos:listCustomerLedger', customerId),
  recordCustomerPayment: (req: CustomerPaymentRequest) => ipcRenderer.invoke('pos:recordCustomerPayment', req),
  recordCashMovement: (req: CashMovementRequest) => ipcRenderer.invoke('pos:recordCashMovement', req),
  getCashMovement: (id: string) => ipcRenderer.invoke('pos:getCashMovement', id),
  listCashMovements: (shiftId?: string) => ipcRenderer.invoke('pos:listCashMovements', shiftId),
  recordExpense: (req: ExpenseRequest) => ipcRenderer.invoke('pos:recordExpense', req),
  listExpenses: (shiftId?: string) => ipcRenderer.invoke('pos:listExpenses', shiftId),
  getExpenseSummary: (shiftId?: string) => ipcRenderer.invoke('pos:getExpenseSummary', shiftId),
  printHtml: (html: string, silent?: boolean) => ipcRenderer.invoke('pos:printHtml', html, silent),
  printReceipt: (orderId: string, reprint?: boolean) =>
    ipcRenderer.invoke('pos:printReceipt', orderId, reprint === true),
  printKitchenTicket: (orderId: string, route: string) =>
    ipcRenderer.invoke('pos:printKitchenTicket', orderId, route),
  getPrinterConfig: () => ipcRenderer.invoke('pos:getPrinterConfig'),
  setPrinterConfig: (config: PrinterConfig) => ipcRenderer.invoke('pos:setPrinterConfig', config),
  getTerminalName: () => ipcRenderer.invoke('pos:getTerminalName'),
  setTerminalName: (name: string) => ipcRenderer.invoke('pos:setTerminalName', name),
  setTerminalPresence: (presence: TerminalPresence | null) =>
    ipcRenderer.invoke('pos:setTerminalPresence', presence),
  getSyncConfig: () => ipcRenderer.invoke('pos:getSyncConfig'),
  setSyncConfig: (config: SyncConfig) => ipcRenderer.invoke('pos:setSyncConfig', config),
  getSyncStatus: () => ipcRenderer.invoke('pos:getSyncStatus'),
  getRemoteServicesStatus: () => ipcRenderer.invoke('pos:getRemoteServicesStatus'),
  syncNow: () => ipcRenderer.invoke('pos:syncNow'),
  retryFailedSync: () => ipcRenderer.invoke('pos:retryFailedSync'),
  getLocalServerConfig: () => ipcRenderer.invoke('pos:getLocalServerConfig'),
  setLocalServerConfig: (config: LocalServerConfig, managerPin: string) =>
    ipcRenderer.invoke('pos:setLocalServerConfig', config, managerPin),
  getLocalServerStatus: () => ipcRenderer.invoke('pos:getLocalServerStatus'),
  getLocalClientConfig: () => ipcRenderer.invoke('pos:getLocalClientConfig'),
  setLocalClientRouting: (enabled: boolean) => ipcRenderer.invoke('pos:setLocalClientRouting', enabled),
  regenerateLocalServerPairingCode: (managerPin: string) =>
    ipcRenderer.invoke('pos:regenerateLocalServerPairingCode', managerPin),
  listRegisteredTerminals: () => ipcRenderer.invoke('pos:listRegisteredTerminals'),
  revokeBusinessTerminal: (terminalId: string, managerPin: string) =>
    ipcRenderer.invoke('pos:revokeBusinessTerminal', terminalId, managerPin),
  registerWithLocalServer: (input: LocalServerRegistrationInput) =>
    ipcRenderer.invoke('pos:registerWithLocalServer', input),
  testLocalServerConnection: (input?: LocalServerTestInput) =>
    ipcRenderer.invoke('pos:testLocalServerConnection', input),
  getBackupStatus: () => ipcRenderer.invoke('pos:getBackupStatus'),
  createBackup: () => ipcRenderer.invoke('pos:createBackup'),
  listBackups: () => ipcRenderer.invoke('pos:listBackups'),
  verifyBackup: (backupPath: string) => ipcRenderer.invoke('pos:verifyBackup', backupPath),
  restoreBackup: (backupPath: string, managerPin: string) =>
    ipcRenderer.invoke('pos:restoreBackup', backupPath, managerPin),
  isFullScreen: () => ipcRenderer.invoke('pos:isFullScreen'),
  toggleFullScreen: () => ipcRenderer.invoke('pos:toggleFullScreen'),
  onFullScreenChange: (callback: (isFullScreen: boolean) => void) => {
    const listener = (_event: IpcRendererEvent, isFullScreen: boolean) => callback(isFullScreen);
    ipcRenderer.on('pos:fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('pos:fullscreen-changed', listener);
  },
  openCustomerDisplay: () => ipcRenderer.invoke('pos:openCustomerDisplay'),
  closeCustomerDisplay: () => ipcRenderer.invoke('pos:closeCustomerDisplay'),
  isCustomerDisplayOpen: () => ipcRenderer.invoke('pos:isCustomerDisplayOpen'),
  getCustomerDisplayState: () => ipcRenderer.invoke('pos:getCustomerDisplayState'),
  updateCustomerDisplay: (state: CustomerDisplayState) =>
    ipcRenderer.send('pos:updateCustomerDisplay', state),
  onCustomerDisplayUpdate: (callback: (state: CustomerDisplayState) => void) => {
    const listener = (_event: IpcRendererEvent, state: CustomerDisplayState) => callback(state);
    ipcRenderer.on('pos:customer-display-update', listener);
    return () => ipcRenderer.removeListener('pos:customer-display-update', listener);
  },
  onCustomerDisplayChange: (callback: (open: boolean) => void) => {
    const listener = (_event: IpcRendererEvent, open: boolean) => callback(open);
    ipcRenderer.on('pos:customer-display-changed', listener);
    return () => ipcRenderer.removeListener('pos:customer-display-changed', listener);
  },
  resetDemoDatabase: (managerPin?: string) => ipcRenderer.invoke('pos:resetDemoDatabase', managerPin),
};

contextBridge.exposeInMainWorld('posApi', posApi);
