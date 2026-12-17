/**
 * EasyPOS by TORBLOOM — Phase 4: TORBLOOM Master Hub Sync Adapter (Offline Standby)
 * ---------------------------------------------------------------------------------
 * Decoupled Sync Layer prepared for future TORBLOOM Master Hub integration.
 * In Phase 4 this adapter operates strictly in OFFLINE STANDBY mode:
 *   - ZERO external network requests
 *   - Packages pending `sync_outbox` records into standard `torbloom-hub-v1` batches
 *   - Exposes `registerTransport(fn)` for future HTTPS / WebSocket / LAN / SQLite-bridge sync
 */
(function (global) {
    'use strict';

    const PROTOCOL_VERSION = 'torbloom-hub-v1';

    class MasterHubSyncAdapter {
        constructor() {
            this._transport = null; // Intentionally null in Phase 4 (Offline Standby)
            this._config = {
                mode: 'offline-standby',
                endpoint: '',
                tenantId: '',
                branchId: '',
                lastSyncAt: null
            };
        }

        isConnected() {
            return Boolean(this._transport && this._config.endpoint && this._config.mode === 'online');
        }

        /**
         * Plug-in hook for future real cloud/LAN transport (not invoked in Phase 4).
         */
        registerTransport(transportFn) {
            if (typeof transportFn !== 'function') {
                throw new Error('Transport must be an async function(batch) => { acceptedIds, rejectedIds }');
            }
            this._transport = transportFn;
        }

        async configure(partialConfig = {}) {
            this._config = {
                ...this._config,
                ...partialConfig,
                // Keep offline-standby unless an explicit transport is registered
                mode: this._transport && partialConfig.endpoint ? (partialConfig.mode || 'online') : 'offline-standby'
            };
            if (global.EasyPOSDB && global.EasyPOSDB.isReady()) {
                await global.EasyPOSDB.saveSetting('masterHubConfig', this._config);
            }
            return { ...this._config };
        }

        async getStatus() {
            const dbReady = Boolean(global.EasyPOSDB && global.EasyPOSDB.isReady());
            let pendingCount = 0;
            let deviceId = 'device-local';
            let engine = 'unknown';

            if (dbReady) {
                const [diag, pending] = await Promise.all([
                    global.EasyPOSDB.getDiagnostics(),
                    global.EasyPOSDB.getOutboxPending()
                ]);
                deviceId = diag.deviceId || deviceId;
                engine = diag.engine || engine;
                pendingCount = Array.isArray(pending) ? pending.length : 0;
            }

            return {
                protocol: PROTOCOL_VERSION,
                connected: this.isConnected(),
                mode: this._config.mode,
                endpoint: this._config.endpoint || null,
                tenantId: this._config.tenantId || null,
                branchId: this._config.branchId || null,
                deviceId,
                storageEngine: engine,
                pendingCount,
                lastSyncAt: this._config.lastSyncAt
            };
        }

        /**
         * Packages pending sync_outbox entries into a TORBLOOM Master Hub v1 batch payload.
         * Pure local read — makes NO network calls.
         */
        async buildSyncBatch(limit = 100) {
            if (!global.EasyPOSDB || !global.EasyPOSDB.isReady()) {
                throw new Error('EasyPOSDB is not initialized');
            }
            const [diag, pending] = await Promise.all([
                global.EasyPOSDB.getDiagnostics(),
                global.EasyPOSDB.getOutboxPending()
            ]);

            const slice = (pending || []).slice(0, Math.max(1, limit));
            const byEntity = {};
            slice.forEach((ev) => {
                byEntity[ev.entityType] = (byEntity[ev.entityType] || 0) + 1;
            });

            return {
                protocol: PROTOCOL_VERSION,
                app: 'EasyPOS by TORBLOOM',
                batchId: 'BATCH-' + Date.now(),
                deviceId: diag.deviceId || 'device-local',
                generatedAt: new Date().toISOString(),
                totalPending: (pending || []).length,
                batchSize: slice.length,
                byEntity,
                events: slice
            };
        }

        /**
         * Offline Dry-Run: builds a sync batch and verifies readiness without touching any network.
         */
        async dryRunSync(limit = 100) {
            const status = await this.getStatus();
            const batch = await this.buildSyncBatch(limit);
            return {
                ok: true,
                dryRun: true,
                mode: status.mode,
                message: 'Offline Standby: คิวซิงค์พร้อมสำหรับเชื่อมต่อ TORBLOOM Master Hub (ยังไม่มีการส่งข้อมูลออกภายนอก)',
                status,
                batch
            };
        }

        /**
         * Future live sync entry point — safely refuses in Offline Standby when no transport is registered.
         */
        async pushPendingBatch(limit = 100) {
            if (!this._transport) {
                return {
                    ok: false,
                    skipped: true,
                    reason: 'OFFLINE_STANDBY_NO_TRANSPORT',
                    message: 'ยังไม่ได้เชื่อมต่อ TORBLOOM Master Hub (Offline Standby)'
                };
            }
            const batch = await this.buildSyncBatch(limit);
            if (batch.events.length === 0) {
                return { ok: true, syncedCount: 0, batchId: batch.batchId };
            }
            const res = await this._transport(batch);
            const acceptedIds = Array.isArray(res?.acceptedIds) ? res.acceptedIds : [];
            if (acceptedIds.length > 0) {
                await global.EasyPOSDB.markOutboxStatus(acceptedIds, 'synced', batch.batchId);
                this._config.lastSyncAt = new Date().toISOString();
            }
            return { ok: true, syncedCount: acceptedIds.length, batchId: batch.batchId };
        }
    }

    global.EasyPOSSyncAdapter = new MasterHubSyncAdapter();
    global.MasterHubSyncAdapter = MasterHubSyncAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
