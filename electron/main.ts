import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'node:path';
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
  PrinterConfig,
  StockAdjustmentRequest,
  StartStocktakeRequest,
  RecordStocktakeCountRequest,
  FinaliseStocktakeRequest,
  LocalServerConfig,
  LocalServerRegistrationInput,
  LocalServerTestInput,
  SyncConfig,
  CompleteSetupInput,
  SetupDraft,
  BusinessProfileInput,
  TerminalPresence,
  VerticalPreset,
} from '../src/shared/types';
import { closeDb, getDb, getDbPath } from './db/database';
import { runMigrations } from './db/schema';
import { completeSetup, getSetupStatus, saveSetupDraft } from './setup/setupController';
import { getTerminalName, setTerminalName } from './db/settings';
import * as repo from './db/repositories';
import {
  getPrinterConfig,
  printHtmlDocument,
  printKitchenTicket,
  printReceipt,
  setPrinterConfig,
} from './printing/printer';
import {
  getSyncConfig,
  getSyncStatus,
  retryFailedSync,
  setSyncConfig,
  setTerminalPresence,
  startSyncWorker,
  stopSyncWorker,
  syncNow,
} from './sync/syncWorker';
import {
  getLocalClientConfig,
  getLocalServerConfig,
  getLocalServerStatus,
  listRegisteredTerminals,
  regenerateLocalServerPairingCode,
  registerWithLocalServer,
  revokeBusinessTerminal,
  setLocalClientRouting,
  setLocalServerConfig,
  startLocalServer,
  stopLocalServer,
  testLocalServerConnection,
} from './localServer/localServerController';
import * as localClient from './localServer/localClient';
import {
  createBackupNow,
  getBackupStatus,
  listBackups,
  restoreBackupNow,
  verifyBackup,
} from './recovery/recoveryController';
import { getRemoteServicesStatus } from './remote/remoteServices';

let mainWindow: BrowserWindow | null = null;
let customerWindow: BrowserWindow | null = null;
let customerState: CustomerDisplayState | null = null;

function broadcastFullScreen(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pos:fullscreen-changed', mainWindow.isFullScreen());
  }
}

function toggleMainWindowFullScreen(): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const next = !mainWindow.isFullScreen();
  mainWindow.setFullScreen(next);
  return next;
}

function isCustomerDisplayOpen(): boolean {
  return customerWindow !== null && !customerWindow.isDestroyed();
}

function notifyCustomerDisplayChange(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pos:customer-display-changed', isCustomerDisplayOpen());
  }
}

function openCustomerDisplay(): boolean {
  if (!isCustomerDisplayOpen()) {
    const win = new BrowserWindow({
      width: 900,
      height: 700,
      minWidth: 640,
      minHeight: 480,
      title: 'VersaTill Customer Display',
      autoHideMenuBar: true,
      backgroundColor: '#0b1220',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    customerWindow = win;
    win.on('closed', () => {
      if (customerWindow === win) customerWindow = null;
      notifyCustomerDisplayChange();
    });
    if (process.env.NODE_ENV === 'development') {
      void win.loadURL('http://localhost:5173/?display=customer');
    } else {
      void win.loadFile(path.join(__dirname, '../../dist/index.html'), {
        query: { display: 'customer' },
      });
    }
    notifyCustomerDisplayChange();
  }
  customerWindow?.focus();
  return true;
}

function closeCustomerDisplay(): boolean {
  if (isCustomerDisplayOpen()) customerWindow!.close();
  return false;
}

function registerIpcHandlers(): void {
  ipcMain.handle('pos:getDbPath', () => getDbPath());
  ipcMain.handle('pos:getProfile', () => repo.getOutletProfile());
  ipcMain.handle('pos:switchVerticalPreset', (_e, preset: VerticalPreset, name?: string, managerPin?: string) =>
    repo.switchVerticalPreset(preset, name, managerPin)
  );
  ipcMain.handle(
    'pos:setVatConfig',
    (_e, vatRegistered: boolean, defaultTaxMode: import('../src/shared/types').TaxMode, defaultVatRateBps: number, managerPin?: string) =>
      repo.setVatConfig(vatRegistered, defaultTaxMode, defaultVatRateBps, managerPin)
  );
  ipcMain.handle('pos:updateBusinessCapabilities', (_e, capabilities: import('../src/shared/types').BusinessCapability[], managerPin?: string) =>
    repo.updateBusinessCapabilities(capabilities, managerPin)
  );
  ipcMain.handle('pos:updateBusinessProfile', (_e, input: BusinessProfileInput, managerPin?: string) =>
    repo.updateBusinessProfile(input, managerPin)
  );
  ipcMain.handle('pos:getPayHeroConfig', () => repo.getPayHeroConfig());
  ipcMain.handle('pos:savePayHeroConfig', (_e, config: import('../src/shared/types').PayHeroConfig, managerPin?: string) =>
    repo.savePayHeroConfig(config, managerPin)
  );
  ipcMain.handle(
    'pos:initiateMpesaStkPush',
    async (_e, input: { amountMinor: number; phone: string; merchantReference: string; customerName?: string }) => {
      const config = repo.getPayHeroConfigRaw();
      const tx = repo.createProviderTransaction({
        provider: 'PAYHERO',
        merchantReference: input.merchantReference,
        phone: input.phone,
        amountMinor: input.amountMinor,
        status: 'PENDING',
      });
      const { initiateStkPush } = await import('./payments/payhero');
      const result = await initiateStkPush(config, {
        amountMinor: input.amountMinor,
        phone: input.phone,
        merchantReference: input.merchantReference,
        customerName: input.customerName,
        callbackUrl: config.callbackUrl,
      });
      const updated = repo.updateProviderTransaction(tx.id, {
        providerReference: result.reference,
        checkoutRequestId: result.checkoutRequestId,
        status: result.status,
      });
      if (!result.success) {
        throw new Error(result.error || 'PayHero STK push failed.');
      }
      return updated;
    }
  );
  ipcMain.handle('pos:getMpesaPaymentStatus', async (_e, reference: string) => {
    const tx = repo.getProviderTransactionByProviderReference(reference) || repo.getProviderTransactionByMerchantReference(reference);
    if (!tx) return null;
    const config = repo.getPayHeroConfigRaw();
    const { queryTransactionStatus } = await import('./payments/payhero');
    const result = await queryTransactionStatus(config, tx.providerReference || reference);
    const updated = repo.updateProviderTransaction(tx.id, {
      status: result.status,
      mpesaReceipt: result.mpesaReceipt || tx.mpesaReceipt,
    });
    return updated;
  });
  ipcMain.handle('pos:listMpesaPayments', (_e, status?: import('../src/shared/types').PaymentProviderTransactionStatus | 'ALL') =>
    repo.listProviderTransactions(status ?? 'ALL')
  );
  ipcMain.handle('pos:getSetupStatus', () => getSetupStatus());
  ipcMain.handle('pos:saveSetupDraft', (_e, draft: Partial<SetupDraft>) => saveSetupDraft(draft));
  ipcMain.handle('pos:completeSetup', (_e, input: CompleteSetupInput) => completeSetup(input));
  ipcMain.handle('pos:listUsers', () => repo.listUsers());
  ipcMain.handle('pos:verifyPin', (_e, pin: string) => repo.verifyUserPin(pin));
  ipcMain.handle('pos:getActiveShift', () =>
    localClient.isClientRoutingEnabled() ? localClient.getActiveShift() : repo.getActiveShift()
  );
  ipcMain.handle('pos:openShift', (_e, userId: string, floatMinor: number) =>
    localClient.isClientRoutingEnabled()
      ? localClient.openShift(userId, floatMinor)
      : repo.openShift(userId, floatMinor)
  );
  ipcMain.handle('pos:getZReportPreview', (_e, shiftId: string) =>
    localClient.isClientRoutingEnabled()
      ? localClient.getZReportPreview(shiftId)
      : repo.getZReportPreview(shiftId)
  );
  ipcMain.handle(
    'pos:closeShift',
    (_e, shiftId: string, userId: string, countedMinor: number, countedFloatMinor: number) =>
      localClient.isClientRoutingEnabled()
        ? localClient.closeShift(shiftId, userId, countedMinor, countedFloatMinor)
        : repo.closeShift(shiftId, userId, countedMinor, countedFloatMinor)
  );
  ipcMain.handle('pos:listCatalog', (_e, verticalFilter?: VerticalPreset | 'ALL') =>
    repo.listCatalog(verticalFilter)
  );
  ipcMain.handle('pos:listCategories', (_e, verticalFilter?: VerticalPreset | 'ALL') =>
    repo.listCategories(verticalFilter)
  );
  ipcMain.handle('pos:listAuditLog', (_e, limit?: number, actorUserId?: string, action?: string) =>
    repo.listAuditLog(limit, actorUserId, action)
  );
  ipcMain.handle('pos:createAppointment', (_e, input: any) => repo.createAppointment(input));
  ipcMain.handle('pos:getAppointment', (_e, id: string) => repo.getAppointment(id));
  ipcMain.handle('pos:listAppointments', (_e, opts?: any) => repo.listAppointments(opts));
  ipcMain.handle('pos:updateAppointmentStatus', (_e, id: string, status: string, orderId?: string | null) =>
    repo.updateAppointmentStatus(id, status as any, orderId)
  );
  ipcMain.handle('pos:cancelAppointment', (_e, id: string) => repo.cancelAppointment(id));
  ipcMain.handle('pos:deleteAppointment', (_e, id: string) => repo.deleteAppointment(id));
  ipcMain.handle('pos:linkAppointmentToOrder', (_e, appointmentId: string, orderId: string) =>
    repo.linkAppointmentToOrder(appointmentId, orderId)
  );
  ipcMain.handle('pos:getCustomerVisitHistory', (_e, customerId: string, limit?: number) =>
    repo.getCustomerVisitHistory(customerId, limit)
  );
  ipcMain.handle(
    'pos:createCategory',
    (_e, name: string, verticalScope: string, colorHex: string | null, managerPin: string) =>
      repo.createCategory(name, verticalScope, colorHex, managerPin)
  );
  ipcMain.handle('pos:deleteCategory', (_e, id: string, managerPin: string) => repo.deleteCategory(id, managerPin));
  ipcMain.handle('pos:parkOrder', (_e, req: ParkOrderRequest) => repo.parkOrder(req));
  ipcMain.handle('pos:completeCheckout', (_e, req: CheckoutRequest) =>
    localClient.isClientRoutingEnabled() ? localClient.completeCheckout(req) : repo.completeCheckout(req)
  );
  ipcMain.handle('pos:listOrders', (_e, status?: OrderStatus | 'ALL', shiftId?: string) =>
    localClient.isClientRoutingEnabled()
      ? localClient.listOrders(status, shiftId)
      : repo.listOrders(status, shiftId)
  );
  ipcMain.handle('pos:getOrderDetail', (_e, orderId: string) =>
    localClient.isClientRoutingEnabled() ? localClient.getOrderDetail(orderId) : repo.getOrderDetail(orderId)
  );
  ipcMain.handle('pos:markKitchenPrinted', (_e, orderId: string) =>
    repo.markKitchenPrinted(orderId)
  );
  ipcMain.handle('pos:voidOrder', (_e, orderId: string, pin: string, reason: string) =>
    localClient.isClientRoutingEnabled()
      ? localClient.voidOrder(orderId, pin, reason)
      : repo.voidOrder(orderId, pin, reason)
  );
  ipcMain.handle('pos:processReturn', (_e, req: ReturnRequest) =>
    localClient.isClientRoutingEnabled() ? localClient.processReturn(req) : repo.processReturn(req)
  );
  ipcMain.handle('pos:returnOrder', (_e, req: ReturnRequest) =>
    localClient.isClientRoutingEnabled() ? localClient.processReturn(req) : repo.returnOrder(req)
  );
  ipcMain.handle('pos:getReturnDetail', (_e, id: string) => repo.getReturnDetail(id));
  ipcMain.handle('pos:listReturns', (_e, originalOrderId?: string) => repo.listReturns(originalOrderId));
  ipcMain.handle('pos:adjustStock', (_e, req: StockAdjustmentRequest, managerPin?: string) =>
    localClient.isClientRoutingEnabled()
      ? localClient.adjustStock(req, managerPin)
      : repo.adjustStock(req, managerPin)
  );
  ipcMain.handle('pos:listSuppliers', (_e, activeOnly?: boolean) => repo.listSuppliers(activeOnly));
  ipcMain.handle('pos:getSupplier', (_e, id: string) => repo.getSupplier(id));
  ipcMain.handle('pos:searchSuppliers', (_e, query: string) => repo.searchSuppliers(query));
  ipcMain.handle('pos:getSupplierHistory', (_e, supplierId: string) => repo.getSupplierHistory(supplierId));
  ipcMain.handle('pos:createSupplier', (_e, input: CreateSupplierInput, managerPin?: string) => repo.createSupplier(input, managerPin));
  ipcMain.handle('pos:updateSupplier', (_e, id: string, input: CreateSupplierInput, managerPin?: string) => repo.updateSupplier(id, input, managerPin));
  ipcMain.handle('pos:deactivateSupplier', (_e, id: string, managerPin?: string) => repo.deactivateSupplier(id, managerPin));
  ipcMain.handle('pos:createPurchase', (_e, req: CreatePurchaseRequest) => repo.createPurchase(req));
  ipcMain.handle('pos:getPurchaseDetail', (_e, id: string) => repo.getPurchaseDetail(id));
  ipcMain.handle('pos:listPurchases', (_e, supplierId?: string) => repo.listPurchases(supplierId));
  ipcMain.handle('pos:receivePurchase', (_e, req: ReceivePurchaseRequest) => repo.receivePurchase(req));
  ipcMain.handle('pos:cancelPurchase', (_e, purchaseId: string, managerPin: string) => repo.cancelPurchase(purchaseId, managerPin));
  ipcMain.handle('pos:startStocktake', (_e, req: StartStocktakeRequest) => repo.startStocktake(req));
  ipcMain.handle('pos:recordStocktakeCount', (_e, req: RecordStocktakeCountRequest) => repo.recordStocktakeCount(req));
  ipcMain.handle('pos:finaliseStocktake', (_e, req: FinaliseStocktakeRequest) => repo.finaliseStocktake(req));
  ipcMain.handle('pos:cancelStocktake', (_e, sessionId: string, userId?: string) => repo.cancelStocktake(sessionId, userId));
  ipcMain.handle('pos:getStocktakeDetail', (_e, sessionId: string) => repo.getStocktakeDetail(sessionId));
  ipcMain.handle('pos:listStocktakeSessions', () => repo.listStocktakeSessions());
  ipcMain.handle('pos:transferTableTag', (_e, orderId: string, newTableTag: string | null, managerPin?: string) => repo.transferTableTag(orderId, newTableTag, managerPin));
  ipcMain.handle('pos:splitOrder', (_e, originalOrderId: string, itemIds: string[], newTableTag: string | null, userId: string) => repo.splitOrder(originalOrderId, itemIds, newTableTag, userId));
  // WO-VT-044: modifiers and recipes
  ipcMain.handle('pos:listModifierGroups', () => repo.listModifierGroups());
  ipcMain.handle('pos:createModifierGroup', (_e, input: any, managerPin: string) => repo.createModifierGroup(input, managerPin));
  ipcMain.handle('pos:updateModifierGroup', (_e, id: string, input: any, managerPin: string) => repo.updateModifierGroup(id, input, managerPin));
  ipcMain.handle('pos:deleteModifierGroup', (_e, id: string, managerPin: string) => repo.deleteModifierGroup(id, managerPin));
  ipcMain.handle('pos:listModifiers', (_e, groupId?: string) => repo.listModifiers(groupId));
  ipcMain.handle('pos:createModifier', (_e, input: any, managerPin: string) => repo.createModifier(input, managerPin));
  ipcMain.handle('pos:updateModifier', (_e, id: string, input: any, managerPin: string) => repo.updateModifier(id, input, managerPin));
  ipcMain.handle('pos:deleteModifier', (_e, id: string, managerPin: string) => repo.deleteModifier(id, managerPin));
  ipcMain.handle('pos:listItemModifierGroups', (_e, itemId: string) => repo.listItemModifierGroups(itemId));
  ipcMain.handle('pos:setItemModifierGroups', (_e, itemId: string, groupIds: string[], managerPin: string) => repo.setItemModifierGroups(itemId, groupIds, managerPin));
  ipcMain.handle('pos:listRecipes', (_e, parentItemId?: string) => repo.listRecipes(parentItemId));
  ipcMain.handle('pos:createRecipe', (_e, input: any, managerPin: string) => repo.createRecipe(input, managerPin));
  ipcMain.handle('pos:deleteRecipe', (_e, id: string, managerPin: string) => repo.deleteRecipe(id, managerPin));
  ipcMain.handle('pos:createCatalogItem', (_e, input: CatalogItemInput, managerPin: string) =>
    repo.createCatalogItem(input, managerPin)
  );
  ipcMain.handle(
    'pos:updateCatalogItem',
    (_e, id: string, input: CatalogItemInput, managerPin: string) =>
      repo.updateCatalogItem(id, input, managerPin)
  );
  ipcMain.handle(
    'pos:setCatalogItemActive',
    (_e, id: string, active: boolean, managerPin: string) =>
      repo.setCatalogItemActive(id, active, managerPin)
  );
  ipcMain.handle('pos:deactivateCatalogItem', (_e, id: string, managerPin: string) =>
    repo.deactivateCatalogItem(id, managerPin)
  );
  ipcMain.handle('pos:listSerialUnits', (_e, itemId?: string) => repo.listSerialUnits(itemId));
  ipcMain.handle('pos:createSerialUnit', (_e, input: { item_id: string; serial_number: string; notes?: string | null }, managerPin: string) =>
    repo.createSerialUnit(input, managerPin)
  );
  ipcMain.handle('pos:deleteSerialUnit', (_e, id: string, managerPin: string) => repo.deleteSerialUnit(id, managerPin));
  ipcMain.handle('pos:listCustomers', () => repo.listCustomers());
  ipcMain.handle('pos:getCustomer', (_e, id: string) => repo.getCustomer(id));
  ipcMain.handle('pos:createCustomer', (_e, input: CreateCustomerInput) => repo.createCustomer(input));
  ipcMain.handle('pos:updateCustomer', (_e, id: string, input: UpdateCustomerInput) => repo.updateCustomer(id, input));
  ipcMain.handle('pos:getCustomerBalance', (_e, customerId: string) => repo.getCustomerBalance(customerId));
  ipcMain.handle('pos:searchCustomers', (_e, query: string) => repo.searchCustomers(query));
  ipcMain.handle('pos:getCustomerHistory', (_e, customerId: string) => repo.getCustomerHistory(customerId));
  ipcMain.handle('pos:listCustomerLedger', (_e, customerId: string) => repo.listCustomerLedger(customerId));
  ipcMain.handle('pos:recordCustomerPayment', (_e, req: CustomerPaymentRequest) =>
    localClient.isClientRoutingEnabled()
      ? localClient.recordCustomerPayment(req)
      : repo.recordCustomerPayment(req)
  );
  ipcMain.handle('pos:recordCashMovement', (_e, req: CashMovementRequest) => repo.recordCashMovement(req));
  ipcMain.handle('pos:getCashMovement', (_e, id: string) => repo.getCashMovement(id));
  ipcMain.handle('pos:listCashMovements', (_e, shiftId?: string) => repo.listCashMovements(shiftId));
  ipcMain.handle('pos:recordExpense', (_e, req: ExpenseRequest) => repo.recordExpense(req));
  ipcMain.handle('pos:listExpenses', (_e, shiftId?: string) => repo.listExpenses(shiftId));
  ipcMain.handle('pos:getExpenseSummary', (_e, shiftId?: string) => repo.getExpenseSummary(shiftId));
  ipcMain.handle('pos:printHtml', (_e, html: string, silent?: boolean) =>
    printHtmlDocument(html, silent)
  );
  ipcMain.handle('pos:printReceipt', (_e, orderId: string, reprint?: boolean) =>
    printReceipt(orderId, reprint === true)
  );
  ipcMain.handle('pos:printKitchenTicket', (_e, orderId: string, route: string) =>
    printKitchenTicket(orderId, route)
  );
  ipcMain.handle('pos:getPrinterConfig', () => getPrinterConfig());
  ipcMain.handle('pos:setPrinterConfig', (_e, config: PrinterConfig) => setPrinterConfig(config));
  ipcMain.handle('pos:getTerminalName', () => getTerminalName());
  ipcMain.handle('pos:setTerminalName', (_e, name: string) => setTerminalName(name));
  ipcMain.handle('pos:setTerminalPresence', (_e, presence: TerminalPresence | null) =>
    setTerminalPresence(presence)
  );
  ipcMain.handle('pos:getSyncConfig', () => getSyncConfig());
  ipcMain.handle('pos:setSyncConfig', (_e, config: SyncConfig) => setSyncConfig(config));
  ipcMain.handle('pos:getSyncStatus', () => getSyncStatus());
  ipcMain.handle('pos:getRemoteServicesStatus', () => getRemoteServicesStatus());
  ipcMain.handle('pos:syncNow', () => syncNow());
  ipcMain.handle('pos:retryFailedSync', () => retryFailedSync());
  ipcMain.handle('pos:getLocalServerConfig', () => getLocalServerConfig());
  ipcMain.handle('pos:setLocalServerConfig', (_e, config: LocalServerConfig, managerPin: string) =>
    setLocalServerConfig(config, managerPin)
  );
  ipcMain.handle('pos:getLocalServerStatus', () => getLocalServerStatus());
  ipcMain.handle('pos:getBackupStatus', () => getBackupStatus());
  ipcMain.handle('pos:createBackup', () => createBackupNow('backup'));
  ipcMain.handle('pos:listBackups', () => listBackups());
  ipcMain.handle('pos:verifyBackup', (_e, backupPath: string) => verifyBackup(backupPath));
  ipcMain.handle('pos:restoreBackup', async (_e, backupPath: string, managerPin: string) => {
    stopSyncWorker();
    try {
      return await restoreBackupNow(backupPath, managerPin);
    } finally {
      startSyncWorker();
    }
  });
  ipcMain.handle('pos:getLocalClientConfig', () => getLocalClientConfig());
  ipcMain.handle('pos:setLocalClientRouting', (_e, enabled: boolean) => setLocalClientRouting(enabled));
  ipcMain.handle('pos:regenerateLocalServerPairingCode', (_e, managerPin: string) =>
    regenerateLocalServerPairingCode(managerPin)
  );
  ipcMain.handle('pos:listRegisteredTerminals', () => listRegisteredTerminals());
  ipcMain.handle('pos:revokeBusinessTerminal', (_e, terminalId: string, managerPin: string) =>
    revokeBusinessTerminal(terminalId, managerPin)
  );
  ipcMain.handle('pos:registerWithLocalServer', (_e, input: LocalServerRegistrationInput) =>
    registerWithLocalServer(input)
  );
  ipcMain.handle('pos:testLocalServerConnection', (_e, input?: LocalServerTestInput) =>
    testLocalServerConnection(input)
  );
  ipcMain.handle('pos:isFullScreen', () => (mainWindow ? mainWindow.isFullScreen() : false));
  ipcMain.handle('pos:toggleFullScreen', () => {
    const next = toggleMainWindowFullScreen();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('pos:fullscreen-changed', next);
    }
    return next;
  });
  ipcMain.handle('pos:openCustomerDisplay', () => openCustomerDisplay());
  ipcMain.handle('pos:closeCustomerDisplay', () => closeCustomerDisplay());
  ipcMain.handle('pos:isCustomerDisplayOpen', () => isCustomerDisplayOpen());
  ipcMain.handle('pos:getCustomerDisplayState', () => customerState);
  ipcMain.on('pos:updateCustomerDisplay', (_e, state: CustomerDisplayState) => {
    customerState = state;
    if (customerWindow && !customerWindow.isDestroyed()) {
      customerWindow.webContents.send('pos:customer-display-update', state);
    }
  });
  ipcMain.handle('pos:resetDemoDatabase', (_e, managerPin?: string) => repo.resetDemoDatabase(managerPin));
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 1024,
    minHeight: 700,
    title: 'VersaTill POS',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on('enter-full-screen', broadcastFullScreen);
  mainWindow.on('leave-full-screen', broadcastFullScreen);
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      const next = toggleMainWindowFullScreen();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pos:fullscreen-changed', next);
      }
    }
  });

  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (isCustomerDisplayOpen()) customerWindow!.close();
  });
}

app.whenReady().then(async () => {
  try {
    const db = getDb();
    runMigrations(db);
    // A fresh database is configured through the first-run setup wizard.
    // Existing databases keep their data and skip setup.
    registerIpcHandlers();
    startSyncWorker();
    // The local server is off by default. A failed start is kept in the status
    // and must not block local trading.
    await startLocalServer();
    createWindow();
  } catch (err) {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    console.error('Startup failed:', message);
    dialog.showErrorBox('VersaTill POS - Startup Error', message);
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let shutdownDone = false;

app.on('before-quit', (event) => {
  if (shutdownDone) return;
  event.preventDefault();
  stopSyncWorker();
  // Close the LAN listener first, then the database, so a shutdown cannot
  // interrupt an open request or leave a half-closed SQLite handle.
  void stopLocalServer().finally(() => {
    closeDb();
    shutdownDone = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  stopSyncWorker();
  if (process.platform !== 'darwin') app.quit();
});
