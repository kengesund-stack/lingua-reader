/* PDF → EPUB 変換（文字データのあるPDF向け）。window.pdfToEpub(file, onProgress) → Promise<File> */
(function(){
'use strict';
const CJK = /[　-鿿＀-￯぀-ヿ]/;
const TERM = /[.!?。！？」』”"’)）:：…]$/;
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const enc = new TextEncoder();

/* ---------- ZIP（無圧縮）書き出し ---------- */
const CRC = (() => { const t = new Uint32Array(256); for(let n = 0; n < 256; n++){ let c = n; for(let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8){ let c = 0xFFFFFFFF; for(let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zip(files){
  const parts = [], cen = []; let off = 0;
  for(const f of files){
    const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    cen.push(new Uint8Array(ch.buffer), name);
    off += 30 + name.length + data.length;
  }
  let cs = 0; for(const c of cen) cs += c.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cs, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...cen, new Uint8Array(end.buffer)], {type:'application/epub+zip'});
}

/* ---------- pdf.js 読み込み ---------- */
let libP = null;
function loadLib(){
  if(window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if(libP) return libP;
  libP = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'pdf.min.js';
    s.onload = () => { if(window.pdfjsLib){ pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js'; res(pdfjsLib); } else rej(new Error('pdf.js not found')); };
    s.onerror = () => { libP = null; rej(new Error('PDF読み取り部品を読み込めませんでした')); };
    document.head.appendChild(s);
  });
  return libP;
}

let cmP = null;
function loadCMaps(){
  if(window.__CMAPS) return Promise.resolve();
  return cmP || (cmP = new Promise(res => { const s = document.createElement('script'); s.src = 'cmaps.js'; s.onload = res; s.onerror = res; document.head.appendChild(s); }));
}

/* ---------- 1ページ → 行 ---------- */
async function pageLines(page){
  const tc = await page.getTextContent();
  const vp = page.getViewport({scale:1});
  const lines = []; let cur = null;
  for(const it of tc.items){
    if(it.str == null) continue;
    const tr = it.transform, size = Math.hypot(tr[0], tr[1]) || it.height || 10;
    if(Math.abs(tr[1]) > Math.abs(tr[0]) * 0.5) continue;           // 縦向き・回転文字は対象外
    const x = tr[4], y = tr[5], w = it.width || 0;
    if(!it.str.trim() && !cur) continue;
    if(cur && Math.abs(y - cur.y) <= 0.45 * Math.max(size, cur.size) && x >= cur.x1 - 2 * cur.size){
      const gap = x - cur.x1;
      if(gap > 0.25 * size && !/\s$/.test(cur.text) && !/^\s/.test(it.str) && !(CJK.test(cur.text.slice(-1)) && CJK.test(it.str[0] || ''))) cur.text += ' ';
      cur.text += it.str; cur.x1 = x + w;
      cur.chars += it.str.trim().length; cur.sizeChars += size * it.str.trim().length;
    }else{
      if(cur) lines.push(cur);
      cur = {text:it.str, x0:x, x1:x + w, y, size, chars:it.str.trim().length, sizeChars:size * it.str.trim().length};
    }
  }
  if(cur) lines.push(cur);
  const out = [];
  for(const l of lines){
    l.text = l.text.replace(/\s+/g, ' ').trim(); if(!l.text) continue;
    l.size = l.chars ? l.sizeChars / l.chars : l.size;
    l.pw = vp.width; l.ph = vp.height; out.push(l);
  }
  return out;
}

const norm = t => t.replace(/\d+/g, '#').replace(/\s+/g, '').toLowerCase();

/* ---------- 全体 ---------- */
async function pdfToEpub(file, progress){
  progress = progress || (() => {});
  const lib = await loadLib();
  const buf = await file.arrayBuffer();
  await loadCMaps();
  const CMapReaderFactory = class{
    async fetch({name}){
      const b64 = window.__CMAPS && window.__CMAPS[name]; if(!b64) throw new Error('cmap ' + name);
      const bin = atob(b64), u8 = new Uint8Array(bin.length); for(let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return {cMapData:u8, compressionType:1};
    }
  };
  const doc = await lib.getDocument({data:new Uint8Array(buf), CMapReaderFactory, useSystemFonts:true, disableFontFace:true}).promise;
  const N = doc.numPages;
  const pages = [];
  for(let i = 1; i <= N; i++){
    progress(`文字を取り出しています… ${i}/${N}`);
    const pg = await doc.getPage(i);
    pages.push(await pageLines(pg));
    pg.cleanup();
  }
  const totalChars = pages.reduce((a, p) => a + p.reduce((b, l) => b + l.chars, 0), 0);
  if(totalChars < Math.min(200, N * 20)) throw new Error('NOTEXT');

  /* 本文サイズ・行送り */
  const sizeCount = new Map();
  for(const p of pages) for(const l of p){ const k = Math.round(l.size * 2) / 2; sizeCount.set(k, (sizeCount.get(k) || 0) + l.chars); }
  let body = 10, best = 0; for(const [k, v] of sizeCount) if(v > best){ best = v; body = k; }
  const ratios = [];
  for(const p of pages) for(let i = 1; i < p.length; i++){
    const a = p[i-1], b = p[i], dy = a.y - b.y;
    if(Math.abs(a.size - body) < 1.5 && Math.abs(b.size - body) < 1.5 && dy > 0.8 * body && dy < 3 * body) ratios.push(dy / body);
  }
  ratios.sort((a, b) => a - b);
  const leadRatio = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1.3;

  /* 柱・ノンブル除去 */
  {
    const cnt = new Map();
    pages.forEach(p => { const seen = new Set(); p.forEach(l => { const edge = l.y > l.ph * 0.9 || l.y < l.ph * 0.1; if(edge){ const k = norm(l.text); if(!seen.has(k)){ seen.add(k); cnt.set(k, (cnt.get(k) || 0) + 1); } } }); });
    pages.forEach((p, i) => { pages[i] = p.filter(l => {
      const edge = l.y > l.ph * 0.9 || l.y < l.ph * 0.1;
      if(!edge) return true;
      if(/^[-–—\s]*\d+[-–—\s]*$/.test(l.text) || /^(page|p\.)\s*\d+$/i.test(l.text)) return false;
      return N < 3 || (cnt.get(norm(l.text)) || 0) < Math.max(2, N * 0.3);
    }); });
  }

  /* ブロック化 */
  const blocks = [];                                         // {t:'p'|'h1'|'h2'|'h3', text, page}
  const joinText = (a, b) => {
    if(/[A-Za-z]-$/.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
    if(CJK.test(a.slice(-1)) || CJK.test(b[0])) return a + b;
    return a + ' ' + b;
  };
  const headLevel = l => {
    if(l.size < body * 1.18 || l.text.length > 140 || /[,、，]$/.test(l.text)) return 0;
    return l.size >= body * 1.6 ? 1 : l.size >= body * 1.3 ? 2 : 3;
  };
  pages.forEach((p, pi) => {
    if(!p.length) return;
    const xs = p.map(l => l.x0).sort((a, b) => a - b), xe = p.map(l => l.x1).sort((a, b) => a - b);
    const left = xs[Math.floor(xs.length * 0.1)], right = xe[Math.floor(xe.length * 0.9)], pw = p[0].pw;
    let prev = null, first = true;
    for(const l of p){
      const hl = headLevel(l);
      if(hl){
        const last = blocks[blocks.length - 1];
        if(last && last.t === 'h' + hl && last.page === pi && prev && prev.head) last.text = joinText(last.text, l.text);
        else blocks.push({t:'h' + hl, text:l.text, page:pi});
        prev = {l, head:true}; first = false; continue;
      }
      let newPara = true;
      const last = blocks[blocks.length - 1];
      if(prev && !prev.head){
        const a = prev.l, dy = a.y - l.y;
        const tallGap = dy > 0 && dy / body > leadRatio * 1.45;
        const shortPrev = a.x1 < right - pw * 0.1 && TERM.test(a.text);
        const indent = l.x0 > left + body * 0.8 && TERM.test(a.text);
        newPara = tallGap || shortPrev || indent;
      }else if(first && last && last.t === 'p' && last.page === pi - 1 && !TERM.test(last.text)){
        newPara = l.x0 > left + body * 0.8;                 // ページをまたぐ段落をつなぐ
      }
      if(newPara) blocks.push({t:'p', text:l.text, page:pi});
      else blocks[blocks.length - 1].text = joinText(blocks[blocks.length - 1].text, l.text);
      prev = {l, head:false}; first = false;
    }
  });

  /* メタ情報 */
  let meta = {}; try{ meta = (await doc.getMetadata()).info || {}; }catch(e){}
  const title = (meta.Title && meta.Title.trim()) || file.name.replace(/\.pdf$/i, '');
  const author = (meta.Author && meta.Author.trim()) || '';
  const sample = blocks.filter(b => b.t === 'p').slice(0, 60).map(b => b.text).join('');
  const cjkRatio = sample.length ? (sample.match(/[぀-ヿ㐀-鿿]/g) || []).length / sample.length : 0;
  const lang = cjkRatio > 0.2 ? 'ja' : 'en';

  /* 章分け：しおり → 大見出し → ページ数 */
  progress('章を組み立てています…');
  let starts = [];
  try{
    const ol = await doc.getOutline();
    if(ol) for(const o of ol){
      try{
        let d = o.dest; if(typeof d === 'string') d = await doc.getDestination(d);
        if(d && d[0] != null){ const pi = typeof d[0] === 'object' ? await doc.getPageIndex(d[0]) : d[0]; starts.push({page:pi, title:(o.title || '').trim()}); }
      }catch(e){}
    }
  }catch(e){}
  starts.sort((a, b) => a.page - b.page);
  starts = starts.filter((s, i) => i === 0 || s.page !== starts[i-1].page);
  let chapters = [];
  const bodyBlocks = blocks;
  if(starts.length >= 2){
    const bounds = starts.map(s => s.page); if(bounds[0] > 0){ starts.unshift({page:0, title:lang === 'ja' ? '表紙・はじめに' : 'Front matter'}); }
    starts.forEach((s, i) => {
      const end = i + 1 < starts.length ? starts[i+1].page : N;
      const bl = bodyBlocks.filter(b => b.page >= s.page && b.page < end);
      if(bl.length) chapters.push({title:s.title || `${s.page + 1}ページ〜`, blocks:bl});
    });
  }
  if(chapters.length < 2){
    const h1 = bodyBlocks.filter(b => b.t === 'h1').length;
    chapters = [];
    if(h1 >= 3 && h1 <= 150){
      let c = null;
      for(const b of bodyBlocks){
        if(b.t === 'h1' && (!c || c.blocks.some(x => x.t === 'p'))){ c = {title:b.text, blocks:[]}; chapters.push(c); }
        if(!c){ c = {title:lang === 'ja' ? 'はじめに' : 'Front matter', blocks:[]}; chapters.push(c); }
        c.blocks.push(b);
      }
    }else{
      const per = Math.max(1, Math.ceil(N / Math.ceil(N / 12)));
      for(let s = 0; s < N; s += per){
        const bl = bodyBlocks.filter(b => b.page >= s && b.page < s + per);
        if(bl.length) chapters.push({title:`${s + 1}–${Math.min(N, s + per)}${lang === 'ja' ? 'ページ' : ''}`, blocks:bl});
      }
    }
  }

  /* 表紙：1ページ目を画像化 */
  let cover = null;
  try{
    progress('表紙を作成しています…');
    const pg = await doc.getPage(1), v0 = pg.getViewport({scale:1}), sc = Math.min(2, 600 / v0.width), v = pg.getViewport({scale:sc});
    const cv = document.createElement('canvas'); cv.width = Math.round(v.width); cv.height = Math.round(v.height);
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await pg.render({canvasContext:ctx, viewport:v}).promise;
    const b64 = cv.toDataURL('image/jpeg', 0.72).split(',')[1], bin = atob(b64), u8 = new Uint8Array(bin.length);
    for(let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    cover = u8;
  }catch(e){}

  /* EPUB 組み立て */
  const uid = 'urn:uuid:' + ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  const files = [];
  files.push({name:'mimetype', data:'application/epub+zip'});
  files.push({name:'META-INF/container.xml', data:'<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'});
  files.push({name:'OEBPS/style.css', data:'body{line-height:1.7}p{margin:0 0 .9em;text-align:justify}h1,h2,h3{line-height:1.4;margin:1.4em 0 .7em}'});
  const items = [], spine = [], nav = [];
  chapters.forEach((c, i) => {
    const id = 'c' + String(i + 1).padStart(3, '0'), fn = id + '.xhtml';
    let hasH = c.blocks.some(b => /^h/.test(b.t));
    const html = (hasH ? '' : `<h2>${esc(c.title)}</h2>\n`) + c.blocks.map(b => b.t === 'p' ? `<p>${esc(b.text)}</p>` : `<${b.t}>${esc(b.text)}</${b.t}>`).join('\n');
    files.push({name:'OEBPS/' + fn, data:`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}"><head><meta charset="utf-8"/><title>${esc(c.title)}</title><link rel="stylesheet" href="style.css"/></head><body>\n${html}\n</body></html>`});
    items.push(`<item id="${id}" href="${fn}" media-type="application/xhtml+xml"/>`); spine.push(`<itemref idref="${id}"/>`);
    nav.push(`<li><a href="${fn}">${esc(c.title)}</a></li>`);
  });
  files.push({name:'OEBPS/nav.xhtml', data:`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><meta charset="utf-8"/><title>目次</title></head><body><nav epub:type="toc"><h1>目次</h1><ol>${nav.join('')}</ol></nav></body></html>`});
  if(cover){ files.push({name:'OEBPS/cover.jpg', data:cover}); items.push('<item id="cover-img" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>'); }
  files.push({name:'OEBPS/content.opf', data:`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bid">${uid}</dc:identifier><dc:title>${esc(title)}</dc:title>${author ? `<dc:creator>${esc(author)}</dc:creator>` : ''}<dc:language>${lang}</dc:language><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>${cover ? '<meta name="cover" content="cover-img"/>' : ''}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="style.css" media-type="text/css"/>${items.join('')}</manifest><spine>${spine.join('')}</spine></package>`});
  const blob = zip(files);
  doc.destroy && doc.destroy();
  const name = file.name.replace(/\.pdf$/i, '') + '.epub';
  return new File([blob], name, {type:'application/epub+zip'});
}
window.pdfToEpub = pdfToEpub;
})();
