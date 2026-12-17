/**
 * EasyPOS by TORBLOOM — Phase 5: Portable File Storage Adapter
 * ------------------------------------------------------------
 * Implements EasyPOSDB.EasyPOSStorageAdapter backed by the local Go Portable Server
 * storing all business data directly inside `EasyPOS_Data/database/easypos_store.json`
 * (separated from both the EXE and Browser Profile).
 *
 * When running without the Go Portable Server (e.g., plain web/PWA), EasyPOSDB
 * automatically stays on IndexedDBStorageAdapter — preserving 100% Single Core Codebase.
 */
(function (global) {
    'use strict';

    if (!global.EasyPOSDB || !global.EasyPOSDB.EasyPOSStorageAdapter) {
        return;
    }

    const BaseAdapter = global.EasyPOSDB.EasyPOSStorageAdapter;
    const idbProto = global.EasyPOSDB.IndexedDBStorageAdapter.prototype;

    async function apiFetch(path, options = {}) {
        const res = await fetch(path, {
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            ...options
        });
        if (!res.ok) {
            let msg = `HTTP ${res.status}`;
            try {
                const body = await res.json();
                if (body && body.error) msg = body.error;
            } catch (_) {}
            throw new Error(msg);
        }
        return res.json();
    }

    class PortableFileStorageAdapter extends BaseAdapter {
        constructor() {
            super();
            this.deviceId = null;
            this.healthInfo = null;
        }

        get engineName() {
            return 'local-file-db';
        }

        static async detect(timeoutMs = 500) {
            if (typeof fetch !== 'function') return null;
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
            try {
                const res = await fetch('./api/health', {
                    cache: 'no-store',
                    signal: ctrl ? ctrl.signal : undefined
                });
                if (timer) clearTimeout(timer);
                if (!res.ok) return null;
                const info = await res.json();
                if (info && info.ok && info.mode === 'portable-go') {
                    return info;
                }
                return null;
            } catch (_) {
                if (timer) clearTimeout(timer);
                return null;
            }
        }

        async init() {
            this.healthInfo = await apiFetch('./api/health');
            this.deviceId = this.healthInfo.deviceId || 'POS-LOCAL';
            this._startHeartbeat();
            return this.healthInfo;
        }

        _startHeartbeat() {
            if (this._hbTimer) return;
            const ping = () => {
                fetch('./api/heartbeat', { method: 'POST', cache: 'no-store' }).catch(() => {});
            };
            ping();
            this._hbTimer = setInterval(ping, 3000);
        }

        async close() {
            if (this._hbTimer) {
                clearInterval(this._hbTimer);
                this._hbTimer = null;
            }
            return true;
        }

        async seedIfEmpty(defaults) {
            const res = await apiFetch('./api/db/seed', {
                method: 'POST',
                body: JSON.stringify(defaults || {})
            });
            return Boolean(res && res.seeded);
        }

        async loadAllState() {
            return apiFetch('./api/db/state');
        }

        async commitSaleTransaction(saleDraft) {
            return apiFetch('./api/db/commit-sale', {
                method: 'POST',
                body: JSON.stringify(saleDraft)
            });
        }

        async voidReceiptTransaction(receiptId) {
            const res = await apiFetch('./api/db/void-receipt', {
                method: 'POST',
                body: JSON.stringify({ id: receiptId })
            });
            return res ? res.updated : null;
        }

        async saveProduct(product) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'upsert', store: 'products', entityType: 'product', record: product })
            });
        }

        async bulkSaveProducts(products, options = {}) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'bulkProducts', records: products || [], replace: Boolean(options && options.replace) })
            });
        }

        async deleteProduct(productId) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'delete', store: 'products', entityType: 'product', id: productId })
            });
        }

        async saveCategory(category) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'upsert', store: 'categories', entityType: 'category', record: category })
            });
        }

        async deleteCategory(categoryId) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'delete', store: 'categories', entityType: 'category', id: categoryId })
            });
        }

        async saveDiscount(discount) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'upsert', store: 'discounts', entityType: 'discount', record: discount })
            });
        }

        async deleteDiscount(discountId) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'delete', store: 'discounts', entityType: 'discount', id: discountId })
            });
        }

        async savePaymentMethod(method) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'upsert', store: 'payment_methods', entityType: 'payment_method', record: method })
            });
        }

        async deletePaymentMethod(methodId) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'delete', store: 'payment_methods', entityType: 'payment_method', id: methodId })
            });
        }

        async saveHeldTickets(tickets) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'heldTickets', records: tickets || [] })
            });
        }

        async saveSetting(key, value) {
            return apiFetch('./api/db/mutate', {
                method: 'POST',
                body: JSON.stringify({ action: 'setting', key, value })
            });
        }

        async getOutboxPending() {
            return apiFetch('./api/db/outbox/pending');
        }

        async markOutboxStatus(ids, status, note = '') {
            const res = await apiFetch('./api/db/outbox/status', {
                method: 'POST',
                body: JSON.stringify({ ids, status, note })
            });
            return res ? res.updated : 0;
        }

        _computeChecksum(storesObj) {
            return idbProto._computeChecksum.call(this, storesObj);
        }

        validateBackupPayload(backupObj) {
            return idbProto.validateBackupPayload.call(this, backupObj);
        }

        async exportFullBackup() {
            const raw = await apiFetch('./api/db/raw-stores');
            const stores = raw.stores || {};
            const counts = {};
            Object.values(global.EasyPOSDB.STORES).forEach((name) => {
                counts[name] = Array.isArray(stores[name]) ? stores[name].length : 0;
            });

            const payload = {
                app: 'EasyPOS by TORBLOOM',
                format: 'easypos-backup',
                schemaVersion: 1,
                dbName: 'EasyPOS_Data/database/easypos_store.json',
                dbVersion: 1,
                exportedAt: new Date().toISOString(),
                deviceId: raw.deviceId || this.deviceId || 'POS-LOCAL',
                counts,
                checksum: this._computeChecksum(stores),
                stores
            };

            // Also persist a copy directly into EasyPOS_Data/backups/
            try {
                const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
                await apiFetch('./api/db/save-backup-copy', {
                    method: 'POST',
                    body: JSON.stringify({
                        filename: `EasyPOS_Backup_${stamp}.json`,
                        payload
                    })
                });
            } catch (_) {
                // Non-blocking: browser download still succeeds
            }

            return payload;
        }

        async restoreFullBackup(backupObj) {
            const check = this.validateBackupPayload(backupObj);
            if (!check.valid) {
                throw new Error(check.errors.join(' | '));
            }
            const res = await apiFetch('./api/db/restore', {
                method: 'POST',
                body: JSON.stringify({
                    deviceId: backupObj.deviceId || 'unknown',
                    stores: backupObj.stores
                })
            });
            return {
                restoredCounts: res.restoredCounts,
                safetyPath: res.safetyPath
            };
        }

        async getDiagnostics() {
            return apiFetch('./api/db/diagnostics');
        }
    }

    global.PortableFileStorageAdapter = PortableFileStorageAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
