import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import type {
  Product,
  ProductRequest,
  PurchaseRecord,
  Quotation,
  ReturnRecord,
  SaleInvoice,
  StaffAccount,
  TabId,
  UserProfile,
} from './types';
import {
  DEFAULT_SHOP_NAME,
  INTERNAL_EMAIL_DOMAIN,
  MENU_ITEMS,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
} from './types';
import { auth, db, ensureGatewaySession, extractFriendlyError, testConnection } from './lib/firebase';
import { downloadFile, normalizePhoneWithCountryCode, roundMoney, todayIST } from './lib/utils';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import { SalesBillingTab } from './components/SalesBillingTab';
import { QuotationsTab } from './components/QuotationsTab';
import { DuesTab } from './components/DuesTab';
import { ReturnsRefundsTab } from './components/ReturnsRefundsTab';
import { StorekeeperTab } from './components/StorekeeperTab';
import { StockCatalogTab } from './components/StockCatalogTab';
import { DailyReportTab } from './components/DailyReportTab';
import { AdminRolesTab } from './components/AdminRolesTab';
import { Toast, type ToastMessage } from './components/Toast';

const SESSION_STORAGE_KEY = 'tilepipe_active_session';
const LOGGED_OUT_SENTINEL = '__LOGGED_OUT__';
const OWNER_UID = '1l3L4XCxWsYds1Ipkta5Er51fn23';

function readInitialSessionKey(): string {
  try {
    return sessionStorage.getItem(SESSION_STORAGE_KEY) || LOGGED_OUT_SENTINEL;
  } catch {
    return LOGGED_OUT_SENTINEL;
  }
}

function TilePipeApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [ownerProfile, setOwnerProfile] = useState<UserProfile | null>(null);
  const [ownerLoading, setOwnerLoading] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);

  const [sessionKey, setSessionKey] = useState<string>(readInitialSessionKey);
  const [staffProfile, setStaffProfile] = useState<StaffAccount | null>(null);
  const [staffLoading, setStaffLoading] = useState(false);

  const [products, setProducts] = useState<Product[]>([]);
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [productRequests, setProductRequests] = useState<ProductRequest[]>([]);
  const [sales, setSales] = useState<SaleInvoice[]>([]);
  const [returns, setReturns] = useState<ReturnRecord[]>([]);
  const [quotations, setQuotations] = useState<Quotation[]>([]);

  const [activeTab, setActiveTab] = useState<TabId>('billing');
  const [selectedReturnSaleId, setSelectedReturnSaleId] = useState('');
  const [sourceQuotation, setSourceQuotation] = useState<Quotation | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const initializedShopRef = useRef<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const notify = useCallback((kind: 'success' | 'error', text: string) => {
    setToast({ id: Date.now(), kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  useEffect(() => {
    void testConnection();
    ensureGatewaySession().catch((err) => {
      console.warn('Gateway auto-connect info:', err);
    });
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Load Owner Firebase Auth profile
  useEffect(() => {
    if (!authReady || !firebaseUser) {
      setOwnerProfile(null);
      setOwnerLoading(false);
      return;
    }

    setOwnerLoading(true);
    setAccessError(null);

    const targetUid = firebaseUser.email === 'owner@tileshop.local' ? firebaseUser.uid : OWNER_UID;

    const unsub = onSnapshot(
      doc(db, 'users', targetUid),
      (snap) => {
        setOwnerLoading(false);
        if (!snap.exists()) {
          setOwnerProfile(null);
          return;
        }
        const data = snap.data() as Partial<UserProfile> & { displayname?: string };
        const resolvedUsername = (data.username || 'owner').trim() || 'owner';
        const resolvedDisplayName =
          (data.displayName || data.displayname || data.username || 'Shop Owner').trim() || 'Shop Owner';
        setOwnerProfile({
          uid: snap.id,
          isOwner: true,
          username: resolvedUsername,
          displayName: resolvedDisplayName,
          email: data.email || `${resolvedUsername}@${INTERNAL_EMAIL_DOMAIN}`,
          roleId: data.roleId || 'admin',
          active: data.active !== false,
          createdBy: data.createdBy || snap.id,
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
        });
      },
      (err) => {
        setOwnerLoading(false);
        console.warn('Could not load owner profile doc:', err);
      },
    );

    return unsub;
  }, [authReady, firebaseUser]);

  // Load live database-only staff session when logged in as a non-owner staff user
  useEffect(() => {
    if (!sessionKey || sessionKey === 'OWNER' || sessionKey === LOGGED_OUT_SENTINEL) {
      setStaffProfile(null);
      setStaffLoading(false);
      return;
    }

    setStaffLoading(true);
    const unsub = onSnapshot(
      doc(db, 'staff', sessionKey),
      (snap) => {
        setStaffLoading(false);
        if (!snap.exists()) {
          setStaffProfile(null);
          setSessionKey(LOGGED_OUT_SENTINEL);
          try {
            sessionStorage.setItem(SESSION_STORAGE_KEY, LOGGED_OUT_SENTINEL);
          } catch {
            // ignore
          }
          return;
        }
        const data = snap.data() as Omit<StaffAccount, 'id'>;
        if (!data.active) {
          setStaffProfile(null);
          setSessionKey(LOGGED_OUT_SENTINEL);
          try {
            sessionStorage.setItem(SESSION_STORAGE_KEY, LOGGED_OUT_SENTINEL);
          } catch {
            // ignore
          }
          notify('error', 'Your staff account was marked inactive by Admin.');
          return;
        }
        setStaffProfile({ id: snap.id, ...data });
      },
      () => {
        setStaffLoading(false);
        setStaffProfile(null);
      },
    );

    return unsub;
  }, [sessionKey, notify]);

  const activeProfile: UserProfile | null = useMemo(() => {
    if (!sessionKey || sessionKey === LOGGED_OUT_SENTINEL) return null;
    if (sessionKey === 'OWNER') {
      if (!ownerProfile) return null;
      const ownerName = (ownerProfile.displayName || ownerProfile.username || 'Shop Owner').trim() || 'Shop Owner';
      const ownerUser = (ownerProfile.username || 'owner').trim() || 'owner';
      return {
        ...ownerProfile,
        displayName: ownerName,
        username: ownerUser,
      };
    }
    if (!staffProfile) return null;
    const staffUser = (staffProfile.username || staffProfile.id || 'staff').trim() || 'staff';
    const staffName = (staffProfile.displayName || staffProfile.username || 'Staff').trim() || 'Staff';
    return {
      uid: firebaseUser?.uid || '2DMC3hbHoHggoaAiQTobhXsakBF2',
      staffId: staffProfile.id,
      isOwner: false,
      username: staffUser,
      displayName: staffName,
      email: `${staffUser}@${INTERNAL_EMAIL_DOMAIN}`,
      roleId: staffProfile.roleId,
      active: staffProfile.active,
      createdBy: staffProfile.createdBy,
    };
  }, [ownerProfile, sessionKey, staffProfile, firebaseUser]);

  // Ensure settings/shop exists when Owner terminal connects
  useEffect(() => {
    if (!ownerProfile || ownerProfile.roleId !== 'admin') return;
    if (initializedShopRef.current === ownerProfile.uid) return;
    initializedShopRef.current = ownerProfile.uid;

    async function ensureShopDoc() {
      if (!ownerProfile) return;
      try {
        const shopRef = doc(db, 'settings', 'shop');
        const snap = await getDoc(shopRef);
        if (!snap.exists()) {
          await setDoc(shopRef, {
            shopName: DEFAULT_SHOP_NAME,
            tagline: 'Tiles • PVC / CPVC / UPVC Pipes • Fittings',
            updatedAt: serverTimestamp(),
            updatedBy: ownerProfile.username,
          });
        }
      } catch (err) {
        console.error('Could not initialize settings/shop:', err);
      }
    }
    void ensureShopDoc();
  }, [ownerProfile]);

  const activeIdentityKey = activeProfile
    ? `${activeProfile.uid}:${activeProfile.staffId ?? 'owner'}:${activeProfile.roleId}`
    : null;
  const isAdmin = activeProfile?.roleId === 'admin';
  const canViewSales = activeProfile?.roleId === 'admin' || activeProfile?.roleId === 'sales';
  const canViewPurchases =
    activeProfile?.roleId === 'admin' || activeProfile?.roleId === 'store_keeper';

  const allowedTabs = useMemo<TabId[]>(() => {
    if (!activeProfile) return [];
    return ROLE_PERMISSIONS[activeProfile.roleId] || [];
  }, [activeProfile]);

  useEffect(() => {
    if (!activeProfile) return;
    if (allowedTabs.length > 0 && !allowedTabs.includes(activeTab)) {
      setActiveTab(allowedTabs[0]);
    }
  }, [activeProfile, allowedTabs, activeTab]);

  // Live products subscription
  useEffect(() => {
    if (!activeIdentityKey) return;
    const q = query(collection(db, 'products'), orderBy('sku_name', 'asc'), limit(500));
    const unsub = onSnapshot(
      q,
      (snap) => {
        setProducts(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Product, 'id'>),
          })),
        );
      },
      (err) => {
        notify('error', extractFriendlyError(err, 'Unable to load product catalog.'));
      },
    );
    return unsub;
  }, [activeIdentityKey, notify]);

  // Live sales, returns & quotations subscriptions
  useEffect(() => {
    if (!activeIdentityKey || !canViewSales) {
      setSales([]);
      setReturns([]);
      setQuotations([]);
      return;
    }

    const salesQ = query(collection(db, 'sales'), orderBy('createdAt', 'desc'), limit(300));
    const unsubSales = onSnapshot(
      salesQ,
      (snap) => {
        setSales(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SaleInvoice, 'id'>),
          })),
        );
      },
      (err) => {
        notify('error', extractFriendlyError(err, 'Unable to load sales invoices.'));
      },
    );

    const retQ = query(collection(db, 'returns'), orderBy('createdAt', 'desc'), limit(300));
    const unsubReturns = onSnapshot(
      retQ,
      (snap) => {
        setReturns(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ReturnRecord, 'id'>),
          })),
        );
      },
      (err) => {
        notify('error', extractFriendlyError(err, 'Unable to load returns log.'));
      },
    );

    const qtnQ = query(collection(db, 'quotations'), orderBy('updatedAt', 'desc'), limit(300));
    const unsubQuotations = onSnapshot(
      qtnQ,
      (snap) => {
        setQuotations(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Quotation, 'id'>),
          })),
        );
      },
      (err) => {
        notify('error', extractFriendlyError(err, 'Unable to load quotations.'));
      },
    );

    return () => {
      unsubSales();
      unsubReturns();
      unsubQuotations();
    };
  }, [activeIdentityKey, canViewSales, notify]);

  // Live purchases & product approval requests subscriptions
  useEffect(() => {
    if (!activeIdentityKey || !canViewPurchases) {
      setPurchases([]);
      setProductRequests([]);
      return;
    }

    const purQ = query(collection(db, 'purchases'), orderBy('createdAt', 'desc'), limit(300));
    const unsubPurchases = onSnapshot(
      purQ,
      (snap) => {
        setPurchases(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<PurchaseRecord, 'id'>),
          })),
        );
      },
      (err) => {
        notify('error', extractFriendlyError(err, 'Unable to load purchase history.'));
      },
    );

    const reqQ = query(collection(db, 'product_requests'), orderBy('createdAt', 'desc'), limit(200));
    const unsubRequests = onSnapshot(
      reqQ,
      (snap) => {
        setProductRequests(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ProductRequest, 'id'>),
          })),
        );
      },
      (err) => {
        notify('error', extractFriendlyError(err, 'Unable to load product approval requests.'));
      },
    );

    return () => {
      unsubPurchases();
      unsubRequests();
    };
  }, [activeIdentityKey, canViewPurchases, notify]);

  function handleLoginSuccess(nextKey: string) {
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, nextKey);
    } catch {
      // ignore
    }
    setSessionKey(nextKey);
  }

  function handleLogoutStaff() {
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, LOGGED_OUT_SENTINEL);
    } catch {
      // ignore
    }
    setSessionKey(LOGGED_OUT_SENTINEL);
    setSelectedReturnSaleId('');
    setSourceQuotation(null);
  }

  async function handleDisconnectOwner() {
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
    setSessionKey('OWNER');
    setSelectedReturnSaleId('');
    setSourceQuotation(null);
    try {
      await signOut(auth);
    } catch (err) {
      notify('error', extractFriendlyError(err, 'Could not disconnect Owner session.'));
    }
  }

  function handleOpenReturnForInvoice(saleId: string) {
    if (!allowedTabs.includes('returns')) {
      notify('error', 'Access restricted for your role.');
      return;
    }
    setSelectedReturnSaleId(saleId);
    setActiveTab('returns');
  }

  function handleCreateInvoiceFromQuotation(quotation: Quotation) {
    if (!allowedTabs.includes('billing')) {
      notify('error', 'Access restricted for your role.');
      return;
    }
    setSourceQuotation(quotation);
    setActiveTab('billing');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleExportJSON() {
    if (!isAdmin) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      products,
      purchases,
      sales,
      returns,
    };
    downloadFile(
      JSON.stringify(payload, null, 2),
      `tilepipe-backup-${todayIST()}.json`,
      'application/json',
    );
    notify('success', 'JSON backup downloaded.');
  }

  async function handleImportJSON(e: React.ChangeEvent<HTMLInputElement>) {
    if (!isAdmin || !activeProfile) return;
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        products?: Partial<Product>[];
        purchases?: Partial<PurchaseRecord>[];
        sales?: Partial<SaleInvoice>[];
        returns?: Partial<ReturnRecord>[];
      };

      if (!Array.isArray(parsed.products) || !Array.isArray(parsed.sales)) {
        throw new Error('Invalid JSON structure: expected products and sales arrays.');
      }

      const now = serverTimestamp();
      const ops: Array<{ refPath: [string, string]; data: Record<string, unknown> }> = [];

      for (const p of parsed.products) {
        if (!p.id || !p.sku_name) continue;
        const safeId = String(p.id).replace(/[^a-zA-Z0-9_-]/g, '_');
        ops.push({
          refPath: ['products', safeId],
          data: {
            sku_name: String(p.sku_name).slice(0, 140),
            category: p.category === 'Pipes' || p.category === 'Fittings' ? p.category : 'Tiles',
            size_spec: String(p.size_spec || 'Standard').slice(0, 100),
            unit: p.unit === 'Length' || p.unit === 'Pc' ? p.unit : 'Box',
            default_rate: roundMoney(Number(p.default_rate) || 0),
            current_stock: Number(p.current_stock) || 0,
            updatedAt: now,
            updatedBy: activeProfile.username,
          },
        });
      }

      for (const pur of parsed.purchases || []) {
        if (!pur.id || !pur.product_id) continue;
        const safeId = String(pur.id).replace(/[^a-zA-Z0-9_-]/g, '_');
        ops.push({
          refPath: ['purchases', safeId],
          data: {
            purchase_no: String(pur.purchase_no || safeId).slice(0, 40),
            date: String(pur.date || todayIST()).slice(0, 10),
            supplier: String(pur.supplier || 'Supplier').slice(0, 120),
            product_id: String(pur.product_id).replace(/[^a-zA-Z0-9_-]/g, '_'),
            sku_name: String(pur.sku_name || 'Item').slice(0, 140),
            unit: pur.unit === 'Length' || pur.unit === 'Pc' ? pur.unit : 'Box',
            qty_added: Math.max(1, Number(pur.qty_added) || 1),
            unit_cost: roundMoney(Math.max(0, Number(pur.unit_cost) || 0)),
            entered_by: String(pur.entered_by || activeProfile.displayName).slice(0, 80),
            uid: activeProfile.uid,
            createdAt: now,
          },
        });
      }

      for (const s of parsed.sales) {
        if (!s.id || !s.customer_name || !Array.isArray(s.items) || s.items.length === 0) continue;
        const safeId = String(s.id).replace(/[^a-zA-Z0-9_-]/g, '_');
        const sub = roundMoney(Math.max(0, Number(s.subtotal) || 0));
        const advCash = roundMoney(Math.max(0, Number(s.advance_cash) || 0));
        const advUpi = roundMoney(Math.max(0, Number(s.advance_upi) || 0));
        const advBank = roundMoney(Math.max(0, Number(s.advance_bank) || 0));
        const advPaid = roundMoney(advCash + advUpi + advBank);
        const bal = roundMoney(Math.max(0, sub - advPaid));

        ops.push({
          refPath: ['sales', safeId],
          data: {
            invoice_no: String(s.invoice_no || safeId).slice(0, 40),
            date: String(s.date || todayIST()).slice(0, 10),
            customer_name: String(s.customer_name).slice(0, 120),
            customer_phone: normalizePhoneWithCountryCode(String(s.customer_phone || '')),
            customer_type:
              s.customer_type === 'New Customer' || s.customer_type === 'Wholesale'
                ? s.customer_type
                : 'Existing Customer',
            sales_person: String(s.sales_person || activeProfile.displayName).slice(0, 80),
            items: s.items.slice(0, 50).map((it) => ({
              product_id: String(it.product_id || 'ITEM').replace(/[^a-zA-Z0-9_-]/g, '_'),
              sku_name: String(it.sku_name || 'Item').slice(0, 140),
              size_spec: String(it.size_spec || 'Standard').slice(0, 100),
              unit: it.unit === 'Length' || it.unit === 'Pc' ? it.unit : 'Box',
              qty_sold: Math.max(0.01, Number(it.qty_sold) || 1),
              unit_price: roundMoney(Math.max(0, Number(it.unit_price) || 0)),
              line_total: roundMoney(Math.max(0, Number(it.line_total) || 0)),
            })),
            subtotal: sub,
            advance_cash: advCash,
            advance_upi: advUpi,
            advance_bank: advBank,
            advance_paid: advPaid,
            balance_due: bal,
            payment_status: bal <= 0.009 ? 'Paid' : advPaid > 0 ? 'Partial' : 'Due',
            uid: activeProfile.uid,
            createdAt: now,
            updatedAt: now,
          },
        });
      }

      for (const r of parsed.returns || []) {
        if (!r.id || !r.sale_id || !Array.isArray(r.items) || r.items.length === 0) continue;
        const safeId = String(r.id).replace(/[^a-zA-Z0-9_-]/g, '_');
        ops.push({
          refPath: ['returns', safeId],
          data: {
            return_no: String(r.return_no || safeId).slice(0, 40),
            date: String(r.date || todayIST()).slice(0, 10),
            sale_id: String(r.sale_id).replace(/[^a-zA-Z0-9_-]/g, '_'),
            invoice_no: String(r.invoice_no || r.sale_id).slice(0, 40),
            customer_name: String(r.customer_name || 'Customer').slice(0, 120),
            items: r.items.slice(0, 50).map((it) => ({
              product_id: String(it.product_id || 'ITEM').replace(/[^a-zA-Z0-9_-]/g, '_'),
              sku_name: String(it.sku_name || 'Item').slice(0, 140),
              qty_returned: Math.max(0.01, Number(it.qty_returned) || 1),
              unit_price: roundMoney(Math.max(0, Number(it.unit_price) || 0)),
              line_total: roundMoney(Math.max(0, Number(it.line_total) || 0)),
            })),
            return_value: roundMoney(Math.max(0, Number(r.return_value) || 0)),
            refund_cash: roundMoney(Math.max(0, Number(r.refund_cash) || 0)),
            refund_upi: roundMoney(Math.max(0, Number(r.refund_upi) || 0)),
            refund_bank: roundMoney(Math.max(0, Number(r.refund_bank) || 0)),
            refund_total: roundMoney(Math.max(0, Number(r.refund_total) || 0)),
            reason: String(r.reason || 'Customer return').slice(0, 300),
            created_by: String(r.created_by || activeProfile.displayName).slice(0, 80),
            uid: activeProfile.uid,
            createdAt: now,
          },
        });
      }

      for (let i = 0; i < ops.length; i += 400) {
        const batch = writeBatch(db);
        const slice = ops.slice(i, i + 400);
        for (const item of slice) {
          batch.set(doc(db, item.refPath[0], item.refPath[1]), item.data);
        }
        await batch.commit();
      }

      notify('success', `Imported ${ops.length} records into Firestore.`);
    } catch (err) {
      notify('error', extractFriendlyError(err, 'Invalid JSON backup file.'));
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  }

  if (
    !authReady ||
    (sessionKey === 'OWNER' && ownerLoading) ||
    (sessionKey !== 'OWNER' && sessionKey !== LOGGED_OUT_SENTINEL && staffLoading)
  ) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center p-6">
        <div className="text-sm font-medium">Loading ATR Billings workspace...</div>
      </div>
    );
  }

  if (!activeProfile) {
    return (
      <LoginScreen
        ownerProfile={ownerProfile}
        onLoginSuccess={handleLoginSuccess}
      />
    );
  }

  const roleLabel = ROLE_LABELS[activeProfile.roleId];
  const roleBadgeClass =
    activeProfile.roleId === 'admin'
      ? 'bg-amber-500 text-slate-950'
      : activeProfile.roleId === 'sales'
        ? 'bg-sky-400 text-slate-950'
        : 'bg-emerald-400 text-slate-950';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-800">
      <header className="bg-slate-900 text-white shadow-md sticky top-0 z-30 no-print">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-lg font-bold tracking-tight flex items-center gap-2">
                <span className="bg-amber-500 text-slate-950 px-2 py-0.5 rounded text-xs font-black uppercase">
                  Pro
                </span>
                ATR Billings
              </h1>
              <p className="text-xs text-slate-400">Tiles • PVC / CPVC / UPVC Pipes • Fittings</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-300">
                Signed in: <strong>{activeProfile.displayName}</strong> (
                <span className="font-mono text-slate-400">{activeProfile.username}</span>)
              </span>
              <span className={`px-2 py-1 rounded-md text-xs font-bold ${roleBadgeClass}`}>
                {roleLabel}
              </span>
              {isAdmin && (
                <>
                  <button
                    type="button"
                    onClick={handleExportJSON}
                    className="text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-1.5 rounded-lg font-medium cursor-pointer whitespace-nowrap"
                  >
                    Export JSON
                  </button>
                  <label className="text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-1.5 rounded-lg font-medium cursor-pointer whitespace-nowrap">
                    Import JSON
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".json"
                      onChange={(e) => void handleImportJSON(e)}
                      className="hidden"
                    />
                  </label>
                </>
              )}
              <button
                type="button"
                onClick={handleLogoutStaff}
                className="text-xs bg-rose-600 hover:bg-rose-500 text-white px-3 py-1.5 rounded-lg font-semibold cursor-pointer whitespace-nowrap"
              >
                Logout
              </button>
            </div>
          </div>

          <nav aria-label="Role Menu" className="flex items-center gap-2 overflow-x-auto pb-1">
            {MENU_ITEMS.filter((item) => allowedTabs.includes(item.id)).map((item) => {
              const isActive = item.id === activeTab;
              const pendingReqCount =
                isAdmin && item.id === 'catalog'
                  ? productRequests.filter((r) => r.status === 'Pending').length
                  : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition cursor-pointer inline-flex items-center gap-1.5 ${
                    isActive
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  }`}
                >
                  <span>{item.label}</span>
                  {pendingReqCount > 0 && (
                    <span
                      className={`text-[11px] font-bold px-1.5 py-0.5 rounded tabular-nums leading-none ${
                        isActive
                          ? 'bg-slate-950 text-amber-400'
                          : 'bg-amber-500 text-slate-950'
                      }`}
                    >
                      {pendingReqCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-6">
        {activeTab === 'billing' && allowedTabs.includes('billing') && (
          <SalesBillingTab
            products={products}
            sales={sales}
            returns={returns}
            profile={activeProfile}
            isAdmin={isAdmin}
            sourceQuotation={sourceQuotation}
            onClearSourceQuotation={() => setSourceQuotation(null)}
            onOpenReturn={handleOpenReturnForInvoice}
            onNotify={notify}
          />
        )}

        {activeTab === 'quotations' && allowedTabs.includes('quotations') && (
          <QuotationsTab
            products={products}
            quotations={quotations}
            sales={sales}
            profile={activeProfile}
            onCreateInvoiceFromQuotation={handleCreateInvoiceFromQuotation}
            onNotify={notify}
          />
        )}

        {activeTab === 'dues' && allowedTabs.includes('dues') && (
          <DuesTab
            sales={sales}
            profile={activeProfile}
            onOpenReturn={handleOpenReturnForInvoice}
            onNotify={notify}
          />
        )}

        {activeTab === 'returns' && allowedTabs.includes('returns') && (
          <ReturnsRefundsTab
            products={products}
            sales={sales}
            returns={returns}
            profile={activeProfile}
            selectedSaleId={selectedReturnSaleId}
            onSelectSaleId={setSelectedReturnSaleId}
            onNotify={notify}
          />
        )}

        {activeTab === 'storekeeper' && allowedTabs.includes('storekeeper') && (
          <StorekeeperTab
            products={products}
            purchases={purchases}
            productRequests={productRequests}
            profile={activeProfile}
            isAdmin={isAdmin}
            onNotify={notify}
          />
        )}

        {activeTab === 'catalog' && allowedTabs.includes('catalog') && (
          <StockCatalogTab
            products={products}
            productRequests={productRequests}
            profile={activeProfile}
            isAdmin={isAdmin}
            onNotify={notify}
          />
        )}

        {activeTab === 'report' && allowedTabs.includes('report') && (
          <DailyReportTab
            sales={sales}
            returns={returns}
            profile={activeProfile}
            onNotify={notify}
          />
        )}

        {activeTab === 'admin' && isAdmin && (
          <AdminRolesTab
            profile={activeProfile}
            ownerProfile={ownerProfile || activeProfile}
            onNotify={notify}
          />
        )}
      </main>

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <TilePipeApp />
    </ErrorBoundary>
  );
}
