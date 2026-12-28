/* 오답 변형 시험지 (2026-12-27)
   매쓰플랫 PDF를 문제별 그림으로 잘라 저장해두고, 학생마다 틀린 번호만 모아 A4 시험지 PDF로 만듦.
   - 세트: O=원본, A=변형 1차(시험 본 날 숙제), B=변형 2차(2주 뒤 숙제)
   - 저장: exam_keys/{시험id}__{세트}__{번호} — 정답과 같은 교사/조교 전용 컬렉션이라 학생은 못 읽음(규칙 추가 불필요).
     문서 하나에 그림이 들어 있어 크므로 exam_keys를 통째로 읽는 코드(Code.gs firestoreListAll 등)를 절대 만들지 말 것.
   - 세트별 문항 수는 exams.setO/setA/setB(숫자)에만 남김.
   session.html, admin.html에서 씀. 고치면 두 파일의 wrong-sheet.js?v=N 을 올릴 것. */
(function(){
var SCALE = 3, W = 594.96, H = 841.92;
var SET_NAME = { O:'원본', A:'변형 1차', B:'변형 2차' };

function normType(s){ return String(s||'').replace(/[\s·ㆍ・()（）\[\],，\/\-]/g,'').toLowerCase(); }

/* ---------- 자르기 ---------- */
// 페이지의 글자들에서 문제 번호(머리줄 "| 유형 | 정답률" 바로 아래 큰 숫자)와 빠른정답 번호를 찾음
function pageTokens(tc){
  return tc.items.map(function(it){
    return { s:String(it.str||'').replace(/[\u0001\s]+/g,' '), x:it.transform[4], y:it.transform[5], h:it.height||Math.abs(it.transform[3]), w:it.width||0 };
  }).filter(function(t){ return t.s; });
}
function findQuestions(toks){
  var out = [];
  toks.forEach(function(t){
    var s = t.s.trim();
    if (!/^\d{2,3}$/.test(s) || t.h < 14) return;
    var bar = toks.filter(function(b){ return b.s.trim().charAt(0)==='|' && b.h < 12 && Math.abs(b.x-t.x) < 8 && b.y > t.y+8 && b.y < t.y+45; })[0];
    if (!bar) return; // 해설 쪽 번호는 머리줄이 없어서 여기서 걸러짐
    var line = toks.filter(function(b){ return Math.abs(b.y-bar.y) < 2.5 && b.x >= bar.x-1 && b.x < bar.x+270; })
      .sort(function(a,b){ return a.x-b.x; }).map(function(b){ return b.s; }).join('');
    // 머리줄은 단이 나뉘어 있어도 한 단 안에서만 읽어야 하므로 "정답률" 앞까지만 씀
    var type = line.replace(/^\s*\|\s*/,'').split('|')[0].replace(/\s+/g,' ').trim();
    out.push({ q:Number(s), x:t.x, y:t.y, h:t.h, w:t.w, headY:bar.y, type:type });
  });
  return out;
}
function findAnswers(toks){
  if (!toks.some(function(t){ return t.s.replace(/\s/g,'').indexOf('빠른정답')>=0; })) return [];
  return toks.filter(function(t){ return /^\d{2,3}$/.test(t.s.trim()) && t.h < 14 && t.y > 50 && t.y < H-150; })
    .map(function(t){ return { q:Number(t.s.trim()), x:t.x, y:t.y, h:t.h, w:t.w }; });
}
async function renderPage(page){
  var vp = page.getViewport({ scale:SCALE });
  var cv = document.createElement('canvas');
  cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
  var cx = cv.getContext('2d', { willReadFrequently:true });
  cx.fillStyle = '#fff'; cx.fillRect(0,0,cv.width,cv.height);
  await page.render({ canvasContext:cx, viewport:vp }).promise;
  return cv;
}
// PDF 좌표(왼쪽 아래 기준) 네모를 잘라 빈 아래쪽을 없앤 그림으로. erase=번호 자리 지우기
function crop(cv, x0, yTop, x1, yBot, erase, trimRight){
  var px = Math.max(0,Math.round(x0*SCALE)), py = Math.max(0,Math.round(cv.height-yTop*SCALE));
  var pw = Math.min(cv.width-px, Math.round((x1-x0)*SCALE)), ph = Math.min(cv.height-py, Math.round((yTop-yBot)*SCALE));
  if (pw < 4 || ph < 4) return null;
  var c = document.createElement('canvas'); c.width = pw; c.height = ph;
  var g = c.getContext('2d', { willReadFrequently:true });
  g.drawImage(cv, px, py, pw, ph, 0, 0, pw, ph);
  if (erase) { g.fillStyle = '#fff'; g.fillRect(0, 0, Math.round(erase.w*SCALE), Math.round(erase.h*SCALE)); }
  var d = g.getImageData(0,0,pw,ph).data, last = -1, right = -1;
  for (var y=ph-1; y>=0; y--) {
    for (var x=0; x<pw; x++) {
      var i = (y*pw+x)*4;
      if (d[i]<215 || d[i+1]<215 || d[i+2]<215) { if (last<0) last = y; if (x>right) right = x; if (!trimRight) break; }
    }
    if (last>=0 && !trimRight) break;
  }
  if (last < 0) return null;
  var nh = Math.min(ph, last+Math.round(4*SCALE)), nw = trimRight ? Math.min(pw, right+Math.round(2*SCALE)) : pw;
  var o = document.createElement('canvas'); o.width = nw; o.height = nh;
  o.getContext('2d').drawImage(c, 0, 0);
  var url = o.toDataURL('image/png');
  if (url.length > 600000) url = o.toDataURL('image/jpeg', 0.85); // 문서 하나 1MB 제한
  return { img:url, w:nw/SCALE, h:nh/SCALE };
}
async function parsePdf(buf, onStep){
  await mkLoadLib('pdfjs');
  var pdf = await pdfjsLib.getDocument({ data:new Uint8Array(buf) }).promise;
  var pages = [], colR = 0;
  for (var p=1; p<=pdf.numPages; p++) {
    var page = await pdf.getPage(p);
    var vb = page.view, toks = pageTokens(await page.getTextContent());
    var qs = findQuestions(toks), as = findAnswers(toks);
    qs.forEach(function(q){ if (q.x > (vb[2]-vb[0])*0.4) colR = Math.max(colR, q.x); });
    if (qs.length || as.length) pages.push({ page:page, qs:qs, as:as, w:vb[2]-vb[0] });
  }
  var items = {}, answers = {}, dup = [];
  for (var k=0; k<pages.length; k++) {
    if (onStep) onStep('✂️ 문제를 자르는 중… ('+(k+1)+'/'+pages.length+'쪽)');
    var P = pages[k], cv = await renderPage(P.page);
    P.qs.forEach(function(q){
      var right = (colR && q.x < colR-50) ? colR-21 : P.w-22;
      var below = P.qs.filter(function(o){ return Math.abs(o.x-q.x)<20 && o.headY < q.y-10; }).map(function(o){ return o.headY+11; });
      var bottom = below.length ? Math.max.apply(null, below) : 44;
      var c = crop(cv, q.x-2, q.y+q.h*0.95, right, bottom, { w:(q.w||26)+4, h:q.h*1.25 });
      if (!c) return;
      if (items[q.q]) { dup.push(q.q); return; }
      items[q.q] = { q:q.q, type:q.type, img:c.img, w:c.w, h:c.h };
    });
    P.as.forEach(function(a){
      var rights = P.as.filter(function(o){ return Math.abs(o.y-a.y)<4 && o.x>a.x+10; }).map(function(o){ return o.x-8; });
      var xs = P.as.map(function(o){ return o.x; }).filter(function(x,i,l){ return l.indexOf(x)===i; }).sort(function(m,n){ return m-n; });
      var step = xs.length>1 ? xs[1]-xs[0] : 82;
      var x1 = rights.length ? Math.min.apply(null, rights) : a.x+step-8;
      var ys = P.as.filter(function(o){ return Math.abs(o.x-a.x)<4 && o.y<a.y-4; }).map(function(o){ return o.y; });
      // 위아래 칸 줄(가로선)은 빼고 답만 — 번호 높이 기준으로 위 6pt, 아래는 다음 줄 번호 위까지
      var yb = ys.length ? Math.max.apply(null, ys)+a.h+7 : a.y-6;
      var c = crop(cv, a.x+(a.w||12)+2, a.y+a.h+3, x1, Math.min(yb, a.y-4), null, true);
      if (c && !answers[a.q]) answers[a.q] = c;
    });
    cv.width = cv.height = 0;
  }
  var list = Object.keys(items).map(Number).sort(function(a,b){ return a-b; }).map(function(q){
    var it = items[q], an = answers[q];
    if (an) it.ans = { img:an.img, w:an.w, h:an.h };
    return it;
  });
  return { items:list, dup:dup };
}

/* ---------- 저장·읽기 ---------- */
function itemId(examId, set, q){ return String(examId)+'__'+set+'__'+q; }
async function saveSet(examId, set, file, onStep){
  if (onStep) onStep('📄 PDF 읽는 중…');
  var r = await parsePdf(await file.arrayBuffer(), onStep), items = r.items;
  if (!items.length) throw new Error('이 PDF에서 문제를 못 찾았어요. 매쓰플랫에서 받은 시험지 PDF(유형·정답률이 적힌 것)인지 확인해주세요.');
  if (r.dup.length) throw new Error('같은 번호가 두 번 나와요('+r.dup.join(', ')+'번). 시험지 한 개만 들어 있는 PDF를 올려주세요.');
  if (onStep) onStep('💾 저장하는 중…');
  var db = await window.mkdbReady, ref = db.collection('exams').doc(String(examId));
  var ex = await ref.get(); if (!ex.exists) throw new Error('시험을 찾지 못했어요.');
  var old = Number(ex.data()['set'+set]||0), have = {};
  for (var i=0; i<items.length; i+=8) {
    var b = db.batch();
    items.slice(i,i+8).forEach(function(it){
      have[it.q] = 1;
      b.set(db.collection('exam_keys').doc(itemId(examId,set,it.q)), { itemOf:String(examId), set:set, q:it.q, type:it.type||'', img:it.img, w:it.w, h:it.h, ans:it.ans||null });
    });
    await b.commit();
  }
  var max = items[items.length-1].q, dels = [];
  for (var q=1; q<=Math.max(old,max); q++) if (!have[q]) dels.push(db.collection('exam_keys').doc(itemId(examId,set,q)).delete());
  await Promise.all(dels);
  var upd = {}; upd['set'+set] = max; upd['set'+set+'Types'] = Array.from({ length:max }, function(_,n){ var f = items.filter(function(it){ return it.q===n+1; })[0]; return f ? (f.type||'?') : ''; });
  await ref.update(upd);
  return { count:items.length, max:max, types:upd['set'+set+'Types'], missing:upd['set'+set+'Types'].map(function(t,n){ return t?0:n+1; }).filter(Boolean) };
}
// 변형 문항의 유형이 원본(없으면 답안 등록 때 붙인 유형)과 다른 번호 — 순서가 섞인 시험지를 잡아냄
function mismatches(base, types){
  var out = [];
  (types||[]).forEach(function(t,i){ if (t && t!=='?' && base && base[i] && base[i]!=='?' && normType(t)!==normType(base[i])) out.push(i+1); });
  return out;
}
var cache = {};
async function loadItem(examId, set, q){
  var id = itemId(examId,set,q);
  if (!cache[id]) {
    var db = await window.mkdbReady;
    cache[id] = db.collection('exam_keys').doc(id).get().then(function(d){ return d.exists ? d.data() : null; });
    cache[id].catch(function(){ delete cache[id]; });
  }
  return cache[id];
}

/* ---------- PDF 만들기 ---------- */
// 한글 글꼴을 PDF에 넣지 않으려고 글자는 전부 그림으로 그려 넣음
function textPng(s, size, weight, color, maxW){
  var k = 4, c = document.createElement('canvas'), g = c.getContext('2d');
  var font = (weight||400)+' '+(size*k)+'px Pretendard,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif';
  g.font = font;
  while (maxW && s.length>1 && g.measureText(s).width > maxW*k) s = s.replace(/…$/,'').slice(0,-1)+'…';
  c.width = Math.ceil(g.measureText(s).width)+4; c.height = Math.ceil(size*k*1.35);
  g.font = font; g.fillStyle = color||'#111827'; g.textBaseline = 'middle'; g.fillText(s, 2, c.height/2);
  return { url:c.toDataURL('image/png'), w:c.width/k, h:c.height/k };
}
/* sheets: [{ name, title, items:[{examId,set,q,label,caption}] }]
   반환: { blob, missing:['이름 3번'…], pages } */
async function buildPdf(sheets, opt){
  opt = opt||{};
  await mkLoadLib('pdflib');
  try { await document.fonts.load('700 40px Pretendard','가1'); } catch(e) {}
  var doc = await PDFLib.PDFDocument.create(), rgb = PDFLib.rgb, emb = {}, missing = [], keyRows = [];
  async function pic(url){ return emb[url] || (emb[url] = await (url.indexOf('data:image/jpeg')===0 ? doc.embedJpg(url) : doc.embedPng(url))); }
  async function text(pg, s, x, y, size, weight, color, maxW, right){ // y = 글자 위쪽
    var t = textPng(String(s), size, weight, color, maxW), im = await pic(t.url);
    pg.drawImage(im, { x: right ? x-t.w : x, y:y-t.h, width:t.w, height:t.h });
    return t.w;
  }
  var BOT = 40, CX = [34, 312], CW = 260;
  for (var s=0; s<sheets.length; s++) {
    var sh = sheets[s], pg = null, col = 2, y = 0, top = 0, n = 0, ansRow = [];
    if (opt.onStep) opt.onStep('🖨 '+sh.name+' 시험지 만드는 중… ('+(s+1)+'/'+sheets.length+')');
    var loaded = await Promise.all(sh.items.map(function(it){ return loadItem(it.examId, it.set, it.q); }));
    for (var i=0; i<sh.items.length; i++) {
      var it = sh.items[i], d = loaded[i];
      if (!d) { missing.push(sh.name+' '+(it.caption?it.caption+' ':'')+it.q+'번'); continue; }
      var cap = it.caption ? 13 : 0, sc = Math.min(1, CW/d.w), full = function(){ return top-BOT; };
      var nextCol = async function(){
        col++;
        if (col > 1) {
          pg = doc.addPage([W,H]); col = 0; n++;
          if (n===1) {
            await text(pg, sh.title, 34, 812, 15, 800, '#111827', 380);
            await text(pg, sh.name, W-34, 814, 17, 800, '#1d4ed8', 130, true);
            await text(pg, sh.sub||'', 34, 788, 9.5, 500, '#64748b', 500);
            top = 762;
          } else { await text(pg, sh.name+' · '+sh.title, 34, 822, 9, 600, '#64748b', 500); top = 800; }
          pg.drawLine({ start:{x:30,y:top+4}, end:{x:W-30,y:top+4}, thickness:0.8, color:rgb(.75,.79,.85) });
          pg.drawLine({ start:{x:W/2+4,y:top+4}, end:{x:W/2+4,y:BOT-6}, thickness:0.5, color:rgb(.85,.88,.92) });
          await text(pg, String(n), W/2+4, 30, 9, 600, '#64748b');
        }
        y = top-6;
      };
      if (!pg) await nextCol();
      // 풀이 자리를 남기려고 한 단에 최대 2문제
      var need = Math.max(d.h*sc+cap+24, full()/2-4);
      if (y-need < BOT-1 && y < top-6) { await nextCol(); need = Math.max(d.h*sc+cap+24, full()/2-4); }
      if (d.h*sc+cap+8 > full()) sc = (full()-cap-8)/d.h;
      var y0 = y;
      if (cap) { await text(pg, it.caption, CX[col], y0, 7.5, 500, '#94a3b8', CW); y0 -= cap; }
      pg.drawImage(await pic(d.img), { x:CX[col], y:y0-d.h*sc, width:d.w*sc, height:d.h*sc });
      await text(pg, String(it.label), CX[col], y0+3, 17, 800, '#0284c7');
      y -= need;
      ansRow.push({ label:it.label, ans:d.ans });
    }
    if (ansRow.length) keyRows.push({ name:sh.name, sub:sh.keySub||'', list:ansRow });
  }
  // 맨 뒤에 선생님용 정답표
  if (opt.answers!==false && keyRows.length) {
    var kp = null, ky = 0, newKey = async function(){ kp = doc.addPage([W,H]); await text(kp,'정답 (선생님용 — 학생에게 주지 마세요)',34,812,13,800,'#b91c1c'); ky = 780; };
    await newKey();
    for (var r=0; r<keyRows.length; r++) {
      var kr = keyRows[r]; if (ky < 80) await newKey();
      await text(kp, kr.name+(kr.sub?' · '+kr.sub:''), 34, ky, 10.5, 800, '#1e293b', 520); ky -= 19;
      var kx = 40, rowH = 16;
      for (var a=0; a<kr.list.length; a++) {
        var e = kr.list[a], aw = e.ans ? e.ans.w : 40, ah = e.ans ? e.ans.h : 12, cell = Math.max(86, aw+34);
        if (kx+cell > W-30) { kx = 40; ky -= rowH+4; rowH = 16; if (ky < 60) await newKey(); }
        await text(kp, e.label+')', kx, ky, 9.5, 800, '#0284c7');
        if (e.ans) kp.drawImage(await pic(e.ans.img), { x:kx+22, y:ky-ah, width:aw, height:ah });
        else await text(kp, '정답 없음', kx+22, ky, 8.5, 500, '#94a3b8');
        rowH = Math.max(rowH, ah); kx += cell;
      }
      ky -= rowH+14;
    }
  }
  if (!doc.getPageCount()) throw new Error('뽑을 문제가 없어요. 변형 시험지를 먼저 올려주세요.');
  return { blob:new Blob([await doc.save()], { type:'application/pdf' }), missing:missing, pages:doc.getPageCount() };
}
// 만든 PDF를 여는 창 — 자동으로 새 탭을 열면 브라우저가 막는 경우가 많아서 버튼으로 엶
function showResult(r, fileName){
  var url = URL.createObjectURL(r.blob), bg = document.createElement('div');
  bg.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;';
  var box = document.createElement('div');
  box.style.cssText = 'background:#fff;border-radius:16px;padding:22px;width:100%;max-width:380px;max-height:85vh;overflow:auto;box-sizing:border-box;text-align:center;';
  function el(tag, txt, css){ var e = document.createElement(tag); e.textContent = txt; e.style.cssText = css; box.appendChild(e); return e; }
  el('div','✅ 시험지가 만들어졌어요 ('+r.pages+'쪽)','font-size:16px;font-weight:800;margin-bottom:6px;');
  el('div','맨 뒤 정답표는 선생님용이에요. 학생에게 주지 마세요.','font-size:13px;color:#64748b;margin-bottom:14px;');
  if (r.missing.length) el('div','⚠️ 저장된 문제가 없어서 빠진 것: '+r.missing.slice(0,12).join(', ')+(r.missing.length>12?' 외 '+(r.missing.length-12)+'개':''),'font-size:13px;color:#b45309;background:#fffbeb;border-radius:9px;padding:9px;margin-bottom:12px;text-align:left;');
  var btn = 'display:block;width:100%;box-sizing:border-box;min-height:46px;line-height:46px;border:none;border-radius:10px;font-size:15px;font-weight:800;cursor:pointer;text-decoration:none;margin-top:8px;padding:0;';
  var a = el('a','🖨 열어서 인쇄하기', btn+'background:#3b6cf7;color:#fff;'); a.href = url; a.target = '_blank';
  var d = el('a','⬇ PDF 파일로 저장', btn+'background:#eff4ff;color:#1d4ed8;'); d.href = url; d.download = fileName||'오답시험지.pdf';
  el('button','닫기', btn+'background:#f1f5f9;color:#475569;').onclick = function(){ bg.remove(); setTimeout(function(){ URL.revokeObjectURL(url); }, 60000); };
  bg.appendChild(box); document.body.appendChild(bg);
}
window.mkWS = { SET_NAME:SET_NAME, parsePdf:parsePdf, saveSet:saveSet, mismatches:mismatches, buildPdf:buildPdf, showResult:showResult, clearCache:function(){ cache = {}; }, _cache:function(id,v){ cache[id]=Promise.resolve(v); } };
})();
