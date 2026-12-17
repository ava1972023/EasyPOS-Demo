/**
 * EasyPOS by TORBLOOM — Phase 1: Decoupled Storage Layer (Offline-First)
 * ---------------------------------------------------------------------
 * Architecture:
 *   UI (index.html) -> EasyPOSDB Facade -> Storage Adapter Interface
 *                                            ├── IndexedDBStorageAdapter (Active — Web / PWA / Standalone)
 *                                            └── SQLiteStorageAdapter    (Future — Electron / Tauri / Mobile)
 *
 * Guarantees:
 *   - Atomic sale commit (counter + receipt + payment details + sync_outbox in ONE transaction)
 *   - Atomic void commit (receipt status update + sync_outbox in ONE transaction)
 *   - Standard TORBLOOM Master Hub sync metadata (uuid, deviceId, createdAt, updatedAt, syncStatus)
 *   - Zero external library dependencies (100% Native Web IndexedDB API)
 */
(function (global) {
    'use strict';

    const DB_NAME = 'EasyPOS_DB';
    const DB_VERSION = 1;

    const STORES = Object.freeze({
        RECEIPTS: 'receipts',
        PRODUCTS: 'products',
        CATEGORIES: 'categories',
        DISCOUNTS: 'discounts',
        PAYMENT_METHODS: 'payment_methods',
        HELD_TICKETS: 'held_tickets',
        SETTINGS: 'settings',
        COUNTERS: 'counters',
        SYNC_OUTBOX: 'sync_outbox'
    });

    function generateUUID() {
        if (global.crypto && typeof global.crypto.randomUUID === 'function') {
            return global.crypto.randomUUID();
        }
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            const r = (Math.random() * 16) | 0;
            const v = c === 'x' ? r : (r & 0x3) | 0x8;
            return v.toString(16);
        });
    }

    function clonePlain(obj) {
        return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
    }

    function nowISO() {
        return new Date().toISOString();
    }

    /**
     * Abstract Storage Adapter Interface (Contract for IndexedDB & future SQLite adapters)
     */
    class EasyPOSStorageAdapter {
        get engineName() { return 'abstract'; }
        async init() { throw new Error('Not implemented: init'); }
        async close() { throw new Error('Not implemented: close'); }
        async seedIfEmpty(_defaults) { throw new Error('Not implemented: seedIfEmpty'); }
        async loadAllState() { throw new Error('Not implemented: loadAllState'); }
        async commitSaleTransaction(_saleDraft) { throw new Error('Not implemented: commitSaleTransaction'); }
        async voidReceiptTransaction(_receiptId) { throw new Error('Not implemented: voidReceiptTransaction'); }
        async saveProduct(_product) { throw new Error('Not implemented: saveProduct'); }
        async bulkSaveProducts(_products) { throw new Error('Not implemented: bulkSaveProducts'); }
        async deleteProduct(_productId) { throw new Error('Not implemented: deleteProduct'); }
        async saveCategory(_category) { throw new Error('Not implemented: saveCategory'); }
        async deleteCategory(_categoryId) { throw new Error('Not implemented: deleteCategory'); }
        async saveDiscount(_discount) { throw new Error('Not implemented: saveDiscount'); }
        async deleteDiscount(_discountId) { throw new Error('Not implemented: deleteDiscount'); }
        async savePaymentMethod(_method) { throw new Error('Not implemented: savePaymentMethod'); }
        async deletePaymentMethod(_methodId) { throw new Error('Not implemented: deletePaymentMethod'); }
        async saveHeldTickets(_tickets) { throw new Error('Not implemented: saveHeldTickets'); }
        async saveSetting(_key, _value) { throw new Error('Not implemented: saveSetting'); }
        async getOutboxPending() { throw new Error('Not implemented: getOutboxPending'); }
        async getDiagnostics() { throw new Error('Not implemented: getDiagnostics'); }
    }

    /**
     * Native IndexedDB Implementation of EasyPOSStorageAdapter
     */
    class IndexedDBStorageAdapter extends EasyPOSStorageAdapter {
        constructor(dbName = DB_NAME, dbVersion = DB_VERSION) {
            super();
            this.dbName = dbName;
            this.dbVersion = dbVersion;
            this.db = null;
            this.deviceId = null;
        }

        get engineName() {
            return 'indexeddb';
        }

        async init() {
            if (this.db) return this.db;
            if (!('indexedDB' in global) || !global.indexedDB) {
                throw new Error('IndexedDB is not supported in this browser environment.');
            }

            this.db = await new Promise((resolve, reject) => {
                const request = global.indexedDB.open(this.dbName, this.dbVersion);

                request.onupgradeneeded = (event) => {
                    const db = event.target.result;

                    if (!db.objectStoreNames.contains(STORES.RECEIPTS)) {
                        const store = db.createObjectStore(STORES.RECEIPTS, { keyPath: 'id' });
                        store.createIndex('dateIso', 'dateIso', { unique: false });
                        store.createIndex('status', 'status', { unique: false });
                        store.createIndex('syncStatus', 'syncStatus', { unique: false });
                        store.createIndex('createdAt', 'createdAt', { unique: false });
                        store.createIndex('uuid', 'uuid', { unique: true });
                    }

                    if (!db.objectStoreNames.contains(STORES.PRODUCTS)) {
                        const store = db.createObjectStore(STORES.PRODUCTS, { keyPath: 'id' });
                        store.createIndex('categoryId', 'categoryId', { unique: false });
                        store.createIndex('syncStatus', 'syncStatus', { unique: false });
                        store.createIndex('uuid', 'uuid', { unique: true });
                    }

                    if (!db.objectStoreNames.contains(STORES.CATEGORIES)) {
                        const store = db.createObjectStore(STORES.CATEGORIES, { keyPath: 'id' });
                        store.createIndex('syncStatus', 'syncStatus', { unique: false });
                        store.createIndex('uuid', 'uuid', { unique: true });
                    }

                    if (!db.objectStoreNames.contains(STORES.DISCOUNTS)) {
                        const store = db.createObjectStore(STORES.DISCOUNTS, { keyPath: 'id' });
                        store.createIndex('syncStatus', 'syncStatus', { unique: false });
                        store.createIndex('uuid', 'uuid', { unique: true });
                    }

                    if (!db.objectStoreNames.contains(STORES.PAYMENT_METHODS)) {
                        const store = db.createObjectStore(STORES.PAYMENT_METHODS, { keyPath: 'id' });
                        store.createIndex('syncStatus', 'syncStatus', { unique: false });
                        store.createIndex('uuid', 'uuid', { unique: true });
                    }

                    if (!db.objectStoreNames.contains(STORES.HELD_TICKETS)) {
                        const store = db.createObjectStore(STORES.HELD_TICKETS, { keyPath: 'id' });
                        store.createIndex('createdAt', 'createdAt', { unique: false });
                        store.createIndex('syncStatus', 'syncStatus', { unique: false });
                    }

                    if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
                        db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
                    }

                    if (!db.objectStoreNames.contains(STORES.COUNTERS)) {
                        db.createObjectStore(STORES.COUNTERS, { keyPath: 'key' });
                    }

                    if (!db.objectStoreNames.contains(STORES.SYNC_OUTBOX)) {
                        const store = db.createObjectStore(STORES.SYNC_OUTBOX, { keyPath: 'id', autoIncrement: true });
                        store.createIndex('syncStatus', 'syncStatus', { unique: false });
                        store.createIndex('entityType', 'entityType', { unique: false });
                        store.createIndex('createdAt', 'createdAt', { unique: false });
                    }
                };

                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error || new Error('Failed to open EasyPOS_DB'));
                request.onblocked = () => reject(new Error('EasyPOS_DB open blocked by another tab'));
            });

            this.deviceId = await this._ensureDeviceId();
            return this.db;
        }

        async close() {
            if (this.db) {
                this.db.close();
                this.db = null;
            }
        }

        _reqToPromise(req) {
            return new Promise((resolve, reject) => {
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
        }

        _runTransaction(storeNames, mode, executor) {
            if (!this.db) {
                return Promise.reject(new Error('EasyPOS_DB is not initialized'));
            }
            return new Promise((resolve, reject) => {
                const tx = this.db.transaction(storeNames, mode);
                let resultValue;

                tx.oncomplete = () => resolve(resultValue);
                tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
                tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));

                try {
                    const maybePromise = executor(tx, (val) => { resultValue = val; });
                    if (maybePromise && typeof maybePromise.catch === 'function') {
                        maybePromise.catch((err) => {
                            try { tx.abort(); } catch (_) {}
                            reject(err);
                        });
                    }
                } catch (err) {
                    try { tx.abort(); } catch (_) {}
                    reject(err);
                }
            });
        }

        _withMetadata(record, existing = null, syncStatus = 'pending') {
            const ts = nowISO();
            const copy = clonePlain(record);
            copy.uuid = copy.uuid || (existing && existing.uuid) || generateUUID();
            copy.deviceId = copy.deviceId || (existing && existing.deviceId) || this.deviceId || 'device-local';
            copy.createdAt = copy.createdAt || (existing && existing.createdAt) || ts;
            copy.updatedAt = ts;
            copy.syncStatus = syncStatus;
            return copy;
        }

        _enqueueOutbox(outboxStore, entityType, entityId, action, payload) {
            outboxStore.add({
                uuid: generateUUID(),
                entityType,
                entityId: String(entityId),
                action,
                payload: clonePlain(payload),
                deviceId: this.deviceId || 'device-local',
                createdAt: nowISO(),
                syncStatus: 'pending'
            });
        }

        async _ensureDeviceId() {
            const existing = await this._runTransaction([STORES.SETTINGS], 'readonly', (tx, setResult) => {
                const req = tx.objectStore(STORES.SETTINGS).get('deviceInfo');
                req.onsuccess = () => setResult(req.result || null);
            });
            if (existing && existing.value && existing.value.deviceId) {
                return existing.value.deviceId;
            }
            const deviceId = 'POS-' + generateUUID().slice(0, 8).toUpperCase();
            await this._runTransaction([STORES.SETTINGS], 'readwrite', (tx) => {
                tx.objectStore(STORES.SETTINGS).put({
                    key: 'deviceInfo',
                    value: { deviceId, createdAt: nowISO() },
                    updatedAt: nowISO()
                });
            });
            return deviceId;
        }

        async seedIfEmpty(defaults) {
            const initMarker = await this._runTransaction([STORES.SETTINGS], 'readonly', (tx, setResult) => {
                const req = tx.objectStore(STORES.SETTINGS).get('__initialized__');
                req.onsuccess = () => setResult(req.result || null);
            });
            if (initMarker && initMarker.value) {
                return false;
            }

            const storeList = [
                STORES.CATEGORIES,
                STORES.PRODUCTS,
                STORES.DISCOUNTS,
                STORES.PAYMENT_METHODS,
                STORES.HELD_TICKETS,
                STORES.SETTINGS
            ];

            await this._runTransaction(storeList, 'readwrite', (tx) => {
                const catStore = tx.objectStore(STORES.CATEGORIES);
                (defaults.categories || []).forEach((c, idx) => {
                    const rec = this._withMetadata({ ...c, sortOrder: idx }, null, 'synced');
                    catStore.put(rec);
                });

                const prodStore = tx.objectStore(STORES.PRODUCTS);
                (defaults.products || []).forEach((p, idx) => {
                    const rec = this._withMetadata({ ...p, sortOrder: idx }, null, 'synced');
                    prodStore.put(rec);
                });

                const discStore = tx.objectStore(STORES.DISCOUNTS);
                (defaults.discounts || []).forEach((d, idx) => {
                    const rec = this._withMetadata({ ...d, sortOrder: idx }, null, 'synced');
                    discStore.put(rec);
                });

                const pmStore = tx.objectStore(STORES.PAYMENT_METHODS);
                (defaults.paymentMethods || []).forEach((pm, idx) => {
                    const rec = this._withMetadata({ ...pm, sortOrder: idx }, null, 'synced');
                    pmStore.put(rec);
                });

                const heldStore = tx.objectStore(STORES.HELD_TICKETS);
                (defaults.heldTickets || []).forEach((t) => {
                    heldStore.put(this._withMetadata(t, null, 'pending'));
                });

                const settingsStore = tx.objectStore(STORES.SETTINGS);
                const ts = nowISO();
                const settingKeys = [
                    ['lang', defaults.lang || 'th'],
                    ['managerPin', defaults.managerPin || '1234'],
                    ['qrSettings', defaults.qrSettings],
                    ['modules', defaults.modules],
                    ['receiptSettings', defaults.receiptSettings],
                    ['soundSettings', defaults.soundSettings]
                ];
                settingKeys.forEach(([key, value]) => {
                    if (value !== undefined) {
                        settingsStore.put({ key, value: clonePlain(value), updatedAt: ts });
                    }
                });

                settingsStore.put({
                    key: '__initialized__',
                    value: {
                        version: this.dbVersion,
                        initializedAt: ts,
                        deviceId: this.deviceId
                    },
                    updatedAt: ts
                });
            });

            return true;
        }

        async loadAllState() {
            const storeList = [
                STORES.RECEIPTS,
                STORES.PRODUCTS,
                STORES.CATEGORIES,
                STORES.DISCOUNTS,
                STORES.PAYMENT_METHODS,
                STORES.HELD_TICKETS,
                STORES.SETTINGS
            ];

            return this._runTransaction(storeList, 'readonly', (tx, setResult) => {
                const out = {
                    receipts: [],
                    products: [],
                    categories: [],
                    discounts: [],
                    paymentMethods: [],
                    heldTickets: [],
                    settings: {}
                };

                tx.objectStore(STORES.RECEIPTS).getAll().onsuccess = (e) => {
                    const rows = e.target.result || [];
                    rows.sort((a, b) => {
                        const ca = String(a.createdAt || '');
                        const cb = String(b.createdAt || '');
                        if (cb !== ca) return cb.localeCompare(ca);
                        return String(b.id || '').localeCompare(String(a.id || ''));
                    });
                    out.receipts = rows;
                };

                tx.objectStore(STORES.PRODUCTS).getAll().onsuccess = (e) => {
                    const rows = e.target.result || [];
                    rows.sort((a, b) => (a.sortOrder ?? a.id ?? 0) - (b.sortOrder ?? b.id ?? 0));
                    out.products = rows;
                };

                tx.objectStore(STORES.CATEGORIES).getAll().onsuccess = (e) => {
                    const rows = e.target.result || [];
                    rows.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
                    out.categories = rows;
                };

                tx.objectStore(STORES.DISCOUNTS).getAll().onsuccess = (e) => {
                    const rows = e.target.result || [];
                    rows.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
                    out.discounts = rows;
                };

                tx.objectStore(STORES.PAYMENT_METHODS).getAll().onsuccess = (e) => {
                    const rows = e.target.result || [];
                    rows.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
                    out.paymentMethods = rows;
                };

                tx.objectStore(STORES.HELD_TICKETS).getAll().onsuccess = (e) => {
                    out.heldTickets = e.target.result || [];
                };

                tx.objectStore(STORES.SETTINGS).getAll().onsuccess = (e) => {
                    (e.target.result || []).forEach((row) => {
                        out.settings[row.key] = row.value;
                    });
                };

                setResult(out);
            });
        }

        /**
         * Atomic Sale Commit:
         * Reserves the next daily receipt sequence, persists the receipt + payment details,
         * and appends a sync_outbox record inside ONE IndexedDB readwrite transaction.
         */
        async commitSaleTransaction(saleDraft) {
            const dateIso = saleDraft.dateIso;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso || '')) {
                throw new Error('Invalid dateIso for commitSaleTransaction');
            }

            const counterKey = `receipt_seq_${dateIso}`;
            const compactDate = dateIso.replace(/-/g, '');

            return this._runTransaction(
                [STORES.COUNTERS, STORES.RECEIPTS, STORES.SYNC_OUTBOX],
                'readwrite',
                (tx, setResult) => {
                    const countersStore = tx.objectStore(STORES.COUNTERS);
                    const receiptsStore = tx.objectStore(STORES.RECEIPTS);
                    const outboxStore = tx.objectStore(STORES.SYNC_OUTBOX);

                    const counterReq = countersStore.get(counterKey);
                    counterReq.onsuccess = () => {
                        const existingCounter = counterReq.result;

                        const finalizeWithBaseSeq = (baseSeq) => {
                            const nextSeq = baseSeq + 1;
                            const seqStr = String(nextSeq).padStart(3, '0');
                            const receiptId = `INV-${compactDate}-${seqStr}`;
                            const ts = nowISO();

                            const finalReceipt = this._withMetadata({
                                ...clonePlain(saleDraft),
                                id: receiptId,
                                sequenceNumber: nextSeq,
                                status: saleDraft.status || 'COMPLETED'
                            }, null, 'pending');
                            finalReceipt.createdAt = ts;
                            finalReceipt.updatedAt = ts;

                            // 1. Update atomic daily receipt counter
                            countersStore.put({
                                key: counterKey,
                                dateIso,
                                value: nextSeq,
                                lastReceiptId: receiptId,
                                updatedAt: ts
                            });

                            // 2. Insert receipt + payment atomically (.add prevents duplicate ID overwrite)
                            receiptsStore.add(finalReceipt);

                            // 3. Queue for TORBLOOM Master Hub sync
                            this._enqueueOutbox(outboxStore, 'receipt', receiptId, 'CREATE', finalReceipt);

                            setResult(finalReceipt);
                        };

                        if (existingCounter && typeof existingCounter.value === 'number') {
                            finalizeWithBaseSeq(existingCounter.value);
                        } else {
                            // Safety check: scan existing receipts for dateIso to ensure no sequence collision
                            const dateIndex = receiptsStore.index('dateIso');
                            const existingReq = dateIndex.getAll(IDBKeyRange.only(dateIso));
                            existingReq.onsuccess = () => {
                                let maxSeq = 0;
                                (existingReq.result || []).forEach((r) => {
                                    const m = /-(\d+)$/.exec(String(r.id || ''));
                                    if (m) {
                                        const n = parseInt(m[1], 10);
                                        if (n > maxSeq) maxSeq = n;
                                    }
                                });
                                finalizeWithBaseSeq(maxSeq);
                            };
                        }
                    };
                }
            );
        }

        /**
         * Atomic Void Transaction:
         * Updates receipt status to VOIDED and appends outbox entry in ONE transaction.
         */
        async voidReceiptTransaction(receiptId) {
            return this._runTransaction(
                [STORES.RECEIPTS, STORES.SYNC_OUTBOX],
                'readwrite',
                (tx, setResult) => {
                    const receiptsStore = tx.objectStore(STORES.RECEIPTS);
                    const outboxStore = tx.objectStore(STORES.SYNC_OUTBOX);

                    const getReq = receiptsStore.get(receiptId);
                    getReq.onsuccess = () => {
                        const existing = getReq.result;
                        if (!existing || existing.status === 'VOIDED') {
                            setResult(null);
                            return;
                        }
                        const ts = nowISO();
                        const updated = {
                            ...existing,
                            status: 'VOIDED',
                            voidedAt: ts,
                            updatedAt: ts,
                            syncStatus: 'pending'
                        };
                        receiptsStore.put(updated);
                        this._enqueueOutbox(outboxStore, 'receipt', receiptId, 'VOID', updated);
                        setResult(updated);
                    };
                }
            );
        }

        async saveProduct(product) {
            return this._runTransaction([STORES.PRODUCTS, STORES.SYNC_OUTBOX], 'readwrite', (tx, setResult) => {
                const store = tx.objectStore(STORES.PRODUCTS);
                const outbox = tx.objectStore(STORES.SYNC_OUTBOX);
                const getReq = store.get(product.id);
                getReq.onsuccess = () => {
                    const existing = getReq.result || null;
                    const rec = this._withMetadata(product, existing, 'pending');
                    store.put(rec);
                    this._enqueueOutbox(outbox, 'product', rec.id, existing ? 'UPDATE' : 'CREATE', rec);
                    setResult(rec);
                };
            });
        }

        async bulkSaveProducts(products, options = {}) {
            return this._runTransaction([STORES.PRODUCTS, STORES.SYNC_OUTBOX], 'readwrite', (tx, setResult) => {
                const store = tx.objectStore(STORES.PRODUCTS);
                const outbox = tx.objectStore(STORES.SYNC_OUTBOX);
                if (options && options.replace) {
                    store.clear();
                }
                const saved = [];
                (products || []).forEach((p) => {
                    const rec = this._withMetadata(p, null, 'pending');
                    store.put(rec);
                    this._enqueueOutbox(outbox, 'product', rec.id, 'CREATE', rec);
                    saved.push(rec);
                });
                setResult(saved);
            });
        }

        async deleteProduct(productId) {
            return this._runTransaction([STORES.PRODUCTS, STORES.SYNC_OUTBOX], 'readwrite', (tx) => {
                tx.objectStore(STORES.PRODUCTS).delete(productId);
                this._enqueueOutbox(tx.objectStore(STORES.SYNC_OUTBOX), 'product', productId, 'DELETE', { id: productId });
            });
        }

        async saveCategory(category) {
            return this._runTransaction([STORES.CATEGORIES, STORES.SYNC_OUTBOX], 'readwrite', (tx, setResult) => {
                const store = tx.objectStore(STORES.CATEGORIES);
                const outbox = tx.objectStore(STORES.SYNC_OUTBOX);
                const getReq = store.get(category.id);
                getReq.onsuccess = () => {
                    const existing = getReq.result || null;
                    const rec = this._withMetadata(category, existing, 'pending');
                    store.put(rec);
                    this._enqueueOutbox(outbox, 'category', rec.id, existing ? 'UPDATE' : 'CREATE', rec);
                    setResult(rec);
                };
            });
        }

        async deleteCategory(categoryId) {
            return this._runTransaction([STORES.CATEGORIES, STORES.SYNC_OUTBOX], 'readwrite', (tx) => {
                tx.objectStore(STORES.CATEGORIES).delete(categoryId);
                this._enqueueOutbox(tx.objectStore(STORES.SYNC_OUTBOX), 'category', categoryId, 'DELETE', { id: categoryId });
            });
        }

        async saveDiscount(discount) {
            return this._runTransaction([STORES.DISCOUNTS, STORES.SYNC_OUTBOX], 'readwrite', (tx, setResult) => {
                const store = tx.objectStore(STORES.DISCOUNTS);
                const outbox = tx.objectStore(STORES.SYNC_OUTBOX);
                const getReq = store.get(discount.id);
                getReq.onsuccess = () => {
                    const existing = getReq.result || null;
                    const rec = this._withMetadata(discount, existing, 'pending');
                    store.put(rec);
                    this._enqueueOutbox(outbox, 'discount', rec.id, existing ? 'UPDATE' : 'CREATE', rec);
                    setResult(rec);
                };
            });
        }

        async deleteDiscount(discountId) {
            return this._runTransaction([STORES.DISCOUNTS, STORES.SYNC_OUTBOX], 'readwrite', (tx) => {
                tx.objectStore(STORES.DISCOUNTS).delete(discountId);
                this._enqueueOutbox(tx.objectStore(STORES.SYNC_OUTBOX), 'discount', discountId, 'DELETE', { id: discountId });
            });
        }

        async savePaymentMethod(method) {
            return this._runTransaction([STORES.PAYMENT_METHODS, STORES.SYNC_OUTBOX], 'readwrite', (tx, setResult) => {
                const store = tx.objectStore(STORES.PAYMENT_METHODS);
                const outbox = tx.objectStore(STORES.SYNC_OUTBOX);
                const getReq = store.get(method.id);
                getReq.onsuccess = () => {
                    const existing = getReq.result || null;
                    const rec = this._withMetadata(method, existing, 'pending');
                    store.put(rec);
                    this._enqueueOutbox(outbox, 'payment_method', rec.id, existing ? 'UPDATE' : 'CREATE', rec);
                    setResult(rec);
                };
            });
        }

        async deletePaymentMethod(methodId) {
            return this._runTransaction([STORES.PAYMENT_METHODS, STORES.SYNC_OUTBOX], 'readwrite', (tx) => {
                tx.objectStore(STORES.PAYMENT_METHODS).delete(methodId);
                this._enqueueOutbox(tx.objectStore(STORES.SYNC_OUTBOX), 'payment_method', methodId, 'DELETE', { id: methodId });
            });
        }

        async saveHeldTickets(tickets) {
            return this._runTransaction([STORES.HELD_TICKETS], 'readwrite', (tx) => {
                const store = tx.objectStore(STORES.HELD_TICKETS);
                store.clear();
                (tickets || []).forEach((t) => {
                    store.put(this._withMetadata(t, null, 'pending'));
                });
            });
        }

        async saveSetting(key, value) {
            return this._runTransaction([STORES.SETTINGS, STORES.SYNC_OUTBOX], 'readwrite', (tx) => {
                const ts = nowISO();
                const record = { key, value: clonePlain(value), updatedAt: ts };
                tx.objectStore(STORES.SETTINGS).put(record);
                this._enqueueOutbox(tx.objectStore(STORES.SYNC_OUTBOX), 'setting', key, 'UPDATE', record);
            });
        }

        async getOutboxPending() {
            return this._runTransaction([STORES.SYNC_OUTBOX], 'readonly', (tx, setResult) => {
                const idx = tx.objectStore(STORES.SYNC_OUTBOX).index('syncStatus');
                idx.getAll(IDBKeyRange.only('pending')).onsuccess = (e) => {
                    setResult(e.target.result || []);
                };
            });
        }

        async markOutboxStatus(ids, status, note = '') {
            if (!Array.isArray(ids) || ids.length === 0) return 0;
            return this._runTransaction([STORES.SYNC_OUTBOX], 'readwrite', (tx, setResult) => {
                const store = tx.objectStore(STORES.SYNC_OUTBOX);
                let updatedCount = 0;
                const ts = nowISO();
                ids.forEach((id) => {
                    const req = store.get(id);
                    req.onsuccess = () => {
                        const rec = req.result;
                        if (!rec) return;
                        rec.syncStatus = status;
                        rec.syncedAt = status === 'synced' ? ts : rec.syncedAt;
                        if (note) rec.syncNote = note;
                        rec.updatedAt = ts;
                        store.put(rec);
                        updatedCount++;
                        setResult(updatedCount);
                    };
                });
                setResult(updatedCount);
            });
        }

        _computeChecksum(storesObj) {
            const ordered = {};
            Object.values(STORES).sort().forEach((name) => {
                ordered[name] = Array.isArray(storesObj[name]) ? storesObj[name] : [];
            });
            const str = JSON.stringify(ordered);
            // Dual 32-bit FNV-1a + DJB2-XOR deterministic integrity hash (works offline on all protocols)
            let h1 = 0x811c9dc5;
            let h2 = 5381;
            for (let i = 0; i < str.length; i++) {
                const ch = str.charCodeAt(i);
                h1 ^= ch;
                h1 = Math.imul(h1, 0x01000193) >>> 0;
                h2 = (((h2 << 5) + h2) ^ ch) >>> 0;
            }
            return 'EP1-' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
        }

        async exportFullBackup() {
            const storeNames = Object.values(STORES);
            const stores = await this._runTransaction(storeNames, 'readonly', (tx, setResult) => {
                const data = {};
                storeNames.forEach((name) => {
                    tx.objectStore(name).getAll().onsuccess = (e) => {
                        data[name] = e.target.result || [];
                    };
                });
                setResult(data);
            });

            const counts = {};
            storeNames.forEach((name) => {
                counts[name] = Array.isArray(stores[name]) ? stores[name].length : 0;
            });

            return {
                app: 'EasyPOS by TORBLOOM',
                format: 'easypos-backup',
                schemaVersion: 1,
                dbName: this.dbName,
                dbVersion: this.dbVersion,
                exportedAt: nowISO(),
                deviceId: this.deviceId || 'device-local',
                counts,
                checksum: this._computeChecksum(stores),
                stores
            };
        }

        validateBackupPayload(backupObj) {
            const errors = [];
            if (!backupObj || typeof backupObj !== 'object' || Array.isArray(backupObj)) {
                return { valid: false, errors: ['ไฟล์ไม่ใช่รูปแบบ JSON Object ที่ถูกต้อง'], summary: null };
            }
            if (backupObj.format !== 'easypos-backup') {
                errors.push('รูปแบบไฟล์ไม่ใช่ไฟล์สำรองของ EasyPOS (format mismatch)');
            }
            const schemaVer = Number(backupObj.schemaVersion);
            if (!Number.isInteger(schemaVer) || schemaVer < 1) {
                errors.push('ไม่พบข้อมูลเวอร์ชันฐานข้อมูล (schemaVersion)');
            } else if (schemaVer > 1) {
                errors.push(`เวอร์ชันไฟล์สำรอง (v${schemaVer}) ใหม่กว่าเวอร์ชันที่โปรแกรมรองรับ (v1)`);
            }
            if (!backupObj.stores || typeof backupObj.stores !== 'object') {
                errors.push('ไม่พบข้อมูลตารางฐานข้อมูล (stores)');
                return { valid: false, errors, summary: null };
            }

            const requiredStores = Object.values(STORES);
            const keyFieldByStore = {
                [STORES.RECEIPTS]: 'id',
                [STORES.PRODUCTS]: 'id',
                [STORES.CATEGORIES]: 'id',
                [STORES.DISCOUNTS]: 'id',
                [STORES.PAYMENT_METHODS]: 'id',
                [STORES.HELD_TICKETS]: 'id',
                [STORES.SETTINGS]: 'key',
                [STORES.COUNTERS]: 'key',
                [STORES.SYNC_OUTBOX]: 'id'
            };

            const counts = {};
            let duplicateKeysFound = 0;

            requiredStores.forEach((storeName) => {
                const rows = backupObj.stores[storeName];
                if (!Array.isArray(rows)) {
                    errors.push(`ข้อมูลตาราง ${storeName} ไม่ใช่ Array หรือสูญหาย`);
                    return;
                }
                counts[storeName] = rows.length;
                const pk = keyFieldByStore[storeName];
                const seen = new Set();
                rows.forEach((row, idx) => {
                    if (!row || typeof row !== 'object') {
                        errors.push(`รายการลำดับที่ ${idx + 1} ใน ${storeName} เสียหาย`);
                        return;
                    }
                    if (pk && storeName !== STORES.SYNC_OUTBOX && (row[pk] === undefined || row[pk] === null || row[pk] === '')) {
                        errors.push(`รายการลำดับที่ ${idx + 1} ใน ${storeName} ไม่มีคีย์หลัก (${pk})`);
                        return;
                    }
                    if (pk && row[pk] !== undefined) {
                        const k = String(row[pk]);
                        if (seen.has(k)) duplicateKeysFound++;
                        seen.add(k);
                    }
                });
            });

            if (backupObj.checksum) {
                const expected = this._computeChecksum(backupObj.stores);
                if (backupObj.checksum !== expected) {
                    errors.push('Checksum ไม่ตรงกัน — ไฟล์สำรองอาจถูกแก้ไขหรือเสียหายระหว่างคัดลอก');
                }
            } else {
                errors.push('ไม่พบค่าตรวจสอบความสมบูรณ์ (checksum)');
            }

            return {
                valid: errors.length === 0,
                errors,
                summary: {
                    app: backupObj.app || 'EasyPOS by TORBLOOM',
                    schemaVersion: schemaVer,
                    exportedAt: backupObj.exportedAt || '',
                    deviceId: backupObj.deviceId || 'unknown',
                    counts,
                    duplicateKeysFound
                }
            };
        }

        /**
         * Atomic Full Database Restore:
         * 1. Validates schema version, structure, and checksum
         * 2. Saves a pre-restore safety snapshot
         * 3. Clears, deduplicates by primary key, restores all 9 stores, and reconciles
         *    daily receipt counters inside ONE IndexedDB readwrite transaction.
         */
        async restoreFullBackup(backupObj) {
            const check = this.validateBackupPayload(backupObj);
            if (!check.valid) {
                throw new Error(check.errors.join(' | '));
            }

            // Capture pre-restore safety snapshot before touching any store
            const safetySnapshot = await this.exportFullBackup();
            try {
                if (global.localStorage) {
                    global.localStorage.setItem('easypos_pre_restore_snapshot_v1', JSON.stringify(safetySnapshot));
                }
            } catch (_) {
                // Ignore localStorage quota limits; caller also downloads safety JSON
            }

            const storeNames = Object.values(STORES);
            const keyFieldByStore = {
                [STORES.RECEIPTS]: 'id',
                [STORES.PRODUCTS]: 'id',
                [STORES.CATEGORIES]: 'id',
                [STORES.DISCOUNTS]: 'id',
                [STORES.PAYMENT_METHODS]: 'id',
                [STORES.HELD_TICKETS]: 'id',
                [STORES.SETTINGS]: 'key',
                [STORES.COUNTERS]: 'key',
                [STORES.SYNC_OUTBOX]: 'id'
            };

            const dedupeRows = (storeName, rows) => {
                const pk = keyFieldByStore[storeName];
                if (!pk) return rows;
                const map = new Map();
                (rows || []).forEach((r) => {
                    if (r && r[pk] !== undefined && r[pk] !== null) {
                        map.set(String(r[pk]), clonePlain(r));
                    } else if (storeName === STORES.SYNC_OUTBOX && r) {
                        map.set('auto_' + map.size, clonePlain(r));
                    }
                });
                return [...map.values()];
            };

            const restoredCounts = {};

            await this._runTransaction(storeNames, 'readwrite', (tx) => {
                storeNames.forEach((storeName) => {
                    const store = tx.objectStore(storeName);
                    store.clear();
                    const cleanRows = dedupeRows(storeName, backupObj.stores[storeName] || []);
                    cleanRows.forEach((row) => store.put(row));
                    restoredCounts[storeName] = cleanRows.length;
                });

                // Reconcile daily receipt counters against restored receipts to prevent duplicate IDs
                const receipts = dedupeRows(STORES.RECEIPTS, backupObj.stores[STORES.RECEIPTS] || []);
                const existingCounters = new Map();
                dedupeRows(STORES.COUNTERS, backupObj.stores[STORES.COUNTERS] || []).forEach((c) => {
                    existingCounters.set(c.key, c);
                });

                const maxSeqByDate = new Map();
                receipts.forEach((r) => {
                    if (!r.dateIso) return;
                    const m = /-(\d+)$/.exec(String(r.id || ''));
                    const seq = m ? parseInt(m[1], 10) : (Number(r.sequenceNumber) || 0);
                    if (seq > (maxSeqByDate.get(r.dateIso) || 0)) {
                        maxSeqByDate.set(r.dateIso, seq);
                    }
                });

                const counterStore = tx.objectStore(STORES.COUNTERS);
                const ts = nowISO();
                maxSeqByDate.forEach((maxSeq, dateIso) => {
                    const key = `receipt_seq_${dateIso}`;
                    const cur = existingCounters.get(key);
                    const finalSeq = Math.max(maxSeq, Number(cur?.value) || 0);
                    counterStore.put({
                        key,
                        dateIso,
                        value: finalSeq,
                        lastReceiptId: `INV-${dateIso.replace(/-/g, '')}-${String(finalSeq).padStart(3, '0')}`,
                        updatedAt: ts
                    });
                });

                // Ensure __initialized__ marker exists after restore
                tx.objectStore(STORES.SETTINGS).put({
                    key: '__initialized__',
                    value: {
                        version: this.dbVersion,
                        initializedAt: ts,
                        restoredFromDevice: backupObj.deviceId || 'unknown',
                        restoredAt: ts,
                        deviceId: this.deviceId
                    },
                    updatedAt: ts
                });
            });

            return {
                restoredCounts,
                safetySnapshot
            };
        }

        async getDiagnostics() {
            const storeNames = Object.values(STORES);
            return this._runTransaction(storeNames, 'readonly', (tx, setResult) => {
                const counts = {};
                storeNames.forEach((name) => {
                    tx.objectStore(name).count().onsuccess = (e) => {
                        counts[name] = e.target.result;
                    };
                });
                setResult({
                    dbName: this.dbName,
                    dbVersion: this.dbVersion,
                    engine: this.engineName,
                    deviceId: this.deviceId,
                    counts
                });
            });
        }
    }

    /**
     * EasyPOSDB Facade — Single entry point used by UI layer.
     * Supports swapping storage adapters (e.g., IndexedDB -> SQLite) via useAdapter().
     */
    const EasyPOSDB = {
        STORES,
        EasyPOSStorageAdapter,
        IndexedDBStorageAdapter,
        _adapter: new IndexedDBStorageAdapter(),
        _ready: false,

        useAdapter(adapter) {
            if (!(adapter instanceof EasyPOSStorageAdapter)) {
                throw new Error('Adapter must extend EasyPOSStorageAdapter');
            }
            this._adapter = adapter;
            this._ready = false;
        },

        getEngineName() {
            return this._adapter.engineName;
        },

        async init(defaultSeedData) {
            await this._adapter.init();
            if (defaultSeedData) {
                await this._adapter.seedIfEmpty(defaultSeedData);
            }
            this._ready = true;
            return this._adapter.loadAllState();
        },

        isReady() {
            return this._ready;
        },

        loadAllState() { return this._adapter.loadAllState(); },
        commitSaleTransaction(saleDraft) { return this._adapter.commitSaleTransaction(saleDraft); },
        voidReceiptTransaction(receiptId) { return this._adapter.voidReceiptTransaction(receiptId); },
        saveProduct(product) { return this._adapter.saveProduct(product); },
        bulkSaveProducts(products, options) { return this._adapter.bulkSaveProducts(products, options); },
        deleteProduct(productId) { return this._adapter.deleteProduct(productId); },
        saveCategory(category) { return this._adapter.saveCategory(category); },
        deleteCategory(categoryId) { return this._adapter.deleteCategory(categoryId); },
        saveDiscount(discount) { return this._adapter.saveDiscount(discount); },
        deleteDiscount(discountId) { return this._adapter.deleteDiscount(discountId); },
        savePaymentMethod(method) { return this._adapter.savePaymentMethod(method); },
        deletePaymentMethod(methodId) { return this._adapter.deletePaymentMethod(methodId); },
        saveHeldTickets(tickets) { return this._adapter.saveHeldTickets(tickets); },
        saveSetting(key, value) { return this._adapter.saveSetting(key, value); },
        getOutboxPending() { return this._adapter.getOutboxPending(); },
        markOutboxStatus(ids, status, note) { return this._adapter.markOutboxStatus(ids, status, note); },
        exportFullBackup() { return this._adapter.exportFullBackup(); },
        validateBackupPayload(backupObj) { return this._adapter.validateBackupPayload(backupObj); },
        restoreFullBackup(backupObj) { return this._adapter.restoreFullBackup(backupObj); },
        getDiagnostics() { return this._adapter.getDiagnostics(); },
        close() { this._ready = false; return this._adapter.close(); }
    };

    global.EasyPOSDB = EasyPOSDB;
})(typeof window !== 'undefined' ? window : globalThis);
