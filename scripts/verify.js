#!/usr/bin/env node
/**
 * 全库完整性校验：
 *   - 精选原库 data/works.json 与分片扩展库 data/opennana/part-*.json 合并后 id 唯一、seq 连续
 *   - category / subcategory 均来自 data/categories.json
 *   - 原库 items/<id>.json 与 works 一致、缩略图存在且非空
 *   - OpenNana 作品本地封面与远程 URL 合法性检查
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const curated = require(path.join(ROOT, 'data', 'works.json'));
const cats = require(path.join(ROOT, 'data', 'categories.json'));
const isRemoteUrl = (v) => /^https?:\/\//i.test(String(v || ''));

const openIdxPath = path.join(ROOT, 'data', 'opennana', 'index.json');
let imported = [];
if (fs.existsSync(openIdxPath)) {
  const openIdx = JSON.parse(fs.readFileSync(openIdxPath, 'utf8'));
  for (const part of (openIdx.parts || [])) {
    const pf = path.join(ROOT, 'data', 'opennana', part.file);
    if (!fs.existsSync(pf)) throw new Error('missing opennana part: ' + part.file);
    imported = imported.concat(JSON.parse(fs.readFileSync(pf, 'utf8')));
  }
}
const works = curated.concat(imported);

const bad = [];
const ids = new Set();
const seenSeq = new Set();
const catNames = new Set(cats.categories.map((c) => c.name));
const subNames = new Set(cats.categories.flatMap((c) => (c.subcategories || []).map((s) => c.name + '/' + s.name)));

const hasOriginals = curated.length > 0 && fs.existsSync(path.join(ROOT, curated[0].image));
let extraAll = 0, extraMissing = 0;

for (const w of works) {
  if (ids.has(w.id)) bad.push('dup id ' + w.id); ids.add(w.id);
  if (seenSeq.has(w.seq)) bad.push('dup seq ' + w.seq); seenSeq.add(w.seq);
  if (!catNames.has(w.category)) bad.push('bad cat ' + w.id + ' ' + w.category);
  if (!subNames.has(w.category + '/' + w.subcategory)) bad.push('bad subcat ' + w.id + ' ' + w.subcategory);
  if (w.source === 'opennana') {
    if (!w.prompt || !w.prompt.trim()) bad.push('no prompt ' + w.id);
    if (!isRemoteUrl(w.image)) bad.push('bad remote image ' + w.id);
    if (!isRemoteUrl(w.thumb) && (!fs.existsSync(path.join(ROOT, w.thumb)) || fs.statSync(path.join(ROOT, w.thumb)).size < 500)) {
      bad.push('no local opennana thumb ' + w.id);
    }
    continue;
  }
  if (hasOriginals && (!fs.existsSync(path.join(ROOT, w.image)) || fs.statSync(path.join(ROOT, w.image)).size < 500)) bad.push('no image ' + w.id);
  if (!fs.existsSync(path.join(ROOT, w.thumb)) || fs.statSync(path.join(ROOT, w.thumb)).size < 500) bad.push('no thumb ' + w.id);
  const jf = path.join(ROOT, 'items', w.id + '.json');
  if (!fs.existsSync(jf)) bad.push('no item ' + w.id);
  else {
    const it = JSON.parse(fs.readFileSync(jf, 'utf8'));
    if (it.prompt !== w.prompt || it.category !== w.category || it.thumb !== w.thumb) bad.push('item mismatch ' + w.id);
  }
  for (const e of (w.extraImages || [])) { extraAll++; if (hasOriginals && !fs.existsSync(path.join(ROOT, e))) extraMissing++; }
}
for (let i = 1; i <= works.length; i++) if (!seenSeq.has(i)) bad.push('seq gap ' + i);

let sniff = {};
const sniffList = hasOriginals ? curated.filter((_, i) => i % 500 === 0) : [];
for (const w of sniffList) {
  const b = Buffer.alloc(12); const fd = fs.openSync(path.join(ROOT, w.image), 'r'); fs.readSync(fd, b, 0, 12, 0); fs.closeSync(fd);
  const m = b[0] === 0x89 ? 'png' : b[0] === 0xff ? 'jpg' : (b.slice(0, 4).toString() === 'RIFF' ? 'webp' : '?');
  const exp = w.image.split('.').pop().replace('jpeg', 'jpg');
  if (m !== exp) bad.push('magic ' + w.id);
  sniff[m] = (sniff[m] || 0) + 1;
}
const sum = cats.categories.reduce((a, c) => a + c.count, 0);
if (sum !== works.length) bad.push('categories sum ' + sum + ' !== ' + works.length);

console.log('works', works.length, '(curated', curated.length, '+ opennana', imported.length + '), unique ids', ids.size, 'categories', cats.categories.length, hasOriginals ? '(with originals)' : '(thumbs-only clone)');
console.log('opennana local covers:', imported.filter((w) => !isRemoteUrl(w.thumb)).length, 'remote covers:', imported.filter((w) => isRemoteUrl(w.thumb)).length);
console.log('extraImages', extraAll, 'missing', extraMissing, '(expected 189 missing)');
console.log('magic sample', sniff);
console.log('category counts:', cats.categories.map((c) => c.name + ' ' + c.count).join(' · '));
console.log(bad.length ? 'PROBLEMS ' + bad.length + '\n' + bad.slice(0, 30).join('\n') : 'ALL OK');
process.exitCode = bad.length ? 1 : 0;
