/* 오답 변형 시험지 (2026-12-27)
   매쓰플랫 PDF를 문제별 그림으로 잘라 저장해두고, 학생마다 틀린 번호만 모아 A4 시험지 PDF로 만듦.
   - 세트: O=원본, A=변형 1차(일주일마다 나가는 숙제), B=변형 2차(2주 뒤 숙제)
   - 저장: exam_keys/{시험id}__{세트}__{번호} — 정답과 같은 교사/조교 전용 컬렉션이라 학생은 못 읽음(규칙 추가 불필요).
     문서 하나에 그림이 들어 있어 크므로 exam_keys를 통째로 읽는 코드(Code.gs firestoreListAll 등)를 절대 만들지 말 것.
   - 주간지 킬러문제도 같은 곳에 K 세트로 저장(시험id 자리에 wk_{반}_{날짜}, weekly-sheet.js).
   - 틀린 문제 키 포인트는 {시험id}__O__0 문서 하나(그림 아님, firebase-api.js keyPointRef).
   - 세트별 문항 수는 exams.setO/setA/setB(숫자)에만 남김.
   session.html, admin.html, class.html(차시 만들 때만 받음)에서 씀. 고치면 세 파일의 wrong-sheet.js?v=N 을 올릴 것. */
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
// 해설 쪽: 큰 번호 바로 오른쪽에 "정답", 그 아래에 "해설"이 있음
function findSolutions(toks){
  var out = [];
  toks.forEach(function(t){
    var s = t.s.trim();
    if (!/^\d{2,3}$/.test(s) || t.h < 14) return;
    function near(word, lo, hi){ return toks.filter(function(b){ return b.s.trim()===word && b.x > t.x+15 && b.x < t.x+80 && b.y > t.y+lo && b.y < t.y+hi; })[0]; }
    var an = near('정답', -6, 14), so = an && toks.filter(function(b){ return b.s.trim()==='해설' && Math.abs(b.x-an.x) < 4 && b.y < an.y && b.y > an.y-60; }).sort(function(a,b){ return b.y-a.y; })[0];
    if (so) out.push({ q:Number(s), x:t.x, y:t.y, h:t.h, sx:so.x+so.w+3, sy:so.y+so.h*1.15 });
  });
  return out;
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
// 나뉜 조각들을 위아래로 이어 한 장으로
async function stack(parts){
  if (parts.length < 2) return parts[0];
  var ims = await Promise.all(parts.map(function(p){ return new Promise(function(ok, no){ var im = new Image(); im.onload = function(){ ok(im); }; im.onerror = no; im.src = p.img; }); }));
  var c = document.createElement('canvas'), g = c.getContext('2d'), y = 0;
  c.width = Math.max.apply(null, ims.map(function(i){ return i.width; })); c.height = ims.reduce(function(a,i){ return a+i.height; }, 0);
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  ims.forEach(function(i){ g.drawImage(i, 0, y); y += i.height; });
  var url = c.toDataURL('image/png');
  if (url.length > 600000) url = c.toDataURL('image/jpeg', 0.85);
  return { img:url, w:c.width/SCALE, h:c.height/SCALE };
}
async function parsePdf(buf, onStep){
  await mkLoadLib('pdfjs');
  var pdf = await pdfjsLib.getDocument({ data:new Uint8Array(buf) }).promise;
  var pages = [], colR = 0, solR = 0, seenSol = false;
  for (var p=1; p<=pdf.numPages; p++) {
    var page = await pdf.getPage(p);
    var vb = page.view, toks = pageTokens(await page.getTextContent());
    var qs = findQuestions(toks), as = findAnswers(toks), ss = findSolutions(toks);
    qs.forEach(function(q){ if (q.x > (vb[2]-vb[0])*0.4) colR = Math.max(colR, q.x); });
    ss.forEach(function(q){ if (q.x > (vb[2]-vb[0])*0.4) solR = Math.max(solR, q.x); });
    if (ss.length) seenSol = true;
    if (qs.length || as.length || seenSol) pages.push({ page:page, qs:qs, as:as, ss:ss, w:vb[2]-vb[0] });
  }
  var items = {}, answers = {}, sols = {}, dup = [], lastSol = 0;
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
    // 해설: 왼쪽 단 → 오른쪽 단 순서로. 번호 없이 시작하는 부분은 앞 문제 해설이 넘어온 것이라 이어 붙임
    if (P.ss.length || lastSol) {
      var L = 36, R = solR || L+279, firstPage = !lastSol;
      var headTop = firstPage ? Math.max.apply(null, P.ss.map(function(o){ return o.y+o.h; })) : 778;
      [[L, R-21], [R, P.w-22]].forEach(function(col){
        var list = P.ss.filter(function(o){ return Math.abs(o.x-col[0]) < 60; }).sort(function(a,b){ return b.y-a.y; });
        function add(q, c, more){ if (c) { if (!sols[q]) sols[q] = [c]; else if (more) sols[q].push(c); } }
        if (lastSol) add(lastSol, crop(cv, col[0]+61, headTop, col[1], list.length ? list[0].y+list[0].h : 44, null, true), true);
        list.forEach(function(q, n){
          var nx = list[n+1];
          add(q.q, crop(cv, q.sx, q.sy, col[1], nx ? nx.y+nx.h : 44, null, true));
          lastSol = q.q;
        });
      });
    }
    cv.width = cv.height = 0;
  }
  for (var sq in sols) sols[sq] = await stack(sols[sq]);
  var list = Object.keys(items).map(Number).sort(function(a,b){ return a-b; }).map(function(q){
    var it = items[q], an = answers[q];
    if (an) it.ans = { img:an.img, w:an.w, h:an.h };
    return it;
  });
  return { items:list, dup:dup, sols:sols };
}

/* ---------- 저장·읽기 ---------- */
function itemId(examId, set, q){ return String(examId)+'__'+set+'__'+q; }
async function saveSet(examId, set, file, onStep){
  if (onStep) onStep('📄 PDF 읽는 중…');
  var r = await parsePdf(await file.arrayBuffer(), onStep), items = r.items;
  if (!items.length) throw new Error('이 PDF에서 문제를 못 찾았어요. 매쓰플랫에서 받은 시험지 PDF(유형·정답률이 적힌 것)인지 확인해주세요.');
  if (r.dup.length) throw new Error('같은 번호가 두 번 나와요('+r.dup.join(', ')+'번). 시험지 한 개만 들어 있는 PDF를 올려주세요.');
  if (set!=='O') { // 실수로 원본을 변형 칸에 올리면 틀린 문제가 그대로 다시 나가므로 막음
    var chk = items.slice(0,3), o = await Promise.all(chk.map(function(it){ return loadItem(examId,'O',it.q).catch(function(){ return null; }); }));
    if (o.every(function(d,i){ return d && d.img===chk[i].img; })) throw new Error('원본과 똑같은 시험지예요. 변형으로 뽑은 PDF를 올려주세요.');
  }
  if (onStep) onStep('💾 저장하는 중…');
  var db = await window.mkdbReady, ref = db.collection('exams').doc(String(examId));
  var ex = await ref.get(); if (!ex.exists) throw new Error('시험을 찾지 못했어요.');
  var old = Number(ex.data()['set'+set]||0), have = {}, kpGone = [];
  if (set==='O') { // 문제가 바뀐 번호의 키 포인트는 지움 — 남겨두면 다른 문제의 설명이 학생에게 보임
    var kpRef = db.collection('exam_keys').doc(itemId(examId,'O',0)), kp = await kpRef.get(), pts = kp.exists ? Object.assign({}, kp.data().points) : {};
    for (var kq in pts) {
      var was = await db.collection('exam_keys').doc(itemId(examId,'O',kq)).get(), now = items.filter(function(it){ return it.q===Number(kq); })[0];
      if (!now || !was.exists || was.data().img!==now.img) { kpGone.push(Number(kq)); delete pts[kq]; }
    }
    if (kpGone.length) await kpRef.set({ set:'P', points:pts });
  }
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
  // 원본에는 해설도 같이 보관(학생 "틀린 문제 다시보기"용) — 문제와 따로 둬야 문서 하나 1MB를 안 넘음
  var solN = 0, solMax = 0;
  if (set==='O') {
    var sq = Object.keys(r.sols).map(Number).filter(function(q){ return have[q]; }), oldS = Number(ex.data().setS||0), jobs = [];
    solN = sq.length; solMax = sq.length ? Math.max.apply(null, sq) : 0;
    for (var k=0; k<sq.length; k+=8) {
      var sb = db.batch();
      sq.slice(k,k+8).forEach(function(q){ var c = r.sols[q]; sb.set(db.collection('exam_keys').doc(itemId(examId,'S',q)), { itemOf:String(examId), set:'S', q:q, img:c.img, w:c.w, h:c.h }); });
      await sb.commit();
    }
    for (q=1; q<=oldS; q++) if (sq.indexOf(q)<0) jobs.push(db.collection('exam_keys').doc(itemId(examId,'S',q)).delete());
    await Promise.all(jobs);
  }
  var upd = {}; if (set==='O') upd.setS = solMax;
  upd['set'+set] = max; upd['set'+set+'Types'] = Array.from({ length:max }, function(_,n){ var f = items.filter(function(it){ return it.q===n+1; })[0]; return f ? (f.type||'?') : ''; });
  await ref.update(upd);
  return { count:items.length, kpGone:kpGone, solutions:solN, max:max, types:upd['set'+set+'Types'], missing:upd['set'+set+'Types'].map(function(t,n){ return t?0:n+1; }).filter(Boolean) };
}
// 변형 문항의 유형이 원본(없으면 답안 등록 때 붙인 유형)과 다른 번호 — 순서가 섞인 시험지를 잡아냄
function mismatches(base, types){
  var out = [];
  (types||[]).forEach(function(t,i){ if (t && t!=='?' && base && base[i] && base[i]!=='?' && normType(t)!==normType(base[i])) out.push(i+1); });
  return out;
}
/* ---------- 틀린 문제 키 포인트 (2027-01-01) ----------
   문제 그림 + 해설 그림을 AI(Gemini, 유료)에 보여주고 그 문제만의 🔑·⚠️ 글을 씀.
   폰으로 낸 학생이 틀린 번호 중 해설이 있고 아직 글이 없는 것만, 문제마다 딱 한 번 만들어 계속 씀 — 학생마다 만들지 말 것.
   only를 주면 그 번호 하나만 다시 만듦(기존 글을 덮음). */
var kpRunning = {};
function fillKeyPoints(examId, onStep, only){
  var k = examId+'|'+(only||'');
  if (kpRunning[k]) return kpRunning[k]; // 같은 시험을 동시에 두 번 만들지 않음(이중 요금 방지)
  var end = function(){ delete kpRunning[k]; }, p = kpRunning[k] = makeKeyPoints(String(examId), onStep, only);
  p.then(end, end);
  return p;
}
function post(body){ return fetch(SU, { method:'POST', headers:{ 'Content-Type':'text/plain' }, body:JSON.stringify(body) }).then(function(x){ return x.json(); }); }
async function makeKeyPoints(examId, onStep, only){
  var r = await fetch(SU+'?action=getKeyPoints&examId='+encodeURIComponent(examId)).then(function(x){ return x.json(); });
  if (!r || !r.success) throw new Error((r&&(r.msg||r.error))||'틀린 문제를 불러오지 못했어요');
  var todo = r.items.filter(function(it){ return it.img && it.sol && (only ? it.q===only : !it.text); }), groups = [], made = 0, done = 0, err = null;
  for (var i=0; i<todo.length; i+=3) groups.push(todo.slice(i,i+3));
  function step(){ if (onStep && todo.length) onStep('🔑 키 포인트 쓰는 중… ('+done+'/'+todo.length+')'); }
  async function work(){
    while (groups.length && !err) {
      var g = groups.shift();
      try {
        var items = (await Promise.all(g.map(async function(it){
          var d = await Promise.all([loadItem(examId,'O',it.q), loadItem(examId,'S',it.q)]);
          return d[0] && d[1] ? { q:it.q, answer:it.answer, img:d[0].img, sol:d[1].img } : null;
        }))).filter(Boolean);
        if (items.length) {
          var a = await post({ action:'aiKeyPoints', items:items });
          if (!a || !a.success) throw new Error((a&&(a.msg||a.error))||'응답 없음');
          if (a.items.length) {
            var s = await post({ action:'saveKeyPoints', examId:examId, items:a.items, by:only?'redo':'ai' });
            if (!s.success) throw new Error(s.msg||'저장되지 않았어요');
            made += s.saved;
          }
        }
      } catch(e) { err = err || e; }
      done += g.length; step();
    }
  }
  step();
  await Promise.all([work(), work(), work()]);
  if (err) { err.made = made; throw err; }
  return { made:made, left:todo.length-made };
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

/* ---------- 주간지 킬러문제 (시험 문서 없이 문제만 저장) ---------- */
async function listItems(id, set){
  var db = await window.mkdbReady, s = await db.collection('exam_keys').where('itemOf','==',String(id)).get();
  return s.docs.map(function(d){ return d.data(); }).filter(function(d){ return d.set===set; }).sort(function(a,b){ return a.q-b.q; });
}
function imageItem(file){
  return new Promise(function(ok, no){
    var u = URL.createObjectURL(file), im = new Image();
    im.onerror = function(){ URL.revokeObjectURL(u); no(new Error(file.name+' 사진을 열지 못했어요. 캡처한 사진(PNG·JPG)으로 올려주세요.')); };
    im.onload = function(){
      var k = Math.min(1, 1100/im.width, 1600/im.height), c = document.createElement('canvas'), g = c.getContext('2d');
      c.width = Math.max(1,Math.round(im.width*k)); c.height = Math.max(1,Math.round(im.height*k));
      g.fillStyle = '#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(im,0,0,c.width,c.height); URL.revokeObjectURL(u);
      var url = c.toDataURL('image/png');
      for (var q=0.85; url.length>600000 && q>0.2; q-=0.15) url = c.toDataURL('image/jpeg', q); // 문서 하나 1MB 제한
      var w = Math.min(234, im.width/2); ok({ img:url, pad:26, w:w, h:w*c.height/c.width, ans:null, type:'' });
    };
    im.src = u;
  });
}
async function addItems(id, set, files, max, onStep){
  var got = [];
  for (var i=0; i<files.length; i++) {
    if (onStep) onStep('읽는 중… ('+(i+1)+'/'+files.length+')');
    if (/pdf/i.test(files[i].type||'') || /\.pdf$/i.test(files[i].name)) {
      var r = await parsePdf(await files[i].arrayBuffer(), onStep);
      if (!r.items.length) throw new Error('이 PDF에서는 문제를 못 찾았어요. 문제를 캡처해서 사진으로 올려주세요.');
      got = got.concat(r.items);
    } else got.push(await imageItem(files[i]));
  }
  var have = await listItems(id, set), next = have.length ? have[have.length-1].q+1 : 1;
  if (have.length+got.length > max) throw new Error('킬러문제는 '+max+'개까지예요. 고른 파일에 '+got.length+'문제가 들어 있어요.');
  if (onStep) onStep('저장하는 중…');
  var db = await window.mkdbReady;
  await Promise.all(got.map(function(it,n){
    return db.collection('exam_keys').doc(itemId(id,set,next+n)).set({ itemOf:String(id), set:set, q:next+n, type:it.type||'', img:it.img, pad:it.pad||0, w:it.w, h:it.h, ans:it.ans||null, ansText:'' });
  }));
}
async function removeItem(id, set, q){ return (await window.mkdbReady).collection('exam_keys').doc(itemId(id,set,q)).delete(); }
async function setAnswer(id, set, q, t){ return (await window.mkdbReady).collection('exam_keys').doc(itemId(id,set,q)).update({ ansText:String(t||'') }); }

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
/* sheets: [{ name, title, items:[{examId,set,q,label,caption, section(이 문제 위에 큰 제목), big(한 단에 한 문제), keyLabel(정답표 이름)}] }]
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
      var sec = it.section ? 26 : 0, cap = (it.caption ? 13 : 0)+sec, room = function(){ return it.big ? full()-6 : full()/2-4; }, pad = d.pad||0 /* 사진은 번호 자리만큼 오른쪽으로 */, sc = Math.min(1, (CW-pad)/d.w), full = function(){ return top-BOT; };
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
      // 풀이 자리를 남기려고 한 단에 최대 2문제(big은 1문제)
      var need = Math.max(d.h*sc+cap+24, room());
      if (y-need < BOT-1 && y < top-6) { await nextCol(); need = Math.max(d.h*sc+cap+24, room()); }
      if (d.h*sc+cap+8 > full()) sc = (full()-cap-8)/d.h;
      var y0 = y;
      if (sec) {
        pg.drawRectangle({ x:CX[col], y:y0-19, width:CW, height:19, color:rgb(.93,.95,1) });
        await text(pg, it.section, CX[col]+7, y0-2, 11, 800, '#1d4ed8', CW-14); y0 -= sec;
      }
      if (it.caption) { await text(pg, it.caption, CX[col], y0, 7.5, 500, '#94a3b8', CW); y0 -= 13; }
      pg.drawImage(await pic(d.img), { x:CX[col]+pad, y:y0-d.h*sc, width:d.w*sc, height:d.h*sc });
      await text(pg, String(it.label), CX[col], y0+3, 17, 800, '#0284c7');
      y -= need;
      ansRow.push({ label:it.keyLabel||it.label, ans:d.ans, ansText:d.ansText, gap:it.keyLabel?40:22 });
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
        var e = kr.list[a], aw = e.ans ? e.ans.w : 40, ah = e.ans ? e.ans.h : 12, cell = Math.max(86, aw+e.gap+12, e.ansText?e.gap+12+String(e.ansText).length*10:0);
        if (kx+cell > W-30) { kx = 40; ky -= rowH+4; rowH = 16; if (ky < 60) await newKey(); }
        await text(kp, e.label+')', kx, ky, 9.5, 800, '#0284c7');
        if (e.ans) kp.drawImage(await pic(e.ans.img), { x:kx+e.gap, y:ky-ah, width:aw, height:ah });
        else if (e.ansText) await text(kp, e.ansText, kx+e.gap, ky, 9.5, 600, '#111827', 400);
        else await text(kp, '정답 없음', kx+e.gap, ky, 8.5, 500, '#94a3b8');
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
  el('div',r.heading||'✅ 시험지가 만들어졌어요 ('+r.pages+'쪽)','font-size:16px;font-weight:800;margin-bottom:6px;');
  el('div','맨 뒤 정답표는 선생님용이에요. 학생에게 주지 마세요.','font-size:13px;color:#64748b;margin-bottom:14px;');
  if (r.missing.length) el('div','⚠️ 저장된 문제가 없어서 빠진 것: '+r.missing.slice(0,12).join(', ')+(r.missing.length>12?' 외 '+(r.missing.length-12)+'개':''),'font-size:13px;color:#b45309;background:#fffbeb;border-radius:9px;padding:9px;margin-bottom:12px;text-align:left;');
  var btn = 'display:block;width:100%;box-sizing:border-box;min-height:46px;line-height:46px;border:none;border-radius:10px;font-size:15px;font-weight:800;cursor:pointer;text-decoration:none;margin-top:8px;padding:0;';
  var a = el('a','🖨 열어서 인쇄하기', btn+'background:#3b6cf7;color:#fff;'); a.href = url; a.target = '_blank';
  var d = el('a','⬇ PDF 파일로 저장', btn+'background:#eff4ff;color:#1d4ed8;'); d.href = url; d.download = fileName||'오답시험지.pdf';
  (r.notes||[]).forEach(function(t){ box.insertBefore(el('div','⚠️ '+t,'font-size:13px;color:#92400e;background:#fffbeb;border-radius:9px;padding:9px;margin-bottom:8px;text-align:left;line-height:1.5;word-break:keep-all;'), a); });
  if (r.link) el('a', r.link.text, btn+'background:#fff7ed;color:#c2410c;').href = r.link.href;
  el('button','닫기', btn+'background:#f1f5f9;color:#475569;').onclick = function(){ bg.remove(); setTimeout(function(){ URL.revokeObjectURL(url); }, 60000); };
  bg.appendChild(box); document.body.appendChild(bg);
}
window.mkWS = { SET_NAME:SET_NAME, parsePdf:parsePdf, saveSet:saveSet, fillKeyPoints:fillKeyPoints, loadItem:loadItem, listItems:listItems, addItems:addItems, removeItem:removeItem, setAnswer:setAnswer, mismatches:mismatches, buildPdf:buildPdf, showResult:showResult, clearCache:function(){ cache = {}; }, _cache:function(id,v){ cache[id]=Promise.resolve(v); } };
})();
