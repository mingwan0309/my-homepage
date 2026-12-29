/* 📰 주간지 (2026-12-29)
   반마다 정해진 요일(수토반=토, 월금반·명여반=월)에 차시가 새로 만들어지면, 지난 발행일부터 어제까지 본 시험에서
   학생마다 틀린 문제(1부, 개별) + 선생님이 넣어둔 킬러문제(2부, 반 공통)를 묶어 학생별 PDF로 만듦.
   - class.html: 선생님이 차시를 추가하면 mkWeekly.auto()가 바로 만들어서 띄움. admin.html "📰 주간지": 다시 뽑기·킬러문제 넣기·요일 설정.
   - 저장(규칙 추가 불필요, 교사/조교 전용 exam_keys를 같이 씀 — 통째로 읽지 말 것):
     exam_keys/weekly_meta = { classes:{반:{day,set,count}}, killers:{id:{unit,ans,classIds,at}}, issues:{차시id:{classId,killers,manual,madeAt}} }
     exam_keys/wk_{킬러id}__K__1 = 킬러문제 그림(한 장에 문서 하나)
   - 학생별 틀린 문제는 저장하지 않고 뽑을 때마다 다시 셈(늦게 채점해도 반영되게).
   PDF 그리기는 wrong-sheet.js. 고치면 admin.html·class.html의 weekly.js?v=N 을 올릴 것. */
(function(){
var DAYS = ['일','월','화','수','목','금','토'], PART1 = '1. 틀린문항 복습', PART2 = '2. 단원 킬러문제';
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return '&#'+c.charCodeAt(0)+';'; }); }
function dash(s){ return String(s||'').replace(/\./g,'-').slice(0,10); }
function day(d){ return new Date(d+'T12:00:00').getDay(); }
function add(d,n){ var x = new Date(d+'T12:00:00'); x.setDate(x.getDate()+n); return x.toLocaleDateString('sv-SE'); }
function today(){ return new Date().toLocaleDateString('sv-SE'); }
function md(d){ var p = d.split('-'); return Number(p[1])+'/'+Number(p[2]); }
function get(q){ return fetch(SU+'?'+q).then(function(r){ return r.json(); }); }

/* ---------- 설정·저장 ---------- */
async function metaRef(){ return (await window.mkdbReady).collection('exam_keys').doc('weekly_meta'); }
async function loadMeta(){
  var d = await (await metaRef()).get(), m = d.exists ? d.data() : {};
  return { classes:m.classes||{}, killers:m.killers||{}, issues:m.issues||{} };
}
async function saveMeta(part){ await (await metaRef()).set(part, { merge:true }); }
// 설정을 저장한 적 없는 반은 이름·시간에 적힌 요일로 정함. null = 주간지 안 만드는 반
function guessDay(c){
  var s = c.name+' '+c.time;
  if (/명여|명덕여/.test(s)) return 1;
  if (/수(요일)?[^가-힣]{0,15}토/.test(s)) return 6;
  if (/월(요일)?[^가-힣]{0,15}금/.test(s)) return 1;
  return null;
}
function cfg(meta, c){ return Object.assign({ day:guessDay(c), set:'O', count:3 }, meta.classes[c.id]); }
// 발행일 차시들(오래된 순). 범위 = 지난 발행일 ~ 이번 발행일 전날 (쉰 주가 있으면 그만큼 길어짐)
function issuesOf(sessions, dayNo){
  var seen = {}, list = sessions.map(function(s){ return { id:s.id, date:dash(s.date), label:s.label||s.sessionNum+'차시', num:s.sessionNum }; })
    .filter(function(s){ return s.date.length===10 && day(s.date)===dayNo; })
    .sort(function(a,b){ return a.date<b.date?-1:a.date>b.date?1:a.num-b.num; })
    .filter(function(s){ if (seen[s.date]) return false; return seen[s.date] = true; });
  list.forEach(function(s,i){ s.from = i ? list[i-1].date : add(s.date,-7); s.to = add(s.date,-1); });
  return list;
}
// 이번 호 킬러문제: 골라둔 것 + (가장 최근 호이고 직접 고르지 않았으면) 아직 안 쓴 것을 넣은 순서대로 채움
function unusedKillers(meta, cid, issues, exceptId){
  var used = {};
  issues.forEach(function(s){ var r = meta.issues[s.id]; if (r && s.id!==exceptId) (r.killers||[]).forEach(function(k){ used[k] = 1; }); });
  return Object.keys(meta.killers).filter(function(k){ return !used[k] && (meta.killers[k].classIds||[]).indexOf(cid)>=0; })
    .sort(function(a,b){ return meta.killers[a].at-meta.killers[b].at; });
}
function killersOf(meta, cid, issues, iss, count){
  var r = meta.issues[iss.id]||{}, ids = (r.killers||[]).filter(function(k){ return meta.killers[k]; });
  if (!r.manual && iss===issues[issues.length-1]) unusedKillers(meta, cid, issues, iss.id).forEach(function(k){ if (ids.length<count && ids.indexOf(k)<0) ids.push(k); });
  return ids;
}

/* ---------- 만들기 ---------- */
// 원본이 없으면 변형 1차로 대신함(반대도). 변형 2차는 2주 뒤 숙제로 나갈 문제라 쓰지 않음
function pickSet(x, set){ return [set, set==='O'?'A':'O'].filter(function(k){ return Number(x['set'+k]||0)>=x.q; })[0]; }
function loadBank(cid, iss){
  return get('action=getWrongBank&byTaken=1&classId='+encodeURIComponent(cid)+'&from='+iss.from+'&to='+iss.to).then(function(r){
    if (!r.students) throw new Error('학생 기록을 불러오지 못했어요. '+(r.msg||''));
    return r.students;
  });
}
function plan(cls, iss, conf, meta, killers, students){
  var noFile = {}, noTest = [];
  var kItems = killers.map(function(k,i){
    var K = meta.killers[k];
    return { examId:'wk_'+k, set:'K', q:1, label:'킬러'+(i+1), head:'킬러 '+(i+1)+(K.unit?'  '+K.unit:''), ansText:K.ans||'', part:PART2, newPage:true, common:true };
  });
  var sheets = students.map(function(s){
    var n = 0, list = s.items.slice().sort(function(a,b){ return a.date<b.date?-1:a.date>b.date?1:a.examName.localeCompare(b.examName,'ko')||a.q-b.q; }), items = [];
    if (!s.tests.length && !list.length) noTest.push(s.name);
    list.forEach(function(x){
      var set = pickSet(x, conf.set);
      if (!set) { noFile[x.examName+' ('+md(x.date)+')'] = 1; return; }
      items.push({ examId:x.examId, set:set, q:x.q, label:++n, part:PART1, caption:md(x.date)+' '+x.examName+' '+x.q+'번'+(set!=='O'?' 변형':'')+(x.type?' · '+x.type:'') });
    });
    return { name:s.name, title:'주간지  '+md(iss.date)+' · '+cls.name, sub:md(iss.from)+' ~ '+md(iss.to)+' 수업 · 틀린문항 '+n+'문제'+(kItems.length?' + 킬러 '+kItems.length+'문제':''), items:items.concat(kItems) };
  }).filter(function(s){ return s.items.length; });
  var notes = [];
  if (Object.keys(noFile).length) notes.push('원본 PDF를 안 올려서 틀린 문제가 빠진 시험: '+Object.keys(noFile).join(', ')+' → 그 시험 화면에서 매쓰플랫 PDF를 올리고 다시 만들어주세요.');
  if (noTest.length) notes.push('이 기간에 시험 기록이 없는 학생: '+noTest.join(', '));
  if (killers.length<conf.count) notes.push('킬러문제가 '+killers.length+'개만 들어갔어요. 관리 페이지 → 주간지에서 넣고 다시 만들 수 있어요.');
  return { sheets:sheets, notes:notes };
}
async function make(cls, iss, conf, meta, killers, students, onStep){
  var p = plan(cls, iss, conf, meta, killers, students);
  if (!p.sheets.length) throw new Error('이 기간에 뽑을 틀린 문제도, 넣어둔 킬러문제도 없어요.'+(p.notes.length?'\n\n'+p.notes.join('\n'):''));
  mkWS.clearCache();
  var r = await mkWS.buildPdf(p.sheets, { onStep:onStep }); r.notes = p.notes;
  var rec = { classId:cls.id, killers:killers, madeAt:Date.now() }, part = { issues:{} }; part.issues[iss.id] = rec;
  meta.issues[iss.id] = Object.assign({}, meta.issues[iss.id], rec);
  try { await saveMeta(part); } catch(e) { r.notes.push('만든 기록이 저장되지 않았어요. 다음 호에 같은 킬러문제가 또 나올 수 있어요.'); }
  var base = '주간지_'+iss.date+'_'+cls.name;
  mkWS.showResult(r, base+'.pdf', p.sheets.map(function(s){
    return { name:s.name, file:base+'_'+s.name+'.pdf', make:function(){ return mkWS.buildPdf([s], { answers:false }).then(function(x){ return x.blob; }); } };
  }));
}
// 반 페이지에서 부름. created=방금 차시를 추가함 → 지난 며칠 날짜로 만든 차시도 인정, 아니면 오늘 차시만
async function auto(classId, created){
  try {
    var r = await Promise.all([ get('action=getClasses'), get('action=getSessions&classId='+encodeURIComponent(classId)), loadMeta() ]);
    var cls = (r[0].classes||[]).filter(function(c){ return c.id===String(classId); })[0]; if (!cls) return;
    var conf = cfg(r[2], cls); if (conf.day===null) return;
    var issues = issuesOf(r[1].sessions||[], conf.day), last = issues[issues.length-1], now = today();
    if (created && last && last.id===created && last.date>now) { mkToast('📰 주간지는 수업 날('+md(last.date)+') 이 페이지를 열면 자동으로 만들어져요.', 5000); return; }
    issues = issues.filter(function(s){ return s.date<=now; });
    var iss = issues[issues.length-1];
    if (!iss || (created ? iss.id!==created || iss.date<add(now,-6) : iss.date!==now)) return;
    if ((r[2].issues[iss.id]||{}).madeAt) return;
    mkToast('📰 주간지 만드는 중…', 120000);
    var bank = await loadBank(cls.id, iss);
    await make(cls, iss, conf, r[2], killersOf(r[2], cls.id, issues, iss, conf.count), bank, function(t){ mkToast('📰 '+t, 120000); });
    mkToast('');
  } catch(e) { console.error('[주간지]', e); mkToast('📰 주간지를 못 만들었어요. '+(e.message||e), 9000); }
}

/* ---------- 관리 화면 ---------- */
var S = { box:null, classes:[], meta:null, cid:'', issues:[], iid:'', bank:null, off:{}, seq:0, busy:false };
function cur(){ return S.classes.filter(function(c){ return c.id===S.cid; })[0]; }
function curIss(){ return S.issues.filter(function(s){ return s.id===S.iid; })[0]; }
function curKillers(){ var i = curIss(); return i ? killersOf(S.meta, S.cid, S.issues, i, cfg(S.meta,cur()).count) : []; }
var CSS = '.wk .in{min-height:44px;border:1.5px solid #e2e8f0;border-radius:9px;font-size:16px;padding:0 10px;box-sizing:border-box;background:#fff;font-family:inherit;max-width:100%}'
  +'.wk .tab{cursor:pointer;font-weight:700;font-size:14px;color:#475569}.wk .tab.on{background:#1d4ed8;border-color:#1d4ed8;color:#fff}'
  +'.wk .sub{font-size:13px;color:#64748b;line-height:1.6}.wk h3{font-size:16px;font-weight:800;margin:0 0 6px}'
  +'.wk .row{display:flex;align-items:center;gap:10px;min-height:46px;padding:6px 0;border-top:1px solid #f1f5f9;font-size:14px;flex-wrap:wrap}.wk .row input[type=checkbox]{width:20px;height:20px;flex-shrink:0}'
  +'.wk .go{width:100%;min-height:48px;margin-top:12px;background:#1d4ed8;color:#fff;border:none;border-radius:10px;font-size:15px;font-weight:800;cursor:pointer;font-family:inherit}.wk .go:disabled{background:#94a3b8}'
  +'.wk .ks{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;margin-top:12px}.wk .k{border:1.5px solid #e2e8f0;border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:8px;min-width:0}'
  +'.wk .k.on{border-color:#dc2626;background:#fff7f7}.wk .k .pic{height:130px;display:flex;align-items:center;justify-content:center;background:#fff;border-radius:8px;overflow:hidden;font-size:13px;color:#94a3b8}.wk .k .pic img{max-width:100%;max-height:130px}'
  +'.wk .k .in{width:100%}.wk .k .bt{display:flex;gap:6px}.wk .k .bt .in{width:auto;flex:1;font-size:14px;cursor:pointer;font-weight:700}'
  +'.wk .drop{border:2px dashed #cbd5e1;border-radius:12px;padding:16px;text-align:center;margin-top:10px}.wk details summary{cursor:pointer;min-height:44px;display:flex;align-items:center;font-weight:800;font-size:14px}'
  +'@media(max-width:768px){.wk .card{padding:16px 14px}.wk .ks{grid-template-columns:1fr}}';

async function open(box){
  S.box = box; S.seq++;
  if (!box.dataset.on) {
    box.dataset.on = '1'; box.classList.add('wk');
    box.addEventListener('click', onClick); box.addEventListener('change', onChange);
    document.addEventListener('paste', function(e){
      if (!box.offsetParent || !S.cid || /^(INPUT|TEXTAREA)$/.test(e.target.tagName||'')) return;
      var fs = Array.from((e.clipboardData||{}).files||[]); if (fs.length) { e.preventDefault(); addFiles(fs); }
    });
  }
  box.innerHTML = '<style>'+CSS+'</style><div class="card sub">불러오는 중...</div>';
  try {
    var r = await Promise.all([ get('action=getClasses'), loadMeta() ]);
    if (!r[0].classes) throw new Error(r[0].msg||'');
    S.classes = r[0].classes.filter(function(c){ return c.status==='active' || S.cid===c.id; }); S.meta = r[1];
  } catch(e) { box.innerHTML = '<style>'+CSS+'</style><div class="card" style="color:#dc2626;">불러오지 못했어요. '+esc(e.message)+'</div>'; return; }
  var on = weeklyClasses();
  if (!on.some(function(c){ return c.id===S.cid; })) S.cid = on.length ? on[0].id : '';
  await pickClass(S.cid);
}
function weeklyClasses(){ return S.classes.filter(function(c){ return cfg(S.meta,c).day!==null; }); }
async function pickClass(cid){
  S.cid = cid; S.issues = []; S.iid = ''; S.bank = null; S.off = {}; var seq = ++S.seq;
  render();
  if (!cid) return;
  var r = await get('action=getSessions&classId='+encodeURIComponent(cid)); if (seq!==S.seq) return;
  S.issues = issuesOf(r.sessions||[], cfg(S.meta,cur()).day);
  var past = S.issues.filter(function(s){ return s.date<=today(); });
  await pickIssue((past[past.length-1]||S.issues[S.issues.length-1]||{}).id||'');
}
async function pickIssue(id){
  S.iid = id; S.bank = null; S.off = {}; S.err = ''; var seq = ++S.seq;
  render(); if (!id) return;
  try { var b = await loadBank(S.cid, curIss()); if (seq!==S.seq) return; S.bank = b; }
  catch(e) { if (seq!==S.seq) return; S.err = e.message||String(e); }
  render();
}
function render(){
  var c = cur(), h = '<style>'+CSS+'</style>';
  h += '<div class="card"><h3>📰 이번 주 주간지</h3><div class="sub" style="margin-bottom:10px;">발행 요일에 반 페이지에서 차시를 추가하면 자동으로 만들어져서 바로 떠요. 여기서는 킬러문제를 미리 넣거나 다시 뽑을 수 있어요.</div>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">'+weeklyClasses().map(function(x){ return '<button class="in tab'+(x.id===S.cid?' on':'')+'" data-a="class" data-id="'+esc(x.id)+'">'+esc(x.name)+' ('+DAYS[cfg(S.meta,x).day]+')</button>'; }).join('')+'</div>';
  if (!c) h += '<div class="sub">주간지를 만드는 반이 없어요. 아래 "반별 요일 설정"에서 요일을 골라주세요.</div></div>';
  else {
    var iss = curIss();
    if (!S.issues.length) h += '<div class="sub">아직 '+DAYS[cfg(S.meta,c).day]+'요일 차시가 없어요. 반 페이지에서 차시를 추가하면 만들어져요.</div>';
    else {
      h += '<select class="in" data-c="issue" style="width:100%;">'+S.issues.slice(-12).reverse().map(function(s){ return '<option value="'+esc(s.id)+'"'+(s.id===S.iid?' selected':'')+'>'+md(s.date)+' ('+DAYS[day(s.date)]+') '+esc(s.label)+((S.meta.issues[s.id]||{}).madeAt?' · 만듦':'')+'</option>'; }).join('')+'</select>';
      if (iss) h += '<div class="sub" style="margin:8px 0;"><b style="color:#1d4ed8;">'+md(iss.from)+' ~ '+md(iss.to)+'</b>에 본 시험에서 틀린 문제 + 킬러문제 '+curKillers().length+'개</div>';
      if (S.err) h += '<div style="color:#dc2626;font-size:14px;">'+esc(S.err)+'</div>';
      else if (!S.bank) h += '<div class="sub">불러오는 중...</div>';
      else h += S.bank.map(function(s){
        var ok = s.items.filter(function(x){ return pickSet(x, cfg(S.meta,c).set); }).length, no = s.items.length-ok;
        return '<label class="row"><input type="checkbox" data-c="stu" data-id="'+esc(s.studentId)+'"'+(S.off[s.studentId]?'':' checked')+'><b>'+esc(s.name)+'</b><span>'+(s.items.length?'틀린 문제 '+s.items.length+'개':s.tests.length?'다 맞음':'<span style="color:#b45309;">시험 기록 없음</span>')+'</span>'
          +(no?'<span style="color:#b45309;font-size:12px;">'+no+'개는 문제 PDF가 없어요</span>':'')+'</label>';
      }).join('')+(S.bank.length?'<button class="go" data-a="make">🖨 주간지 PDF 만들기</button>':'<div class="sub">이 반에 학생이 없어요.</div>');
    }
    h += '</div>'+killerCard(c, iss);
  }
  h += '<div class="card"><details'+(c?'':' open')+'><summary>⚙️ 반별 요일 설정</summary><div class="sub">고른 요일의 차시가 생길 때마다 주간지가 나와요.</div>'+S.classes.map(function(x){
    var f = cfg(S.meta,x), a = ' data-id="'+esc(x.id)+'"';
    return '<div class="row"><b style="min-width:110px;">'+esc(x.name)+'</b><select class="in" data-c="day"'+a+'><option value="">안 만듦</option>'+DAYS.map(function(d,i){ return '<option value="'+i+'"'+(f.day===i?' selected':'')+'>'+d+'요일마다</option>'; }).join('')+'</select>'
      +'<select class="in" data-c="set"'+a+'><option value="O">틀린 그 문제로</option><option value="A"'+(f.set==='A'?' selected':'')+'>변형 1차로</option></select>'
      +'<select class="in" data-c="count"'+a+'>'+[0,1,2,3,4,5,6].map(function(n){ return '<option value="'+n+'"'+(f.count===n?' selected':'')+'>킬러 '+n+'문제</option>'; }).join('')+'</select></div>';
  }).join('')+'</details></div>';
  S.box.innerHTML = h;
  S.box.querySelectorAll('[data-pic]').forEach(function(el){
    mkWS.loadItem('wk_'+el.dataset.pic,'K',1).then(function(d){ if (!d) { el.textContent = '그림이 없어요'; return; } var im = new Image(); im.src = d.img; el.textContent = ''; el.appendChild(im); }, function(){ el.textContent = '그림을 못 불러왔어요'; });
  });
}
function killerCard(c, iss){
  var now = iss ? curKillers() : [], wait = unusedKillers(S.meta, c.id, S.issues, iss&&iss.id).filter(function(k){ return now.indexOf(k)<0; }), show = now.concat(wait);
  function card(k){
    var K = S.meta.killers[k], n = now.indexOf(k), d = ' data-id="'+esc(k)+'"';
    return '<div class="k'+(n>=0?' on':'')+'"><b style="font-size:13px;color:'+(n>=0?'#dc2626':'#64748b')+';">'+(n>=0?'이번 호 킬러 '+(n+1):'대기 중')+'</b><div class="pic" data-pic="'+esc(k)+'">불러오는 중</div>'
      +'<input class="in" data-c="unit"'+d+' placeholder="단원 (선택)" value="'+esc(K.unit)+'"><input class="in" data-c="ans"'+d+' placeholder="정답 (선택)" value="'+esc(K.ans)+'">'
      +'<div class="bt">'+(iss?'<button class="in" data-a="toggle"'+d+'>'+(n>=0?'이번 호에서 빼기':'이번 호에 넣기')+'</button>':'')+'<button class="in" style="flex:0 0 48px;" data-a="del"'+d+' aria-label="지우기">🗑</button></div></div>';
  }
  var others = weeklyClasses().filter(function(x){ return x.id!==c.id; });
  return '<div class="card"><h3>🔥 킬러문제 넣기 — '+esc(c.name)+'</h3><div class="sub">여러 개 넣어두면 매주 '+cfg(S.meta,c).count+'개씩 넣은 순서대로 나가고, 한 번 나간 문제는 다시 안 나가요.</div>'
    +'<div class="drop"><button class="in tab" data-a="file">📷 그림·PDF 고르기</button><input type="file" data-c="file" accept="image/*,application/pdf" multiple hidden><div class="sub" style="margin-top:8px;">캡처한 다음 이 화면에서 Ctrl+V 해도 들어가요. 그림 한 장에 문제 하나씩 넣어주세요. PDF는 매쓰플랫 시험지만 문제별로 잘라져요.</div><div class="sub" data-msg style="color:#1d4ed8;font-weight:700;"></div></div>'
    +(others.length?'<div class="row" style="border:none;"><span class="sub">같이 넣을 반:</span>'+others.map(function(x){ return '<label style="display:flex;align-items:center;gap:6px;min-height:44px;"><input type="checkbox" data-c="also" data-id="'+esc(x.id)+'"'+((S.also||{})[x.id]?' checked':'')+'>'+esc(x.name)+'</label>'; }).join('')+'</div>':'')
    +(show.length?'<div class="ks">'+show.map(card).join('')+'</div>':'<div class="sub" style="margin-top:10px;">넣어둔 킬러문제가 없어요.</div>')+'</div>';
}
function msg(t){ var e = S.box.querySelector('[data-msg]'); if (e) e.textContent = t; }

/* ---------- 킬러문제 ---------- */
// 캡처 둘레의 빈 여백을 잘라냄(안 자르면 문제가 작아지고 쪽수가 늘어남). 글자가 없으면 그대로 둠
function trim(im){
  var k = Math.min(1, 1300/im.width, 2600/im.height), c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently:true });
  c.width = Math.max(1,Math.round(im.width*k)); c.height = Math.max(1,Math.round(im.height*k));
  g.fillStyle = '#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(im,0,0,c.width,c.height);
  var d = g.getImageData(0,0,c.width,c.height).data, x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (var y=0; y<c.height; y++) for (var x=0; x<c.width; x++) { var i = (y*c.width+x)*4; if (d[i]<200||d[i+1]<200||d[i+2]<200) { if (x<x0) x0 = x; if (x>x1) x1 = x; if (y<y0) y0 = y; y1 = y; } }
  if (x1<0) return c;
  x0 = Math.max(0,x0-6); y0 = Math.max(0,y0-6);
  var o = document.createElement('canvas'); o.width = Math.min(c.width,x1+7)-x0; o.height = Math.min(c.height,y1+7)-y0;
  o.getContext('2d').drawImage(c, -x0, -y0); return o;
}
function readImage(file){
  return new Promise(function(ok, no){
    var im = new Image(), u = URL.createObjectURL(file);
    im.onload = function(){
      var k = 1, url; im = trim(im);
      do {
        var c = document.createElement('canvas'), g = c.getContext('2d'); c.width = Math.max(1,Math.round(im.width*k)); c.height = Math.max(1,Math.round(im.height*k));
        g.fillStyle = '#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(im,0,0,c.width,c.height);
        url = c.toDataURL('image/png'); if (url.length>600000) url = c.toDataURL('image/jpeg',0.85);
        k *= 0.8;
      } while (url.length>800000); // 문서 하나 1MB 제한
      URL.revokeObjectURL(u);
      var w = Math.min(260, im.width*0.6); ok([{ img:url, w:w, h:w*im.height/im.width }]);
    };
    im.onerror = function(){ URL.revokeObjectURL(u); no(new Error('그림을 읽지 못했어요')); };
    im.src = u;
  });
}
async function addFiles(files){
  if (S.busy) return; S.busy = true;
  var cid = S.cid, ids = [cid].concat(Object.keys(S.also||{}).filter(function(x){ return S.also[x] && x!==cid; })), bad = [], n = 0;
  try {
    var db = await window.mkdbReady;
    for (var i=0; i<files.length; i++) {
      msg('넣는 중… ('+(i+1)+'/'+files.length+')');
      try {
        var f = files[i], pdf = f.type==='application/pdf' || /\.pdf$/i.test(f.name);
        var list = pdf ? (await mkWS.parsePdf(await f.arrayBuffer(), msg)).items : await readImage(f);
        if (!list.length) throw new Error('매쓰플랫 시험지가 아니라서 못 잘랐어요. 문제를 캡처해서 넣어주세요');
        for (var j=0; j<list.length; j++) {
          var it = list[j], id = 'k'+Date.now().toString(36)+Math.random().toString(36).slice(2,6), part = { killers:{} };
          await db.collection('exam_keys').doc('wk_'+id+'__K__1').set({ itemOf:'weekly', set:'K', q:1, img:it.img, w:it.w, h:it.h, ans:it.ans||null });
          part.killers[id] = { unit:it.type||'', ans:'', classIds:ids, at:Date.now() };
          await saveMeta(part); S.meta.killers[id] = part.killers[id]; n++;
        }
      } catch(e) { bad.push((files[i].name||'그림')+': '+(e.message||e)); }
    }
  } finally { S.busy = false; }
  render(); msg(n?'✅ '+n+'문제를 넣었어요.':'');
  if (bad.length) alert('넣지 못한 것이 있어요.\n'+bad.join('\n'));
}
async function onClick(e){
  var b = e.target.closest('[data-a]'); if (!b) return;
  var a = b.dataset.a, id = b.dataset.id, part;
  try {
    if (a==='class') return await pickClass(id);
    if (a==='file') return S.box.querySelector('[data-c=file]').click();
    if (a==='toggle') {
      var ks = curKillers(), i = ks.indexOf(id); if (i>=0) ks.splice(i,1); else ks.push(id);
      part = { issues:{} }; part.issues[S.iid] = { classId:S.cid, killers:ks, manual:true };
      await saveMeta(part); S.meta.issues[S.iid] = Object.assign({}, S.meta.issues[S.iid], part.issues[S.iid]); render();
    }
    if (a==='del') {
      var n = S.meta.killers[id].classIds.length;
      if (!confirm('이 킬러문제를 지울까요?'+(n>1?'\n같이 넣은 다른 반에서도 사라져요.':''))) return;
      part = { killers:{} }; part.killers[id] = firebase.firestore.FieldValue.delete();
      await saveMeta(part); delete S.meta.killers[id];
      await (await window.mkdbReady).collection('exam_keys').doc('wk_'+id+'__K__1').delete(); render();
    }
    if (a==='make') {
      var pick = S.bank.filter(function(s){ return !S.off[s.studentId]; }); if (!pick.length) return alert('학생을 한 명 이상 골라주세요.');
      b.disabled = true; S.box.style.pointerEvents = 'none'; // 만드는 동안 반을 바꾸면 버튼 글씨가 엉킴
      try { await make(cur(), curIss(), cfg(S.meta,cur()), S.meta, curKillers(), pick, function(t){ b.textContent = t; }); }
      finally { S.box.style.pointerEvents = ''; render(); }
    }
  } catch(err) { alert((a==='make'?'만들지 못했어요.\n':'저장하지 못했어요.\n')+(err.message||err)); }
}
async function onChange(e){
  var t = e.target, k = t.dataset.c, id = t.dataset.id, part, o = {}; if (!k) return;
  try {
    if (k==='issue') return await pickIssue(t.value);
    if (k==='stu') { S.off[id] = !t.checked; return; }
    if (k==='also') { S.also = S.also||{}; S.also[id] = t.checked; return; }
    if (k==='file') { var fs = Array.from(t.files); t.value = ''; if (fs.length) await addFiles(fs); return; }
    if (k==='unit' || k==='ans') { o[k] = t.value.trim(); part = { killers:{} }; part.killers[id] = o; await saveMeta(part); Object.assign(S.meta.killers[id], o); return; }
    // 요일·세트·킬러 수
    o[k] = k==='set' ? t.value : t.value==='' ? null : Number(t.value);
    part = { classes:{} }; part.classes[id] = o; await saveMeta(part);
    S.meta.classes[id] = Object.assign({}, S.meta.classes[id], o);
    var on = weeklyClasses(); await pickClass(on.some(function(c){ return c.id===S.cid; }) ? S.cid : (on[0]||{}).id||'');
    var d = S.box.querySelector('details'); if (d) d.open = true;
  } catch(err) { alert('저장하지 못했어요.\n'+(err.message||err)); }
}
window.mkWeekly = { open:open, auto:auto, _t:{ guessDay:guessDay, issuesOf:issuesOf, killersOf:killersOf } };
})();
