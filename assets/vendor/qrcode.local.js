/**
 * EasyPOS by TORBLOOM — Local Standalone QRCode Generator (ISO/IEC 18004, Zero CDN)
 * Compatible with qrcodejs API: new QRCode(el, { text, width, height, colorDark, colorLight, correctLevel })
 * Generates standards-compliant scannable QR codes (Versions 1–10, Byte Mode, ECC L/M/Q/H)
 * including Thai PromptPay EMVCo payloads.
 */
(function (global) {
    'use strict';

    const CorrectLevel = Object.freeze({ L: 1, M: 0, Q: 3, H: 2 });

    // GF(256) log/exp tables with primitive polynomial 0x11D
    const EXP_TABLE = new Uint8Array(256);
    const LOG_TABLE = new Uint8Array(256);
    (function initGF() {
        let x = 1;
        for (let i = 0; i < 255; i++) {
            EXP_TABLE[i] = x;
            LOG_TABLE[x] = i;
            x <<= 1;
            if (x & 0x100) x ^= 0x11D;
        }
        EXP_TABLE[255] = EXP_TABLE[0];
    })();

    function gfMul(a, b) {
        if (a === 0 || b === 0) return 0;
        return EXP_TABLE[(LOG_TABLE[a] + LOG_TABLE[b]) % 255];
    }

    function rsGenPoly(degree) {
        let poly = [1];
        for (let i = 0; i < degree; i++) {
            const next = new Array(poly.length + 1).fill(0);
            const factor = EXP_TABLE[i];
            for (let j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMul(poly[j], factor);
            }
            poly = next;
        }
        return poly;
    }

    function rsRemainder(data, ecCount) {
        const gen = rsGenPoly(ecCount);
        const res = new Uint8Array(ecCount);
        for (let i = 0; i < data.length; i++) {
            const factor = data[i] ^ res[0];
            res.copyWithin(0, 1);
            res[ecCount - 1] = 0;
            for (let j = 0; j < ecCount; j++) {
                res[j] ^= gfMul(gen[j + 1], factor);
            }
        }
        return res;
    }

    // RS Block tables for Versions 1..10, keyed by [version][level] -> [[count, totalCW, dataCW], ...]
    // Level order: M=0, L=1, H=2, Q=3 (matches CorrectLevel values)
    const RS_BLOCKS = {
        1:  [[[1,26,16]], [[1,26,19]], [[1,26,9]], [[1,26,13]]],
        2:  [[[1,44,28]], [[1,44,34]], [[1,44,16]], [[1,44,22]]],
        3:  [[[1,70,44]], [[1,70,55]], [[2,35,13]], [[2,35,17]]],
        4:  [[[2,50,32]], [[1,100,80]], [[4,25,9]], [[2,50,24]]],
        5:  [[[2,67,43]], [[1,134,108]], [[2,33,11],[2,34,12]], [[2,33,15],[2,34,16]]],
        6:  [[[4,43,27]], [[2,86,68]], [[4,43,15]], [[4,43,19]]],
        7:  [[[4,49,31]], [[2,98,78]], [[4,39,13],[1,40,14]], [[2,32,14],[4,33,15]]],
        8:  [[[2,60,38],[2,61,39]], [[2,121,97]], [[4,40,14],[2,41,15]], [[4,40,18],[2,41,19]]],
        9:  [[[3,58,36],[2,59,37]], [[2,146,116]], [[4,36,12],[4,37,13]], [[4,36,16],[4,37,17]]],
        10: [[[4,69,43],[1,70,44]], [[2,86,68],[2,87,69]], [[6,43,15],[2,44,16]], [[6,43,19],[2,44,20]]]
    };

    const ALIGN_POS = {
        1: [], 2: [6,18], 3: [6,22], 4: [6,26], 5: [6,30],
        6: [6,34], 7: [6,22,38], 8: [6,24,42], 9: [6,26,46], 10: [6,28,50]
    };

    const FORMAT_INFO_MASK = 0x5412;
    const FORMAT_INFO_POLY = 0x537;
    const VERSION_INFO_POLY = 0x1F25;

    function bchFormatInfo(data) {
        let d = data << 10;
        while (bitLen(d) - bitLen(FORMAT_INFO_POLY) >= 0) {
            d ^= FORMAT_INFO_POLY << (bitLen(d) - bitLen(FORMAT_INFO_POLY));
        }
        return ((data << 10) | d) ^ FORMAT_INFO_MASK;
    }

    function bchVersionInfo(ver) {
        let d = ver << 12;
        while (bitLen(d) - bitLen(VERSION_INFO_POLY) >= 0) {
            d ^= VERSION_INFO_POLY << (bitLen(d) - bitLen(VERSION_INFO_POLY));
        }
        return (ver << 12) | d;
    }

    function bitLen(n) {
        let l = 0;
        while (n !== 0) { l++; n >>>= 1; }
        return l;
    }

    function toUtf8Bytes(str) {
        if (typeof TextEncoder !== 'undefined') {
            return Array.from(new TextEncoder().encode(str));
        }
        const out = [];
        for (let i = 0; i < str.length; i++) {
            const c = str.charCodeAt(i);
            if (c < 0x80) out.push(c);
            else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
            else out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
        }
        return out;
    }

    function chooseVersion(byteLen, level) {
        for (let v = 1; v <= 10; v++) {
            const blocks = RS_BLOCKS[v][level];
            let totalDataCW = 0;
            for (const [cnt, , dcw] of blocks) totalDataCW += cnt * dcw;
            const charCountBits = v <= 9 ? 8 : 16;
            const neededBits = 4 + charCountBits + byteLen * 8;
            if (neededBits <= totalDataCW * 8) return v;
        }
        return 10;
    }

    function encodeData(bytes, version, level) {
        const blocks = RS_BLOCKS[version][level];
        let totalDataCW = 0;
        const expanded = [];
        for (const [cnt, tcw, dcw] of blocks) {
            totalDataCW += cnt * dcw;
            for (let i = 0; i < cnt; i++) expanded.push({ total: tcw, data: dcw });
        }

        const bits = [];
        const pushBits = (val, len) => {
            for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
        };

        // Mode indicator: Byte (0100)
        pushBits(0b0100, 4);
        pushBits(bytes.length, version <= 9 ? 8 : 16);
        for (const b of bytes) pushBits(b, 8);

        const maxBits = totalDataCW * 8;
        const termLen = Math.min(4, maxBits - bits.length);
        pushBits(0, termLen);
        while (bits.length % 8 !== 0) bits.push(0);

        const dataCW = [];
        for (let i = 0; i < bits.length; i += 8) {
            let b = 0;
            for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
            dataCW.push(b);
        }
        const pads = [0xEC, 0x11];
        let pIdx = 0;
        while (dataCW.length < totalDataCW) {
            dataCW.push(pads[pIdx++ & 1]);
        }

        // Split into RS blocks & compute ECC
        const dcBlocks = [];
        const ecBlocks = [];
        let offset = 0;
        let maxDC = 0, maxEC = 0;
        for (const blk of expanded) {
            const dc = dataCW.slice(offset, offset + blk.data);
            offset += blk.data;
            const ecLen = blk.total - blk.data;
            const ec = Array.from(rsRemainder(dc, ecLen));
            dcBlocks.push(dc);
            ecBlocks.push(ec);
            if (dc.length > maxDC) maxDC = dc.length;
            if (ec.length > maxEC) maxEC = ec.length;
        }

        // Interleave data codewords, then EC codewords
        const finalCW = [];
        for (let i = 0; i < maxDC; i++) {
            for (const dc of dcBlocks) if (i < dc.length) finalCW.push(dc[i]);
        }
        for (let i = 0; i < maxEC; i++) {
            for (const ec of ecBlocks) if (i < ec.length) finalCW.push(ec[i]);
        }
        return finalCW;
    }

    function buildMatrix(text, level) {
        const bytes = toUtf8Bytes(String(text || ''));
        const version = chooseVersion(bytes.length, level);
        const size = version * 4 + 17;
        const codewords = encodeData(bytes, version, level);

        let bestMatrix = null;
        let bestPenalty = Infinity;

        for (let mask = 0; mask < 8; mask++) {
            const m = Array.from({ length: size }, () => new Array(size).fill(null));
            const placeFinder = (r, c) => {
                for (let dr = -1; dr <= 7; dr++) {
                    for (let dc = -1; dc <= 7; dc++) {
                        const nr = r + dr, nc = c + dc;
                        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
                        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
                        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
                        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
                        m[nr][nc] = inOuter && (onBorder || inCenter);
                    }
                }
            };

            placeFinder(0, 0);
            placeFinder(size - 7, 0);
            placeFinder(0, size - 7);

            // Alignment patterns
            const pos = ALIGN_POS[version];
            for (let i = 0; i < pos.length; i++) {
                for (let j = 0; j < pos.length; j++) {
                    const r = pos[i], c = pos[j];
                    if (m[r][c] !== null) continue;
                    for (let dr = -2; dr <= 2; dr++) {
                        for (let dc = -2; dc <= 2; dc++) {
                            m[r + dr][c + dc] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
                        }
                    }
                }
            }

            // Timing patterns
            for (let i = 8; i < size - 8; i++) {
                if (m[i][6] === null) m[i][6] = (i % 2 === 0);
                if (m[6][i] === null) m[6][i] = (i % 2 === 0);
            }

            // Format info (ECC level bits: L=01, M=00, Q=11, H=10 -> matches CorrectLevel directly!)
            const fmtBits = bchFormatInfo((level << 3) | mask);
            for (let i = 0; i < 15; i++) {
                const dark = ((fmtBits >>> i) & 1) === 1;
                if (i < 6) m[i][8] = dark;
                else if (i < 8) m[i + 1][8] = dark;
                else m[size - 15 + i][8] = dark;

                if (i < 8) m[8][size - i - 1] = dark;
                else if (i < 9) m[8][15 - i] = dark;
                else m[8][15 - i - 1] = dark;
            }
            m[size - 8][8] = true; // Dark module

            // Version info for v >= 7
            if (version >= 7) {
                const vBits = bchVersionInfo(version);
                for (let i = 0; i < 18; i++) {
                    const dark = ((vBits >>> i) & 1) === 1;
                    const r = Math.floor(i / 3), c = (i % 3) + size - 11;
                    m[r][c] = dark;
                    m[c][r] = dark;
                }
            }

            // Place data bits with mask
            let dir = -1, byteIdx = 0, bitIdx = 7;
            for (let col = size - 1; col > 0; col -= 2) {
                if (col === 6) col--;
                for (let step = 0; step < size; step++) {
                    const row = dir === -1 ? (size - 1 - step) : step;
                    for (let cOff = 0; cOff < 2; cOff++) {
                        const c = col - cOff;
                        if (m[row][c] !== null) continue;
                        let dark = false;
                        if (byteIdx < codewords.length) {
                            dark = ((codewords[byteIdx] >>> bitIdx) & 1) === 1;
                            bitIdx--;
                            if (bitIdx < 0) { byteIdx++; bitIdx = 7; }
                        }
                        const masked = applyMask(mask, row, c);
                        m[row][c] = masked ? !dark : dark;
                    }
                }
                dir = -dir;
            }

            const penalty = calcPenalty(m, size);
            if (penalty < bestPenalty) {
                bestPenalty = penalty;
                bestMatrix = m;
            }
        }
        return bestMatrix;
    }

    function applyMask(mask, r, c) {
        switch (mask) {
            case 0: return (r + c) % 2 === 0;
            case 1: return r % 2 === 0;
            case 2: return c % 3 === 0;
            case 3: return (r + c) % 3 === 0;
            case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
            case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
            case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
            case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
            default: return false;
        }
    }

    function calcPenalty(m, size) {
        let score = 0;
        for (let r = 0; r < size; r++) {
            let run = 1;
            for (let c = 1; c < size; c++) {
                if (m[r][c] === m[r][c - 1]) {
                    run++;
                    if (run === 5) score += 3;
                    else if (run > 5) score += 1;
                } else run = 1;
            }
        }
        for (let c = 0; c < size; c++) {
            let run = 1;
            for (let r = 1; r < size; r++) {
                if (m[r][c] === m[r - 1][c]) {
                    run++;
                    if (run === 5) score += 3;
                    else if (run > 5) score += 1;
                } else run = 1;
            }
        }
        let darkCount = 0;
        for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
                if (m[r][c]) darkCount++;
                if (r < size - 1 && c < size - 1 && m[r][c] === m[r][c+1] && m[r][c] === m[r+1][c] && m[r][c] === m[r+1][c+1]) {
                    score += 3;
                }
            }
        }
        const ratio = Math.abs((darkCount * 100) / (size * size) - 50);
        score += Math.floor(ratio / 5) * 10;
        return score;
    }

    class LocalQRCode {
        constructor(el, opts) {
            this._el = typeof el === 'string' ? document.getElementById(el) : el;
            const cfg = typeof opts === 'string' ? { text: opts } : (opts || {});
            this._opts = {
                width: cfg.width || 180,
                height: cfg.height || 180,
                colorDark: cfg.colorDark || '#000000',
                colorLight: cfg.colorLight || '#ffffff',
                correctLevel: cfg.correctLevel !== undefined ? cfg.correctLevel : CorrectLevel.M
            };
            if (cfg.text) this.makeCode(cfg.text);
        }

        clear() {
            if (this._el) this._el.innerHTML = '';
        }

        makeCode(text) {
            if (!this._el) return;
            const matrix = buildMatrix(text, this._opts.correctLevel);
            const count = matrix.length;
            const quiet = 2;
            const totalModules = count + quiet * 2;
            const w = this._opts.width;
            const h = this._opts.height;

            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = this._opts.colorLight;
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = this._opts.colorDark;

            const cellW = w / totalModules;
            const cellH = h / totalModules;
            for (let r = 0; r < count; r++) {
                for (let c = 0; c < count; c++) {
                    if (matrix[r][c]) {
                        const x = Math.floor((c + quiet) * cellW);
                        const y = Math.floor((r + quiet) * cellH);
                        const cw = Math.ceil((c + quiet + 1) * cellW) - x;
                        const ch = Math.ceil((r + quiet + 1) * cellH) - y;
                        ctx.fillRect(x, y, cw, ch);
                    }
                }
            }
            this._el.innerHTML = '';
            this._el.appendChild(canvas);
        }
    }

    LocalQRCode.CorrectLevel = CorrectLevel;
    global.QRCode = LocalQRCode;
})(typeof window !== 'undefined' ? window : globalThis);
