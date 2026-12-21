/* 선생님 목소리 + 손글씨 풀이 영상 재생기 (2026-12-21)
   영상 파일이 아니라 "목소리 mp3 + 무엇을 언제 쓸지"를 받아서, 목소리에 맞춰 캔버스에 글씨를 그 자리에서 씀.
   데이터는 Code.gs aiHwVideo가 만들고 firebase-api getHwVideo로 읽음.
   사용: mkHwPlayer.open({ data, audio(base64 mp3), problemImg(주소, 선택) })
   글씨: data.glyphs(선생님 손글씨 획 — 쓰인 글자만) → 없으면 CUSTOM 기호 → 그것도 없으면 Gamja Flower 폰트 */
(function(){
'use strict';
var W = 1080, H = 1250, SIZE = 92, LEFT = 104, RIGHT = 1016;
var PEN = 7.2; // 글씨 굵기(모든 글자 똑같이). 글씨체 윤곽(p)은 원본 펜 굵기가 제각각이라 안 쓰고, 획(s)만 같은 굵기로 그음
var INK = { k:'#1c202c', r:'#d63031', b:'#1e5ac8' };
// 폰트에 없는 수학 기호는 획으로 직접 그림 (단위 1000, 위쪽이 +)
var CUSTOM = {
  '×': { a:560, s:[[110,120,450,480],[450,120,110,480]] }, '·': { a:300, s:[[140,290,155,300]] }, '÷': { a:600, s:[[80,300,520,300],[295,470,305,480],[295,120,305,130]] },
  '≤': { a:640, s:[[530,600,110,390,530,190],[110,60,530,60]] }, '≥': { a:640, s:[[110,600,530,390,110,190],[110,60,530,60]] },
  '≠': { a:640, s:[[90,390,550,390],[90,210,550,210],[430,560,210,40]] }, '±': { a:640, s:[[90,360,550,360],[320,580,320,150],[90,60,550,60]] },
  '→': { a:820, s:[[70,300,740,300],[560,460,740,300,560,140]] }, '∴': { a:620, s:[[300,480,312,490],[120,130,132,140],[480,130,492,140]] }, '∵': { a:620, s:[[120,480,132,490],[480,480,492,490],[300,130,312,140]] },
  ':': { a:300, s:[[140,460,152,470],[140,130,152,140]] }, '/': { a:480, s:[[420,680,60,-60]] }, '|': { a:300, s:[[150,720,150,-80]] }, '%': { a:760, s:[[620,650,120,20],[190,620,110,540,190,450,270,540,190,620],[560,220,480,130,560,40,640,130,560,220]] },
  '∪': { a:680, s:[[110,580,110,260,200,80,340,40,480,80,570,260,570,580]] }, '∩': { a:680, s:[[110,40,110,360,200,540,340,580,480,540,570,360,570,40]] },
  '⊂': { a:680, s:[[580,560,300,560,130,430,110,300,130,170,300,40,580,40]] }, '⊃': { a:680, s:[[100,560,380,560,550,430,570,300,550,170,380,40,100,40]] },
  '∈': { a:640, s:[[540,560,300,550,130,430,110,300,130,170,300,50,540,40],[110,300,520,300]] }, '∞': { a:860, s:[[430,300,300,450,170,450,90,300,170,150,300,150,430,300,560,450,690,450,770,300,690,150,560,150,430,300]] },
  '[': { a:360, s:[[290,720,130,720,130,-80,290,-80]] }, ']': { a:360, s:[[70,720,230,720,230,-80,70,-80]] }, "'": { a:220, s:[[130,700,95,540]] }, '′': { a:220, s:[[130,700,95,540]] }
};
var ALIAS = { '−':'-', '–':'-', '—':'-', '⋅':'·', '⁄':'/', '∙':'·', '（':'(', '）':')', '，':',', '’':"'", '*':'×' };
var SUP = { '⁰':'0','¹':'1','²':'2','³':'3','⁴':'4','⁵':'5','⁶':'6','⁷':'7','⁸':'8','⁹':'9','ⁿ':'n','⁺':'+','⁻':'-' };
var SUB = { '₀':'0','₁':'1','₂':'2','₃':'3','₄':'4','₅':'5','₆':'6','₇':'7','₈':'8','₉':'9','ₙ':'n' };

/* ---- 수식 표기 읽기: x^{2}, a_{1}, frac{a}{b}, sqrt{3} ---- */
function parse(s) {
  var i = 0;
  function group() { // {…} 또는 한 글자
    while (s[i] === ' ') i++;
    if (s[i] === '{') { i++; var g = seq('}'); if (s[i] === '}') i++; return g; }
    if (i >= s.length) return [];
    var c = s[i++]; if (c === '-' && i < s.length) return [ch('-'), ch(s[i++])]; return [ch(c)];
  }
  function ch(c) { return { t:'c', c: ALIAS[c] || c }; }
  function seq(end) {
    var out = [];
    while (i < s.length && s[i] !== end) {
      if (s.substr(i, 4) === 'frac') { i += 4; var n = group(), d = group(); out.push({ t:'f', n:n, d:d }); continue; }
      if (s.substr(i, 4) === 'sqrt') { i += 4; out.push({ t:'q', b:group() }); continue; }
      var c = s[i];
      if (c === '√') { i++; if (s[i] === '(') { i++; var b = seq(')'); i++; out.push({ t:'q', b:b }); } else if (s[i] === '{') out.push({ t:'q', b:group() }); else { var num = []; while (i < s.length && /[0-9a-z]/i.test(s[i])) { num.push(ch(s[i++])); if (!/[0-9]/.test(s[i] || '')) break; } out.push({ t:'q', b:num }); } continue; }
      if (c === '^') { i++; out.push({ t:'u', b:group() }); continue; }
      if (c === '_') { i++; out.push({ t:'l', b:group() }); continue; }
      if (SUP[c]) { out.push({ t:'u', b:[ch(SUP[c])] }); i++; continue; }
      if (SUB[c]) { out.push({ t:'l', b:[ch(SUB[c])] }); i++; continue; }
      if (c === '{' || c === '}') { i++; continue; }
      out.push(ch(c)); i++;
    }
    return out;
  }
  return seq('');
}

/* ---- 배치: 글자 상자들을 만들어 돌려줌. y는 기준선 0, 아래가 + ---- */
var mctx = null;
function fontAdv(c, size) { if (!mctx) mctx = document.createElement('canvas').getContext('2d'); mctx.font = size + 'px "Gamja Flower","Nanum Pen Script",sans-serif'; return mctx.measureText(c).width; }
function layout(nodes, size, G) {
  var x = 0, asc = size * .68, desc = size * .14, items = [];
  function add(box, dx, dy) { box.items.forEach(function(it){ items.push(Object.assign({}, it, { x: it.x + dx, y: it.y + dy })); }); }
  nodes.forEach(function(n){
    if (n.t === 'c') {
      if (n.c === ' ') { x += size * .24; return; }
      var g = G[n.c] || CUSTOM[n.c], z = size * (n.c === 'x' && G.x ? 1.22 : 1);
      var adv = g ? g.a / 1000 * z : fontAdv(n.c, size) + size * .04;
      items.push({ k: G[n.c] ? 'g' : (g ? 's' : 'f'), c: n.c, x: x, y: 0, z: z, adv: adv });
      x += adv + size * .02;
    } else if (n.t === 'u' || n.t === 'l') {
      var b = layout(n.b, size * .6, G), up = n.t === 'u' ? -size * .40 : size * .16;
      add(b, x, up); x += b.w + size * .05; asc = Math.max(asc, -up + b.asc); desc = Math.max(desc, up + b.desc);
    } else if (n.t === 'f') {
      var N = layout(n.n, size * .74, G), D = layout(n.d, size * .74, G), w = Math.max(N.w, D.w) + size * .16, mid = -size * .28;
      x += size * .06;
      add(N, x + (w - N.w) / 2, mid - N.desc - size * .09);
      items.push({ k:'p', x: x, y: mid, pts: [0, 0, w, size * .01] });
      add(D, x + (w - D.w) / 2, mid + D.asc + size * .15);
      asc = Math.max(asc, -mid + N.desc + N.asc + size * .09); desc = Math.max(desc, mid + D.asc + D.desc + size * .15); x += w + size * .08;
    } else if (n.t === 'q') {
      var B = layout(n.b, size, G), h = B.asc + size * .10, r = size * .34;
      items.push({ k:'p', x: x, y: 0, pts: [0, -h * .42, r * .3, -h * .5, r * .62, B.desc * .5, r, -h, r + B.w + size * .1, -h] });
      add(B, x + r + size * .05, 0); x += r + B.w + size * .18; asc = Math.max(asc, h); desc = Math.max(desc, B.desc);
    }
  });
  return { w: x, asc: asc, desc: desc, items: items };
}
function polyLen(p) { var L = 0; for (var i = 2; i < p.length; i += 2) L += Math.hypot(p[i] - p[i-2], p[i+1] - p[i-1]); return L; }

// 꺾인 선을 부드러운 곡선으로 (많이 꺾인 모서리는 그대로 둠 — 4, 7, ㄱ 같은 글자가 뭉개지지 않게)
function smooth(p) {
  var n = p.length / 2; if (n < 3) return p;
  var X = function(i){ return p[i*2]; }, Y = function(i){ return p[i*2+1]; }, tan = [];
  for (var i = 0; i < n; i++) {
    if (!i || i === n - 1) { tan.push(null); continue; }
    var ax = X(i) - X(i-1), ay = Y(i) - Y(i-1), bx = X(i+1) - X(i), by = Y(i+1) - Y(i), A = Math.hypot(ax, ay) || 1, B = Math.hypot(bx, by) || 1;
    if ((ax * bx + ay * by) / (A * B) < .35) { tan.push(null); continue; }
    var tx = ax / A + bx / B, ty = ay / A + by / B, T = Math.hypot(tx, ty) || 1; tan.push([tx / T, ty / T]);
  }
  var out = [X(0), Y(0)];
  for (i = 0; i < n - 1; i++) {
    var d = Math.hypot(X(i+1) - X(i), Y(i+1) - Y(i)) / 3, a = tan[i] || [(X(i+1) - X(i)) / (3 * d || 1), (Y(i+1) - Y(i)) / (3 * d || 1)], b = tan[i+1] || [(X(i+1) - X(i)) / (3 * d || 1), (Y(i+1) - Y(i)) / (3 * d || 1)];
    var c1 = [X(i) + a[0] * d, Y(i) + a[1] * d], c2 = [X(i+1) - b[0] * d, Y(i+1) - b[1] * d];
    for (var k = 1; k <= 5; k++) { var u = k / 5, v = 1 - u; out.push(v*v*v*X(i) + 3*v*v*u*c1[0] + 3*v*u*u*c2[0] + u*u*u*X(i+1), v*v*v*Y(i) + 3*v*v*u*c1[1] + 3*v*u*u*c2[1] + u*u*u*Y(i+1)); }
  }
  return out;
}

/* ---- 대본 → 그릴 것 목록 ---- */
function build(data) {
  var G = data.glyphs || {}, ink = [], lines = [], cur = null, writes = [];
  (data.steps || []).forEach(function(st){ (st.parts || []).forEach(function(p){ if (p.w) writes.push(p); }); });
  writes.forEach(function(p, wi){
    var size = SIZE, nodes = parse(p.w), box = layout(nodes, size, G);
    var same = p.same && cur, x = same ? cur.x + SIZE * .26 : LEFT;
    if (same && x + box.w > RIGHT) { same = false; x = LEFT + SIZE * .5; }         // 옆자리가 모자라면 다음 줄로
    if (x + box.w > RIGHT) { size = Math.max(26, size * (RIGHT - x) / box.w); box = layout(nodes, size, G); }
    if (!same) { cur = { x: LEFT, asc: 0, desc: 0, t: p.s }; lines.push(cur); }
    cur.asc = Math.max(cur.asc, box.asc); cur.desc = Math.max(cur.desc, box.desc);
    // 획 길이에 비례해 시간을 나눔. 너무 빠르거나 느리지 않게, 다음 글씨가 시작되기 전에 끝나게.
    var total = 0, seg = box.items.map(function(it){
      var ps;
      if (it.k === 'p') ps = [it.pts];
      else if (it.k === 'f') ps = [[0, 0, it.adv * 1.6, 0]];
      else ps = (G[it.c] || CUSTOM[it.c]).s.map(function(q){ return q.map(function(v, i){ return (i % 2 ? -1 : 1) * v * it.z / 1000; }); });
      var L = ps.map(polyLen), len = L.reduce(function(a, b){ return a + b; }, 0) + ps.length * size * .16; total += len;
      return { it: it, ps: ps, L: L, len: len };
    });
    var next = writes[wi + 1], room = (next ? next.s : data.dur + .6) - p.s - .08;
    var dur = Math.max(.25, Math.min(Math.max(p.e - p.s, total / 1500), total / 330, room)), t = p.s;
    var o = { x0: x, x1: x + box.w, line: cur, box: box, items: [], c: INK[p.c] || INK.k };
    seg.forEach(function(sg){
      var d = dur * sg.len / total;
      var it = { it: sg.it, ps: sg.ps, L: sg.L, x: x + sg.it.x, y: sg.it.y, line: cur, t0: t, t1: t + d, c: o.c, lw: PEN * Math.min(1, size / SIZE) * (sg.it.z && sg.it.z < size * .7 ? .86 : 1) };
      if (sg.it.k === 'g') { it.ps = sg.ps.map(smooth); it.L = it.ps.map(polyLen); }
      o.items.push(it); ink.push(it); t += d;
    });
    o.end = t; cur.x = x + box.w;
    if (p.circle) {
      var rx = box.w / 2 + 40, ry = (box.asc + box.desc) / 2 + 24, pts = [];
      for (var u = 0; u <= 1.001; u += .02) pts.push(rx * (1 + .04 * u) * Math.cos(-2 + u * 6.6), ry * (1 + .05 * u) * Math.sin(-2 + u * 6.6));
      var t0 = Math.min(Math.max(t + .12, Math.min(p.e, t + .5)), Math.max(t, data.dur - .85)); // 답을 다 쓴 뒤 동그라미
      ink.push({ it: { k:'p' }, ps: [pts], L: [polyLen(pts)], x: x + box.w / 2, y: (box.desc - box.asc) / 2, line: cur, t0: t0, t1: t0 + .8, c: INK.r, lw: 6 });
      cur.asc = Math.max(cur.asc, box.asc + 14); cur.desc = Math.max(cur.desc, box.desc + 14);
    }
  });
  ink.sort(function(a, b){ return a.t0 - b.t0; });
  return { ink: ink, lines: lines, caps: (data.steps || []).map(function(s){ return { t: (s.parts[0] || {}).s || 0, cap: s.cap || '' }; }) };
}

/* ---- 재생기 ---- */
var CSS = '#mkhw{position:fixed;inset:0;z-index:99990;background:#0f172a;display:flex;flex-direction:column;align-items:center;font-family:Pretendard,-apple-system,sans-serif;}'
 + '#mkhw .hw-top{width:100%;max-width:760px;height:52px;flex:none;display:flex;align-items:center;justify-content:space-between;padding:0 8px 0 16px;color:#fff;font-size:15px;font-weight:800;box-sizing:border-box;}'
 + '#mkhw button{font-family:inherit;border:none;cursor:pointer;color:#fff;background:#1e293b;border-radius:10px;height:44px;min-width:44px;padding:0 12px;font-size:14px;font-weight:700;}'
 + '#mkhw .hw-stage{flex:1;min-height:0;width:100%;display:flex;align-items:center;justify-content:center;position:relative;}'
 + '#mkhw canvas{display:block;background:#fcfbf6;border-radius:10px;}'
 + '#mkhw .hw-big{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:84px;height:84px;border-radius:50%;background:rgba(30,58,138,.94);font-size:32px;padding:0 0 0 6px;}'
 + '#mkhw .hw-cap{width:100%;max-width:760px;flex:none;min-height:62px;box-sizing:border-box;padding:9px 16px;color:#fff;font-size:15.5px;line-height:1.45;font-weight:700;text-align:center;display:flex;align-items:center;justify-content:center;word-break:keep-all;}'
 + '#mkhw .hw-bar{width:100%;max-width:760px;flex:none;box-sizing:border-box;padding:4px 12px calc(12px + env(safe-area-inset-bottom));display:flex;align-items:center;gap:8px;color:#cbd5e1;font-size:12.5px;}'
 + '#mkhw input[type=range]{flex:1;min-width:0;height:44px;accent-color:#60a5fa;}';
var S = null;
function fmt(t) { t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ':' + ('0' + t % 60).slice(-2); }
function wrapText(c, s, w) { var o = [''], ws = s.split(' '); ws.forEach(function(x){ var y = (o[o.length-1] + ' ' + x).trim(); if (c.measureText(y).width > w && o[o.length-1]) o.push(x); else o[o.length-1] = y; }); return o; }

function place(sc) { // 문제 카드 높이를 알고 나서 줄 위치 확정
  var c = S.ctx, y = 40;
  if (S.img) { var k = Math.min(960 / S.img.naturalWidth, 430 / S.img.naturalHeight, 2.4); S.card = { w: S.img.naturalWidth * k, h: S.img.naturalHeight * k }; }
  else { c.font = '600 40px Pretendard, sans-serif'; S.card = { lines: wrapText(c, S.data.problem || '', 920) }; S.card.h = S.card.lines.length * 58 + 14; }
  S.card.top = y; y += S.card.h + 56 + 66;
  sc.lines.forEach(function(l, i){ y += (i ? 44 : 0) + l.asc; l.y = y; y += l.desc; l.bottom = y; });
  var cam = 0; S.cams = [];
  sc.lines.forEach(function(l){ var need = Math.max(0, l.bottom + 46 - H); if (need > cam) { S.cams.push({ t: l.t - .45, from: cam, to: need }); cam = need; } });
}
function camAt(t) { var v = 0; S.cams.forEach(function(k){ if (t > k.t) { var u = Math.min(1, (t - k.t) / .45); v = k.from + (k.to - k.from) * u * u * (3 - 2 * u); } }); return v; }

function strokePart(c, ps, L, frac) { // 획들을 앞에서부터 frac만큼만 그림, 펜 위치 반환
  var left = L.reduce(function(a, b){ return a + b; }, 0) * frac, pos = null;
  for (var k = 0; k < ps.length; k++) {
    var p = ps[k]; if (left <= 0) break;
    c.beginPath(); c.moveTo(p[0], p[1]); pos = [p[0], p[1]];
    for (var i = 2; i < p.length; i += 2) {
      var d = Math.hypot(p[i] - p[i-2], p[i+1] - p[i-1]), u = d ? Math.min(1, left / d) : 1;
      pos = [p[i-2] + (p[i] - p[i-2]) * u, p[i-1] + (p[i+1] - p[i-1]) * u]; c.lineTo(pos[0], pos[1]); left -= d; if (left <= 0) break;
    }
    c.stroke();
  }
  return pos;
}
function draw(t) {
  var c = S.ctx, cam = camAt(t), pen = null; c.setTransform(S.k, 0, 0, S.k, 0, 0); c.fillStyle = '#fcfbf6'; c.fillRect(0, 0, W, H);
  c.translate(0, -cam);
  c.strokeStyle = '#e6ebf3'; c.lineWidth = 1.5; var g0 = S.card.top + S.card.h + 56, bot = cam + H; c.beginPath();
  for (var y = g0; y < bot; y += 54) { c.moveTo(0, y); c.lineTo(W, y); } for (var x = 27; x < W; x += 54) { c.moveTo(x, g0); c.lineTo(x, bot); } c.stroke();
  // 문제 카드
  c.fillStyle = 'rgba(15,23,42,.10)'; rr(c, 42, S.card.top - 8, 1000, S.card.h + 42, 16); c.fill(); c.fillStyle = '#fff'; rr(c, 38, S.card.top - 14, 1004, S.card.h + 42, 16); c.fill();
  if (S.img) c.drawImage(S.img, (W - S.card.w) / 2, S.card.top + 7, S.card.w, S.card.h);
  else { c.fillStyle = '#111827'; c.font = '600 40px Pretendard, sans-serif'; c.textBaseline = 'middle'; S.card.lines.forEach(function(l, i){ c.fillText(l, 80, S.card.top + 36 + i * 58); }); c.textBaseline = 'alphabetic'; }
  // 글씨
  c.lineCap = c.lineJoin = 'round';
  for (var n = 0; n < S.sc.ink.length; n++) {
    var a = S.sc.ink[n]; if (t < a.t0) break;
    var f = Math.min(1, (t - a.t0) / Math.max(.01, a.t1 - a.t0)), k = a.it.k, pos = null;
    c.save(); c.translate(a.x, a.line.y + a.y); c.fillStyle = c.strokeStyle = a.c;
    if (k === 'f') {
      c.font = a.it.z + 'px "Gamja Flower","Nanum Pen Script",sans-serif';
      if (f < 1) { c.beginPath(); c.rect(-4, -a.it.z, (a.it.adv + 8) * f, a.it.z * 1.5); c.clip(); pos = [a.it.adv * f, -a.it.z * .25 + Math.sin(f * 14) * a.it.z * .2]; }
      c.fillText(a.it.c, 0, 0); c.lineWidth = 1.2; c.strokeText(a.it.c, 0, 0);
    } else { c.lineWidth = a.lw; pos = strokePart(c, a.ps, a.L, f); }
    c.restore();
    if (f < 1 && pos) pen = [a.x + pos[0], a.line.y + a.y + pos[1]];
  }
  if (!pen) { // 글자 사이에서는 펜이 다음 글씨 쪽으로 이동
    var nx = null, pv = null; S.sc.ink.forEach(function(a){ if (a.t1 <= t) pv = a; else if (!nx && a.t0 > t) nx = a; });
    if (nx && nx.t0 - t < .5) { var P = function(a, e){ var q = e ? a.ps[a.ps.length-1] : a.ps[0], i = e ? q.length - 2 : 0; return [a.x + q[i], a.line.y + a.y + q[i+1]]; };
      var q1 = P(nx, 0), q0 = pv && t - pv.t1 < 1 ? P(pv, 1) : [q1[0] + 60, q1[1] - 40], s0 = Math.max(nx.t0 - .5, pv ? pv.t1 : 0), u = Math.min(1, Math.max(0, (t - s0) / Math.max(.01, nx.t0 - s0)));
      pen = [q0[0] + (q1[0] - q0[0]) * u, q0[1] + (q1[1] - q0[1]) * u - 14 * Math.sin(u * 3.14)]; }
  }
  if (pen) { c.save(); c.translate(pen[0], pen[1]); c.rotate(.87); c.fillStyle = '#464a54'; tri(c, 0, 24, 1.5, 9); c.fillStyle = '#cdd0d7'; tri(c, 24, 66, 11, 14); c.fillStyle = '#24345c'; tri(c, 66, 270, 14, 14); c.fillStyle = '#dcb45a'; tri(c, 112, 124, 14, 14); c.restore(); }
}
function tri(c, a, b, w0, w1) { c.beginPath(); c.moveTo(a, -w0); c.lineTo(b, -w1); c.lineTo(b, w1); c.lineTo(a, w0); c.closePath(); c.fill(); }
function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

function fit() {
  if (!S || !S.sc) return; var st = S.el.querySelector('.hw-stage'), sh = Math.round(Math.max(1250, Math.min(1640, W * st.clientHeight / Math.max(1, st.clientWidth - 12))));
  if (sh !== H || !S.placed) { H = sh; S.placed = true; place(S.sc); }
  var k = Math.min((st.clientWidth - 12) / W, st.clientHeight / H, .72), d = Math.min(window.devicePixelRatio || 1, 2.5);
  S.cv.style.width = W * k + 'px'; S.cv.style.height = H * k + 'px'; S.cv.width = Math.round(W * k * d); S.cv.height = Math.round(H * k * d); S.k = S.cv.width / W; S.dirty = true;
}
function tick() {
  if (!S) return; var me = S, t = S.au.currentTime;
  if (S.dirty || t !== S.last) { S.dirty = false; S.last = t; draw(S.au.ended ? 1e9 : t);
    var cap = ''; S.sc.caps.forEach(function(k){ if (t >= k.t - .12) cap = k.cap; }); if (cap !== S.cap) { S.cap = cap; S.el.querySelector('.hw-cap').textContent = cap; }
    if (!S.drag) S.el.querySelector('input').value = t; S.el.querySelector('.hw-time').textContent = fmt(t) + ' / ' + fmt(S.dur); }
  requestAnimationFrame(function(){ if (S === me) tick(); });
}
function ui() { var p = S.au.paused; S.el.querySelector('.hw-big').style.display = p && S.au.currentTime < .1 ? '' : 'none'; S.el.querySelector('.hw-play').textContent = S.au.ended ? '↺' : (p ? '▶' : '❚❚'); S.dirty = true; }
function toggle() { if (S.au.paused) { if (S.au.ended) S.au.currentTime = 0; var r = S.au.play(); if (r && r.catch) r.catch(function(e){ if (S) S.el.querySelector('.hw-cap').textContent = '소리를 재생하지 못했어요. 다시 눌러 주세요. (' + (e && e.name || e) + ')'; }); } else S.au.pause(); }
function close() { if (!S) return; var s = S; S = null; s.au.pause(); s.au.removeAttribute('src'); URL.revokeObjectURL(s.url); window.removeEventListener('resize', fit); document.removeEventListener('keydown', key); s.el.remove(); document.body.style.overflow = s.ov; }
function key(e) { if (e.key === 'Escape') close(); else if (e.key === ' ') { e.preventDefault(); toggle(); } }

function open(o) {
  close(); if (!document.getElementById('mkhw-css')) { var st = document.createElement('style'); st.id = 'mkhw-css'; st.textContent = CSS; document.head.appendChild(st); }
  var el = document.createElement('div'); el.id = 'mkhw';
  el.innerHTML = '<div class="hw-top"><span>✍️ 손글씨 풀이</span><button type="button" class="hw-x" aria-label="닫기">✕ 닫기</button></div><div class="hw-stage"><canvas></canvas><button type="button" class="hw-big" aria-label="재생">▶</button></div><div class="hw-cap"></div>'
    + '<div class="hw-bar"><button type="button" class="hw-play" aria-label="재생/멈춤">▶</button><input type="range" min="0" step="0.05" value="0" aria-label="위치"><span class="hw-time"></span><button type="button" class="hw-spd">1배속</button></div>';
  document.body.appendChild(el);
  var bin = atob(o.audio), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  var url = URL.createObjectURL(new Blob([u8], { type:'audio/mpeg' })), au = new Audio(url); au.preload = 'auto';
  S = { el: el, data: o.data, au: au, url: url, cv: el.querySelector('canvas'), dur: o.data.dur || 0, ov: document.body.style.overflow, cams: [], last: -1 };
  S.ctx = S.cv.getContext('2d'); document.body.style.overflow = 'hidden';
  var me = S, rng = el.querySelector('input'); rng.max = S.dur;
  function ready() { if (S !== me) return; S.sc = build(S.data); fit(); ui(); tick(); }
  el.querySelector('.hw-x').onclick = close; el.querySelector('.hw-big').onclick = toggle; el.querySelector('.hw-play').onclick = toggle; S.cv.onclick = toggle;
  rng.oninput = function(){ me.drag = true; el.querySelector('.hw-big').style.display = 'none'; au.currentTime = +rng.value; }; rng.onchange = function(){ me.drag = false; };
  var sp = [1, 1.25, 1.5, 0.8], si = 0; el.querySelector('.hw-spd').onclick = function(){ si = (si + 1) % sp.length; au.playbackRate = sp[si]; this.textContent = sp[si] + '배속'; };
  ['play','pause','ended'].forEach(function(ev){ au.addEventListener(ev, function(){ if (S === me) ui(); }); });
  au.addEventListener('loadedmetadata', function(){ if (S === me && isFinite(au.duration)) { S.dur = au.duration; rng.max = S.dur; S.dirty = true; } });
  window.addEventListener('resize', fit); document.addEventListener('keydown', key);
  // 한글 웹폰트는 글자 묶음별로 따로 받으므로, 실제로 쓸 글자를 넘겨야 폭을 제대로 잼(안 그러면 글자가 겹침)
  var used = 'f'; (o.data.steps || []).forEach(function(s){ (s.parts || []).forEach(function(p){ used += p.w || ''; }); });
  var fonts = document.fonts && document.fonts.load ? Promise.race([document.fonts.load('40px "Gamja Flower"', used).catch(function(){}), new Promise(function(r){ setTimeout(r, 2500); })]) : Promise.resolve();
  var im = o.problemImg ? new Promise(function(r){ var m = new Image(); m.onload = function(){ me.img = m.naturalWidth && (m.naturalHeight < m.naturalWidth * .9 || !me.data.problem) ? m : null; r(); }; m.onerror = r; m.src = o.problemImg; setTimeout(r, 6000); }) : Promise.resolve();
  return Promise.all([fonts, im]).then(ready);
}
window.mkHwPlayer = { open: open, close: close, _seek: function(t){ if (S) { S.au.currentTime = t; } }, _draw: function(t){ if (S) { S.au.pause(); draw(t); } }, _state: function(){ return S; } };
})();
