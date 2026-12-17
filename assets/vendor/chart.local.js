/**
 * EasyPOS by TORBLOOM — Local Standalone Chart Engine (Chart.js-compatible API, Zero CDN)
 * Supports line/area gradient charts, rounded bar charts, HiDPI Canvas, tooltips, and .destroy().
 */
(function (global) {
    'use strict';

    class LocalChart {
        constructor(ctxOrCanvas, config) {
            this.ctx = ctxOrCanvas && typeof ctxOrCanvas.getContext === 'function'
                ? ctxOrCanvas.getContext('2d')
                : ctxOrCanvas;
            this.canvas = this.ctx ? this.ctx.canvas : null;
            this.config = config || {};
            this._hoverIdx = -1;
            this._points = [];
            this._destroyed = false;

            this._onMove = (e) => this._handlePointer(e);
            this._onLeave = () => {
                if (this._hoverIdx !== -1) {
                    this._hoverIdx = -1;
                    this.render();
                }
            };
            this._onResize = () => {
                if (!this._destroyed) this.render();
            };

            if (this.canvas) {
                this.canvas.addEventListener('mousemove', this._onMove);
                this.canvas.addEventListener('mouseleave', this._onLeave);
                global.addEventListener('resize', this._onResize);
            }
            this.render();
        }

        destroy() {
            this._destroyed = true;
            if (this.canvas) {
                this.canvas.removeEventListener('mousemove', this._onMove);
                this.canvas.removeEventListener('mouseleave', this._onLeave);
                global.removeEventListener('resize', this._onResize);
                if (this.ctx) {
                    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
                }
            }
        }

        _handlePointer(e) {
            if (!this.canvas || this._points.length === 0) return;
            const rect = this.canvas.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            let best = -1;
            let bestDist = Infinity;
            this._points.forEach((pt, i) => {
                const d = Math.abs(mx - pt.x);
                if (d < bestDist && d < Math.max(24, pt.slotW / 2)) {
                    bestDist = d;
                    best = i;
                }
            });
            if (best !== this._hoverIdx) {
                this._hoverIdx = best;
                this.render();
            }
        }

        render() {
            if (!this.canvas || !this.ctx || this._destroyed) return;
            const parent = this.canvas.parentElement;
            const cssW = Math.max(240, (parent ? parent.clientWidth : this.canvas.clientWidth) || 600);
            const cssH = Math.max(180, (parent ? parent.clientHeight : this.canvas.clientHeight) || 260);
            const dpr = Math.min(global.devicePixelRatio || 1, 2);

            this.canvas.width = Math.round(cssW * dpr);
            this.canvas.height = Math.round(cssH * dpr);
            this.canvas.style.width = cssW + 'px';
            this.canvas.style.height = cssH + 'px';

            const ctx = this.ctx;
            ctx.save();
            ctx.scale(dpr, dpr);
            ctx.clearRect(0, 0, cssW, cssH);

            const data = this.config.data || {};
            const labels = Array.isArray(data.labels) ? data.labels : [];
            const ds = (Array.isArray(data.datasets) && data.datasets[0]) ? data.datasets[0] : {};
            const values = Array.isArray(ds.data) ? ds.data.map(v => Number(v) || 0) : [];
            const type = this.config.type || 'line';
            const opts = this.config.options || {};
            const yTickCb = opts.scales?.y?.ticks?.callback || (v => String(v));
            const gridColor = opts.scales?.y?.grid?.color || '#EFECE9';

            const padL = 62, padR = 18, padT = 18, padB = 32;
            const plotW = Math.max(40, cssW - padL - padR);
            const plotH = Math.max(40, cssH - padT - padB);

            const rawMax = values.length ? Math.max(...values, 0) : 0;
            const maxVal = rawMax <= 0 ? 100 : Math.ceil(rawMax * 1.15 / 10) * 10;
            const steps = 4;

            // Horizontal grid & Y labels
            ctx.font = "11px 'Prompt', 'Inter', sans-serif";
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            for (let i = 0; i <= steps; i++) {
                const v = (maxVal / steps) * i;
                const y = padT + plotH - (plotH * i / steps);
                ctx.strokeStyle = gridColor;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(padL, y);
                ctx.lineTo(padL + plotW, y);
                ctx.stroke();

                ctx.fillStyle = '#7B6456';
                ctx.fillText(String(yTickCb(Math.round(v))), padL - 8, y);
            }

            if (values.length === 0) {
                ctx.fillStyle = '#967F70';
                ctx.textAlign = 'center';
                ctx.font = "13px 'Prompt', 'Inter', sans-serif";
                ctx.fillText('—', padL + plotW / 2, padT + plotH / 2);
                ctx.restore();
                return;
            }

            const n = values.length;
            const slotW = plotW / Math.max(1, n);
            this._points = values.map((val, i) => {
                const x = type === 'bar'
                    ? padL + slotW * i + slotW / 2
                    : (n === 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1));
                const y = padT + plotH - (val / maxVal) * plotH;
                return { x, y, val, label: labels[i] || '', slotW };
            });

            // X-axis labels (avoid crowding)
            const maxLabels = Math.max(2, Math.floor(plotW / 68));
            const labelStep = Math.max(1, Math.ceil(n / maxLabels));
            ctx.fillStyle = '#7B6456';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.font = "11px 'Prompt', 'Inter', sans-serif";
            this._points.forEach((pt, i) => {
                if (i % labelStep === 0 || i === n - 1) {
                    ctx.fillText(pt.label, pt.x, padT + plotH + 8);
                }
            });

            const borderColor = ds.borderColor || '#7B8E2C';

            if (type === 'bar') {
                const barW = Math.min(44, Math.max(10, slotW * 0.56));
                const radius = Math.min(ds.borderRadius || 8, barW / 2);
                this._points.forEach((pt, i) => {
                    const h = Math.max(2, padT + plotH - pt.y);
                    const x = pt.x - barW / 2;
                    const y = padT + plotH - h;
                    ctx.fillStyle = i === this._hoverIdx ? '#647521' : (typeof ds.backgroundColor === 'string' ? ds.backgroundColor : borderColor);
                    ctx.beginPath();
                    ctx.moveTo(x, y + h);
                    ctx.lineTo(x, y + radius);
                    ctx.quadraticCurveTo(x, y, x + radius, y);
                    ctx.lineTo(x + barW - radius, y);
                    ctx.quadraticCurveTo(x + barW, y, x + barW, y + radius);
                    ctx.lineTo(x + barW, y + h);
                    ctx.closePath();
                    ctx.fill();
                });
            } else {
                // Area fill
                if (ds.fill !== false) {
                    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
                    grad.addColorStop(0, 'rgba(123, 142, 44, 0.28)');
                    grad.addColorStop(1, 'rgba(123, 142, 44, 0.01)');
                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.moveTo(this._points[0].x, padT + plotH);
                    ctx.lineTo(this._points[0].x, this._points[0].y);
                    for (let i = 1; i < n; i++) {
                        const prev = this._points[i - 1];
                        const curr = this._points[i];
                        const cx = (prev.x + curr.x) / 2;
                        ctx.bezierCurveTo(cx, prev.y, cx, curr.y, curr.x, curr.y);
                    }
                    ctx.lineTo(this._points[n - 1].x, padT + plotH);
                    ctx.closePath();
                    ctx.fill();
                }

                // Line stroke
                ctx.strokeStyle = borderColor;
                ctx.lineWidth = ds.borderWidth || 2.5;
                ctx.beginPath();
                ctx.moveTo(this._points[0].x, this._points[0].y);
                for (let i = 1; i < n; i++) {
                    const prev = this._points[i - 1];
                    const curr = this._points[i];
                    const cx = (prev.x + curr.x) / 2;
                    ctx.bezierCurveTo(cx, prev.y, cx, curr.y, curr.x, curr.y);
                }
                ctx.stroke();

                // Points
                this._points.forEach((pt, i) => {
                    const r = i === this._hoverIdx ? 5.5 : (ds.pointRadius || 3.5);
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
                    ctx.fillStyle = ds.pointBackgroundColor || '#ffffff';
                    ctx.fill();
                    ctx.lineWidth = ds.pointBorderWidth || 2;
                    ctx.strokeStyle = ds.pointBorderColor || borderColor;
                    ctx.stroke();
                });
            }

            // Hover Tooltip
            if (this._hoverIdx >= 0 && this._points[this._hoverIdx]) {
                const pt = this._points[this._hoverIdx];
                const tipCb = opts.plugins?.tooltip?.callbacks?.label;
                const text = tipCb
                    ? tipCb({ parsed: { y: pt.val }, label: pt.label })
                    : `${ds.label || ''}: ${pt.val}`;
                const title = pt.label;

                ctx.font = "600 11px 'Prompt', 'Inter', sans-serif";
                const w1 = ctx.measureText(title).width;
                const w2 = ctx.measureText(text).width;
                const boxW = Math.max(w1, w2) + 22;
                const boxH = 42;
                let bx = pt.x - boxW / 2;
                bx = Math.max(padL, Math.min(cssW - boxW - 6, bx));
                let by = pt.y - boxH - 12;
                if (by < 4) by = pt.y + 14;

                ctx.fillStyle = opts.plugins?.tooltip?.backgroundColor || '#3D2B1F';
                ctx.beginPath();
                ctx.roundRect(bx, by, boxW, boxH, 10);
                ctx.fill();

                ctx.fillStyle = '#D5CAC2';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillText(title, bx + 10, by + 7);
                ctx.fillStyle = '#FFFFFF';
                ctx.fillText(text, bx + 10, by + 22);
            }

            ctx.restore();
        }
    }

    global.Chart = LocalChart;
})(typeof window !== 'undefined' ? window : globalThis);
