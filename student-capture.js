/* 캡처로 학생 한번에 등록 + 휴대폰 연락처 저장 (2026-12-31) — admin.html "학생 관리"에서 사용. 고치면 ?v=N 올릴 것.
   흐름: 캡처 사진 → Code.gs aiReadStudents(Gemini)가 글자만 읽음 → 표에서 선생님이 확인·수정 → 기존 addStudent로 등록.
   ⚠ 확인 없이 바로 등록하게 바꾸지 말 것 — 번호 한 자리만 잘못 읽어도 알림톡이 모르는 사람에게 나간다. */
(function(){
var rows = [], busy = false, seq = 0;
function $(id){ return document.getElementById(id); }
function digits(v){ return String(v||'').replace(/[^0-9]/g,''); }
function isMobile(v){ return /^01[016789]\d{7,8}$/.test(digits(v)); }
function dash(v){
  var d = digits(v);
  if (d.indexOf('8210') === 0) d = d.slice(2).replace(/^10/, '010');
  if (d.length === 11) return d.slice(0,3)+'-'+d.slice(3,7)+'-'+d.slice(7);
  if (d.length === 10 && d.charAt(0) === '0') return d.slice(0,3)+'-'+d.slice(3,6)+'-'+d.slice(6);
  return String(v||'').trim();
}
function norm(v){ return String(v||'').replace(/[\s·.,()\-_/]/g,'').toLowerCase(); }
function classIdOf(name){
  var n = norm(name); if (!n) return '';
  var c = (allClasses||[]).filter(function(c){ return norm(c.name) === n; })[0];
  return c ? String(c.id) : '';
}
function classNameOf(id){ var c = (allClasses||[]).filter(function(c){ return String(c.id) === String(id); })[0]; return c ? c.name : ''; }
function existing(phone){ var d = digits(phone); return d ? (allStudents||[]).filter(function(s){ return digits(s.id) === d; })[0] : null; }
// 지금 저장돼 있는 번호들과 같은 모양(하이픈 유무)으로 저장
function saveFormat(v){
  var withDash = 0, without = 0;
  (allStudents||[]).forEach(function(s){ if (String(s.id).indexOf('-') >= 0) withDash++; else without++; });
  return without > withDash ? digits(v) : dash(v);
}

/* ---------- 사진 읽기 ---------- */
function shrink(file){
  return new Promise(function(res, rej){
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function(){
      var k = Math.min(1, 1800/img.width, 4000/img.height);
      var c = document.createElement('canvas');
      c.width = Math.round(img.width*k); c.height = Math.round(img.height*k);
      var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(img,0,0,c.width,c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.9).split(',')[1]);
    };
    img.onerror = function(){ URL.revokeObjectURL(url); rej(new Error('사진 파일이 아니거나 열 수 없어요.')); };
    img.src = url;
  });
}
function msg(text, kind){
  var e = $('cap-msg'); e.textContent = text || '';
  e.style.color = kind === 'error' ? '#dc2626' : (kind === 'success' ? '#15803d' : '#475569');
}
async function read(files){
  files = Array.prototype.slice.call(files||[]).filter(function(f){ return /^image\//.test(f.type) || /\.(png|jpe?g|webp|heic)$/i.test(f.name||''); });
  if (!files.length) { msg('사진(캡처)을 골라주세요.', 'error'); return; }
  if (busy) { msg('지금 읽는 중이에요. 끝나면 다시 올려주세요.', 'error'); return; }
  busy = true;
  var found = 0, errs = [];
  for (var i = 0; i < files.length; i++) {
    msg('🤖 캡처 읽는 중… '+(i+1)+' / '+files.length+'장 (한 장에 10~40초)');
    try {
      var b64 = await shrink(files[i]);
      var r = await fetch(SU, { method:'POST', body: JSON.stringify({ action:'aiReadStudents', mimeType:'image/jpeg', fileData:b64,
        classes:(allClasses||[]).map(function(c){ return c.name; }), schools:SCHOOL_LIST }) }).then(function(r){ return r.json(); });
      if (!r || !r.success) throw new Error(r && r.error === 'unknown action' ? 'Apps Script에 새 Code.gs가 아직 배포되지 않았어요 (배포할 때 "새 버전" 선택).' : (r && (r.msg||r.error)) || '읽기 실패');
      (r.students||[]).forEach(function(s){ add(s); found++; });
    } catch(e) { errs.push((i+1)+'번째 사진: '+(e.message||e)); }
  }
  busy = false;
  render();
  if (errs.length) msg((found ? found+'명을 읽었어요. ' : '')+errs.join(' / '), 'error');
  else if (!found) msg('캡처에서 학생 이름이나 번호를 찾지 못했어요. 글자가 잘 보이게 다시 캡처해주세요.', 'error');
  else msg('✅ '+found+'명을 읽었어요. 아래에서 번호를 캡처와 비교해보고 등록을 눌러주세요.', 'success');
}
function add(s){
  var r = { name:String(s.name||'').trim(), sp:dash(s.studentPhone), pp:dash(s.parentPhone), school:String(s.school||'').trim(),
    grade:(String(s.grade||'').match(/[1-3]/)||[''])[0], gender:/^여/.test(s.gender||'')?'여':(/^남/.test(s.gender||'')?'남':''),
    classId:classIdOf(s.className), seenClass:String(s.className||'').trim(), unknown:dash(s.unknownPhone), on:true, done:false, note:'' };
  // 누구 번호인지 안 적힌 번호는 학부모 칸에 두고 표시(⇄ 로 바꿀 수 있음)
  if (r.unknown && !r.pp && digits(r.unknown) !== digits(r.sp)) { r.pp = r.unknown; r.guess = true; }
  // 같은 학생이 캡처 두 장에 나뉘어 있으면 한 줄로 합침(번호가 서로 다르면 다른 학생으로 봄)
  var same = rows.filter(function(x){
    if (x.done || norm(x.name) !== norm(r.name) || !r.name) return false;
    var clash = function(a,b){ return digits(a) && digits(b) && digits(a) !== digits(b); };
    return !clash(x.sp,r.sp) && !clash(x.pp,r.pp);
  })[0];
  if (same) { ['sp','pp','school','grade','gender','classId','seenClass'].forEach(function(k){ if (!same[k]) { same[k] = r[k]; if (k === 'pp' && r.guess) same.guess = true; } }); return; }
  r.key = ++seq;
  rows.push(r);
}

/* ---------- 확인 표 ---------- */
// 등록을 막는 문제는 stop, 알려만 주는 것은 warn
function check(r){
  var stop = [], warn = [];
  if (r.done) return { stop:stop, warn:warn };
  var ex = existing(r.sp);
  if (ex) { stop.push('이미 등록된 번호예요 ('+(ex.name||'이름 없음')+')'); return { stop:stop, warn:warn, exists:true }; }
  if (!r.name) stop.push('이름이 비어 있어요');
  if (!digits(r.sp)) stop.push('학생 번호가 없어요 (로그인 아이디라서 꼭 필요)');
  else if (!isMobile(r.sp)) stop.push('학생 번호 자릿수를 확인해주세요');
  if (!digits(r.pp)) warn.push('학부모 번호가 없어요');
  else if (!isMobile(r.pp)) stop.push('학부모 번호 자릿수를 확인해주세요');
  if (digits(r.sp) && digits(r.sp) === digits(r.pp)) stop.push('학생과 학부모 번호가 같아요');
  if (digits(r.sp) && rows.some(function(x){ return x !== r && !x.done && x.on && digits(x.sp) === digits(r.sp); })) stop.push('이 표에 같은 학생 번호가 또 있어요');
  if (r.guess) warn.push('누구 번호인지 안 적혀 있어서 학부모 칸에 넣었어요 (⇄ 로 바꾸기)');
  if (r.name && (allStudents||[]).some(function(s){ return norm(s.name) === norm(r.name); })) warn.push('같은 이름의 학생이 이미 있어요');
  if (!r.classId) warn.push(r.seenClass ? '캡처의 반 "'+r.seenClass+'"와 맞는 반이 없어요. 골라주세요' : '반이 비어 있어요');
  return { stop:stop, warn:warn };
}
function statusHtml(r){
  if (r.done) return '<span style="color:#15803d;">✅ 등록됨</span>'+(r.note?'<br><span style="color:#dc2626;">⚠ '+escHtml(r.note)+'</span>':'');
  var c = check(r);
  return c.stop.map(function(t){ return '<span style="color:#dc2626;">⛔ '+escHtml(t)+'</span>'; })
    .concat(c.warn.map(function(t){ return '<span style="color:#b45309;">⚠ '+escHtml(t)+'</span>'; }))
    .concat(r.note ? ['<span style="color:#dc2626;">⛔ '+escHtml(r.note)+'</span>'] : []).join('<br>')
    || '<span style="color:#15803d;">등록할 수 있어요</span>';
}
function classOpts(v){
  return '<option value="">— 반 선택 —</option>'+(allClasses||[]).map(function(c){ return '<option value="'+escHtml(c.id)+'"'+(String(c.id)===String(v)?' selected':'')+'>'+escHtml(c.name)+'</option>'; }).join('');
}
function opts(list, v, label){ return '<option value="">'+label+'</option>'+list.map(function(x){ return '<option'+(x===v?' selected':'')+'>'+x+'</option>'; }).join(''); }
function render(){
  $('cap-result').style.display = rows.length ? 'block' : 'none';
  $('cap-all-class').innerHTML = '<option value="">반 한번에 정하기…</option>'+(allClasses||[]).map(function(c){ return '<option value="'+escHtml(c.id)+'">'+escHtml(c.name)+'</option>'; }).join('');
  $('cap-rows').innerHTML = rows.map(function(r){
    var dis = r.done ? ' disabled' : '';
    var f = function(k, label, html){ return '<label class="cap-f"><span>'+label+'</span>'+html+'</label>'; };
    var inp = function(k, type){ return '<input data-k="'+k+'" type="'+type+'" value="'+escHtml(r[k])+'"'+dis+'>'; };
    return '<div class="cap-row" data-key="'+r.key+'"'+(r.done?' style="background:#f0fdf4;"':'')+'>'
      +'<div class="cap-head"><label><input type="checkbox" data-k="on"'+(r.on?' checked':'')+dis+'> 등록</label>'
      +'<span><button type="button" data-act="swap"'+dis+'>⇄ 번호 바꾸기</button> <button type="button" data-act="del">✕ 빼기</button></span></div>'
      +'<div class="cap-grid">'
      +f('name','학생 이름',inp('name','text'))+f('sp','학생 번호',inp('sp','tel'))+f('pp','학부모 번호',inp('pp','tel'))
      +f('classId','반','<select data-k="classId"'+dis+'>'+classOpts(r.classId)+'</select>')
      +f('school','학교','<select data-k="school"'+dis+'>'+schoolOptions(r.school)+'</select>')
      +f('grade','학년','<select data-k="grade"'+dis+'>'+opts(['1','2','3'],r.grade,'선택')+'</select>')
      +f('gender','성별','<select data-k="gender"'+dis+'>'+opts(['남','여'],r.gender,'선택')+'</select>')
      +'</div><div class="cap-st"></div></div>';
  }).join('');
  refresh();
}
// 입력칸은 그대로 두고 안내 글과 버튼 숫자만 다시 그림(치는 도중에 커서가 튀지 않게)
function refresh(){
  rows.forEach(function(r){ var e = document.querySelector('.cap-row[data-key="'+r.key+'"] .cap-st'); if (e) e.innerHTML = statusHtml(r); });
  var n = ready().length;
  $('cap-save').textContent = n ? '✅ '+n+'명 등록하기' : '등록할 수 있는 학생이 없어요';
  $('cap-save').disabled = !n || busy;
}
function ready(){ return rows.filter(function(r){ return r.on && !r.done && !check(r).stop.length; }); }
function rowOf(el){ var b = el.closest('.cap-row'); return b && rows.filter(function(r){ return String(r.key) === b.getAttribute('data-key'); })[0]; }

async function save(){
  var list = ready();
  if (!list.length || busy) return;
  var skipped = rows.filter(function(r){ return r.on && !r.done && list.indexOf(r) < 0; }).length;
  if (!confirm(list.length+'명을 등록할까요?\n\n'+list.map(function(r){ return r.name+' · '+r.sp+' · 학부모 '+(r.pp||'없음')+' · '+(classNameOf(r.classId)||'미배정'); }).join('\n')
    +(skipped ? '\n\n(⛔ 표시된 '+skipped+'명은 빼고 등록해요)' : ''))) return;
  busy = true; refresh();
  var ok = 0, bad = 0;
  // 로그인 계정을 만드는 창구가 하나라서 반드시 한 명씩 차례로
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    msg('등록하는 중… '+(i+1)+' / '+list.length+' ('+r.name+')');
    var d = await callAddDetailed(saveFormat(r.sp), r.pp ? saveFormat(r.pp) : '', '123456', r.name, r.school, r.grade, r.gender, r.classId);
    if (d && d.success) { r.done = true; ok++; r.note = (d.warnings||[]).join(' '); }
    else { bad++; r.note = '등록 실패: '+((d && d.msg) || '알 수 없는 오류'); }
  }
  busy = false;
  await loadStu();
  render();
  msg('등록 완료 '+ok+'명'+(bad ? ', 실패 '+bad+'명 (아래 빨간 글 확인)' : '')+(ok ? ' · 초기 비밀번호는 123456' : ''), bad ? 'error' : 'success');
}

/* ---------- 휴대폰 연락처(.vcf) ---------- */
function vEsc(v){ return String(v||'').replace(/\\/g,'\\\\').replace(/\r?\n/g,' ').replace(/([;,])/g,'\\$1'); }
function vcard(list){
  var out = [], seen = {};
  list.forEach(function(s){
    var cls = s.className ? ' ('+s.className+')' : '';
    [[s.sp,''],[s.pp,' 학부모']].forEach(function(x){
      var num = dash(x[0]), nm = vEsc((s.name||'이름없음')+x[1]+cls);
      if (!isMobile(num) || seen[nm+num]) return;
      seen[nm+num] = 1;
      out.push(['BEGIN:VCARD','VERSION:3.0','N:'+nm+';;;;','FN:'+nm,'TEL;TYPE=CELL:'+num,'ORG:'+vEsc('김민관 수학'),'END:VCARD'].join('\r\n'));
    });
  });
  return out;
}
function saveContacts(list){
  var cards = vcard(list);
  if (!cards.length) { alert('저장할 전화번호가 없어요.'); return; }
  if (!confirm('연락처 '+cards.length+'개를 파일로 받을까요?\n\n폰에서 받은 파일을 누르면 연락처에 한꺼번에 들어가요.\n이미 저장한 학생을 또 받으면 연락처가 두 개씩 생길 수 있어요.')) return;
  var a = document.createElement('a'), url = URL.createObjectURL(new Blob([cards.join('\r\n')+'\r\n'], { type:'text/vcard;charset=utf-8' }));
  a.href = url; a.download = 'students_'+new Date().toLocaleDateString('sv-SE')+'.vcf';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 60000);
}
// 표에서: 체크된 줄 전부 (학생 번호가 없어 등록은 못 해도 연락처 저장은 가능)
function contactsFromRows(){
  saveContacts(rows.filter(function(r){ return r.on; }).map(function(r){ return { name:r.name, sp:r.sp, pp:r.pp, className:classNameOf(r.classId)||r.seenClass }; }));
}
// 학생 목록에서: 체크한 학생만
function contactsFromList(){
  saveContacts((allStudents||[]).filter(function(s){ return stuSelected[s.id]; }).map(function(s){ return { name:s.name, sp:s.id, pp:s.parentPhone, className:classNameOf(s.classId) }; }));
}

/* ---------- 연결 ---------- */
function init(){
  var box = $('cap-rows'); if (!box) return;
  $('cap-file').addEventListener('change', function(){ var f = Array.prototype.slice.call(this.files); this.value = ''; read(f); });
  var onEdit = function(e){
    var r = rowOf(e.target), k = e.target.getAttribute('data-k'); if (!r || !k) return;
    r[k] = k === 'on' ? e.target.checked : e.target.value.trim();
    if (k === 'pp' || k === 'sp') r.guess = false;
    r.note = ''; refresh();
  };
  box.addEventListener('input', onEdit); box.addEventListener('change', onEdit);
  box.addEventListener('click', function(e){
    var act = e.target.getAttribute('data-act'), r = act && rowOf(e.target); if (!r || busy) return;
    if (act === 'swap') { var t = r.sp; r.sp = r.pp; r.pp = t; r.guess = false; }
    if (act === 'del') rows.splice(rows.indexOf(r), 1);
    render();
  });
  $('cap-all-class').addEventListener('change', function(){ var v = this.value; if (!v || busy) return; rows.forEach(function(r){ if (!r.done) r.classId = v; }); render(); });
  $('cap-save').addEventListener('click', save);
  $('cap-vcf').addEventListener('click', contactsFromRows);
  $('cap-clear').addEventListener('click', function(){ if (busy) return; if (rows.some(function(r){ return !r.done; }) && !confirm('읽은 명단을 비울까요? (이미 등록한 학생은 그대로 있어요)')) return; rows = []; render(); msg(''); });
  // PC: 캡처한 뒤 학생 관리 화면에서 Ctrl+V
  document.addEventListener('paste', function(e){
    if (!$('page-students').classList.contains('active')) return;
    var f = Array.prototype.filter.call((e.clipboardData && e.clipboardData.files)||[], function(x){ return /^image\//.test(x.type); });
    if (f.length) { e.preventDefault(); read(f); }
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
window.mkCapture = { contactsFromList:contactsFromList, _vcard:vcard };
})();
