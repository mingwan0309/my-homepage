/* 주간지 (2026-12-29) — 반마다 정한 요일에 나가는 시험지.
   ① 틀린 문항 복습(학생마다 다름): 지난 일주일(나가는 날 7일 전 ~ 전날)에 본 시험에서 틀린 번호의 변형 1차. 틀린 문제 그대로(원본)는 넣지 않음.
   ② 단원 킬러문제(반 공통): 선생님이 직접 올린 문제. exam_keys/wk_{반}_{날짜}__K__{번호} 에 저장 → 학생은 못 읽음(규칙 변경 없음).
   나가는 요일은 app_settings/weekly.days = {반id: 0~6 또는 -1(안 냄)}. 안 정한 반은 반 이름으로 짐작.
   admin.html "주간지" 카드(mkWeekly.init)와 class.html 차시 만들기(mkWeekly.onSession)가 같이 씀 — 고치면 두 파일의 ?v= 를 올릴 것.
   PDF는 브라우저에서만 만들 수 있음(서버가 새벽에 혼자 만드는 것은 불가능). */
(function(){
var DAYS = ['일','월','화','수','목','금','토'], KMAX = 10;
var off = 0, seq = 0, issues = [], el = null;
function get(q){ return fetch(SU+'?action='+q).then(function(r){ return r.json(); }); }
function add(s,n){ var d=new Date(s+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
function dow(s){ return new Date(s+'T00:00:00Z').getUTCDay(); }
function today(){ return new Date().toLocaleDateString('sv-SE'); }
function sh(s){ var p=String(s||'').split('-'); return p.length>2?Number(p[1])+'/'+Number(p[2]):''; }
function mk(tag,css,txt){ var e=document.createElement(tag); if(css) e.style.cssText=css; if(txt!=null) e.textContent=txt; return e; }
// 수토반=토, 월금반·명여반=월 (사용자 지정). 이름으로 모르면 -1(선생님이 고름)
function guessDay(c){
  var t=String(c.name||'')+' '+String(c.time||'');
  if(/수\s*[,·\/&]?\s*토/.test(t)) return 6;
  if(/월\s*[,·\/&]?\s*금/.test(t) || /명여|명덕여/.test(t)) return 1;
  return -1;
}
function dayOf(days,c){ var v=days[c.id]; return v===undefined||v===null||v===''?guessDay(c):Number(v); }
function kid(i){ return 'wk_'+i.cls.id+'_'+i.date; }

// 반 하나의 한 호를 채움. due는 getReviewDue(all=1) 결과(본 날+14일 기준이라 14일 뒤로 물어봄)
function fill(i,due,students){
  var by={}, noA={}, bad={}, unk={}, absent={};
  due.forEach(function(x){
    if(String(x.classId)!==String(i.cls.id) || x.takenDate<i.from || x.takenDate>i.to) return;
    var nm=sh(x.sessDate)+' '+x.examName;
    if(x.full){ if(x.sessDate<today()) absent[x.name]=1; return; } // 아직 안 온 수업은 '안 봄'이 아님
    if(x.unknown){ unk[nm]=1; return; }
    if(!x.setA){ noA[nm]=1; return; }
    var b=mkWS.mismatches(x.cats,x.setATypes); if(b.length) bad[nm+' '+b.join(', ')+'번']=1;
    x.wrong.forEach(function(q){ (by[x.studentId]=by[x.studentId]||[]).push({ examId:x.examId,set:'A',q:q,date:x.takenDate,ex:x.examName }); });
  });
  i.stu=students.filter(function(s){ return s.active && String(s.classId)===String(i.cls.id); }).map(function(s){
    return { id:s.id, name:s.name||s.id, wrong:(by[s.id]||[]).sort(function(a,b){ return a.date<b.date?-1:a.date>b.date?1:a.ex.localeCompare(b.ex,'ko')||a.q-b.q; }) };
  }).sort(function(a,b){ return a.name.localeCompare(b.name,'ko'); });
  i.noA=Object.keys(noA); i.bad=Object.keys(bad); i.unk=Object.keys(unk); i.absent=Object.keys(absent);
  return i;
}
function issue(cls,date){ return { cls:cls, date:date, from:add(date,-7), to:add(date,-1), stu:[], kill:[] }; }
async function loadKill(i){ i.kill=await mkWS.listItems(kid(i),'K'); return i; }
async function loadDue(from,to){
  var r=await get('getReviewDue&all=1&from='+add(from,14)+'&to='+add(to,14));
  if(!r.items) throw new Error(r.msg||'시험 기록을 불러오지 못했어요.');
  return r.items;
}
function sheets(i,only){
  return i.stu.filter(function(s){ return (!only||s.id===only) && (s.wrong.length||i.kill.length); }).map(function(s){
    var items=s.wrong.map(function(x,n){ return { examId:x.examId,set:'A',q:x.q,label:n+1,caption:sh(x.date)+' '+x.ex+' '+x.q+'번 변형',section:n?'':'1. 틀린 문항 복습' }; });
    var n2=s.wrong.length?'2. ':'';
    i.kill.forEach(function(k,n){ items.push({ examId:kid(i),set:'K',q:k.q,label:n+1,keyLabel:'킬러'+(n+1),big:true,section:n?'':n2+'단원 킬러문제' }); });
    return { name:s.name, title:'주간지 '+sh(i.date), sub:i.cls.name+' · 틀린 문항 '+s.wrong.length+'문제'+(i.kill.length?' · 킬러 '+i.kill.length+'문제':''), keySub:i.cls.name, items:items };
  });
}
function noteOf(i){
  var n=[];
  if(!i.kill.length) n.push('킬러문제가 아직 없어서 틀린 문항만 들어갔어요.');
  else if(i.kill.length<3) n.push('킬러문제가 '+i.kill.length+'개예요.');
  if(i.noA.length) n.push('변형 1차를 안 올려서 빠진 시험: '+i.noA.join(', '));
  if(i.bad.length) n.push('변형 순서가 원본과 다른 것 같아요: '+i.bad.join(' / '));
  if(i.unk.length) n.push('틀린 번호 기록이 없는 시험: '+i.unk.join(', '));
  if(i.absent.length) n.push('시험을 안 본 학생: '+i.absent.join(', '));
  if(i.date>today()) n.push(sh(i.date)+' 전에 시험을 더 보면 다시 만들어주세요.');
  return n;
}
async function build(i,only,onStep){
  var ss=sheets(i,only); if(!ss.length) return null;
  mkWS.clearCache();
  var r=await mkWS.buildPdf(ss,{onStep:onStep}); r.notes=noteOf(i);
  return { r:r, file:'주간지_'+i.cls.name+(only?'_'+ss[0].name:'')+'_'+i.date+'.pdf' };
}

/* ---------- 관리 페이지 ---------- */
var IN='min-height:44px;border:1.5px solid #e2e8f0;border-radius:9px;font-size:16px;padding:0 10px;box-sizing:border-box;background:#fff;font-family:inherit;';
function busy(btn,on,label){ btn.disabled=on; if(label) btn.textContent=label; btn.style.opacity=on?'.6':'1'; }
async function make(btn,i,only){
  var label=btn.textContent; busy(btn,true);
  try{
    var o=await build(i,only,function(t){ btn.textContent=only?'만드는 중…':t; });
    if(!o) alert('넣을 문제가 없어요. 킬러문제를 올리거나 변형 1차를 올려주세요.'); else mkWS.showResult(o.r,o.file);
  }catch(e){ alert('만들지 못했어요.\n'+(e.message||e)); }
  busy(btn,false,label);
}
async function addKill(i,files,msg){
  try{
    msg.style.color='#1d4ed8';
    await mkWS.addItems(kid(i),'K',files,KMAX,function(t){ msg.textContent=t; });
    await loadKill(i); draw(i);
  }catch(e){ msg.style.color='#dc2626'; msg.textContent='❌ '+(e.message||e); }
}
function draw(i){
  var b=i.box; b.textContent='';
  b.appendChild(mk('div','font-size:16px;font-weight:800;color:#1e293b;',i.cls.name));
  b.appendChild(mk('div','font-size:13px;color:#64748b;margin:2px 0 10px;',sh(i.date)+'('+DAYS[dow(i.date)]+') 주간지 · '+sh(i.from)+'~'+sh(i.to)+'에 본 시험'));
  // 1. 학생별
  b.appendChild(mk('div','font-size:14px;font-weight:800;color:#1e293b;','1. 틀린 문항 복습 (학생마다 다름)'));
  var row=mk('div','display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 14px;');
  i.stu.forEach(function(s){
    var c=mk('button',IN+'cursor:pointer;font-size:14px;font-weight:700;color:'+(s.wrong.length?'#1d4ed8':'#94a3b8')+';',s.name+' '+s.wrong.length);
    c.title='이 학생 것만 만들기'; c.onclick=function(){ make(c,i,s.id); }; row.appendChild(c);
  });
  if(!i.stu.length) row.appendChild(mk('span','font-size:13px;color:#64748b;','이 반에 학생이 없어요.'));
  b.appendChild(row);
  // 2. 공통
  b.appendChild(mk('div','font-size:14px;font-weight:800;color:#1e293b;','2. 단원 킬러문제 (반 공통) '+i.kill.length+'/3'));
  var kl=mk('div','display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:8px 0;');
  i.kill.forEach(function(k,n){
    var c=mk('div','border:1.5px solid #e2e8f0;border-radius:10px;padding:8px;background:#fff;'), im=mk('img','width:100%;height:110px;object-fit:contain;object-position:top;display:block;');
    im.src=k.img; im.alt='킬러 '+(n+1); c.appendChild(im);
    if(!k.ans){
      var a=mk('input',IN+'width:100%;margin-top:6px;'); a.placeholder='정답 (선택)'; a.value=k.ansText||'';
      a.setAttribute('aria-label','킬러 '+(n+1)+' 정답');
      a.onchange=function(){ k.ansText=a.value.trim(); mkWS.setAnswer(kid(i),'K',k.q,k.ansText).catch(function(e){ alert('정답이 저장되지 않았어요.\n'+e.message); }); };
      c.appendChild(a);
    }
    var d=mk('button','width:100%;min-height:44px;margin-top:6px;border:none;border-radius:9px;background:#fef2f2;color:#dc2626;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit;','🗑 빼기');
    d.onclick=async function(){ if(!confirm('킬러 '+(n+1)+'번을 뺄까요?')) return; try{ await mkWS.removeItem(kid(i),'K',k.q); await loadKill(i); draw(i); }catch(e){ alert('빼지 못했어요.\n'+e.message); } };
    c.appendChild(d); kl.appendChild(c);
  });
  if(i.kill.length) b.appendChild(kl);
  var f=mk('input','display:none;'); f.type='file'; f.multiple=true; f.accept='image/*,.pdf,application/pdf'; f.className='wk-file';
  var kb=mk('button','width:100%;min-height:46px;margin-top:6px;border:1.5px dashed #93c5fd;border-radius:10px;background:#f8fbff;color:#1d4ed8;font-size:14px;font-weight:800;cursor:pointer;font-family:inherit;','＋ 킬러문제 넣기 (캡처 사진 또는 매쓰플랫 PDF)');
  var msg=mk('div','font-size:13px;font-weight:700;margin-top:6px;');
  kb.onclick=function(){ f.click(); };
  f.onchange=function(){ var fs=[].slice.call(f.files); f.value=''; if(fs.length){ busy(kb,true); addKill(i,fs,msg).then(function(){ busy(kb,false); }); } };
  b.appendChild(f); b.appendChild(kb); b.appendChild(msg);
  noteOf(i).filter(function(t){ return t.indexOf('킬러')!==0; }).forEach(function(t){ b.appendChild(mk('div','background:#fffbeb;color:#92400e;border-radius:9px;padding:9px 11px;margin-top:8px;font-size:13px;line-height:1.5;word-break:keep-all;',t)); });
  var g=mk('button','width:100%;min-height:48px;margin-top:12px;background:#1d4ed8;color:#fff;border:none;border-radius:10px;font-size:15px;font-weight:800;cursor:pointer;font-family:inherit;','🖨 '+i.cls.name+' 주간지 만들기');
  g.className='wk-go'; g.onclick=function(){ make(g,i); }; b.appendChild(g);
}
async function render(step){
  off+=step||0; var my=++seq, base=add(today(),-dow(today())+off*7);
  el.textContent='';
  var nav=mk('div','display:flex;align-items:center;gap:8px;margin-bottom:10px;');
  [['◀',-1,'앞 주'],null,['▶',1,'뒤 주']].forEach(function(x){
    if(!x){ nav.appendChild(mk('div','flex:1;text-align:center;font-weight:800;font-size:14px;',sh(base)+' ~ '+sh(add(base,6))+(off===0?' (이번 주)':off===1?' (다음 주)':''))); return; }
    var b=mk('button',IN+'cursor:pointer;',x[0]); b.setAttribute('aria-label',x[2]); b.onclick=function(){ render(x[1]); }; nav.appendChild(b);
  });
  el.appendChild(nav);
  var body=mk('div','font-size:13px;color:#64748b;','불러오는 중...'); el.appendChild(body);
  try{
    var a=await Promise.all([get('getClasses'),get('getWeeklyDays'),get('getStudents'),loadDue(add(base,-7),add(base,5))]);
    var cls=(a[0].classes||[]).filter(function(c){ return c.status!=='past'; }), days=a[1].days||{};
    var list=cls.filter(function(c){ return dayOf(days,c)>=0; }).map(function(c){ return fill(issue(c,add(base,dayOf(days,c))),a[3],a[2].students||[]); });
    await Promise.all(list.map(loadKill));
    if(my!==seq) return;
    issues=list.sort(function(x,y){ return x.date<y.date?-1:x.date>y.date?1:x.cls.name.localeCompare(y.cls.name,'ko'); });
    body.textContent=issues.length?'':'이번 주에 주간지가 나가는 반이 없어요. 아래에서 요일을 정해주세요.';
    issues.forEach(function(i){ i.box=mk('div','border:1.5px solid #dbeafe;border-radius:12px;padding:14px;margin-bottom:12px;'); i.box.className='wk-issue'; el.appendChild(i.box); draw(i); });
    // 요일 정하기
    var dt=mk('details','margin-top:4px;'); dt.open=!issues.length || cls.some(function(c){ return days[c.id]===undefined && guessDay(c)<0; });
    var sm=mk('summary','min-height:44px;line-height:44px;font-size:14px;font-weight:800;color:#475569;cursor:pointer;','⚙️ 반별로 주간지 나가는 요일'); dt.appendChild(sm);
    cls.forEach(function(c){
      var r=mk('label','display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px;font-size:14px;font-weight:700;color:#1e293b;',c.name), s=mk('select',IN);
      s.dataset.cls=c.id;
      [[-1,'안 냄']].concat(DAYS.map(function(d,n){ return [n,d+'요일']; })).forEach(function(o){ var p=mk('option','',o[1]); p.value=o[0]; s.appendChild(p); });
      s.value=dayOf(days,c);
      s.onchange=async function(){ var x=await get('setWeeklyDay&classId='+encodeURIComponent(c.id)+'&day='+s.value); if(!x.success) alert('저장되지 않았어요. '+(x.msg||'')); render(0); };
      r.appendChild(s); dt.appendChild(r);
    });
    el.appendChild(dt);
  }catch(e){ if(my===seq){ body.style.color='#dc2626'; body.textContent='불러오지 못했어요. '+(e.message||e); } }
}

/* ---------- 차시를 만들면 그 반 주간지가 바로 나옴 ---------- */
async function onSession(classId,date){
  var a=await Promise.all([get('getClasses'),get('getWeeklyDays')]), c=(a[0].classes||[]).filter(function(x){ return String(x.id)===String(classId); })[0];
  if(!c || !date || dayOf(a[1].days||{},c)!==dow(date)) return false;
  var bg=mk('div','position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;');
  var t=mk('div','background:#fff;border-radius:16px;padding:22px;width:100%;max-width:340px;text-align:center;font-size:15px;font-weight:800;color:#1e293b;word-break:keep-all;','📰 주간지 만드는 중…'); bg.appendChild(t); document.body.appendChild(bg);
  try{
    var i=issue(c,date), r=await Promise.all([loadDue(i.from,i.to),get('getStudents'),loadKill(i)]);
    fill(i,r[0],r[1].students||[]);
    var o=await build(i,null,function(s){ t.textContent=s; });
    bg.remove();
    var link={ text:'킬러문제 넣고 다시 만들기', href:'admin.html?wk='+encodeURIComponent(date)+'#wrongsheet' };
    if(o){ o.r.link=link; o.r.heading='📰 '+c.name+' 주간지가 나왔어요 ('+o.r.pages+'쪽)'; mkWS.showResult(o.r,o.file); }
    else if(confirm('📰 오늘은 '+c.name+' 주간지 나가는 날인데 넣을 문제가 아직 없어요.\n'+noteOf(i).join('\n')+'\n\n주간지 화면을 열까요?')) location.href=link.href;
  }catch(e){ bg.remove(); alert('차시는 만들어졌는데 주간지를 만들지 못했어요.\n관리 → 주간지에서 다시 만들어주세요.\n'+(e.message||e)); }
  return true;
}
window.mkWeekly = {
  init:function(box){
    el=box; var d=new URLSearchParams(location.search).get('wk');
    off = /^\d{4}-\d\d-\d\d$/.test(d||'') ? Math.round((Date.parse(add(d,-dow(d)))-Date.parse(add(today(),-dow(today()))))/6048e5) : 0;
    render(0);
  },
  onSession:onSession, guessDay:guessDay, _issues:function(){ return issues; }
};
})();
