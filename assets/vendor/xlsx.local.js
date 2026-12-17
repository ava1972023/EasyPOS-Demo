/**
 * EasyPOS by TORBLOOM — Local Standalone SheetJS-Compatible Parser (CSV + XLSX, Zero CDN)
 * Provides window.XLSX.read(data, { type: 'array' }) and XLSX.utils.sheet_to_json(sheet, { defval }).
 */
(function (global) {
    'use strict';

    // RFC 4180 CSV parser (handles UTF-8 BOM, quotes, escaped quotes, CRLF/LF)
    function parseCSV(text) {
        const clean = text.replace(/^\uFEFF/, '');
        const rows = [];
        let row = [];
        let cell = '';
        let inQuotes = false;

        for (let i = 0; i < clean.length; i++) {
            const ch = clean[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (clean[i + 1] === '"') {
                        cell += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    cell += ch;
                }
            } else {
                if (ch === '"') {
                    inQuotes = true;
                } else if (ch === ',') {
                    row.push(cell);
                    cell = '';
                } else if (ch === '\r' || ch === '\n') {
                    if (ch === '\r' && clean[i + 1] === '\n') i++;
                    row.push(cell);
                    if (row.some(v => v.trim() !== '')) rows.push(row);
                    row = [];
                    cell = '';
                } else {
                    cell += ch;
                }
            }
        }
        row.push(cell);
        if (row.some(v => v.trim() !== '')) rows.push(row);
        return rows;
    }

    // Minimal synchronous raw-deflate decoder (RFC 1951) for ZIP/.xlsx files
    function inflateRaw(src) {
        let pos = 0, bitBuf = 0, bitCnt = 0;
        const out = [];

        const needBits = (n) => {
            while (bitCnt < n) {
                if (pos >= src.length) throw new Error('Unexpected EOF in deflate stream');
                bitBuf |= src[pos++] << bitCnt;
                bitCnt += 8;
            }
        };
        const takeBits = (n) => {
            needBits(n);
            const v = bitBuf & ((1 << n) - 1);
            bitBuf >>>= n;
            bitCnt -= n;
            return v;
        };

        const buildTree = (lengths) => {
            const maxBits = Math.max(...lengths, 0);
            const blCount = new Uint16Array(maxBits + 1);
            for (const l of lengths) if (l > 0) blCount[l]++;
            const nextCode = new Uint16Array(maxBits + 1);
            let code = 0;
            for (let bits = 1; bits <= maxBits; bits++) {
                code = (code + blCount[bits - 1]) << 1;
                nextCode[bits] = code;
            }
            const table = new Map();
            for (let sym = 0; sym < lengths.length; sym++) {
                const len = lengths[sym];
                if (len > 0) {
                    table.set((len << 16) | nextCode[len], sym);
                    nextCode[len]++;
                }
            }
            return { table, maxBits };
        };

        const decodeSym = (tree) => {
            let code = 0;
            for (let len = 1; len <= tree.maxBits; len++) {
                code = (code << 1) | takeBits(1);
                const sym = tree.table.get((len << 16) | code);
                if (sym !== undefined) return sym;
            }
            throw new Error('Invalid Huffman code');
        };

        const fixedLitLens = new Array(288);
        for (let i = 0; i <= 143; i++) fixedLitLens[i] = 8;
        for (let i = 144; i <= 255; i++) fixedLitLens[i] = 9;
        for (let i = 256; i <= 279; i++) fixedLitLens[i] = 7;
        for (let i = 280; i <= 287; i++) fixedLitLens[i] = 8;
        const fixedDistLens = new Array(32).fill(5);
        const fixedLitTree = buildTree(fixedLitLens);
        const fixedDistTree = buildTree(fixedDistLens);

        const lenBase = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
        const lenExtra = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
        const distBase = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
        const distExtra = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
        const clOrder = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

        let bfinal = 0;
        while (!bfinal) {
            bfinal = takeBits(1);
            const btype = takeBits(2);
            if (btype === 0) {
                bitBuf = 0; bitCnt = 0;
                const len = src[pos] | (src[pos + 1] << 8);
                pos += 4;
                for (let i = 0; i < len; i++) out.push(src[pos++]);
            } else if (btype === 1 || btype === 2) {
                let litTree = fixedLitTree, distTree = fixedDistTree;
                if (btype === 2) {
                    const hlit = takeBits(5) + 257;
                    const hdist = takeBits(5) + 1;
                    const hclen = takeBits(4) + 4;
                    const clLens = new Array(19).fill(0);
                    for (let i = 0; i < hclen; i++) clLens[clOrder[i]] = takeBits(3);
                    const clTree = buildTree(clLens);
                    const allLens = [];
                    while (allLens.length < hlit + hdist) {
                        const sym = decodeSym(clTree);
                        if (sym < 16) allLens.push(sym);
                        else if (sym === 16) {
                            const rep = takeBits(2) + 3;
                            const prev = allLens[allLens.length - 1];
                            for (let r = 0; r < rep; r++) allLens.push(prev);
                        } else if (sym === 17) {
                            const rep = takeBits(3) + 3;
                            for (let r = 0; r < rep; r++) allLens.push(0);
                        } else {
                            const rep = takeBits(7) + 11;
                            for (let r = 0; r < rep; r++) allLens.push(0);
                        }
                    }
                    litTree = buildTree(allLens.slice(0, hlit));
                    distTree = buildTree(allLens.slice(hlit));
                }
                while (true) {
                    const sym = decodeSym(litTree);
                    if (sym < 256) out.push(sym);
                    else if (sym === 256) break;
                    else {
                        const lIdx = sym - 257;
                        const length = lenBase[lIdx] + takeBits(lenExtra[lIdx]);
                        const dIdx = decodeSym(distTree);
                        const dist = distBase[dIdx] + takeBits(distExtra[dIdx]);
                        for (let i = 0; i < length; i++) out.push(out[out.length - dist]);
                    }
                }
            } else {
                throw new Error('Invalid deflate block');
            }
        }
        return new Uint8Array(out);
    }

    function unzipEntries(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const files = {};
        let eocd = -1;
        for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
            if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd === -1) throw new Error('Invalid ZIP/XLSX archive');
        const cdSize = view.getUint32(eocd + 12, true);
        const cdOffset = view.getUint32(eocd + 16, true);
        const dec = new TextDecoder('utf-8');

        let p = cdOffset;
        while (p < cdOffset + cdSize) {
            if (view.getUint32(p, true) !== 0x02014b50) break;
            const method = view.getUint16(p + 10, true);
            const compSize = view.getUint32(p + 20, true);
            const nameLen = view.getUint16(p + 28, true);
            const extraLen = view.getUint16(p + 30, true);
            const commentLen = view.getUint16(p + 32, true);
            const localOff = view.getUint32(p + 42, true);
            const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
            p += 46 + nameLen + extraLen + commentLen;

            const lNameLen = view.getUint16(localOff + 26, true);
            const lExtraLen = view.getUint16(localOff + 28, true);
            const dataStart = localOff + 30 + lNameLen + lExtraLen;
            const compData = bytes.subarray(dataStart, dataStart + compSize);
            if (method === 0) files[name] = compData;
            else if (method === 8) files[name] = inflateRaw(compData);
        }
        return files;
    }

    function colRefToIndex(ref) {
        const letters = ref.replace(/[^A-Z]/gi, '').toUpperCase();
        let idx = 0;
        for (let i = 0; i < letters.length; i++) {
            idx = idx * 26 + (letters.charCodeAt(i) - 64);
        }
        return Math.max(0, idx - 1);
    }

    function parseXlsxBytes(bytes) {
        const files = unzipEntries(bytes);
        const dec = new TextDecoder('utf-8');
        const parser = new DOMParser();

        const sharedStrings = [];
        if (files['xl/sharedStrings.xml']) {
            const doc = parser.parseFromString(dec.decode(files['xl/sharedStrings.xml']), 'application/xml');
            doc.querySelectorAll('si').forEach((si) => {
                const texts = Array.from(si.querySelectorAll('t')).map(t => t.textContent || '');
                sharedStrings.push(texts.join(''));
            });
        }

        const sheetKey = Object.keys(files).find(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
        if (!sheetKey) throw new Error('No worksheet found in XLSX');
        const sheetDoc = parser.parseFromString(dec.decode(files[sheetKey]), 'application/xml');
        const rows = [];
        sheetDoc.querySelectorAll('sheetData > row').forEach((rowEl) => {
            const arr = [];
            rowEl.querySelectorAll('c').forEach((c) => {
                const ref = c.getAttribute('r') || '';
                const colIdx = ref ? colRefToIndex(ref) : arr.length;
                const type = c.getAttribute('t');
                let val = '';
                if (type === 's') {
                    const idx = parseInt(c.querySelector('v')?.textContent || '0', 10);
                    val = sharedStrings[idx] ?? '';
                } else if (type === 'inlineStr') {
                    val = c.querySelector('is t')?.textContent || '';
                } else {
                    val = c.querySelector('v')?.textContent || '';
                }
                arr[colIdx] = val;
            });
            if (arr.some(v => String(v || '').trim() !== '')) rows.push(arr);
        });
        return rows;
    }

    function read(data, _opts) {
        const bytes = data instanceof Uint8Array
            ? data
            : (data instanceof ArrayBuffer ? new Uint8Array(data) : new TextEncoder().encode(String(data || '')));

        let rows;
        // ZIP signature 'PK\x03\x04' => .xlsx
        if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04) {
            rows = parseXlsxBytes(bytes);
        } else {
            const text = new TextDecoder('utf-8').decode(bytes);
            rows = parseCSV(text);
        }

        return {
            SheetNames: ['Sheet1'],
            Sheets: {
                Sheet1: { __rows: rows }
            }
        };
    }

    function sheet_to_json(sheet, opts = {}) {
        const rows = (sheet && Array.isArray(sheet.__rows)) ? sheet.__rows : [];
        if (rows.length < 2) return [];
        const defval = opts.defval !== undefined ? opts.defval : '';
        const headers = rows[0].map((h, i) => String(h || `col_${i}`).trim());
        const out = [];
        for (let r = 1; r < rows.length; r++) {
            const obj = {};
            for (let c = 0; c < headers.length; c++) {
                const v = rows[r][c];
                obj[headers[c]] = (v === undefined || v === null || v === '') ? defval : v;
            }
            out.push(obj);
        }
        return out;
    }

    global.XLSX = {
        read,
        utils: { sheet_to_json }
    };
})(typeof window !== 'undefined' ? window : globalThis);
