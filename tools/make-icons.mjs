#!/usr/bin/env node
// Draws the add-on icon and logo in Chromium (canvas), no third-party art:
//   addon/icon.png  128x128 — the mark: a dark slate tile holding a cream film frame (sprocket holes top and bottom)
//                   with an orange play triangle, in the house look
//   addon/logo.png  250x100 — the mark + "Jamfin" set in the bundled Jost font (SIL OFL)
// Run: pw-node tools/make-icons.mjs   (Playwright from pw-node's NODE_PATH, or any install with `playwright`)
/* global document */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const font = `data:font/woff2;base64,${readFileSync(path.join(root, 'web/public/fonts/jost-var-latin.woff2')).toString('base64')}`;

const html = `<!doctype html><html><head><style>
@font-face{font-family:Jost;src:url(${font}) format('woff2');font-weight:100 900}
html,body{margin:0;background:transparent}
</style></head><body><canvas id="c"></canvas></body></html>`;

// Runs in the page: draws the mark in the square (x, y, s).
function draw({ w, h, scale, marks, text }) {
  const c = document.getElementById('c');
  c.width = w * scale; c.height = h * scale;
  const g = c.getContext('2d');
  g.scale(scale, scale);
  const SLATE = '#161c28', DEEP = '#10141d', CREAM = '#ece5d3', ORANGE = '#f08a2c', INK = '#19202e';
  const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
  for (const { x, y, s } of marks) {
    // slate tile with a soft drop shadow
    g.save(); g.shadowColor = 'rgba(16,20,29,.35)'; g.shadowBlur = s * 0.06; g.shadowOffsetY = s * 0.02;
    rr(x + s * 0.03, y + s * 0.03, s * 0.94, s * 0.94, s * 0.2); g.fillStyle = SLATE; g.fill(); g.restore();
    // cream film frame
    const fx = x + s * 0.14, fy = y + s * 0.2, fw = s * 0.72, fh = s * 0.6;
    rr(fx, fy, fw, fh, s * 0.07); g.fillStyle = CREAM; g.fill();
    // sprocket holes along the top and bottom edges
    const holes = 5, hw = fw * 0.1, hh = fh * 0.1, gap = (fw - holes * hw) / (holes + 1);
    g.fillStyle = SLATE;
    for (let i = 0; i < holes; i++) {
      const hx = fx + gap + i * (hw + gap);
      rr(hx, fy + fh * 0.055, hw, hh, hh * 0.3); g.fill();
      rr(hx, fy + fh - fh * 0.055 - hh, hw, hh, hh * 0.3); g.fill();
    }
    // the picture window
    const wx = fx + fw * 0.06, wy = fy + fh * 0.22, ww = fw * 0.88, wh = fh * 0.56;
    const lg = g.createLinearGradient(wx, wy, wx, wy + wh);
    lg.addColorStop(0, '#1d2433'); lg.addColorStop(1, DEEP);
    rr(wx, wy, ww, wh, s * 0.03); g.fillStyle = lg; g.fill();
    // orange play triangle, optically centred
    const cx = wx + ww / 2 + wh * 0.05, cy = wy + wh / 2, t = wh * 0.34;
    g.beginPath();
    g.moveTo(cx - t * 0.75, cy - t); g.lineTo(cx + t * 0.95, cy); g.lineTo(cx - t * 0.75, cy + t); g.closePath();
    g.lineJoin = 'round'; g.lineWidth = s * 0.02; g.strokeStyle = ORANGE; g.fillStyle = ORANGE; g.fill(); g.stroke();
  }
  if (text) {
    g.fillStyle = INK; g.textBaseline = 'middle';
    g.font = `500 ${text.size}px Jost`; g.fillText(text.s, text.x, text.y);
  }
  return c.toDataURL('image/png');
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html);
  await page.evaluate(async () => { await document.fonts.load('500 40px Jost'); });
  const out = [
    ['addon/icon.png', { w: 128, h: 128, scale: 1, marks: [{ x: 0, y: 0, s: 128 }] }],
    ['addon/logo.png', { w: 250, h: 100, scale: 1, marks: [{ x: 4, y: 6, s: 88 }], text: { s: 'Jamfin', x: 100, y: 52, size: 46 } }],
  ];
  for (const [file, opts] of out) {
    const url = await page.evaluate(draw, opts);
    writeFileSync(path.join(root, file), Buffer.from(url.split(',')[1], 'base64'));
    console.log('wrote', file);
  }
} finally { await browser.close(); }
