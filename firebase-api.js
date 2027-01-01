/* ============================================================
   firebase-api.js — 김민관 수학 홈페이지 백엔드 (Firebase Firestore)
   기존 Apps Script(script.google.com) 요청을 가로채서 Firestore로 처리.
   파일 업로드(uploadFile)만 기존 Apps Script로 통과시킴 (Google Drive 저장).
   ============================================================ */
(function(){
'use strict';

// Code.gs(파일 업로드/알림톡 발송)를 외부에서 직접 호출 못 하도록 확인하는 앱 전용 토큰.
// 완벽한 비밀은 아니지만(소스 보면 보임), 아무나 URL만 알아내서 막 호출하는 걸 막는 최소 방어선.
var APP_SHARED_TOKEN = 'mkmath-2026-app-a91f3c';

var firebaseConfig = {
  apiKey: "AIzaSyCJR-nKFY9qNxMma-dj_7x3FB1BwEDzkRY",
  authDomain: "mkmath-54f5d.firebaseapp.com",
  projectId: "mkmath-54f5d",
  storageBucket: "mkmath-54f5d.firebasestorage.app",
  messagingSenderId: "238083527582",
  appId: "1:238083527582:web:bdcc88f52ccaae85563c8f"
};

/* ---------- 큰 도구 파일은 쓸 때만 받기 (2026-11-30) ----------
   엑셀(xlsx 약 950KB)·PDF 워터마크(pdf-lib 약 525KB)·PDF 읽기(pdf.js 약 320KB)를
   예전엔 페이지 맨 위에서 먼저 받느라 와이파이가 약하면 화면이 한참 안 떴음.
   이제 버튼을 눌렀을 때 await mkLoadLib('xlsx'|'pdflib'|'pdfjs')로 그때 한 번만 받음. */
var MK_LIBS = {
  xlsx:   { url: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js', ready: function(){ return !!window.XLSX; } },
  pdflib: { url: 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js', ready: function(){ return !!window.PDFLib; } },
  pdfjs:  { url: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', ready: function(){ return !!window.pdfjsLib; },
            after: function(){ window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; } }
};
var _mkLibPromises = {};
window.mkLoadLib = function(name){
  var lib = MK_LIBS[name];
  if (!lib) return Promise.reject(new Error('알 수 없는 도구: ' + name));
  if (lib.ready()) { if (lib.after && !lib._done) { lib.after(); lib._done = true; } return Promise.resolve(); }
  if (_mkLibPromises[name]) return _mkLibPromises[name];
  _mkLibPromises[name] = new Promise(function(res, rej){
    var s = document.createElement('script');
    s.src = lib.url;
    s.onload = function(){ if (lib.after) { lib.after(); lib._done = true; } res(); };
    s.onerror = function(){ delete _mkLibPromises[name]; rej(new Error('도구 파일을 받지 못했어요. 인터넷 연결을 확인하고 다시 눌러주세요.')); };
    (document.head || document.documentElement).appendChild(s);
  });
  return _mkLibPromises[name];
};

/* ---------- Firebase SDK 동적 로드 ---------- */
var _dbReady = new Promise(function(resolve, reject){
  function loadScript(src){
    return new Promise(function(res, rej){
      var s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = rej;
      (document.head || document.documentElement).appendChild(s);
    });
  }
  // 3개를 동시에 내려받되 실행 순서(app → firestore → auth)는 지킴 (2026-11-30, 와이파이에서 느린 문제)
  // 동적으로 넣은 script는 기본이 async라 순서가 뒤섞이므로 async=false를 꼭 둬야 함 — 빼지 말 것.
  function loadOrdered(src){
    return new Promise(function(res, rej){
      var s = document.createElement('script');
      s.src = src; s.async = false; s.onload = res; s.onerror = rej;
      (document.head || document.documentElement).appendChild(s);
    });
  }
  Promise.all([
    loadOrdered('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js'),
    loadOrdered('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js'),
    loadOrdered('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js')
  ])
    .then(function(){
      firebase.initializeApp(firebaseConfig);
      // 브라우저에 저장된 로그인 정보(구글 인증 세션)가 완전히 확인될 때까지 대기.
      // 이걸 안 기다리면 페이지 이동 직후 요청이 "로그인 안 된 상태"로 나가서 권한 오류가 남.
      var unsub = firebase.auth().onAuthStateChanged(function(){
        unsub();
        resolve(firebase.firestore());
      });
    })
    .catch(reject);
});

/* ---------- 읽기를 바로바로 (2026-12-26) ----------
   예전엔 탭을 누를 때마다 같은 목록을 서버에서 처음부터 다시 받아서 0.5~2초씩 걸렸음.
   이제 한 번 읽은 조회는 실시간 구독(onSnapshot)으로 붙잡아 두고, 다음부터는 서버를 안 기다리고 바로 돌려줌.
   다른 기기에서 바뀐 것도 구독으로 들어오므로 옛날 값이 아님(시간으로 버티는 캐시가 아님).
   ⚠ 규칙: ①서버와 맞춰진 상태(fromCache=false)일 때만 씀 ②화면이 60초 넘게 가려졌다 돌아오면(폰이 연결을 얼림) 전부 버리고 새로 읽음
   ③get으로 시작하는 조회 액션에만 씀 — 저장하는 액션은 항상 진짜 db로 서버 값을 확인함. */
var LIVE = new Map();
var LIVE_MAX = 150, LIVE_MAX_AGE = 10*60*1000;
function liveDrop(key){ var e = LIVE.get(key); if (e) { LIVE.delete(key); if (e.unsub) e.unsub(); } }
function liveDropAll(){ Array.from(LIVE.keys()).forEach(function(k){ if (LIVE.get(k).snap) liveDrop(k); }); }
function liveFresh(e){ return !!(e && e.snap && e.ok && Date.now()-e.at < LIVE_MAX_AGE); }
function liveGet(key, ref, coll, ids){
  var e = LIVE.get(key);
  if (e) {
    if (!e.snap) return e.p; // 같은 조회가 이미 가는 중이면 같이 기다림
    if (liveFresh(e)) { LIVE.delete(key); LIVE.set(key, e); return Promise.resolve(e.snap); }
    liveDrop(key);
  }
  e = { coll:coll, ids:ids||null, snap:null, ok:false, map:null, at:Date.now(), unsub:null };
  LIVE.set(key, e);
  e.p = new Promise(function(res, rej){
    var done = false;
    // 6초 안에 서버와 못 맞추면 구독을 버리고 예전 방식(get) 그대로 처리 — 오프라인일 때 영영 안 끝나는 것 방지
    var t = setTimeout(function(){ if (done) return; done = true; if (LIVE.get(key) === e) liveDrop(key); else if (e.unsub) e.unsub(); ref.get().then(res, rej); }, 6000);
    e.unsub = ref.onSnapshot({ includeMetadataChanges:true }, function(s){
      e.ok = !s.metadata.fromCache;
      if (!e.ok) return;
      e.snap = s; e.map = null;
      if (!done) { done = true; clearTimeout(t); res(s); }
    }, function(err){
      if (LIVE.get(key) === e) LIVE.delete(key);
      if (!done) { done = true; clearTimeout(t); rej(err); }
    });
  });
  // 너무 많이 붙잡지 않게 오래 안 쓴 것부터 정리
  if (LIVE.size > LIVE_MAX) {
    var ks = Array.from(LIVE.keys());
    for (var i=0; i<ks.length && LIVE.size > LIVE_MAX; i++) if (LIVE.get(ks[i]).snap) liveDrop(ks[i]);
  }
  return e.p;
}
// 이미 붙잡아 둔 조회 안에 그 문서가 있으면 그걸 씀. 없으면 null
function liveFindDoc(coll, id){
  var hit = null;
  LIVE.forEach(function(e){
    if (hit || e.coll !== coll || !liveFresh(e)) return;
    if (!e.map) { e.map = {}; if (e.snap.docs) e.snap.docs.forEach(function(d){ e.map[d.id] = d; }); else e.map[e.snap.id] = e.snap; }
    if (Object.prototype.hasOwnProperty.call(e.map, id)) hit = e.map[id];
    else if (e.ids && e.ids.indexOf(id) >= 0) hit = { id:id, exists:false, data:function(){ return undefined; } };
  });
  return hit;
}
// 문서를 하나씩 수십 번 묻던 것을 30개씩 묶어서 한 번에 물어봄 (이 컬렉션들만 — 규칙이 목록 조회를 허용함)
var LIVE_BATCH = { sessions:1, exams:1, homeworks:1, classes:1, students:1 };
var liveWait = {};
function liveDoc(db, coll, id){
  id = String(id);
  var hit = liveFindDoc(coll, id);
  if (hit) return Promise.resolve(hit);
  var one = function(x){ return liveGet(coll+'/'+x, db.collection(coll).doc(x), coll, [x]); };
  if (!LIVE_BATCH[coll]) return one(id);
  if (!liveWait[coll]) {
    liveWait[coll] = {};
    Promise.resolve().then(function(){
      var w = liveWait[coll]; delete liveWait[coll];
      var ids = Object.keys(w).sort();
      if (ids.length === 1) { one(ids[0]).then(w[ids[0]].res, w[ids[0]].rej); return; }
      for (var i=0; i<ids.length; i+=30) (function(part){
        liveGet(coll+'|in|'+part.join(','), db.collection(coll).where(firebase.firestore.FieldPath.documentId(), 'in', part), coll, part).then(function(snap){
          var m = {}; snap.docs.forEach(function(d){ m[d.id] = d; });
          part.forEach(function(x){ w[x].res(m[x] || { id:x, exists:false, data:function(){ return undefined; } }); });
        }, function(){ part.forEach(function(x){ one(x).then(w[x].res, w[x].rej); }); }); // 묶음이 거부되면 하나씩
      })(ids.slice(i, i+30));
    });
  }
  var w = liveWait[coll];
  if (!w[id]) { w[id] = {}; w[id].p = new Promise(function(a, b){ w[id].res = a; w[id].rej = b; }); }
  return w[id].p;
}
function makeLiveDb(db){
  function q(raw, key, coll){
    return {
      where: function(a,b,c){ return q(raw.where(a,b,c), key+'|w'+JSON.stringify([a,b,c]), coll); },
      orderBy: function(a,b){ return q(raw.orderBy(a, b||'asc'), key+'|o'+a+(b||''), coll); },
      limit: function(n){ return q(raw.limit(n), key+'|l'+n, coll); },
      get: function(){ return liveGet(key, raw, coll); }
    };
  }
  return { collection: function(name){
    var raw = db.collection(name), o = q(raw, name, name);
    o.doc = function(id){
      var ref = raw.doc(id);
      return { id:ref.id, get:function(){ return liveDoc(db, name, ref.id); },
        set:ref.set.bind(ref), update:ref.update.bind(ref), 'delete':ref['delete'].bind(ref) };
    };
    return o;
  } };
}
/* 여러 건을 한꺼번에 저장할 때(선택 30명 처리 등) 묶어서 한 번에 보냄 — 예전엔 한 건씩 줄을 서서 30건에 3~4초 걸렸음.
   첫 저장은 바로 보내고, 그게 가는 동안 들어온 저장들을 모아 다음 한 번에 보냄(순서는 그대로).
   묶음이 거부되면(그중 하나라도 권한이 없거나 문서가 없으면) 하나씩 다시 보내서 되는 것은 저장되게 함. */
function groupWrites(){
  var P = firebase.firestore.DocumentReference.prototype, raw = {}, wait = [], busy = false, planned = false;
  function one(j){ return raw[j.m].apply(j.ref, j.args); }
  function send(jobs){
    if (jobs.length === 1) return one(jobs[0]).then(jobs[0].res, jobs[0].rej);
    var b = jobs[0].ref.firestore.batch();
    try { jobs.forEach(function(j){ b[j.m].apply(b, [j.ref].concat(j.args)); }); }
    catch(e) { return Promise.all(jobs.map(function(j){ return new Promise(function(r){ r(one(j)); }).then(j.res, j.rej); })); }
    return b.commit().then(function(){ jobs.forEach(function(j){ j.res(); }); }, function(){
      return Promise.all(jobs.map(function(j){ return one(j).then(j.res, j.rej); }));
    });
  }
  function flush(){
    planned = false;
    if (busy || !wait.length) return;
    busy = true;
    var next = function(){ busy = false; flush(); };
    send(wait.splice(0, 400)).then(next, next);
  }
  ['set','update','delete'].forEach(function(m){
    raw[m] = P[m];
    P[m] = function(){
      var j = { ref:this, m:m, args:[].slice.call(arguments) };
      var p = new Promise(function(a, b){ j.res = a; j.rej = b; });
      wait.push(j);
      if (!planned) { planned = true; Promise.resolve().then(flush); }
      return p;
    };
  });
  // 화면을 떠날 때 아직 안 보낸 게 있으면 기다리지 않고 바로 보냄
  window.addEventListener('pagehide', function(){ if (wait.length) send(wait.splice(0)); });
}
_dbReady.then(groupWrites).catch(function(){});

var _hiddenAt = 0;
document.addEventListener('visibilitychange', function(){
  if (document.visibilityState === 'hidden') { _hiddenAt = Date.now(); return; }
  if (_hiddenAt && Date.now()-_hiddenAt > 60000) liveDropAll();
  _hiddenAt = 0;
}, true);
window.addEventListener('pageshow', function(ev){ if (ev.persisted) liveDropAll(); });
window.addEventListener('online', liveDropAll);
var _liveReady = _dbReady.then(function(db){
  var uid;
  firebase.auth().onAuthStateChanged(function(u){ var n = u ? u.uid : ''; if (uid !== undefined && uid !== n) liveDropAll(); uid = n; });
  return makeLiveDb(db);
});
_liveReady.catch(function(){});
function isReadAction(a){ return /^get/.test(a) && a !== 'getHwVideo'; }
// 화면이 곧 쓸 조회를 미리 보내 둠(결과는 위 구독에 남아서 나중에 물으면 바로 나옴)
window.mkWarm = function(list){
  _liveReady.then(function(ldb){
    list.forEach(function(x){ try { api[x[0]](ldb, x[1]||{}).catch(function(){}); } catch(e) {} });
  }).catch(function(){});
};
window.mkLiveReady = _liveReady;

var AUTH_DOMAIN_SUFFIX = '@mkmath.local';
function toAuthEmail(loginId){ return loginId + AUTH_DOMAIN_SUFFIX; }
// 하이픈 없는 번호 → 하이픈 있는 번호 변환 (010-XXXX-XXXX)
function addPhoneDashes(id){
  var d = id.replace(/[-\s]/g,'');
  if(/^\d{11}$/.test(d)) return d.slice(0,3)+'-'+d.slice(3,7)+'-'+d.slice(7);
  if(/^\d{10}$/.test(d)) return d.slice(0,3)+'-'+d.slice(3,6)+'-'+d.slice(6);
  return id;
}
// Firebase 로그인은 비밀번호 6자 이상이 필요함. 짧은 비번(예: 1234)은 뒤에 0을 채워서 맞춤.
function toAuthPassword(pw){
  pw = String(pw);
  while (pw.length < 6) pw += '0';
  return pw;
}

/* ---------- 유틸 ---------- */
function nowStr(){
  var d = new Date();
  function p(n){ return (n<10?'0':'')+n; }
  return d.getFullYear()+'.'+p(d.getMonth()+1)+'.'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());
}
function genId(prefix){ return prefix + '_' + Date.now() + '_' + Math.floor(Math.random()*1000); }
function localDateStr(d){ var dt=d||new Date(); return dt.getFullYear()+'-'+String(dt.getMonth()+1).padStart(2,'0')+'-'+String(dt.getDate()).padStart(2,'0'); }
// 미니게임 주간 순위 기준: 월요일 시작 주 (월요일 날짜를 그 주의 키로 사용)
function weekKeyOf(d){
  var dt=new Date(d||new Date());
  var day=dt.getDay();
  var diff=(day===0?-6:1-day);
  var mon=new Date(dt); mon.setDate(dt.getDate()+diff);
  return localDateStr(mon);
}
function docsToArr(snap){
  var arr = [];
  snap.forEach(function(doc){ var d = doc.data(); d._docId = doc.id; arr.push(d); });
  return arr;
}

// 차시 삭제는 문서를 실제로 지우지 않고 deleted:true 표시만 남김(= 그 차시의 성적/출결 기록이
// 누적성적표·학생 상세 이력에서 차시 이름·날짜와 함께 계속 보이게 하려고). 그래서 "차시 목록"을
// 만드는 조회는 전부 이 함수로 걸러야 함 — 안 거르면 지운 차시가 화면·자동알림에 계속 등장함.
// 이력 화면 정렬(오래된 차시가 먼저). 지운 차시와 새 차시의 번호가 겹칠 수 있어서 번호가 아니라 날짜로 먼저 비교
function bySessionDate(a, b){
  var x = String(a.date||''), y = String(b.date||'');
  return x !== y ? (x < y ? -1 : 1) : (Number(a.sessionNum)||0) - (Number(b.sessionNum)||0);
}
function liveSessions(arr){
  return arr.filter(function(s){ return s && s.deleted !== true; });
}

// 활동 로그 (핵심 활동만 기록 — 페이지뷰 전체가 아니라 로그인/제출/신청 등 의미있는 행동만)
function logActivity(db, actorId, actorName, actorRole, message, code){
  var id = genId('log');
  db.collection('activity_logs').doc(id).set({
    id:id, actorId:String(actorId||''), actorName:actorName||'', actorRole:actorRole||'',
    message:message||'', code:code||'', createdAt:nowStr()
  }).catch(function(){});
}

/* ---------- API 구현 ---------- */
var api = {};

/* === 로그인 / 학생 === */
function fetchProfileAfterAuth(db, loginId, known){
  return (known ? Promise.resolve(known) : db.collection('students').doc(loginId).get()).then(function(doc){
    if (!doc.exists) return { success:false };
    var u = doc.data();
    if (u.active === false) return { success:false, msg:'비활성화된 계정입니다. 선생님께 문의해주세요.' };
    var role = u.role || 'student';
    var result = { success:true, role:role, name:u.name || u.id, classId:'', className:'', studentId:loginId };
    if (role === 'student' && u.classId) {
      result.classId = String(u.classId);
      return db.collection('classes').doc(String(u.classId)).get().then(function(c){
        if (c.exists) result.className = c.data().name || '';
        return result;
      });
    }
    return result;
  });
}

api.login = function(db, p){
  var loginId = String(p.id);
  var password = String(p.password);
  var auth = firebase.auth();

  // 하이픈 제거 버전, 하이픈 추가 버전 미리 계산
  var stripped = loginId.replace(/[-\s]/g,'');
  var dashed = addPhoneDashes(stripped);

  // Auth 시도 후보: 입력값, 하이픈 추가, 하이픈 제거 (중복 제거)
  var authIds = [loginId];
  if (dashed !== loginId) authIds.push(dashed);
  if (stripped !== loginId) authIds.push(stripped);

  // Firestore 조회 후보: 같은 목록
  var fsIds = authIds.slice();

  // 성공한 authId를 기준으로 Firestore 조회 (보안규칙: 본인 ID 문서만 읽기 가능)
  var afterSignIn = function(authId){
    var docIds = [authId];
    var altDashed = addPhoneDashes(authId.replace(/[-\s]/g,''));
    if (altDashed !== authId) docIds.push(altDashed);
    var altStripped = authId.replace(/[-\s]/g,'');
    if (altStripped !== authId) docIds.push(altStripped);

    // 학부모 번호로 로그인한 경우: 저장된 학부모번호 형식(하이픈 유무)이 달라도 찾도록 여러 형식으로 조회
    var parentCands = [];
    [authId, addPhoneDashes(authId.replace(/[-\s]/g,'')), authId.replace(/[-\s]/g,'')].forEach(function(c){
      if (c && parentCands.indexOf(c) < 0) parentCands.push(c);
    });
    var tryParent = function(j){
      if (j >= parentCands.length) return { success:false };
      // 형제자매가 같은 학부모 번호를 쓸 수 있어서 limit(1) 대신 전체를 받아와야 함 —
      // 그중 한 명만 비활성화(active:false)돼도 그 문서가 먼저 걸리면 다른 활성 자녀가 있는데도
      // 로그인 자체가 막혀버리는 버그가 있었음(2026-09-14 발견). 활성 계정이 하나라도 있으면 그걸 씀.
      return db.collection('students').where('parentPhone','==',parentCands[j]).get().then(function(snap){
        if (snap.empty) return tryParent(j+1);
        var activeDoc = snap.docs.find(function(d){ return d.data().active !== false; });
        if (!activeDoc) return { success:false, msg:'비활성화된 계정입니다. 선생님께 문의해주세요.' };
        var u = activeDoc.data(); var sid = activeDoc.id;
        var res = { success:true, role:'student', name:u.name||sid, classId:'', className:'', studentId:sid };
        if (!u.classId) return res;
        res.classId = String(u.classId);
        return db.collection('classes').doc(res.classId).get().then(function(c){
          if (c.exists) res.className = c.data().name||'';
          return res;
        });
      }, function(){ return tryParent(j+1); });  // 권한거부 등도 다음 형식 시도
    };
    var tryStudentDoc = function(i){
      if (i >= docIds.length) return tryParent(0);
      return (i === 0 ? firstStu : db.collection('students').doc(docIds[i]).get()).then(function(doc){
        if (doc.exists) return fetchProfileAfterAuth(db, docIds[i], doc);
        return tryStudentDoc(i+1);
      }, function(){ return tryStudentDoc(i+1); });
    };
    // 조교 계정을 학생 계정보다 먼저 확인 — 같은 전화번호가 (예전) 학생 문서와 조교 문서 양쪽에
    // 다 있는 경우(예: 학생이었다가 조교로 채용된 경우) 조교로 로그인되어야 하는데 학생으로 잘못 뜨는 걸 방지.
    var tryAssistantDoc = function(j){
      if (j >= docIds.length) return tryStudentDoc(0);
      return db.collection('assistants').doc(docIds[j]).get().then(function(doc){
        if (!doc.exists) return tryAssistantDoc(j+1);
        var a = doc.data();
        if (a.active === false) return { success:false, msg:'비활성화된 계정입니다. 선생님께 문의해주세요.' };
        return { success:true, role:'assistant', name:a.name||a.id, classId:'', className:'', studentId:a.id, studentIds:a.studentIds||[] };
      }, function(){ return tryAssistantDoc(j+1); });
    };
    // 학생 문서를 미리 같이 물어둠(대부분 학생이라 기다리는 시간이 절반으로 줄어듦) — 조교 우선 순서는 그대로
    var firstStu = db.collection('students').doc(docIds[0]).get();
    firstStu.catch(function(){});
    return tryAssistantDoc(0);
  };

  var tryAuth = function(i){
    if (i >= authIds.length) return Promise.resolve({ success:false });
    return auth.signInWithEmailAndPassword(toAuthEmail(authIds[i]), toAuthPassword(password))
      .then(function(){
        return afterSignIn(authIds[i]).then(function(res){
          // 로그인은 입력 형식(하이픈 유무)을 이것저것 다 시도해서 성공하지만, 실제로 Auth 인증에 성공한
          // 형식(authIds[i])을 클라이언트에 알려줘야 나중에 비밀번호 변경 같은 재인증이 똑같은 형식으로 될 수 있음.
          // 이걸 안 돌려주면(예전 버그) 학생이 하이픈 없이 로그인해도 로그인은 되는데, 나중에 비밀번호 변경 시
          // 클라이언트가 그냥 "입력했던 문자열"을 authId로 써버려서 실제 계정과 안 맞아 "현재 비밀번호 틀림"이 남.
          if (res && res.success) res.authId = authIds[i];
          return res;
        });
      }, function(){ return tryAuth(i+1); });
  };
  return tryAuth(0).then(function(res){
    if (res && res.success && (res.role==='student'||res.role==='assistant')) {
      logActivity(db, res.studentId||loginId, res.name, res.role, (res.name||loginId)+'님이 로그인했습니다.', 'LOGIN');
    }
    return res;
  });
};

api.addStudent = function(db, p){
  var sid = String(p.sid || p.studentPhone || '');
  if (!sid) return Promise.resolve({ success:false, msg:'아이디가 없습니다.' });
  var ref = db.collection('students').doc(sid);
  var pw = String(p.spw || '1234');
  return ref.get().then(function(doc){
    if (doc.exists) return { success:false, msg:'이미 존재하는 아이디입니다.' };
    return ref.set({
      id: sid, password: pw, role:'student',
      name: p.sname || '', parentPhone: p.parentPhone || '',
      school: p.school || '', grade: p.grade || '', gender: p.gender || '',
      classId: p.classId || '', active:true, createdAt: nowStr()
    }).then(function(){
      // 별도의 보조 앱으로 로그인 계정을 생성해서 현재(선생님) 로그인 세션이 끊기지 않게 함
      var secondary;
      try { secondary = firebase.app('mk-secondary'); }
      catch(e) { secondary = firebase.initializeApp(firebase.app().options, 'mk-secondary'); }
      var parentPhone = String(p.parentPhone || '');
      var warnings = [];
      // 번호 재사용(예전에 삭제된 학생/조교의 Auth 계정이 그대로 남아있는 경우) 등으로
      // 계정 생성이 실패하면, 예전엔 에러를 그냥 무시해서 "겉으로는 추가 성공"인데 실제로는
      // 방금 입력한 비밀번호로 로그인이 안 되는(예전 비밀번호가 그대로 남은) 학생이 조용히 생기는
      // 버그가 있었음(2026-09-14 발견) — 이제 충돌이 있으면 새 비밀번호로 실제 로그인되는지
      // 검증해서, 안 되면 화면에 경고를 띄워 선생님이 콘솔에서 정리하도록 함.
      var ensureAccount = function(email, pass, label){
        return secondary.auth().createUserWithEmailAndPassword(email, pass)
          .then(function(){ return secondary.auth().signOut(); })
          .catch(function(err){
            if (err && err.code === 'auth/email-already-in-use') {
              return secondary.auth().signInWithEmailAndPassword(email, pass)
                .then(function(){ return secondary.auth().signOut(); })
                .catch(function(){
                  warnings.push(label+' 계정이 이미 있는데 지금 입력한 비밀번호로 로그인이 안 돼요(예전 계정 충돌). Firebase 콘솔 Authentication에서 '+email+' 계정을 삭제 후 "계정 재발급"으로 다시 만들어주세요.');
                  return secondary.auth().signOut().catch(function(){});
                });
            }
            warnings.push(label+' 로그인 계정 생성 실패('+(err&&err.code||'')+')');
          });
      };
      return ensureAccount(toAuthEmail(sid), toAuthPassword(pw), '학생')
        .then(function(){
          // 학부모 전화번호가 있으면 별도 로그인 계정 생성 (초기 비번 123456)
          if (!parentPhone) return { success:true, warnings:warnings };
          return ensureAccount(toAuthEmail(parentPhone), toAuthPassword('123456'), '학부모')
            .then(function(){ return { success:true, warnings:warnings }; });
        });
    });
  });
};

api.getStudents = function(db){
  return db.collection('students').where('role','==','student').get().then(function(snap){
    var students = docsToArr(snap).map(function(r){
      return { id:String(r.id), studentPhone:String(r.id), parentPhone:r.parentPhone||'', name:r.name||'',
        school:r.school||'', grade:r.grade||'', gender:r.gender||'', classId:String(r.classId||''),
        active: r.active !== false, createdAt: r.createdAt||'' };
    });
    return { students: students };
  });
};

// 학부모 번호 → 자녀 아이디 목록을 parent_links에 맞춰둠 (2026-12-29). 보안 규칙이 "이 학부모의 자녀가 낸 시험인가"를
// 확인하는 데만 씀(틀린 문제 다시보기). 선생님이 관리 페이지를 열 때마다 실행되고, 바뀐 것만 저장함.
api.syncParentLinks = function(db){
  return Promise.all([ db.collection('students').get(), db.collection('parent_links').get() ]).then(function(r){
    var want = {}, have = {}, jobs = [];
    r[0].forEach(function(d){
      var s = d.data(), pp = String(s.parentPhone||'').trim();
      if (!pp || pp.indexOf('/') >= 0 || s.active === false) return;
      (want[pp] = want[pp] || []).push(d.id);
    });
    r[1].forEach(function(d){ have[d.id] = (d.data().ids||[]).join(); if (!want[d.id]) jobs.push(d.ref.delete()); });
    Object.keys(want).forEach(function(pp){ want[pp].sort(); if (have[pp] !== want[pp].join()) jobs.push(db.collection('parent_links').doc(pp).set({ ids:want[pp] })); });
    return Promise.all(jobs).then(function(){ return { success:true, changed:jobs.length }; });
  });
};
api.updateStudentInfo = function(db, p){
  var ref = db.collection('students').doc(String(p.id));
  var data = {};
  ['name','parentPhone','school','grade','gender'].forEach(function(k){ if (p[k] !== undefined) data[k] = p[k]; });
  return ref.update(data).then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

/* === 학생 전화번호(=문서 ID=로그인 아이디) 변경 (2026-10-17 추가) ===
   전화번호가 students 문서 ID 자체라서 필드 하나 고치는 식으로는 바꿀 수 없다.
   그래서 ①새 번호로 학생 문서를 복사 ②그 학생의 모든 기록(출결/성적/숙제/클리닉/질문/설문/
   응시/게임/채팅/퀴즈…)의 studentId와, 번호가 박혀 있는 문서 ID까지 전부 새 번호로 옮김
   ③새 번호로 로그인 계정 생성 ④옛 학생 문서 삭제 순서로 처리한다.
   옛 Firebase Auth 계정은 Admin SDK 없이 삭제가 불가능해서 고아로 남지만, students 문서가
   없으면 로그인 자체가 안 되므로 무해함(학생 삭제와 동일한 처리).
   ⚠ 아래 목록에서 컬렉션을 빼면 그 기록만 옛 번호에 남아 학생 화면에서 사라진다 — 새로
   studentId를 쓰는 컬렉션을 만들면 여기에도 반드시 추가할 것. */
var SID_MIGRATE = [
  { c:'attendance',       f:'studentId' }, // 문서ID: sessionId__studentId
  { c:'scores',           f:'studentId' }, // 문서ID: sessionId__studentId__examId
  { c:'hw_status',        f:'studentId' }, // 문서ID: sessionId__studentId__hwId
  { c:'material_views',   f:'studentId' }, // 문서ID: materialId__studentId
  { c:'survey_responses', f:'studentId' }, // 문서ID: surveyId__studentId
  { c:'exam_submissions', f:'studentId' }, // 문서ID: examId__studentId
  { c:'game_scores',      f:'studentId' }, // 문서ID: 날짜__studentId__임의값
  { c:'class_post_reads', f:'studentId' }, // 문서ID: postId__studentId
  { c:'student_signals',  f:'studentId' }, // 문서ID: studentId
  { c:'mandatory_clinic', f:'studentId' }, // 문서ID 임의 → 필드만 수정
  { c:'clinic_bookings',  f:'studentId' },
  { c:'qna',              f:'studentId' },
  { c:'chat_messages',    f:'studentId' },
  { c:'study_sessions',   f:'studentId', f2:'authId' }, // 공부모드 — 규칙이 authId로 본인 확인하므로 같이 바꿔야 함
  { c:'quiz_scores',      f:'id'        }  // 데일리 퀴즈 점수는 studentId가 아니라 id 필드에 아이디가 들어감
];

// 문서 ID 안에 옛 번호가 "__로 나뉜 한 조각"으로 들어있으면 그 조각만 새 번호로 바꿔준다.
// (부분 문자열 치환이 아님 — 010123과 0101234처럼 번호가 서로 포함 관계일 때 엉뚱한 문서를 만들지 않도록)
function sidSwapDocId(docId, oldId, newId){
  var parts = String(docId).split('__');
  var hit = false;
  var out = parts.map(function(seg){ if (seg === oldId) { hit = true; return newId; } return seg; });
  return hit ? out.join('__') : null;
}

api.changeStudentId = function(db, p){
  var oldId = String(p.id || '');
  var newId = String(p.newId || '').trim();
  var newPw = String(p.newpw || '123456');
  if (!oldId || !newId) return Promise.resolve({ success:false, msg:'번호가 비어 있습니다.' });
  if (oldId === newId) return Promise.resolve({ success:false, msg:'지금 번호와 같습니다.' });
  if (/[\/\s#?\[\]*]/.test(newId)) return Promise.resolve({ success:false, msg:'번호에 쓸 수 없는 문자가 있습니다.' });

  var warnings = [];
  var moved = {};
  var oldRef = db.collection('students').doc(oldId);
  var newRef = db.collection('students').doc(newId);

  return Promise.all([oldRef.get(), newRef.get()]).then(function(res){
    if (!res[0].exists) return { success:false, msg:'학생을 찾을 수 없습니다.' };
    if (res[1].exists) return { success:false, msg:'그 번호를 이미 쓰고 있는 사람이 있습니다.' };
    var data = res[0].data();
    data.id = newId;
    data.password = newPw;
    data.prevStudentId = oldId;          // 나중에 "예전 번호가 뭐였는지" 확인용
    data.idChangedAt = nowStr();

    // ① 새 번호로 학생 문서 만들기
    return newRef.set(data).then(function(){
      // ② 기록 옮기기 — 컬렉션 하나씩 순서대로(한꺼번에 하면 요청이 몰려 실패하기 쉬움)
      //    (옮길 목록을 읽는 것만 미리 한꺼번에 해둠 — 기다리는 시간이 크게 줄어듦)
      var reads = SID_MIGRATE.map(function(m){ var r = db.collection(m.c).where(m.f, '==', oldId).get(); r.catch(function(){}); return r; });
      var chain = Promise.resolve();
      SID_MIGRATE.forEach(function(m, mi){
        chain = chain.then(function(){
          return reads[mi].then(function(snap){
            var jobs = snap.docs.map(function(d){
              var swapped = sidSwapDocId(d.id, oldId, newId);
              if (!swapped) {
                // 문서 ID에 번호가 안 들어있으면 필드만 고치면 끝
                var upd = {}; upd[m.f] = newId; if (m.f2) upd[m.f2] = newId;
                return d.ref.update(upd);
              }
              // 문서 ID에 번호가 박혀 있으면 새 ID로 복사하고 옛 문서는 지운다
              var nd = d.data();
              nd[m.f] = newId;
              if (nd.id === d.id) nd.id = swapped;
              return db.collection(m.c).doc(swapped).set(nd).then(function(){ return d.ref.delete(); });
            });
            return Promise.all(jobs).then(function(){
              if (snap.size) moved[m.c] = snap.size;
            });
          }).catch(function(err){
            warnings.push(m.c + ' 기록을 옮기지 못했어요(' + ((err && err.code) || '오류') + ').');
          });
        });
      });

      // 1:1 채팅방은 문서 ID가 학생 아이디 하나뿐이라 따로 처리
      chain = chain.then(function(){
        return db.collection('chat_threads').doc(oldId).get().then(function(doc){
          if (!doc.exists) return null;
          var td = doc.data();
          return db.collection('chat_threads').doc(newId).set(td).then(function(){
            moved['chat_threads'] = 1;
            return doc.ref.delete();
          });
        }).catch(function(){ warnings.push('채팅방을 옮기지 못했어요.'); });
      });

      // 조교의 "담당 학생" 목록에 옛 번호가 들어있으면 같이 바꿔줌
      chain = chain.then(function(){
        return db.collection('assistants').where('studentIds', 'array-contains', oldId).get().then(function(snap){
          return Promise.all(snap.docs.map(function(d){
            var ids = (d.data().studentIds || []).map(function(x){ return String(x) === oldId ? newId : x; });
            return d.ref.update({ studentIds: ids });
          })).then(function(){ if (snap.size) moved['assistants'] = snap.size; });
        }).catch(function(){ warnings.push('조교 담당 학생 목록을 옮기지 못했어요.'); });
      });

      // ③ 새 번호로 로그인 계정 만들기 (선생님 세션이 끊기지 않게 보조 앱 사용)
      chain = chain.then(function(){
        var secondary;
        try { secondary = firebase.app('mk-secondary'); }
        catch(e) { secondary = firebase.initializeApp(firebase.app().options, 'mk-secondary'); }
        var email = toAuthEmail(newId);
        var pass = toAuthPassword(newPw);
        return secondary.auth().createUserWithEmailAndPassword(email, pass)
          .then(function(){ return secondary.auth().signOut(); })
          .catch(function(err){
            if (err && err.code === 'auth/email-already-in-use') {
              // 예전에 쓰던 번호라 Auth 계정이 남아있는 경우 — 방금 정한 비밀번호로 실제 로그인되는지 확인
              return secondary.auth().signInWithEmailAndPassword(email, pass)
                .then(function(){ return secondary.auth().signOut(); })
                .catch(function(){
                  warnings.push('그 번호의 로그인 계정이 이미 있는데 지금 정한 비밀번호로는 로그인이 안 돼요(예전 계정이 남아있음). Firebase 콘솔 Authentication에서 ' + email + ' 계정을 삭제한 뒤, 학생 정보 수정에서 비밀번호를 다시 정해주세요.');
                  return secondary.auth().signOut().catch(function(){});
                });
            }
            warnings.push('로그인 계정 생성 실패(' + ((err && err.code) || '') + ')');
          });
      });

      // ④ 옛 학생 문서 삭제 (이걸 지워야 옛 번호로는 로그인이 안 됨)
      chain = chain.then(function(){
        return oldRef.delete().catch(function(){ warnings.push('옛 학생 문서를 지우지 못했어요. 학생 목록에 두 번 보이면 옛 번호 줄을 직접 삭제해주세요.'); });
      });

      return chain.then(function(){
        logActivity(db, newId, data.name || newId, 'teacher',
          (data.name || '') + ' 학생 번호를 ' + oldId + ' → ' + newId + '로 변경했습니다.', 'CHANGE_SID');
        return { success:true, moved:moved, warnings:warnings };
      });
    });
  }, function(err){
    return { success:false, msg:'조회 실패(' + ((err && err.code) || '') + ')' };
  });
};

api.setStudentActive = function(db, p){
  var active = (p.active === 'true' || p.active === true);
  return db.collection('students').doc(String(p.id)).update({ active: active })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.deleteStudentAccount = function(db, p){
  return db.collection('students').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

// 학부모 로그인 계정이 (고아 계정 충돌 등으로) 안 만들어졌을 때 다시 시도.
// status: 'created'(새로 생성됨) / 'ok'(이미 있고 123456으로 정상 로그인 확인됨) /
//         'wrong_password'(계정은 있는데 123456으로 로그인 안 됨 → 콘솔에서 삭제 후 재시도 필요) / 'error'
api.createParentAccount = function(db, p){
  return db.collection('students').doc(String(p.id)).get().then(function(doc){
    if (!doc.exists) return { success:false, status:'error', msg:'학생을 찾을 수 없습니다.' };
    var u = doc.data();
    var parentPhone = String(u.parentPhone || '');
    if (!parentPhone) return { success:false, status:'error', msg:'학부모 전화번호가 등록되어 있지 않습니다.' };
    var secondary;
    try { secondary = firebase.app('mk-secondary'); }
    catch(e) { secondary = firebase.initializeApp(firebase.app().options, 'mk-secondary'); }
    var email = toAuthEmail(parentPhone);
    return secondary.auth().createUserWithEmailAndPassword(email, toAuthPassword('123456'))
      .then(function(){
        return secondary.auth().signOut().then(function(){ return { success:true, status:'created', parentPhone:parentPhone }; });
      })
      .catch(function(err){
        if (err.code === 'auth/too-many-requests') {
          return { success:false, status:'error', code:err.code, msg:'요청이 너무 잦습니다. 잠시 후 다시 시도해주세요.' };
        }
        if (err.code !== 'auth/email-already-in-use') {
          return { success:false, status:'error', code:err.code||'', msg:(err.code||'')+' '+(err.message||'생성 실패') };
        }
        // 이미 계정이 있음 → 실제로 123456 비밀번호로 로그인이 되는지 검증
        return secondary.auth().signInWithEmailAndPassword(email, toAuthPassword('123456'))
          .then(function(){
            return secondary.auth().signOut().then(function(){ return { success:true, status:'ok', parentPhone:parentPhone }; });
          })
          .catch(function(){
            return secondary.auth().signOut().catch(function(){}).then(function(){
              return { success:false, status:'wrong_password', parentPhone:parentPhone, msg:'계정은 있는데 123456으로 로그인이 안 돼요. Firebase 콘솔에서 '+email+' 계정을 삭제 후 다시 시도해주세요.' };
            });
          });
      });
  });
};

api.changePassword = function(db, p){
  var studentId = String(p.id);
  var authId = String(p.authId || p.id); // 로그인에 쓴 번호 (학생 또는 학부모 번호)
  var isParent = (authId !== studentId);
  var oldPw = String(p.oldPassword || p.oldPw || ''), newPw = String(p.newPassword || p.newPw || '');
  var user = firebase.auth().currentUser;
  if (!user) return Promise.resolve({ success:false, msg:'로그인이 필요합니다.' });
  // Firebase Auth 재인증 + 비밀번호 변경
  var cred = firebase.auth.EmailAuthProvider.credential(toAuthEmail(authId), toAuthPassword(oldPw));
  return user.reauthenticateWithCredential(cred)
    .then(function(){ return user.updatePassword(toAuthPassword(newPw)); })
    .then(function(){
      // 학생 본인 비번 변경일 때만 Firestore에도 기록
      if (!isParent) {
        return db.collection('students').doc(studentId).update({ password: newPw });
      }
    })
    .then(function(){ return { success:true }; })
    .catch(function(e){
      if (e.code === 'auth/wrong-password' || e.code === 'auth/invalid-credential') {
        return { success:false, msg:'현재 비밀번호가 틀렸습니다.' };
      }
      return { success:false, msg:'비밀번호 변경 실패' };
    });
};

api.getStudentInfo = function(db, p){
  return db.collection('students').doc(String(p.id)).get().then(function(doc){
    if (!doc.exists) return { success:false };
    var d = doc.data();
    return { success:true, name:d.name||'', school:d.school||'', cls:d.classId||'' };
  });
};

/* === 후기 === */
api.getReviews = function(db){
  return db.collection('reviews').get().then(function(snap){
    var reviews = docsToArr(snap)
      .filter(function(r){ return String(r.hidden) !== 'true'; })
      .sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? -1 : 1; })
      .map(function(r){ return { id:r.id, text:r.text||'', studentId:r.studentId||'', name:r.name||'', date:r.date||'' }; });
    return { reviews: reviews };
  });
};
api.getAllReviews = api.getReviews;

api.submitReview = function(db, p){
  var id = genId('rv');
  return db.collection('reviews').doc(id).set({
    id:id, text:p.text||'', studentId:p.id||'', name:p.name||'', date:nowStr(), hidden:'false', createdAt:nowStr()
  }).then(function(){ return { success:true }; });
};

api.addReview = function(db, p){
  var id = genId('rv');
  return db.collection('reviews').doc(id).set({
    id:id, text:p.text||'', studentId:p.studentId||'', name:'', date:nowStr(), hidden:'false', createdAt:nowStr()
  }).then(function(){ return { success:true }; });
};

api.hideReview = function(db, p){
  return db.collection('reviews').doc(String(p.id)).update({ hidden:'true' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.deleteReview = function(db, p){
  if (p.id) {
    return db.collection('reviews').doc(String(p.id)).delete()
      .then(function(){ return { success:true }; }, function(){ return { success:false }; });
  }
  // index 기반 삭제 (homework.html 관리 탭)
  var idx = parseInt(p.index);
  return api.getReviews(db).then(function(r){
    var target = r.reviews[idx];
    if (!target) return { success:false };
    return db.collection('reviews').doc(String(target.id)).delete().then(function(){ return { success:true }; });
  });
};

api.updateReview = function(db, p){
  return db.collection('reviews').doc(String(p.id)).update({ text:p.text||'' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.initReviews = function(){ return Promise.resolve({ success:true, msg:'Firestore에서는 초기화가 필요 없습니다.' }); };

/* === 질의응답 === */
api.submitQuestion = function(db, p){
  var id = genId('q');
  return db.collection('qna').doc(id).set({
    id:id, title:p.title||'', content:p.content||'', studentId:p.studentId||'',
    studentName:p.studentName||'', date:nowStr(), status:'open', secret:String(p.secret||'false')
  }).then(function(){
    logActivity(db, p.studentId, p.studentName, 'student', (p.studentName||p.studentId)+'(학생)님이 질문을 작성했습니다. ('+(p.title||'')+')', 'QNA_SUBMIT');
    notifyTeacherNewQuestion(p.studentName||p.studentId, p.title||'');
    requestAiDraftAnswer(id, p.title||'', p.content||'', p.studentName||'');
    return { success:true, id:id };
  });
};
// 질문이 올라오면 Apps Script가 Claude로 풀이 초안을 만들어 qna_ai_drafts/{questionId}에 저장 (2026-09-17 추가).
// 학생 화면은 결과를 기다리지 않음(수십 초 걸릴 수 있음) — 선생님이 질문을 열 때 초안을 읽어서 보여줌.
// API 키는 Apps Script 스크립트 속성(ANTHROPIC_API_KEY)에만 있음 — 여기(클라이언트)엔 절대 안 둠.
function requestAiDraftAnswer(questionId, title, contentHtml, studentName){
  try{
    var body = { action:'aiDraftAnswer', appToken: APP_SHARED_TOKEN, questionId:questionId, title:title, content:contentHtml, studentName:studentName };
    return (typeof _origFetch==='function'?_origFetch:window.fetch)(TEACHER_APPS_SCRIPT_URL, { method:'POST', body: JSON.stringify(body) }).catch(function(){});
  }catch(e){}
}
// 선생님/조교 전용: 저장된 AI 풀이 초안 읽기 (Firestore 규칙에서 qna_ai_drafts는 교사/조교만 읽기 가능)
api.getAiDraft = function(db, p){
  return db.collection('qna_ai_drafts').doc(String(p.questionId)).get().then(function(d){
    if (!d.exists) return { draft:null };
    var r = d.data();
    return { draft:{ text:r.text||'', createdAt:r.createdAt||'', model:r.model||'', error:r.error||'', imageUrl:r.imageUrl||'', imageError:r.imageError||'' } };
  }, function(){ return { draft:null }; });
};

// 선생님 목소리 + 손글씨 풀이 영상 (2026-12-21). Code.gs aiHwVideo가 qna_ai_drafts/{질문id}__hw(대본·시각·획)와
// {질문id}__hw_a0,_a1…(목소리 mp3 조각)에 저장. 이건 선생님/조교만 읽을 수 있고, "답변에 넣기"를 누르면
// publishHwVideo가 qna_answers/hw_{질문id}… 로 복사해서 그때부터 학생도 볼 수 있음(questionId 필드가 없어 답변 조회에는 안 걸림).
function hwVideoRef(db, qid, pub, part){
  var tail = part == null ? '' : '_a' + part;
  return pub ? db.collection('qna_answers').doc('hw_' + qid + tail) : db.collection('qna_ai_drafts').doc(qid + '__hw' + tail);
}
api.getHwVideo = function(db, p){
  var qid = String(p.questionId||''), pub = String(p.pub||'') === '1';
  return hwVideoRef(db, qid, pub).get().then(function(d){
    if (!d.exists) return { success:true, video:null };
    var r = d.data(), v = { data:r.data||'', error:r.error||'', errorAt:r.errorAt||'', createdAt:r.createdAt||'', chars:+r.chars||0, noFont:r.noFont||'' }, n = +r.audioN||0;
    if (String(p.audio||'') !== '1' || !n) return { success:true, video:v };
    var jobs = []; for (var i=0;i<n;i++) jobs.push(hwVideoRef(db, qid, pub, i).get());
    return Promise.all(jobs).then(function(ds){
      if (ds.some(function(x){ return !x.exists; })) return { success:false, msg:'목소리 파일이 빠져 있어요. 다시 만들어 주세요.' };
      v.audio = ds.map(function(x){ return x.data().d||''; }).join('');
      return { success:true, video:v };
    });
  }).catch(function(e){ return { success:false, msg:String(e && (e.code||e.message) || e) }; });
};
api.publishHwVideo = function(db, p){
  var qid = String(p.questionId||'');
  return hwVideoRef(db, qid, false).get().then(function(d){
    if (!d.exists || !d.data().data) return { success:false, msg:'만들어진 영상이 없어요.' };
    var r = d.data(), n = +r.audioN||0, jobs = [];
    for (var i=0;i<n;i++) (function(i){ jobs.push(hwVideoRef(db, qid, false, i).get().then(function(a){ return hwVideoRef(db, qid, true, i).set({ hwFor:qid, d:a.data().d }); })); })(i);
    return Promise.all(jobs).then(function(){
      return hwVideoRef(db, qid, true).set({ hwFor:qid, data:r.data, audioN:n, createdAt:r.createdAt||'', publishedAt:nowStr() });
    }).then(function(){ return { success:true }; });
  }).catch(function(e){ return { success:false, msg:String(e && (e.code||e.message) || e) }; });
};

api.getQuestions = function(db, p){
  return db.collection('qna').get().then(function(snap){
    var isTeacher = p.role === 'teacher' || p.role === 'assistant';
    var myId = p.studentId || '';
    var questions = docsToArr(snap)
      .filter(function(r){ return r.status !== 'deleted'; })
      .sort(function(a,b){ return (a.date||'') < (b.date||'') ? 1 : -1; })
      .map(function(r){
        var isSecret = String(r.secret) === 'true';
        var isOwner = String(r.studentId) === myId;
        var canSee = isTeacher || isOwner || !isSecret;
        return { id:r.id, title:canSee ? r.title : '비밀글입니다.', studentId:r.studentId,
                 studentName:canSee ? (r.studentName||'') : '비밀', date:r.date, status:r.status, secret:isSecret, canSee:canSee };
      });
    return { questions: questions };
  });
};

api.getQuestion = function(db, p){
  return db.collection('qna').doc(String(p.id)).get().then(function(doc){
    if (!doc.exists) return { success:false };
    var q = doc.data();
    var isTeacher = p.role === 'teacher' || p.role === 'assistant';
    var myId = p.studentId || '';
    var isSecret = String(q.secret) === 'true';
    var isOwner = String(q.studentId) === myId;
    if (isSecret && !isTeacher && !isOwner) return { success:false, msg:'비밀글입니다.' };
    var tasks = [
      db.collection('qna_answers').where('questionId','==',String(p.id)).get(),
      db.collection('qna').where('studentId','==',String(q.studentId)).get(),
      db.collection('students').doc(String(q.studentId)).get()
    ];
    return Promise.all(tasks).then(function(res){
      var answer = null;
      if (!res[0].empty) {
        var a = res[0].docs[0].data();
        answer = { id:a.id, questionId:a.questionId, content:a.content, date:a.date, createdAt:a.date, answeredBy:a.answeredBy||'' };
      }
      var otherQs = docsToArr(res[1])
        .filter(function(r){ return r.id !== q.id && r.status !== 'deleted'; })
        .sort(function(a,b){ return (a.date||'') < (b.date||'') ? 1 : -1; })
        .slice(0,5)
        .map(function(r){ return { id:r.id, title:r.title, date:r.date, status:r.status }; });
      var school = '', cls = '';
      if (res[2].exists) { school = res[2].data().school||''; cls = res[2].data().classId||''; }
      return { success:true,
        question:{ id:q.id, title:q.title, content:q.content, studentId:q.studentId, studentName:q.studentName, date:q.date, status:q.status, secret:isSecret },
        answer:answer, otherQuestions:otherQs, studentInfo:{ school:school, cls:cls } };
    });
  });
};

api.updateQuestion = function(db, p){
  var ref = db.collection('qna').doc(String(p.id));
  return ref.update({ title:p.title||'', content:p.content||'', secret:String(p.secret||'false') })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.deleteQuestion = function(db, p){
  return db.collection('qna').doc(String(p.id)).update({ status:'deleted' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.submitAnswer = function(db, p){
  var id = genId('a');
  return db.collection('qna_answers').doc(id).set({
    id:id, questionId:String(p.questionId||''), content:p.content||'', date:nowStr(), answeredBy:p.by||'김민관 선생님'
  }).then(function(){
    return db.collection('qna').doc(String(p.questionId)).update({ status:'answered' }).catch(function(){});
  }).then(function(){ return { success:true, id:id }; });
};

api.updateAnswer = function(db, p){
  return db.collection('qna_answers').doc(String(p.id)).update({ content:p.content||'', date:nowStr(), answeredBy:p.by||'김민관 선생님' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.deleteAnswer = function(db, p){
  var ref = db.collection('qna_answers').doc(String(p.id));
  return ref.get().then(function(doc){
    if (!doc.exists) return { success:false };
    var qId = doc.data().questionId;
    return ref.delete().then(function(){
      return db.collection('qna').doc(String(qId)).update({ status:'open' }).catch(function(){});
    }).then(function(){ return { success:true }; });
  });
};

/* === 반 === */
api.getClasses = function(db){
  return Promise.all([
    db.collection('classes').get(),
    db.collection('students').where('role','==','student').get()
  ]).then(function(res){
    var countByClass = {};
    res[1].forEach(function(doc){
      var cid = String(doc.data().classId||'');
      if (cid) countByClass[cid] = (countByClass[cid]||0) + 1;
    });
    var classes = docsToArr(res[0]).map(function(r){
      return { id:String(r.id), name:r.name||'', time:r.time||'', start:r.start||'', end:r.end||'', status:r.status||'active', count:countByClass[String(r.id)]||0 };
    });
    return { classes: classes };
  });
};

api.addClass = function(db, p){
  var id = genId('cls');
  return db.collection('classes').doc(id).set({
    id:id, name:p.name||'', time:p.time||'', start:p.start||'', end:p.end||'', status:'active'
  }).then(function(){ return { success:true, id:id }; });
};

api.deleteClass = function(db, p){
  return db.collection('classes').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.toggleClassStatus = function(db, p){
  var ref = db.collection('classes').doc(String(p.id));
  return ref.get().then(function(doc){
    if (!doc.exists) return { success:false };
    var cur = doc.data().status || 'active';
    return ref.update({ status: cur === 'past' ? 'active' : 'past' }).then(function(){ return { success:true }; });
  });
};

api.assignStudentClass = function(db, p){
  return db.collection('students').doc(String(p.studentId)).update({ classId:String(p.classId||'') })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.getClassStudents = function(db, p){
  var authUser = firebase.auth().currentUser;
  var myEmail = authUser ? authUser.email : '';
  var localPart = myEmail.split('@')[0];
  var amTeacher = myEmail === toAuthEmail('mingwan0309');
  // 조교는 메뉴에서 못 누르게 막은 것 외에는 선생님과 동일하게 반 전체 명단을 볼 수 있어야 함
  var amAssistantP = amTeacher ? Promise.resolve(false) : db.collection('assistants').doc(localPart).get().then(function(d){
    return d.exists && d.data().active !== false;
  }, function(){ return false; });
  var classP = db.collection('classes').doc(String(p.classId)).get();
  classP.catch(function(){});
  return amAssistantP.then(function(amAssistant){
    var isStaff = amTeacher || amAssistant;
    var studentsQuery = isStaff
      ? db.collection('students').where('classId','==',String(p.classId)).get()
      : db.collection('students').doc(localPart).get().then(function(doc){
          // 학생 계정: 보안 규칙상 자기 자신의 정보만 조회 가능 (반 목록 전체 조회 불가)
          var fake = { docs: [] };
          if (doc.exists && String(doc.data().classId) === String(p.classId)) fake.docs = [doc];
          fake.forEach = function(fn){ fake.docs.forEach(fn); };
          return fake;
        });
    var tasks = [
      classP,
      studentsQuery
    ];
    return Promise.all(tasks);
  }).then(function(res){
    if (!res[0].exists) return { classInfo:null, students:[] };
    var c = res[0].data();
    var classInfo = { id:String(c.id), name:c.name, time:c.time||'', start:c.start||'', end:c.end||'', status:c.status||'active' };
    var students = docsToArr(res[1]).map(function(r){
      return { id:String(r.id), name:r.name||'', school:r.school||'', studentPhone:String(r.id), parentPhone:r.parentPhone||'' };
    });
    return { classInfo:classInfo, students:students };
  });
};

/* === 차시 === */
api.getSessions = function(db, p){
  return db.collection('sessions').where('classId','==',String(p.classId)).get().then(function(snap){
    var sessions = liveSessions(docsToArr(snap)).map(function(r){
      return { id:String(r.id), classId:String(r.classId), sessionNum:Number(r.sessionNum), date:r.date||'', label:r.label||'' };
    }).sort(function(a,b){ return b.sessionNum - a.sessionNum; });
    return { sessions: sessions };
  });
};

// 차시 목록/드롭다운에 보여줄 이름만 따로 지정(선택) — {N}차시라는 실제 데이터/문자 발송 등에는 영향 없음, 순수 표시용
api.updateSession = function(db, p){
  return db.collection('sessions').doc(String(p.id)).update({ label: p.label||'' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.addSession = function(db, p){
  return db.collection('sessions').where('classId','==',String(p.classId)).get().then(function(snap){
    var maxNum = 0;
    // 지운 차시는 기록만 남아 있는 것이라 세지 않음 — 다 지우고 새로 만들면 1차시부터 시작(2027-01-01)
    liveSessions(docsToArr(snap)).forEach(function(r){ var n = Number(r.sessionNum); if (n > maxNum) maxNum = n; });
    var id = genId('ses');
    var sessionNum = maxNum + 1;
    return db.collection('sessions').doc(id).set({
      id:id, classId:String(p.classId), sessionNum:sessionNum, date:p.date||''
    }).then(function(){ return { success:true, id:id, sessionNum:sessionNum }; });
  });
};

// 차시를 지우면 그 차시에 딸린 출석/성적/시험/과제/과제이행 기록도 같이 정리(고아 데이터 방지)
// keepData가 '1'/true면 차시 문서만 지우고 출석/성적/시험/과제 기록은 그대로 남김(선생님이 선택)
api.deleteSession = function(db, p){
  var sid = String(p.id);
  if (p.keepData === true || p.keepData === '1' || p.keepData === 1) {
    // 문서를 지우지 않고 '지운 것으로 표시'만 함 — 이러면 누적성적표·학생 상세 성적 이력에서
    // 그 차시의 점수가 차시 이름·날짜와 함께 그대로 보임(문서를 지우면 이름을 못 찾아 "-"로 떴음).
    // 화면·자동알림의 차시 목록은 liveSessions()가 걸러주므로 지운 차시는 안 나타남.
    return db.collection('sessions').doc(sid).set({ deleted:true, deletedAt:nowStr() }, { merge:true })
      .then(function(){ return { success:true, kept:true }; }, function(){ return { success:false }; });
  }
  return Promise.all([
    db.collection('attendance').where('sessionId','==',sid).get(),
    db.collection('scores').where('sessionId','==',sid).get(),
    db.collection('exams').where('sessionId','==',sid).get(),
    db.collection('homeworks').where('sessionId','==',sid).get(),
    db.collection('hw_status').where('sessionId','==',sid).get()
  ]).then(function(res){
    var dels=[];
    res.forEach(function(snap){ snap.forEach(function(doc){ dels.push(doc.ref.delete()); }); });
    dels.push(db.collection('sessions').doc(sid).delete());
    return Promise.all(dels);
  }).then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.getSession = function(db, p){
  return db.collection('sessions').doc(String(p.id)).get().then(function(doc){
    if (!doc.exists) return { success:false };
    var r = doc.data();
    if (r.deleted === true) return { success:false }; // 지운 차시 — 옛 주소로 들어와도 열리지 않게
    return { success:true, session:{ id:String(r.id), classId:String(r.classId), sessionNum:Number(r.sessionNum), date:r.date||'', label:r.label||'' } };
  });
};

/* === 출석 === */
api.setAttendance = function(db, p){
  var key = String(p.sessionId) + '__' + String(p.studentId);
  return db.collection('attendance').doc(key).set({
    id:key, sessionId:String(p.sessionId), studentId:String(p.studentId), status:p.status||'', memo:p.memo||''
  }).then(function(){ return { success:true }; });
};

api.removeAttendance = function(db, p){
  var key = String(p.sessionId) + '__' + String(p.studentId);
  return db.collection('attendance').doc(key).delete().then(function(){ return { success:true }; });
};

api.getAttendance = function(db, p){
  return db.collection('attendance').where('sessionId','==',String(p.sessionId)).get().then(function(snap){
    var att = docsToArr(snap).map(function(r){
      return { sessionId:String(r.sessionId), studentId:String(r.studentId), status:r.status||'', memo:r.memo||'' };
    });
    return { attendance: att };
  });
};

api.getAttendanceHistory = function(db, p){
  var tasks = [
    db.collection('sessions').where('classId','==',String(p.classId)).get(),
    db.collection('attendance').where('studentId','==',String(p.studentId)).get()
  ];
  return Promise.all(tasks).then(function(res){
    var sessions = liveSessions(docsToArr(res[0])).sort(function(a,b){ return Number(b.sessionNum) - Number(a.sessionNum); }).slice(0,20);
    var attMap = {};
    res[1].forEach(function(doc){ var d = doc.data(); attMap[String(d.sessionId)] = d.status || '미정'; });
    var history = sessions.map(function(s){
      return { sessionNum:Number(s.sessionNum), status: attMap[String(s.id)] || '미정' };
    });
    return { history: history };
  });
};

// 누적 성적표 (마이페이지) — 시험은 이름(예: '데일리TEST')이 같으면 같은 시리즈로 묶어서 회차별로 보여줌.
// 학생 본인 점수/과제이행 문서만 읽으므로(Firestore 규칙) 다른 학생 정보는 노출되지 않음.
api.getMyScoreHistory = function(db, p){
  var studentId = String(p.studentId);
  return Promise.all([
    db.collection('scores').where('studentId','==',studentId).get(),
    db.collection('hw_status').where('studentId','==',studentId).get()
  ]).then(function(res){
    var scoreDocs = docsToArr(res[0]).filter(function(r){ return r.score!==''&&r.score!==undefined&&r.score!==null; });
    var hwDocs = docsToArr(res[1]).filter(function(r){ return r.pass; });
    var examIds = Array.from(new Set(scoreDocs.map(function(r){ return String(r.examId); })));
    var hwIds = Array.from(new Set(hwDocs.map(function(r){ return String(r.hwId); })));
    var sessionIds = Array.from(new Set(
      scoreDocs.map(function(r){ return String(r.sessionId); })
        .concat(hwDocs.map(function(r){ return String(r.sessionId); }))
    ));
    return Promise.all([
      Promise.all(examIds.map(function(id){ return db.collection('exams').doc(id).get(); })),
      Promise.all(hwIds.map(function(id){ return db.collection('homeworks').doc(id).get(); })),
      Promise.all(sessionIds.map(function(id){ return db.collection('sessions').doc(id).get(); }))
    ]).then(function(res2){
      var examMap={}; res2[0].forEach(function(d){ if(d.exists) examMap[d.id]=d.data(); });
      var hwMap={}; res2[1].forEach(function(d){ if(d.exists) hwMap[d.id]=d.data(); });
      var sessionMap={}; res2[2].forEach(function(d){ if(d.exists) sessionMap[d.id]=d.data(); });
      var classId = String(p.classId||'');

      // 테스트: 유형별(일일테스트 daily / 실전 모의고사 mock)로 묶어서 차시순 정렬
      var examsByType = { daily:[], mock:[] };
      scoreDocs.forEach(function(r){
        var exam = examMap[String(r.examId)];
        var sess = sessionMap[String(r.sessionId)];
        if(!exam || !sess) return;
        if(classId && String(sess.classId)!==classId) return;
        var type = (exam.examType==='mock') ? 'mock' : 'daily';
        examsByType[type].push({
          sessionNum:Number(sess.sessionNum||0), sessLabel:sess.label||'', date:sess.date||'',
          examName:exam.name||'시험',
          score:r.score, scoreType:exam.scoreType||'score', totalQuestions:exam.totalQuestions||'',
          pass:r.pass||'', rank:r.rank||null, grade:r.grade||null, cnt:r.cnt||null, avg:r.avg||null
        });
      });
      Object.keys(examsByType).forEach(function(t){
        examsByType[t].sort(bySessionDate);
      });

      // 과제: 차시별로 묶어서(그 차시에 낸 과제들 + 각각의 이행 상태) 최근 차시부터
      var hwSessMap = {};
      hwDocs.forEach(function(r){
        var hw = hwMap[String(r.hwId)];
        var sess = sessionMap[String(r.sessionId)];
        if(!hw || !sess) return;
        if(classId && String(sess.classId)!==classId) return;
        var sid = String(r.sessionId);
        if(!hwSessMap[sid]) hwSessMap[sid] = { sessionNum:Number(sess.sessionNum||0), sessLabel:sess.label||'', date:sess.date||'', items:[] };
        hwSessMap[sid].items.push({ name:hw.name||'과제', pass:r.pass||'' });
      });
      var hwBySession = Object.keys(hwSessMap).map(function(k){ return hwSessMap[k]; })
        .sort(function(a,b){ return bySessionDate(b,a); });

      return { examsByType: examsByType, hwBySession: hwBySession };
    });
  });
};

/* === 성적 (차시별) + 데일리 퀴즈 점수 === */
// 학생이 자기 등수/등급을 볼 수 있게(누적 성적표), 점수를 저장할 때마다 그 시험 전체를 다시 채점해서
// rank/grade/cnt/avg를 각 점수 문서에 같이 저장해둠 (session.html의 calcGrade와 같은 계산식).
// 학생은 본인 점수 문서만 읽을 수 있어서(Firestore 규칙) 다른 학생의 실제 점수는 노출되지 않음.
var SCORE_GRADE_PCTS=[0.10,0.34,0.66,0.90];
function scoreCalcGrade(rank,total){
  if(!total)return null;
  var cuts=SCORE_GRADE_PCTS.map(function(p){return Math.max(1,Math.ceil(total*p));});
  for(var i=0;i<cuts.length;i++){if(rank<=cuts[i])return i+1;}
  return null;
}
// 여러 명을 연달아 저장하면 매번 전체를 다시 계산·저장해서 서버 사용량이 (학생 수)²로 늘던 것을 막음:
// 계산 중에 또 부르면 끝난 뒤 한 번만 더 돌림 (2026-12-26)
var _rerun = {};
function runMerged(key, fn){
  if (_rerun[key]) { _rerun[key].again = true; return _rerun[key].p; }
  var st = _rerun[key] = { again:false };
  var loop = function(){ return Promise.resolve(fn()).catch(function(){}).then(function(){ if (st.again) { st.again = false; return loop(); } delete _rerun[key]; }); };
  st.p = loop();
  return st.p;
}
function recomputeExamRanks(db, examId){
  return runMerged('rank_'+examId, function(){ return recomputeExamRanksNow(db, examId); });
}
function recomputeExamRanksNow(db, examId){
  return db.collection('scores').where('examId','==',String(examId)).get().then(function(snap){
    var docs = snap.docs.filter(function(d){ return d.data().score!==''&&d.data().score!==undefined&&d.data().score!==null; });
    if(!docs.length) return;
    // 시험지 코드(A/B/C)가 있으면 같은 코드끼리만 비교해서 평균·등수·등급을 냄(2026-09-23).
    // 같은 시간에 다른 시험지를 본 경우 난이도가 달라 한데 묶으면 등수가 의미가 없어지기 때문.
    // 코드를 안 쓰는 시험은 전부 '' 한 묶음이라 예전과 동일하게 동작함.
    var groups = {};
    docs.forEach(function(d){
      var g = String(d.data().paperCode||'');
      (groups[g] = groups[g] || []).push({ ref:d.ref, score:Number(d.data().score), old:d.data() });
    });
    var batch = db.batch(), changed = 0;
    Object.keys(groups).forEach(function(g){
      var list = groups[g].sort(function(a,b){ return b.score-a.score; });
      var cnt = list.length;
      var avg = Math.round(list.reduce(function(a,b){return a+b.score;},0)/cnt*10)/10;
      list.forEach(function(item){
        var rank = list.filter(function(o){return o.score>item.score;}).length+1;
        var grade = scoreCalcGrade(rank,cnt), o = item.old;
        if (o.rank===rank && o.grade===grade && o.cnt===cnt && o.avg===avg) return;
        batch.update(item.ref,{ rank:rank, grade:grade, cnt:cnt, avg:avg }); changed++;
      });
    });
    if (changed) return batch.commit();
  }).catch(function(){});
}
api.setScore = function(db, p){
  var key = String(p.sessionId) + '__' + String(p.studentId) + '__' + String(p.examId);
  var ref = db.collection('scores').doc(key);
  // 실시간 응시 중 이탈 감지 횟수(examLeaveCount)는 .set()이 통째로 덮어써서 날아가지 않도록,
  // 값이 넘어온 경우만 반영하고 아니면 기존에 저장된 값을 그대로 이어서 씀
  var newLeaveLog;
  if (p.examLeaveLog!==undefined) {
    try { newLeaveLog = (typeof p.examLeaveLog==='string') ? JSON.parse(p.examLeaveLog) : p.examLeaveLog; } catch(e) { newLeaveLog = undefined; }
  }
  // 종이(OMR) 시험의 주관식/서술형 직접 채점용(2026-09-19): objectiveScore=객관식 자동채점 점수, manualScores={문항:점수},
  // omrAnswers={문항:마킹번호}. 넘어온 경우에만 반영(merge)하고 안 넘어오면 기존 값 유지.
  var extra = {};
  if (p.objectiveScore!==undefined && p.objectiveScore!=='') extra.objectiveScore = Number(p.objectiveScore);
  if (p.manualScores!==undefined) { try { extra.manualScores = (typeof p.manualScores==='string') ? JSON.parse(p.manualScores) : (p.manualScores||{}); } catch(e) {} }
  if (p.omrAnswers!==undefined) { try { extra.omrAnswers = (typeof p.omrAnswers==='string') ? JSON.parse(p.omrAnswers) : (p.omrAnswers||{}); } catch(e) {} }
  // wrongQuestions=[틀린 문항 번호…] — 채점(폰 응시/OMR) 때 같이 넘겨서 "자주 틀리는 유형" 집계에 씀(2026-09-21)
  if (p.wrongQuestions!==undefined) { try { var wq = (typeof p.wrongQuestions==='string') ? JSON.parse(p.wrongQuestions) : p.wrongQuestions; if (Array.isArray(wq)) extra.wrongQuestions = wq.map(Number); } catch(e) {} }
  // 시험지 코드(A/B/C) — 같은 시험이라도 다른 시험지를 본 학생끼리는 평균·등수를 따로 계산하기 위해 저장(2026-09-23)
  if (p.paperCode!==undefined) extra.paperCode = String(p.paperCode||'').trim().toUpperCase();
  // 이탈 기록은 넘어온 경우에만 넣음 — merge라서 안 넘기면 저장돼 있던 값이 그대로 남음(먼저 읽어볼 필요가 없어 저장이 2배 빨라짐)
  return Promise.resolve().then(function(){
    // merge:true — 예전엔 통째로 덮어써서 학생이 올린 재시험 증빙 사진(examSubmissionUrl)·재촉 이력이 점수만 다시 저장해도 날아갔음.
    // alertResolved:false — 선생님이 점수를 다시 저장하면 "해결 처리"를 자동으로 풀어서, 미통과/미응시면 테스트 관리 목록에 다시 뜨게
    // (실수로 해결 처리한 걸 성적표에서 되돌릴 수 있는 유일한 경로. 통과면 pass 조건에서 걸러져 어차피 목록에 안 뜸).
    var data = {
      id:key, sessionId:String(p.sessionId), studentId:String(p.studentId), examId:String(p.examId),
      score:p.score||'', pass:p.pass||'', feedback:p.feedback||'',
      alertResolved:false
    };
    if (p.examLeaveCount!==undefined) data.examLeaveCount = Number(p.examLeaveCount||0);
    if (newLeaveLog!==undefined) data.examLeaveLog = newLeaveLog;
    Object.keys(extra).forEach(function(k){ data[k]=extra[k]; });
    return ref.set(data,{merge:true});
  }).then(function(){
    recomputeExamRanks(db, p.examId);
    return { success:true };
  });
};

api.getScores = function(db, p){
  if (p.sessionId) {
    return db.collection('scores').where('sessionId','==',String(p.sessionId)).get().then(function(snap){
      var scores = docsToArr(snap).map(function(r){
        return { sessionId:String(r.sessionId), studentId:String(r.studentId), examId:String(r.examId), score:r.score||'', pass:r.pass||'', feedback:r.feedback||'',
          rank:r.rank||null, grade:r.grade||null, cnt:r.cnt||null, avg:r.avg||null,
          examLeaveCount:Number(r.examLeaveCount||0), examLeaveLog:r.examLeaveLog||[],
          objectiveScore:(r.objectiveScore!=null?r.objectiveScore:null), manualScores:r.manualScores||null, omrAnswers:r.omrAnswers||null,
          lateOpenDate:r.lateOpenDate||'', wrongQuestions:Array.isArray(r.wrongQuestions)?r.wrongQuestions:null,
          clinicTestScore:r.clinicTestScore||'', clinicTestDate:r.clinicTestDate||'', clinicTestSource:r.clinicTestSource||'', clinicTestBy:r.clinicTestBy||'' };
      });
      return { scores: scores };
    });
  }
  // 데일리 퀴즈 점수 (homework.html)
  return db.collection('quiz_scores').get().then(function(snap){
    var scores = docsToArr(snap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? 1 : -1; })
      .map(function(r){ return { name:r.name||'', id:r.id||'', title:r.title||'', score:r.score||'', total:r.total||'', date:r.date||'' }; });
    return { scores: scores };
  });
};

api.saveScore = function(db, p){
  var id = genId('qs');
  return db.collection('quiz_scores').doc(id).set({
    id:p.id||'', name:p.name||'', title:p.title||'', score:p.score||'', total:p.total||'', date:p.date||nowStr(), createdAt:nowStr()
  }).then(function(){ return { success:true }; });
};

/* === 시험 === */
api.addExam = function(db, p){
  var id = genId('exam');
  return db.collection('exams').doc(id).set({
    id:id, sessionId:String(p.sessionId), name:p.name||'시험',
    range:p.range||'', totalQuestions:p.totalQuestions||'', scoreType:p.scoreType||'score', passCutoff:p.passCutoff||'',
    examType:p.examType||'daily', timeLimitMin:p.timeLimitMin||'',
    createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};

api.getExams = function(db, p){
  return db.collection('exams').where('sessionId','==',String(p.sessionId)).get().then(function(snap){
    var exams = docsToArr(snap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? -1 : 1; })
      // answerKey는 여기서 안 내려줌 — 학생도 읽을 수 있는 API라 정답이 새면 안 됨 (교사는 getExamKey로 따로 조회)
      .map(function(r){ return { id:String(r.id), sessionId:String(r.sessionId), name:r.name||'', range:r.range||'', totalQuestions:r.totalQuestions||'', scoreType:r.scoreType||'score', passCutoff:r.passCutoff||'', examType:r.examType||'daily', timeLimitMin:r.timeLimitMin||'', grade1:r.grade1||'', grade2:r.grade2||'', grade3:r.grade3||'', grade4:r.grade4||'', hasAnswerKey:(Array.isArray(r.answerKey)&&r.answerKey.length>0)||Number(r.questionCount||0)>0, questionCount:Number(r.questionCount||0), submitOpen:r.submitOpen===true, setO:Number(r.setO||0), setS:Number(r.setS||0), setA:Number(r.setA||0), setB:Number(r.setB||0), setOTypes:r.setOTypes||[], setATypes:r.setATypes||[], setBTypes:r.setBTypes||[], questionCategories:r.questionCategories||[], createdAt:r.createdAt||'' }; });
    return { exams: exams };
  });
};

api.deleteExam = function(db, p){
  var eid = String(p.id);
  // 시험을 지우면 그 시험에 매달린 성적 기록도 같이 지워서, 학생 화면에 "(삭제된 시험)"처럼 고아 데이터가 안 남게 함
  return db.collection('scores').where('examId','==',eid).get().then(function(snap){
    return Promise.all(snap.docs.map(function(d){ return d.ref.delete().catch(function(){}); }));
  }).then(function(){
    // 잘라서 저장해둔 문제 그림(wrong-sheet.js)도 같이 지움
    return db.collection('exams').doc(eid).get().then(function(d){
      var ex = d.exists ? d.data() : {}, jobs = [ keyPointRef(db,eid).delete().catch(function(){}) ];
      ['O','A','B','S'].forEach(function(set){ for (var q=1; q<=Number(ex['set'+set]||0); q++) jobs.push(db.collection('exam_keys').doc(eid+'__'+set+'__'+q).delete().catch(function(){})); });
      return Promise.all(jobs);
    }).catch(function(){});
  }).then(function(){
    return db.collection('exams').doc(eid).delete();
  }).then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.updateExam = function(db, p){
  var data={};
  if(p.name!==undefined) data.name=p.name;
  if(p.range!==undefined) data.range=p.range;
  if(p.totalQuestions!==undefined) data.totalQuestions=p.totalQuestions;
  if(p.scoreType!==undefined) data.scoreType=p.scoreType;
  if(p.passCutoff!==undefined) data.passCutoff=p.passCutoff;
  if(p.examType!==undefined) data.examType=p.examType;
  if(p.timeLimitMin!==undefined) data.timeLimitMin=p.timeLimitMin;
  return db.collection('exams').doc(String(p.id)).update(data)
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

// OMR 자동채점용 정답/배점 등록 (1~20번 문제, 각 {q, correct(1-5 또는 null=제외), points})
// 정답(answerKey)은 학생이 읽으면 안 되므로 exam_keys(교사/조교 전용 컬렉션)에 따로 저장한다.
// exams 문서에는 문항 수(questionCount)만 남겨서 학생 응시 화면이 몇 문제인지 알 수 있게 함.
api.setExamAnswerKey = function(db, p){
  var key = Array.isArray(p.answerKey) ? p.answerKey : [];
  // 시험지 코드(A/B/C)가 오면 그 코드 전용 답안으로 저장(2026-09-23). 같은 시간에 다른 시험지를 본 경우,
  // 시험은 하나만 만들고 코드별 답안을 따로 넣어두면 OMR이 학생이 마킹한 코드에 맞는 답안으로 채점함.
  // 코드가 없으면(빈 값) 지금까지처럼 answerKey(=공통)에 저장 — 옛 데이터와 호환.
  var code = String(p.paperCode||'').trim().toUpperCase();
  var base = { examId:String(p.examId), updatedAt:nowStr() };
  if (code) { base.codeKeys = {}; base.codeKeys[code] = key; }
  else base.answerKey = key;
  return db.collection('exam_keys').doc(String(p.examId)).set(base, {merge:true})
    .then(function(){
      // 예전에 exams 문서 안에 저장돼 있던 정답은 학생도 읽을 수 있으므로 같이 지움.
      // 문항 타입(객관식/주관식)은 정답이 아니라서 학생 화면(입력창 모양 결정용)에 그대로 내려줘도 안전함.
      // 이 단계가 실패해도 정답 저장 자체는 이미 끝났으므로 실패로 처리하지 않음.
      // questionCategories: 문항별 유형 이름(정답 아님) — 학생 마이페이지 "자주 틀리는 유형"이 읽어야 해서 공개 문서에 둠
      return db.collection('exams').doc(String(p.examId)).update({ answerKey: null, questionCount: key.length, questionTypes: key.map(function(r){ return r.type||'mc'; }), questionCategories: key.map(function(r){ return String(r.category||''); }) })
        .catch(function(e){ console.warn('[setExamAnswerKey] exams 정리 실패(무시):', e); });
    })
    .then(function(){ return { success:true }; }, function(e){
      console.error('[setExamAnswerKey] 저장 실패:', e);
      return { success:false, msg:(e&&e.message)||String(e) };
    });
};
// 정답 조회 (교사/조교만 — Firestore 규칙으로 막혀 있음). 예전 데이터는 exams 문서 안에 있으므로 그쪽도 확인
api.getExamKey = function(db, p){
  var eid = String(p.examId);
  return db.collection('exam_keys').doc(eid).get().then(function(doc){
    var d = doc.exists ? doc.data() : {};
    var codeKeys = (d.codeKeys && typeof d.codeKeys === 'object') ? d.codeKeys : {};
    if (Array.isArray(d.answerKey) && d.answerKey.length) return { answerKey: d.answerKey, codeKeys: codeKeys };
    // 공통 답안이 없고 코드별 답안만 있으면, 화면 기본값으로 첫 코드 답안을 answerKey 자리에 얹어줌
    var firstCode = Object.keys(codeKeys).sort()[0];
    if (firstCode) return { answerKey: codeKeys[firstCode] || [], codeKeys: codeKeys };
    return db.collection('exams').doc(eid).get().then(function(ex){
      var legacy = ex.exists ? ex.data().answerKey : null;
      return { answerKey: Array.isArray(legacy) ? legacy : [], codeKeys: codeKeys };
    });
  });
};

// "3/4" 같은 간단한 분수 표기를 숫자로 변환(그 외 형태는 변환 실패로 처리 → 문자열 비교로 대체)
function parseMathValue(s){
  s = String(s==null?'':s).trim();
  if (s === '') return NaN;
  var m = s.match(/^(-)?\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (m) {
    var den = parseFloat(m[3]);
    if (den) return (m[1]?-1:1) * parseFloat(m[2]) / den;
  }
  var n = Number(s);
  return isNaN(n) ? NaN : n;
}
// 객관식은 그대로 값 비교, 주관식(숫자 기입형)은 "5"/"05"/"5.0"/"3/4"(=0.75)처럼 표기가
// 달라도 같은 값이면 정답 처리되도록 숫자로 변환해서 비교(둘 다 숫자로 못 바꾸면 문자열 비교로 대체 — 예: √2)
// 복수정답 지원: correct가 배열이면 그 중 하나라도 맞으면 정답 처리(예전 단일값 데이터도 배열로 감싸서 동일하게 처리)
// 주관식 문항인데 정답이 숫자로 안 바뀌는(한글/영어 등) 경우 — 부분점수가 있을 수 있어서 자동으로
// 맞다/틀리다 채점하지 않고 선생님이 성적 패널에서 직접 점수를 매기게 함(session.html의 akIsManualQuestion과 동일 기준)
function isManualShortQuestion(r){
  if(!r||r.type!=='short') return false;
  var arr=Array.isArray(r.correct)?r.correct:(r.correct==null?[]:[r.correct]);
  if(!arr.length) return false;
  return arr.some(function(c){ return isNaN(parseMathValue(c)); });
}
function answerMatches(given, correct, type){
  var arr = Array.isArray(correct) ? correct : (correct==null ? [] : [correct]);
  return arr.some(function(c){
    if (type === 'short') {
      var na = parseMathValue(given), nb = parseMathValue(c);
      if (!isNaN(na) && !isNaN(nb)) return Math.abs(na-nb) < 1e-9;
      return String(given==null?'':given).trim() === String(c==null?'':c).trim();
    }
    return given === c;
  });
}

/* === 학생 실시간 응시 (수업 중에만 열림) === */
// 교사가 "응시 시작/마감"을 눌러 여닫음
api.setExamOpen = function(db, p){
  var eid = String(p.examId);
  var open = String(p.open)==='true';
  var ref = db.collection('exams').doc(eid);
  if (!open) {
    return ref.update({ submitOpen:false }).then(function(){ return { success:true }; }, function(){ return { success:false }; });
  }
  // 열 때: 예전에 만든 시험은 questionCount가 없어서 학생 화면에 안 뜨므로, 정답 개수로 채워준다
  return ref.get().then(function(doc){
    if (!doc.exists) return { success:false };
    var cnt = Number(doc.data().questionCount||0);
    if (cnt > 0) return ref.update({ submitOpen:true }).then(function(){ return { success:true }; });
    return api.getExamKey(db, { examId:eid }).then(function(r){
      var n = (r.answerKey||[]).length;
      if (!n) return { success:false, msg:'먼저 답안(정답)을 등록해주세요.' };
      return ref.update({ submitOpen:true, questionCount:n }).then(function(){ return { success:true }; });
    });
  }, function(){ return { success:false }; });
};
// 다른 날 온 학생 한 명에게만 시험 열어주기 (2026-12-27) — 그날 하루만 유효.
// 표시는 exams가 아니라 그 학생의 scores 문서에 둠: exams는 모든 학생이 읽을 수 있어서 학생 번호(=전화번호)를 넣으면 안 됨.
// scores는 학생이 이 항목을 못 고치므로(규칙) 스스로 여는 것도 불가능.
function todayDash(){ var d=new Date(); function p(n){ return (n<10?'0':'')+n; } return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()); }
api.setExamLateOpen = function(db, p){
  var eid=String(p.examId), sid=String(p.studentId), ses=String(p.sessionId), open=String(p.open)==='true';
  var ref = db.collection('scores').doc(ses+'__'+sid+'__'+eid);
  return Promise.all([ ref.get(), db.collection('exams').doc(eid).get(), db.collection('exam_submissions').doc(eid+'__'+sid).get() ]).then(function(r){
    if (!r[1].exists || !(Number(r[1].data().questionCount||0)>0)) return { success:false, msg:'먼저 답안(정답)을 등록해주세요.' };
    if (open && r[2].exists) return { success:false, msg:'이미 이 시험을 제출한 학생이에요.' };
    var data = { id:ref.id, sessionId:ses, studentId:sid, examId:eid, lateOpenDate: open ? todayDash() : '' };
    // 기록이 없던 학생은 아직 안 본 상태이므로 "미응시"로 만들어 둠(제출하면 채점이 덮어씀)
    if (!r[0].exists) { data.score=''; data.pass='absent'; data.feedback=''; }
    return ref.set(data,{merge:true}).then(function(){ return { success:true, date:data.lateOpenDate }; });
  });
};
function myLateOpens(db, sid){ // 오늘 나에게만 열린 시험 → {examId:1}. 실패해도 평소 목록은 그대로 나오게 빈 값
  return db.collection('scores').where('studentId','==',sid).get().then(function(snap){
    var m={}, t=todayDash(); snap.forEach(function(d){ var r=d.data(); if (r.lateOpenDate===t) m[r.examId]=1; }); return m;
  }).catch(function(){ return {}; });
}

/* === 오답 시험지 명단 (2026-12-27, 선생님 화면) === */
function addDaysDash(s, n){ var d=new Date(s+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
function msToDash(ms){ return new Date(Number(ms)+9*3600000).toISOString().slice(0,10); }
function dashDate(s){ return String(s||'').replace(/\./g,'-').slice(0,10); }
// 시험을 본 날 + 14일이 from~to 사이인 학생들. 기록이 없는(안 본) 학생은 수업 날짜부터 세고 전 문항(full).
// ⚠ Code.gs reviewDueList와 같은 규칙 — 한쪽만 고치지 말 것.
api.getReviewDue = function(db, p){
  // all=1: 변형을 아직 안 올린 시험도 포함(주간지에서 빠진 시험을 알려주려고)
  var from=String(p.from), to=String(p.to), all=String(p.all||'')==='1';
  return Promise.all([ db.collection('sessions').get(), db.collection('students').get(), db.collection('classes').get() ]).then(function(r){
    var ses=liveSessions(docsToArr(r[0])).filter(function(s){ var d=dashDate(s.date); return d && d>=addDaysDash(from,-60) && d<=to; });
    var stu=docsToArr(r[1]).filter(function(s){ return s.role==='student' && s.active!==false; }), cls={};
    docsToArr(r[2]).forEach(function(c){ cls[c.id]=c.name||''; });
    return Promise.all(ses.map(function(s){ return db.collection('exams').where('sessionId','==',String(s.id)).get().then(function(x){
      return docsToArr(x).filter(function(e){ return all ? e.examType!=='mock' : Number(e.setA||0)+Number(e.setB||0)>0; }).map(function(e){ e._s=s; return e; }); }); })).then(function(ls){
      var exams=[].concat.apply([],ls);
      return Promise.all(exams.map(function(e){
        return Promise.all([ db.collection('scores').where('examId','==',String(e.id)).get(), db.collection('exam_submissions').where('examId','==',String(e.id)).get() ]).then(function(q){
          var sc={}, sb={}, out=[]; q[0].forEach(function(d){ sc[d.data().studentId]=d.data(); }); q[1].forEach(function(d){ sb[d.data().studentId]=d.data(); });
          stu.filter(function(t){ return String(t.classId||'')===String(e._s.classId) || sb[t._docId]; }).forEach(function(t){
            var sid=t._docId;
            if (!sc[sid] && !sb[sid] && dashDate(t.createdAt)>dashDate(e._s.date)) return; // 그 수업 뒤에 등록한 학생은 뺌
            var t0=wrongStatus(sc[sid], sb[sid], dashDate(e._s.date)), due=addDaysDash(t0.date,14);
            if (due<from || due>to || (!t0.full && !t0.wrong.length && !(all && t0.unknown))) return;
            out.push({ studentId:sid, name:t.name||sid, className:cls[t.classId]||'', classId:String(t.classId||''), examId:String(e.id), examName:e.name||'시험', sessDate:dashDate(e._s.date), takenDate:t0.date, due:due, full:t0.full, wrong:t0.wrong, unknown:t0.unknown, setA:Number(e.setA||0), setB:Number(e.setB||0), cats:all?((e.setOTypes&&e.setOTypes.length)?e.setOTypes:e.questionCategories)||[]:undefined, setATypes:all?e.setATypes||[]:undefined });
          });
          return out;
        });
      })).then(function(a){ return { items:[].concat.apply([],a).sort(function(x,y){ return (x.className+x.name).localeCompare(y.className+y.name,'ko') || (x.due<y.due?-1:1); }) }; });
    });
  });
};
// 점수·제출 기록 → {date:본 날, full:안 봤음(전 문항), wrong:[틀린 번호], unknown:봤지만 어떤 문항을 틀렸는지 기록이 없음}
function wrongStatus(sc, sb, sesDate){
  var took = !!sb || !!(sc && sc.pass!=='absent' && (sc.score!=='' && sc.score!=null || Array.isArray(sc.wrongQuestions)));
  if (!took) return { date:sesDate, full:true, wrong:[], unknown:false };
  var w = sc && Array.isArray(sc.wrongQuestions) && sc.pass!=='absent' ? sc.wrongQuestions : (sb && sb.selfWrongQuestions) || null;
  return { date: sb && sb.submittedAtMs ? msToDash(sb.submittedAtMs) : sesDate, full:false, wrong:(w||[]).map(Number).sort(function(a,b){return a-b;}), unknown:!w };
}
window.mkWrongStatus = wrongStatus;
// 반 학생들이 지금까지 틀린 일일테스트 문제 전부 (내신 오답집용). 안 본 시험은 "틀린 것"이 아니므로 뺌
api.getWrongBank = function(db, p){
  var from=String(p.from||''), to=String(p.to||'9999');
  var byTaken=String(p.byTaken||'')==='1'; // 한 주 모음은 수업 날짜가 아니라 학생이 실제로 시험 본 날로 셈(늦게 본 학생이 빠지지 않게)
  return db.collection('students').where('classId','==',String(p.classId)).get().then(function(sn){
    var stu=docsToArr(sn).filter(function(s){ return s.role==='student' && s.active!==false; });
    return Promise.all(stu.map(function(t){
      return Promise.all([ db.collection('scores').where('studentId','==',t._docId).get(), db.collection('exam_submissions').where('studentId','==',t._docId).get() ]).then(function(q){
        var sb={}; q[1].forEach(function(d){ sb[d.data().examId]=d.data(); });
        return { t:t, sb:sb, sc:docsToArr(q[0]).filter(function(s){ return s.examId; }) };
      });
    })).then(function(rows){
      var ids={}; rows.forEach(function(r){ r.sc.forEach(function(s){ ids[s.examId]=1; }); });
      return Promise.all(Object.keys(ids).map(function(id){ return db.collection('exams').doc(id).get(); })).then(function(ds){
        var ex={}, sid={}; ds.forEach(function(d){ if (d.exists && d.data().examType!=='mock') { ex[d.id]=d.data(); sid[d.data().sessionId]=1; } });
        return Promise.all(Object.keys(sid).map(function(id){ return db.collection('sessions').doc(id).get(); })).then(function(ss){
          var sd={}; ss.forEach(function(d){ if (d.exists) sd[d.id]=dashDate(d.data().date); });
          return { students: rows.map(function(r){
            var items=[], none=0, absent=0, tests=[];
            r.sc.forEach(function(s){
              var e=ex[s.examId]; if (!e) return; var date=sd[e.sessionId]||'';
              var st=wrongStatus(s, r.sb[s.examId], date), day=byTaken?st.date:date;
              if (day<from || day>to) return;
              if (st.full) { absent++; return; }
              if (!st.unknown) tests.push(String(s.examId)); // 문항별 '몇 명 중 몇 명'을 셀 때 씀(틀린 번호 기록이 없는 채점은 뺌)
              st.wrong.forEach(function(q){
                if (!(Number(e.setO||0)+Number(e.setA||0)+Number(e.setB||0))) none++;
                items.push({ examId:String(s.examId), examName:e.name||'시험', date:day, q:q, type:(e.questionCategories||[])[q-1]||'', setO:Number(e.setO||0), setA:Number(e.setA||0), setB:Number(e.setB||0) });
              });
            });
            items.sort(function(a,b){ return a.type.localeCompare(b.type,'ko') || (a.date<b.date?-1:a.date>b.date?1:a.q-b.q); });
            return { studentId:r.t._docId, name:r.t.name||'', items:items, noFile:none, absent:absent, tests:tests };
          }).sort(function(a,b){ return a.name.localeCompare(b.name,'ko'); }) };
        });
      });
    });
  });
};

// 학생 화면: 지금 응시할 수 있는 시험 목록(내 반 + 열려있음 + 아직 제출 안 함). 정답은 절대 포함하지 않음
api.getMyOpenExams = function(db, p){
  var sid = String(p.studentId), classId = String(p.classId||'');
  if (!classId) return Promise.resolve({ exams: [] });
  var subP = db.collection('exam_submissions').where('studentId','==',sid).get().catch(function(err){
    console.error('[getMyOpenExams] 제출 기록 조회 실패 — 응시 목록은 그대로 보여줌:', err);
    return null;
  });
  return db.collection('sessions').where('classId','==',classId).get().then(function(sesSnap){
    var sessions = liveSessions(docsToArr(sesSnap));
    if (!sessions.length) return { exams: [] };
    return Promise.all(sessions.map(function(s){
      return db.collection('exams').where('sessionId','==',String(s.id)).get().then(function(exSnap){
        // 예전엔 여기서 submitOpen===true인 것만 남겼는데, 그러면 선생님이 "응시 마감"을 누르는 순간
        // 시험이 이 목록에서 아예 사라져서 "하루 동안 결과 카드 유지"가 무의미해졌음(마감 즉시 결과도 같이 사라짐).
        // 그래서 일단 문항이 있는 시험은 전부 가져오고, 열려있는지/제출했는지는 아래에서 따로 판단한다.
        return docsToArr(exSnap)
          .map(function(e){
            return { id:String(e.id), name:e.name||'시험', sessionId:String(s.id),
              questionCountRaw:Number(e.questionCount||0),
              sessLabel:s.label||(s.sessionNum?s.sessionNum+'차시':''), date:s.date||'',
              questionCount:Number(e.questionCount||0), timeLimitMin:Number(e.timeLimitMin||0),
              questionTypes: Array.isArray(e.questionTypes) ? e.questionTypes : [],
              submitOpen: e.submitOpen===true };
          });
      });
    })).then(function(lists){
      var every = [].concat.apply([], lists);
      // 왜 학생 화면에 안 뜨는지 선생님이 바로 알 수 있게 이유를 같이 돌려줌(미리보기에서만 화면에 보임, 2026-10-15)
      var diag = [];
      var all = every.filter(function(e){
        if (e.questionCountRaw > 0) return true;
        diag.push({ name:e.name, sess:e.sessLabel, reason:'답안 등록이 안 돼 있어요(정답을 넣고 저장해야 응시 가능)' });
        return false;
      });
      if (!all.length) return { exams: [], diag: diag };
      // 아직 없는 문서를 studentId로 하나씩 get()하면, 보안 규칙이 "그 문서의 studentId가 나인지" 확인하려다
      // 문서 자체가 없어서(resource==null) 오히려 권한거부로 막힌다(교사 계정은 전권이라 안 걸렸던 것).
      // 그래서 존재 확인은 doc()이 아니라 studentId로 쿼리해서 실제로 있는 것만 받아오는 방식으로 우회한다.
      // ⚠️ 이 조회가 실패해도 "지금 응시할 수 있는 시험" 목록까지 같이 사라지면 절대 안 됨.
      // 예전엔 여기서 에러가 나면 promise 전체가 실패해서 학생 화면에서 테스트 카드가 통째로 안 보였고,
      // 화면에 아무 안내도 안 떠서 원인을 알 방법이 없었음(로그인에 성공한 번호 형식과 students 문서 ID
      // 형식이 다른 학생은 보안 규칙의 본인 확인에 걸려 실제로 이 조회만 권한거부가 남 — afterSignIn 참고).
      // 지난 제출 기록을 못 읽는 것과 시험 목록을 보여주는 건 별개이므로 여기서 끊어둔다.
      return Promise.all([subP, myLateOpens(db, sid)]).then(function(two){
        var subSnap = two[0], late = two[1];
        var subsByExamId = {};
        if (subSnap) subSnap.forEach(function(d){ subsByExamId[d.data().examId] = d.data(); });
        // 자기채점이 아직 안 된(selfScore가 없는) 제출은, 제출 당시 exam_keys 읽기가 막혀있었던 옛날 기록일 수 있으므로
        // 지금 다시 한 번 계산을 시도한다(지금은 본인이 제출한 시험이라 exam_keys를 읽을 수 있음, hasSubmittedExam 규칙).
        var needsSelfScore = all.filter(function(e){
          var sub = subsByExamId[e.id];
          return sub && typeof sub.selfScore !== 'number';
        });
        return Promise.all(needsSelfScore.map(function(e){
          var sub = subsByExamId[e.id];
          return db.collection('exam_keys').doc(e.id).get().then(function(keyDoc){
            var key = (keyDoc.exists && Array.isArray(keyDoc.data().answerKey)) ? keyDoc.data().answerKey : [];
            if (!key.length) return;
            var answers = sub.answers || {};
            var score = 0, total = 0, wrongQuestions = [];
            key.forEach(function(r){
              if (r.correct == null) return;
              if (isManualShortQuestion(r)) return; // 글자 정답은 선생님이 직접 채점 — 제출 직후 채점(submitExamAnswers)과 같은 기준
              total += Number(r.points) || 0;
              if (answerMatches(answers[r.q], r.correct, r.type)) score += Number(r.points) || 0;
              else wrongQuestions.push(r.q);
            });
            wrongQuestions.sort(function(a,b){ return a-b; });
            score = Math.round(score*10)/10; total = Math.round(total*10)/10;
            sub.selfScore = score; sub.selfTotal = total; sub.selfWrongQuestions = wrongQuestions;
            return db.collection('exam_submissions').doc(e.id+'__'+sid).update({ selfScore:score, selfTotal:total, selfWrongQuestions:wrongQuestions }).catch(function(){});
          }).catch(function(){});
        })).then(function(){
          var oneDayAgoMs = Date.now() - 24*60*60*1000;
          var result = all.filter(function(e){
            var sub = subsByExamId[e.id];
            if (sub) {
              e.submitted = true;
              if (typeof sub.selfScore === 'number') {
                e.selfScore = sub.selfScore; e.selfTotal = sub.selfTotal; e.selfWrongQuestions = sub.selfWrongQuestions || [];
              }
              e.submittedAtMs = sub.submittedAtMs || 0;
              // 제출한 시험은 마감(submitOpen:false) 여부와 상관없이 제출 후 24시간까지는 결과 카드를 보여줌
              return e.submitOpen || !e.submittedAtMs || e.submittedAtMs >= oneDayAgoMs;
            }
            e.submitted = false;
            if (late[e.id]) return true; // 선생님이 오늘 나에게만 열어준 시험 — 마감·지난 날짜여도 보여줌
            // 제출 안 한 시험은 지금 열려있을 때만 "응시하기" 대상으로 의미가 있음.
            // 단, 선생님이 "응시 마감"을 깜빡해서 submitOpen이 true로 남아있는 지난 차시 시험이
            // 제출 안 한 학생에게만 몇 주째 계속 뜨는 문제가 있어서(2026-09-24, 김나경 8차시 건),
            // 차시 날짜가 이틀 이상 지났으면 열려있어도 안 보여준다(다른 학생들과 화면 통일).
            if (!e.submitOpen) { diag.push({ name:e.name, sess:e.sessLabel, reason:'아직 "▶ 응시 시작"을 안 눌렀어요' }); return false; }
            if (e.date) {
              var dms = Date.parse(String(e.date).replace(/\./g,'-'));
              if (!isNaN(dms) && dms < Date.now() - 2*24*60*60*1000) {
                diag.push({ name:e.name, sess:e.sessLabel, reason:'차시 날짜('+e.date+')가 이틀 넘게 지나서 숨겨졌어요 — 차시 날짜를 오늘로 바꾸면 떠요' });
                return false;
              }
            }
            return true;
          });
          return { exams: result, diag: diag };
        });
      });
    });
  });
};
// 학생 제출 — 한 번 내면 못 고침(이미 있으면 거부)
api.submitExamAnswers = function(db, p){
  var eid = String(p.examId), sid = String(p.studentId);
  var docId = eid+'__'+sid;
  var answers = {};
  try { answers = (typeof p.answers==='string') ? JSON.parse(p.answers) : (p.answers||{}); } catch(e) { answers = {}; }
  return Promise.all([ db.collection('exams').doc(eid).get(), myLateOpens(db, sid) ]).then(function(two){
    var ex = two[0];
    if (!ex.exists || (ex.data().submitOpen!==true && !two[1][eid])) return { success:false, msg:'지금은 제출할 수 없어요. (마감됨)' };
    // doc().get()으로 존재 확인하면 보안 규칙상 없는 문서라 권한거부로 막힐 수 있어서(getMyOpenExams와 동일한 이유), 쿼리로 우회
    return db.collection('exam_submissions').where('examId','==',eid).where('studentId','==',sid).get().then(function(qs){
      if (!qs.empty) return { success:false, msg:'이미 제출했어요.' };
      var leaveLog = []; try { leaveLog = (typeof p.leaveLog==='string') ? JSON.parse(p.leaveLog) : (p.leaveLog||[]); } catch(e) { leaveLog = []; }
      // 제출 자체(핵심 데이터)는 먼저 확실히 저장한다 — 자기채점 저장이 막히더라도 제출은 절대 실패하면 안 됨.
      return db.collection('exam_submissions').doc(docId).set({
        id:docId, examId:eid, sessionId:String(p.sessionId||ex.data().sessionId||''),
        studentId:sid, studentName:p.studentName||'', answers:answers,
        leaveCount:Number(p.leaveCount||0), leaveLog:leaveLog,
        graded:false, submittedAt:nowStr(), submittedAtMs:Date.now()
      }).then(function(){
        // 제출 즉시 학생에게 "몇 번을 틀렸는지"만 보여주기 위한 자기 채점(정답 자체는 화면에 안 보여줌).
        // 반마다 시험이 달라서 이 정도 노출은 감수하기로 함(사용자 확인) — 공식 성적(scores)은
        // 그대로 기존처럼 교사 화면(실시간 구독/마감)에서 채점돼 별도로 기록됨, 여기선 표시만 함.
        return db.collection('exam_keys').doc(eid).get().then(function(keyDoc){
          var key = (keyDoc.exists && Array.isArray(keyDoc.data().answerKey)) ? keyDoc.data().answerKey : [];
          var score = 0, total = 0, wrongQuestions = [];
          key.forEach(function(r){
            if (r.correct == null) return;
            if (isManualShortQuestion(r)) return; // 문자 정답 주관식은 자기채점(맞았는지 표시)에서 제외 — 선생님이 직접 채점
            total += Number(r.points) || 0;
            if (answerMatches(answers[r.q], r.correct, r.type)) score += Number(r.points) || 0;
            else wrongQuestions.push(r.q);
          });
          wrongQuestions.sort(function(a,b){ return a-b; });
          score = Math.round(score*10)/10; total = Math.round(total*10)/10;
          // 새로고침 후에도 "제출 완료" 카드에 점수·틀린 문항을 계속 보여주기 위해 자기채점 결과를 제출 문서에 저장 시도.
          // 이 update가 보안 규칙상 막혀 있어도(권한거부) 제출 자체는 이미 성공했으므로 무시하고 넘어간다.
          return db.collection('exam_submissions').doc(docId).update({ selfScore:score, selfTotal:total, selfWrongQuestions:wrongQuestions }).catch(function(err){
            console.error('[submitExamAnswers] 자기채점 결과 저장 실패(제출 자체는 성공, Firestore 규칙에 exam_submissions update 허용 필요):', err);
          }).then(function(){ return { success:true, score:score, total:total, wrongQuestions:wrongQuestions }; });
        }).catch(function(err){
          console.error('[submitExamAnswers] 자기채점 실패(제출 자체는 성공):', err);
          return { success:true };
        });
      }, function(err){
        console.error('[submitExamAnswers] 제출 저장 실패:', err);
        return { success:false, msg:(err&&err.message)||'제출에 실패했어요. 다시 시도해주세요.' };
      });
    });
  });
};
// 교사 화면: 이 시험에 들어온 제출 답안들
api.getExamSubmissions = function(db, p){
  return db.collection('exam_submissions').where('examId','==',String(p.examId)).get().then(function(snap){
    return { submissions: docsToArr(snap).map(function(r){
      return { id:r.id, examId:r.examId, sessionId:r.sessionId, studentId:r.studentId,
        studentName:r.studentName||'', answers:r.answers||{}, graded:r.graded===true, submittedAt:r.submittedAt||'',
        leaveCount:Number(r.leaveCount||0), leaveLog:r.leaveLog||[], manualScores:r.manualScores||{},
        submittedAtMs:Number(r.submittedAtMs||0), selfWrongQuestions:r.selfWrongQuestions||null };
    }) };
  });
};
api.markSubmissionGraded = function(db, p){
  return db.collection('exam_submissions').doc(String(p.id)).update({ graded:true })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
// 주관식(문자 정답) 문항에 선생님이 직접 매긴 점수 — {문항번호: 점수} 통째로 저장(교사/조교 전용, 규칙상 이미 허용됨)
api.setSubmissionManualScore = function(db, p){
  var manualScores = {};
  try { manualScores = (typeof p.manualScores==='string') ? JSON.parse(p.manualScores) : (p.manualScores||{}); } catch(e) { manualScores = {}; }
  return db.collection('exam_submissions').doc(String(p.id)).update({ manualScores: manualScores })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

/* === 과제 (session.html 과제 탭) === */
api.addHwItem = function(db, p){
  var id = genId('hw');
  return db.collection('homeworks').doc(id).set({
    id:id, sessionId:String(p.sessionId), name:p.name||'과제', range:p.range||'', createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.getHwItems = function(db, p){
  return db.collection('homeworks').where('sessionId','==',String(p.sessionId)).get().then(function(snap){
    var hws = docsToArr(snap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? -1 : 1; })
      .map(function(r){ return { id:String(r.id), sessionId:String(r.sessionId), name:r.name||'', range:r.range||'', createdAt:r.createdAt||'' }; });
    return { homeworks: hws };
  });
};
api.deleteHwItem = function(db, p){
  // 학생별 완료/제출 기록(hw_status)은 지우지 않고 그대로 둔다 — 지웠더니 학생 상세 패널의
  // "과제 이력"과 신호판(과제 미제출 신호)에서 과거 기록까지 통째로 사라지는 문제가 있었음
  // (2026-09-06). "미이행 목록"처럼 지금 처리해야 할 화면에서만 hwMap 조회로 걸러내고,
  // 이력/신호판처럼 지난 기록을 보여줘야 하는 화면에서는 그대로 다 보여준다(과목명은 "(삭제된 과제)").
  return db.collection('homeworks').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
api.updateHwItem = function(db, p){
  var data={};
  if(p.name!==undefined) data.name=p.name;
  if(p.range!==undefined) data.range=p.range;
  return db.collection('homeworks').doc(String(p.id)).update(data)
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
// 반별 '숙제왕 베스트 2' 요약 — 학생은 서로의 숙제 기록을 못 읽게 막혀있어서(Firestore 규칙),
// 교사/조교가 숙제 채점을 저장할 때마다 이 반의 순위를 다시 계산해서 이름 2명만 별도 문서로 저장해둠.
// 점수/구체 기록은 안 들어가고 이름만 있어서 학생이 읽어도 프라이버시 문제 없음.
// 숙제 하나 누를 때마다 그 반의 숙제 기록 전체(수백 건)를 서버에서 다시 읽던 것 → 구독해 둔 값으로 계산 (2026-12-26)
function recomputeClassHwLeaderboard(db, classId){
  if(!classId) return Promise.resolve();
  return runMerged('hwking_'+classId, function(){ return _liveReady.then(function(ldb){ return recomputeClassHwLeaderboardNow(ldb, classId); }); });
}
var _hwKingLast = {};
function recomputeClassHwLeaderboardNow(db, classId){
  return db.collection('sessions').where('classId','==',String(classId)).get().then(function(snap){
    var sessionIds = snap.docs.filter(function(d){ return d.data().deleted !== true; }).map(function(d){ return d.id; });
    if(!sessionIds.length) return null;
    return Promise.all(sessionIds.map(function(sid){ return db.collection('hw_status').where('sessionId','==',sid).get(); }));
  }).then(function(snaps){
    if(!snaps) return db.collection('class_hw_leaderboard').doc(String(classId)).set({ classId:String(classId), top:[], updatedAt:nowStr() });
    var tally={};
    snaps.forEach(function(snap){
      snap.forEach(function(doc){
        var d=doc.data(); var sid=String(d.studentId);
        if(!tally[sid]) tally[sid]={complete:0};
        if(d.pass==='complete') tally[sid].complete++;
      });
    });
    var ids=Object.keys(tally).filter(function(id){ return tally[id].complete>0; });
    if(!ids.length) return db.collection('class_hw_leaderboard').doc(String(classId)).set({ classId:String(classId), top:[], updatedAt:nowStr() });
    return Promise.all(ids.map(function(id){ return db.collection('students').doc(id).get(); })).then(function(docs){
      var nameMap={}; docs.forEach(function(d){ if(d.exists) nameMap[d.id]=d.data().name||d.id; });
      var ranked = ids.map(function(id){ return { studentId:id, name:nameMap[id]||id, complete:tally[id].complete }; })
        .sort(function(a,b){ if(b.complete!==a.complete) return b.complete-a.complete; return a.name.localeCompare(b.name,'ko'); })
        .slice(0,2);
      var sig = JSON.stringify(ranked);
      if (_hwKingLast[classId] === sig) return;
      return db.collection('class_hw_leaderboard').doc(String(classId)).set({ classId:String(classId), top:ranked, updatedAt:nowStr() }).then(function(){ _hwKingLast[classId] = sig; });
    });
  }).catch(function(){});
}
api.setHwStatus = function(db, p){
  var key = String(p.sessionId)+'__'+String(p.studentId)+'__'+String(p.hwId);
  return db.collection('hw_status').doc(key).set({
    id:key, sessionId:String(p.sessionId), studentId:String(p.studentId), hwId:String(p.hwId),
    pass:p.pass||'', feedback:p.feedback||''
  },{merge:true}).then(function(){
    _liveReady.then(function(ldb){ return ldb.collection('sessions').doc(String(p.sessionId)).get(); }).then(function(d){
      if(d.exists) recomputeClassHwLeaderboard(db, d.data().classId);
    }).catch(function(){});
    return { success:true };
  });
};
api.getHwStatuses = function(db, p){
  return db.collection('hw_status').where('sessionId','==',String(p.sessionId)).get().then(function(snap){
    var list = docsToArr(snap).map(function(r){
      return { studentId:String(r.studentId), hwId:String(r.hwId), pass:r.pass||'', feedback:r.feedback||'',
        submissionUrls:hwUrlsToArray(r.submissionUrl), submittedAt:r.submittedAt||'', lastReminderAt:r.lastReminderAt||'' };
    });
    return { statuses: list };
  });
};

// 학생이 증빙 사진/파일을 올리거나 지우면, 갱신된 전체 목록(최대 6장)을 통째로 저장 (교사가 매긴 pass/feedback은 건드리지 않음)
// Firestore 규칙의 hasOnly(['submissionUrl','submittedAt']) 필드명은 그대로 두고 값만 배열로 씀(규칙 재배포 불필요).
api.submitHwProof = function(db, p){
  var key = String(p.sessionId)+'__'+String(p.studentId)+'__'+String(p.hwId);
  var urls=[];
  try{ urls = JSON.parse(p.urls||'[]'); }catch(e){ urls=[]; }
  if (!Array.isArray(urls)) urls=[];
  urls = urls.filter(function(u){ return u; }).slice(0,10);
  return db.collection('hw_status').doc(key).set({
    id:key, sessionId:String(p.sessionId), studentId:String(p.studentId), hwId:String(p.hwId),
    submissionUrl:urls, submittedAt:nowStr()
  },{merge:true}).then(function(){
    db.collection('students').doc(String(p.studentId)).get().then(function(d){
      var nm=d.exists?(d.data().name||p.studentId):p.studentId;
      logActivity(db, p.studentId, nm, 'student', nm+'(학생)님이 숙제 증빙 사진을 제출했습니다.', 'HW_SUBMIT');
      if (urls.length) notifyTeacherProofUpload('hw', nm, p.hwName||'', urls.length);
    });
    return { success:true };
  });
};

// 재촉 알림톡 발송 후 마지막 발송 시각 기록 + 이력에 누적 (여러 번 보낸 기록을 다 볼 수 있게)
api.markHwReminderSent = function(db, p){
  var key = String(p.sessionId)+'__'+String(p.studentId)+'__'+String(p.hwId);
  var ref = db.collection('hw_status').doc(key);
  var entry = { at:nowStr(), by:p.by||'', text:p.text||'' };
  return ref.get().then(function(doc){
    var logs = (doc.exists && doc.data().reminderLogs) || [];
    logs = logs.concat([entry]).slice(-30); // 최근 30건까지만 보관
    return ref.set({
      lastReminderAt:entry.at, lastReminderBy:entry.by, lastReminderText:entry.text, reminderLogs:logs
    },{merge:true}).then(function(){
      logActivity(db, p.by||'', p.by||'', 'teacher', (p.by||'선생님')+'님이 '+(p.studentName||p.studentId)+' 학생에게 ['+(p.hwName||'숙제')+'] 재촉 알림톡을 보냈습니다.', 'HW_REMINDER_SENT');
      return { success:true };
    });
  });
};

// "YYYY.MM.DD HH:MM"(nowStr()) 문자열을 타임스탬프(ms)로 변환 — 실패하면 null
function parseNowStrMs(s){
  var m = String(s||'').match(/^(\d{4})\.(\d{2})\.(\d{2})\s+(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2])-1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}
// submissionUrl 필드가 예전엔 문자열 하나였고 지금은 배열임 — 둘 다 안전하게 배열로 통일
function hwUrlsToArray(v){
  if (Array.isArray(v)) return v.filter(function(u){ return u; });
  if (v) return [v];
  return [];
}

// 학생 마이페이지: 내 과제 전체 현황 (과제명/반/차시/상태/제출증빙 포함해서 조립)
api.getMyHomeworkStatus = function(db, p){
  var studentId = String(p.studentId);
  var classesP = db.collection('classes').get(); classesP.catch(function(){});
  return db.collection('hw_status').where('studentId','==',studentId).get().then(function(snap){
    var rows = docsToArr(snap);
    if (!rows.length) return { items: [] };
    var hwIds=[], sessionIds=[];
    rows.forEach(function(r){
      if (hwIds.indexOf(r.hwId) < 0) hwIds.push(r.hwId);
      if (sessionIds.indexOf(r.sessionId) < 0) sessionIds.push(r.sessionId);
    });
    return Promise.all([
      Promise.all(hwIds.map(function(id){ return db.collection('homeworks').doc(id).get(); })),
      Promise.all(sessionIds.map(function(id){ return db.collection('sessions').doc(id).get(); }))
    ]).then(function(res){
      var hwMap={}; res[0].forEach(function(d){ if(d.exists) hwMap[d.id]=d.data(); });
      var sesMap={}; res[1].forEach(function(d){ if(d.exists) sesMap[d.id]=d.data(); });
      var classIds=[];
      Object.keys(sesMap).forEach(function(k){ var cid=String(sesMap[k].classId||''); if(cid && classIds.indexOf(cid)<0) classIds.push(cid); });
      return classesP.then(function(classDocs){
        var clsMap={}; classDocs.forEach(function(d){ if(d.exists) clsMap[d.id]=d.data(); });
        var items = rows.filter(function(r){ return hwMap[r.hwId]; }).map(function(r){
          var hw=hwMap[r.hwId]||{}, ses=sesMap[r.sessionId]||{}, cls=clsMap[String(ses.classId||'')]||{};
          return {
            id:r.id, sessionId:String(r.sessionId), hwId:String(r.hwId),
            hwName:hw.name||'(삭제된 과제)', pass:r.pass||'', feedback:r.feedback||'',
            submissionUrls:hwUrlsToArray(r.submissionUrl), submittedAt:r.submittedAt||'',
            sessionNum:ses.sessionNum||'', sessionDate:ses.date||'',
            classId:String(ses.classId||''), className:cls.name||''
          };
        });
        items.sort(function(a,b){ return (a.sessionDate||'') < (b.sessionDate||'') ? 1 : -1; });
        return { items: items };
      });
    });
  });
};

// 선생님/조교용: 전체 반 기준 '일부미이행/미이행' 과제 목록 (숙제관리 화면)
/* === 신호판 (연속 결석 + 과제 미제출 기준으로 관리가 필요한 학생 자동 감지) === */
api.getSignalBoard = function(db){
  return Promise.all([
    db.collection('students').where('role','==','student').get(),
    db.collection('sessions').get(),
    db.collection('attendance').get(),
    db.collection('hw_status').where('pass','in',['incomplete','partial','notsub']).get(),
    db.collection('student_signals').get()
  ]).then(function(res){
    var students = docsToArr(res[0]).filter(function(s){ return s.active!==false; });
    var sessions = liveSessions(docsToArr(res[1]));
    var attendance = docsToArr(res[2]);
    var hwIncomplete = docsToArr(res[3]);
    var signalDocs = docsToArr(res[4]);
    var signalMap = {}; signalDocs.forEach(function(s){ signalMap[s.id]=s; });

    // 반별로 세션을 sessionNum 내림차순 정렬해서 캐시
    var sessionsByClass = {};
    sessions.forEach(function(s){
      var cid = String(s.classId||'');
      if (!sessionsByClass[cid]) sessionsByClass[cid]=[];
      sessionsByClass[cid].push(s);
    });
    Object.keys(sessionsByClass).forEach(function(cid){
      sessionsByClass[cid].sort(function(a,b){ return Number(b.sessionNum||0)-Number(a.sessionNum||0); });
    });
    // 출석: sessionId+studentId -> status
    var attMap = {};
    attendance.forEach(function(a){ attMap[String(a.sessionId)+'__'+String(a.studentId)] = a.status||''; });
    // 과제 미제출 개수: studentId -> count
    var hwCount = {};
    hwIncomplete.forEach(function(h){ var sid=String(h.studentId); hwCount[sid]=(hwCount[sid]||0)+1; });

    var items = students.map(function(stu){
      var sid = String(stu.id);
      var cid = String(stu.classId||'');
      var classSessions = sessionsByClass[cid]||[];
      var consecutiveAbsent = 0;
      for (var i=0;i<classSessions.length;i++){
        var st = attMap[String(classSessions[i].id)+'__'+sid];
        if (st===undefined) break; // 출석 기록 자체가 없으면 중단(아직 진행 안 한 차시로 간주)
        if (st==='결석') consecutiveAbsent++;
        else break;
      }
      var hwMissing = hwCount[sid]||0;
      var level = 'ok';
      if (consecutiveAbsent>=2 || hwMissing>=3) level='danger';
      else if (consecutiveAbsent===1 || hwMissing===2) level='warn';
      else if (hwMissing===1) level='watch';
      var sig = signalMap[sid] || {};
      return {
        studentId: sid, name: stu.name||sid, classId: cid,
        parentPhone: stu.parentPhone||'', studentPhone: stu.id||'',
        consecutiveAbsent: consecutiveAbsent, hwMissing: hwMissing,
        level: level, memo: sig.memo||'', dismissed: !!sig.dismissed
      };
    }).filter(function(it){ return it.level!=='ok'; });

    return { items: items };
  });
};
api.setSignalMemo = function(db, p){
  return db.collection('student_signals').doc(String(p.studentId)).set({
    id:String(p.studentId), memo:p.memo||'', updatedAt:nowStr()
  },{merge:true}).then(function(){ return { success:true }; });
};
api.setSignalDismissed = function(db, p){
  return db.collection('student_signals').doc(String(p.studentId)).set({
    id:String(p.studentId), dismissed: !!(p.dismissed==='true'||p.dismissed===true), updatedAt:nowStr()
  },{merge:true}).then(function(){ return { success:true }; });
};

// ── 일정 달력 (2026-09-29 추가) ──
// 시험기간·등원일처럼 "반마다 날짜가 다른" 일정을 달력에 표시하기 위한 컬렉션.
// date~endDate로 여러 날 걸친 기간도 한 건으로 저장(시험기간). classIds가 빈 배열이면 전체 대상.
api.getCalendarEvents = function(db){
  return db.collection('calendar_events').get().then(function(snap){
    var list = docsToArr(snap);
    list.sort(function(a,b){ return String(a.date||'').localeCompare(String(b.date||'')); });
    return { events: list.map(function(e){
      return { id:String(e.id), date:e.date||'', endDate:e.endDate||'', title:e.title||'',
        type:e.type||'etc', classIds:Array.isArray(e.classIds)?e.classIds:[], memo:e.memo||'' };
    }) };
  });
};
api.saveCalendarEvent = function(db, p){
  var classIds=[];
  try{ classIds = JSON.parse(p.classIds||'[]'); }catch(e){ classIds=[]; }
  if(!Array.isArray(classIds)) classIds=[];
  var data = {
    date:String(p.date||''), endDate:String(p.endDate||''), title:String(p.title||'').trim(),
    type:String(p.type||'etc'), classIds:classIds, memo:String(p.memo||'').trim(), updatedAt:nowStr()
  };
  if(!data.date || !data.title) return Promise.resolve({ success:false, error:'날짜와 제목은 필수입니다.' });
  if(p.id){
    return db.collection('calendar_events').doc(String(p.id)).set(data,{merge:true}).then(function(){ return { success:true }; });
  }
  data.createdAt = nowStr();
  return db.collection('calendar_events').add(data).then(function(ref){ return { success:true, id:ref.id }; });
};
api.deleteCalendarEvent = function(db, p){
  return db.collection('calendar_events').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};

// ── 의무클리닉 전체 일시중지 (2026-10-02 추가) ──
// 시험기간처럼 의무클리닉을 아예 안 하는 기간에, 등록을 지우지 않고 통째로 멈추기 위한 설정.
// 멈춰 있는 동안 관리 화면 명단이 가려지고, Apps Script의 "오기 1시간 전 알림톡"도 발송되지 않음.
api.getMclinicPause = function(db){
  return db.collection('app_settings').doc('mclinic').get().then(function(doc){
    var d = doc.exists ? doc.data() : {};
    return { paused: d.paused===true, startDate:d.startDate||'', endDate:d.endDate||'', memo:d.memo||'', updatedAt:d.updatedAt||'' };
  });
};
api.setMclinicPause = function(db, p){
  return db.collection('app_settings').doc('mclinic').set({
    paused: String(p.paused)==='true',
    startDate: String(p.startDate||''), endDate: String(p.endDate||''),
    memo: String(p.memo||''), updatedAt: nowStr(), updatedBy: String(p.by||'')
  },{merge:true}).then(function(){ return { success:true }; });
};

// ── 주간지 나가는 요일 (2026-12-29) — app_settings/weekly.days = {반id: 0(일)~6(토), -1=안 냄}. 화면은 weekly-sheet.js ──
api.getWeeklyDays = function(db){
  return db.collection('app_settings').doc('weekly').get().then(function(doc){ return { days:(doc.exists && doc.data().days)||{} }; });
};
api.setWeeklyDay = function(db, p){
  var days = {}; days[String(p.classId)] = Number(p.day);
  return db.collection('app_settings').doc('weekly').set({ days:days, updatedAt:nowStr() },{merge:true}).then(function(){ return { success:true }; });
};

// ── 반별 팝업 (2026-10-01 추가) ──
// 관리 페이지에 들어왔을 때 반별로 띄우는 안내 팝업. 선생님·조교 모두에게 보임.
api.getClassPopups = function(db){
  return db.collection('class_popups').get().then(function(snap){
    var list = docsToArr(snap);
    list.sort(function(a,b){ return String(b.createdAt||'').localeCompare(String(a.createdAt||'')); });
    return { popups: list.map(function(p){
      return { id:String(p._docId||p.id), title:p.title||'', content:p.content||'',
        classIds:Array.isArray(p.classIds)?p.classIds:[], active:p.active!==false,
        startDate:p.startDate||'', endDate:p.endDate||'', createdAt:p.createdAt||'' };
    }) };
  });
};
api.saveClassPopup = function(db, p){
  var classIds=[];
  try{ classIds = JSON.parse(p.classIds||'[]'); }catch(e){ classIds=[]; }
  if(!Array.isArray(classIds)) classIds=[];
  var data = { title:String(p.title||'').trim(), content:String(p.content||'').trim(),
    classIds:classIds, active:String(p.active)!=='false',
    startDate:String(p.startDate||''), endDate:String(p.endDate||''), updatedAt:nowStr() };
  if(!data.title && !data.content) return Promise.resolve({ success:false, error:'제목이나 내용을 입력해주세요.' });
  if(p.id) return db.collection('class_popups').doc(String(p.id)).set(data,{merge:true}).then(function(){ return { success:true }; });
  data.createdAt = nowStr();
  return db.collection('class_popups').add(data).then(function(ref){ return { success:true, id:ref.id }; });
};
api.deleteClassPopup = function(db, p){
  return db.collection('class_popups').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};

// ── 홈페이지 팝업 (2026-10-12 추가) ──
// index.html 첫 화면에 방문자(비로그인 포함) 누구에게나 뜨는 팝업. 읽기는 공개(규칙: read if true).
api.getHomePopups = function(db){
  return db.collection('home_popups').get().then(function(snap){
    var list = docsToArr(snap);
    list.sort(function(a,b){ return String(b.createdAt||'').localeCompare(String(a.createdAt||'')); });
    return { popups: list.map(function(p){
      return { id:String(p._docId||p.id), title:p.title||'', content:p.content||'', color:p.color||'blue',
        allowReply:p.allowReply===true, replyPrompt:p.replyPrompt||'',
        active:p.active!==false, startDate:p.startDate||'', endDate:p.endDate||'', createdAt:p.createdAt||'' };
    }) };
  });
};
api.saveHomePopup = function(db, p){
  var data = { title:String(p.title||'').trim(), content:String(p.content||'').trim(), color:String(p.color||'blue'),
    allowReply:String(p.allowReply)==='true', replyPrompt:String(p.replyPrompt||'').trim(),
    active:String(p.active)!=='false', startDate:String(p.startDate||''), endDate:String(p.endDate||''), updatedAt:nowStr() };
  if(!data.title && !data.content) return Promise.resolve({ success:false, error:'제목이나 내용을 입력해주세요.' });
  if(p.id) return db.collection('home_popups').doc(String(p.id)).set(data,{merge:true}).then(function(){ return { success:true }; });
  data.createdAt = nowStr();
  return db.collection('home_popups').add(data).then(function(ref){ return { success:true, id:ref.id }; });
};
api.deleteHomePopup = function(db, p){
  return db.collection('home_popups').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};
// 팝업에 학생(방문자)이 쓴 글 — 비로그인도 쓸 수 있음(규칙에서 길이·필드 제한). 읽기·삭제는 선생님만.
api.submitHomePopupReply = function(db, p){
  var data = { popupId:String(p.popupId||''), popupTitle:String(p.popupTitle||'').slice(0,100),
    name:String(p.name||'').trim().slice(0,30), text:String(p.text||'').trim().slice(0,1000),
    studentId:String(p.studentId||''), createdAt:nowStr() };
  if(!data.popupId || !data.name || !data.text) return Promise.resolve({ success:false, error:'이름과 내용을 써주세요.' });
  // 🚨 "일부 학생만 전송이 안 되던" 문제(2026-10-14): 규칙의 isOwner(studentId) 비교는 로그인에 실제로 쓰인
  // 아이디 형식과 정확히 같아야 통과하는데, 예전에 저장된 세션엔 authId가 없거나 형식이 달라서(하이픈 유무 등)
  // 그 학생만 조용히 거부됐음. 거부되면 studentId를 빼고 한 번 더 저장함(글은 반드시 남게 — 이름은 그대로 들어감).
  // **이 재시도를 빼지 말 것.**
  return db.collection('home_popup_replies').add(data).then(function(){ return { success:true }; }, function(err){
    if (!data.studentId) return { success:false, error:(err && err.message) || '저장이 거부됐어요.' };
    var retry = { popupId:data.popupId, popupTitle:data.popupTitle, name:data.name, text:data.text, studentId:'', createdAt:data.createdAt };
    return db.collection('home_popup_replies').add(retry).then(function(){ return { success:true }; }, function(e2){
      return { success:false, error:(e2 && e2.message) || '저장이 거부됐어요.' };
    });
  });
};
api.getHomePopupReplies = function(db){
  return db.collection('home_popup_replies').get().then(function(snap){
    var list = docsToArr(snap);
    list.sort(function(a,b){ return String(b.createdAt||'').localeCompare(String(a.createdAt||'')); });
    return { success:true, replies: list.map(function(x){ x.id = x._docId || x.id; return x; }) };
  });
};
api.deleteHomePopupReply = function(db, p){
  return db.collection('home_popup_replies').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};

// ── 공지사항 (Firestore 공유, 전 기기에서 동일하게 보임) ──
/* ===== 수업 결과 알림톡 발송 이력 (2026-11-18 추가) =====
   예전엔 session.html이 localStorage에만 쌓아서 "보낸 컴퓨터"에서만 보였음.
   Firestore에 남겨서 어느 기기에서 보내든 어느 기기에서든 보이게 함. */
api.addSendLog = function(db, p){
  var id = (window.mkGenId ? window.mkGenId('slog') : ('slog_'+Date.now()+'_'+Math.random().toString(36).slice(2,7)));
  var recipients = [];
  try { recipients = JSON.parse(p.recipients || '[]'); } catch(e){ recipients = []; }
  return db.collection('send_logs').doc(id).set({
    id: id,
    sentAt: nowStr(),                       // "YYYY.MM.DD HH:MM" — 글자순 = 시간순
    sentAtIso: p.sentAtIso || '',
    classId: p.classId || '',
    className: p.className || '',
    sessionId: p.sessionId || '',
    sessionNum: p.sessionNum || '',
    success: String(p.success) === 'true',
    errorMsg: p.errorMsg || '',
    count: recipients.length,
    sentBy: p.sentBy || '',
    recipients: recipients
  }).then(function(){ return { success:true, id:id }; },
          function(e){ return { success:false, msg:(e && e.message) || '저장 실패' }; });
};
api.getSendLogs = function(db, p){
  var limit = parseInt(p && p.limit, 10) || 100;
  // sentAt 문자열이 시간순이라 그대로 내림차순 정렬하면 최신순이 됨
  return db.collection('send_logs').orderBy('sentAt','desc').limit(limit).get().then(function(snap){
    return { items: docsToArr(snap) };
  }, function(){
    // 색인이 없거나 조회가 막히면 전체를 읽어 직접 정렬 (건수가 많지 않은 컬렉션)
    return db.collection('send_logs').get().then(function(snap){
      var items = docsToArr(snap).sort(function(a,b){ return (b.sentAt||'') < (a.sentAt||'') ? -1 : 1; });
      return { items: items.slice(0, limit) };
    });
  });
};

api.getNotices = function(db){
  return db.collection('notices').get().then(function(snap){
    var items = docsToArr(snap);
    items.sort(function(a,b){ return (b.createdAt||'') < (a.createdAt||'') ? -1 : 1; });
    return { items: items };
  });
};
api.addNotice = function(db, p){
  var id = window.mkGenId ? window.mkGenId('notice') : ('notice_'+Date.now());
  return db.collection('notices').doc(id).set({
    id: id, title: p.title||'', content: p.content||'', createdAt: nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.deleteNotice = function(db, p){
  return db.collection('notices').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};

// 신호판에서 "과제 N건 미제출" 배지 클릭 시, 그 학생의 미제출/미이행 과제 목록만 가볍게 조회
api.getStudentHwIssues = function(db, p){
  var sid = String(p.studentId);
  return db.collection('hw_status').where('studentId','==',sid).where('pass','in',['incomplete','partial','notsub']).get().then(function(snap){
    var rows = docsToArr(snap);
    if (!rows.length) return { items: [] };
    var hwIds=[], sessionIds=[];
    rows.forEach(function(r){
      if (hwIds.indexOf(r.hwId) < 0) hwIds.push(r.hwId);
      if (sessionIds.indexOf(r.sessionId) < 0) sessionIds.push(r.sessionId);
    });
    return Promise.all([
      Promise.all(hwIds.map(function(id){ return db.collection('homeworks').doc(id).get(); })),
      Promise.all(sessionIds.map(function(id){ return db.collection('sessions').doc(id).get(); }))
    ]).then(function(res){
      var hwMap={}; res[0].forEach(function(d){ if(d.exists) hwMap[d.id]=d.data(); });
      var sesMap={}; res[1].forEach(function(d){ if(d.exists) sesMap[d.id]=d.data(); });
      var PASS_LABEL={incomplete:'미이행',partial:'일부미이행',notsub:'미제출'};
      var items = rows.map(function(r){
        var hw=hwMap[r.hwId]||{}, ses=sesMap[r.sessionId]||{};
        return {
          hwName: hw.name||'(삭제된 과제)',
          sessLabel: ses.label || (ses.sessionNum?ses.sessionNum+'차시':''),
          sessionNum: ses.sessionNum||0, date: ses.date||'',
          passLabel: PASS_LABEL[r.pass]||r.pass||''
        };
      });
      items.sort(function(a,b){ return bySessionDate(b,a); });
      return { items: items };
    });
  });
};
// ── 미니게임(똥 피하기): 하루 2회 도전, 주간(월요일 시작) 최고점 순위 ──
var GAME_UNLIMITED_IDS = ['1111']; // 테스트용 아이디 — 하루 제한 없이 계속 도전 가능
var GAME_MAX_ATTEMPTS = 2;
function gameMaxAttemptsFor(sid){ return GAME_UNLIMITED_IDS.indexOf(sid)>=0 ? Infinity : GAME_MAX_ATTEMPTS; }
// 학생이 게임을 직접 골라서 하는 방식이라, 게임별로 오늘 몇 번 남았는지를 다 같이 내려줌(선택 화면에서 바로 보여주기 위함).
// 순위 총점 계산은 게임 선택과 무관하게 그대로(이번 주에 한 게임들 각자 최고점을 다 더함).
api.getGameStatus = function(db, p){
  var sid = String(p.studentId);
  var today = localDateStr();
  var wk = weekKeyOf();
  var maxAttempts = gameMaxAttemptsFor(sid);
  var weekP = db.collection('game_scores').where('weekKey','==',wk).get(); weekP.catch(function(){});
  return db.collection('game_scores').where('date','==',today).where('studentId','==',sid).get().then(function(snap){
    var todayRows = docsToArr(snap);
    var byGame = {}; // gameKey -> { attemptsToday, todayScore }
    todayRows.forEach(function(r){
      var gk = r.gameKey || 'default';
      if (!byGame[gk]) byGame[gk] = { attemptsToday:0, todayScore:null };
      byGame[gk].attemptsToday++;
      byGame[gk].todayScore = Math.max(byGame[gk].todayScore||0, r.score||0);
    });
    var perGame = {};
    Object.keys(byGame).forEach(function(gk){
      var b = byGame[gk];
      perGame[gk] = {
        attemptsToday: b.attemptsToday,
        maxAttempts: (maxAttempts===Infinity ? -1 : maxAttempts),
        playedToday: b.attemptsToday >= maxAttempts,
        todayScore: b.todayScore
      };
    });
    return weekP.then(function(wsnap){
      // 종합 순위표: '이번 주 최고점 1개'가 아니라, 이번 주에 있었던 게임 종류별로 각자 최고점을 구해서 다 더한 총점 기준.
      var bestByStudentGame = {}; // studentId -> { gameKey -> {score, name} }
      // 똥피하기 전용 순위표: 이번 주 그 게임만 플레이한 점수를 전부 더한 누적점수 기준(따로 관리, 2026-09-08 추가)
      var defaultAgg = {}; // studentId -> { total, best, name }
      // 게임별 이번 주 기록(모든 게임, 2026-10-24 추가) — gameKey -> studentId -> { total, best, plays, name }
      var gameAgg = {};
      wsnap.forEach(function(d){
        var r = d.data();
        var gk = r.gameKey || 'default';
        if (!bestByStudentGame[r.studentId]) bestByStudentGame[r.studentId] = {};
        var cur = bestByStudentGame[r.studentId][gk];
        if (!cur || (r.score||0) > cur.score) {
          bestByStudentGame[r.studentId][gk] = { score:r.score||0, studentName:r.studentName||'' };
        }
        if (!gameAgg[gk]) gameAgg[gk] = {};
        var ga = gameAgg[gk][r.studentId] || (gameAgg[gk][r.studentId] = { total:0, best:0, plays:0, studentName:r.studentName||'' });
        ga.total += (r.score||0); ga.best = Math.max(ga.best, r.score||0); ga.plays++;
        if (gk === 'default') {
          if (!defaultAgg[r.studentId]) defaultAgg[r.studentId] = { total:0, best:0, studentName:r.studentName||'' };
          defaultAgg[r.studentId].total += (r.score||0);
          defaultAgg[r.studentId].best = Math.max(defaultAgg[r.studentId].best, r.score||0);
        }
      });
      var totals = Object.keys(bestByStudentGame).map(function(stuId){
        var games = bestByStudentGame[stuId];
        var total = 0, name = '';
        Object.keys(games).forEach(function(gk){ total += games[gk].score; name = games[gk].studentName || name; });
        return { studentId: stuId, studentName: name, score: total };
      });
      // 순위표는 상위 10명만 보여주지만, 본인이 11등 밖이면 "내 순위"를 따로 붙여서 항상 자기 기록이 보이게 함
      // (예전엔 10등 밖이면 자기 점수가 아예 안 보여서 "내 점수가 순위에 안 뜬다"는 문의가 있었음, 2026-09-18)
      function withMyRank(sorted){
        var top = sorted.slice(0,10);
        var myIdx = -1;
        for (var i=0;i<sorted.length;i++){ if (String(sorted[i].studentId)===sid){ myIdx=i; break; } }
        if (myIdx >= 10) { var me = Object.assign({}, sorted[myIdx], { rank: myIdx+1, outsideTop: true }); top.push(me); }
        return top;
      }
      var sortedTotals = totals.sort(function(a,b){ return b.score-a.score; });
      var list = withMyRank(sortedTotals);
      var defaultList = withMyRank(Object.keys(defaultAgg).map(function(stuId){
        var a = defaultAgg[stuId];
        return { studentId: stuId, studentName: a.studentName, total: a.total, best: a.best };
      }).sort(function(a,b){ return b.total-a.total; }));
      // 게임별 순위: 똥피하기는 누적점수, 나머지는 최고점 기준(관리자 순위표와 같은 기준)
      var gameWeekly = {};
      Object.keys(gameAgg).forEach(function(gk){
        gameWeekly[gk] = withMyRank(Object.keys(gameAgg[gk]).map(function(stuId){
          var a = gameAgg[gk][stuId];
          return { studentId: stuId, studentName: a.studentName, total: a.total, best: a.best, plays: a.plays };
        }).sort(function(a,b){ return gk==='default' ? (b.total-a.total) : (b.best-a.best || b.total-a.total); }));
      });
      return {
        maxAttempts: (maxAttempts===Infinity ? -1 : maxAttempts),
        perGame: perGame, leaderboard: list, defaultWeekly: defaultList, gameWeekly: gameWeekly, weekKey: wk,
        myWeekCount: (bestByStudentGame[sid] ? Object.keys(bestByStudentGame[sid]).length : 0)
      };
    });
  });
};
api.submitGameScore = function(db, p){
  var sid = String(p.studentId);
  var today = localDateStr();
  var wk = weekKeyOf();
  var gameKey = p.gameKey||'default';
  var maxAttempts = gameMaxAttemptsFor(sid);
  return db.collection('game_scores').where('date','==',today).where('studentId','==',sid).where('gameKey','==',gameKey).get().then(function(snap){
    if (snap.size >= maxAttempts) return { success:false, msg:'오늘 이 게임은 더 이상 도전할 수 없어요.' };
    var id = today+'__'+sid+'__'+genId('g');
    return db.collection('game_scores').doc(id).set({
      id:id, studentId:sid, studentName:p.studentName||'', score:Number(p.score)||0, date:today, weekKey:wk,
      gameKey:gameKey, createdAt:nowStr()
    }).then(function(){ return { success:true }; });
  });
};

/* === 똥 피하기 게임 — 보너스 글자/점수 설정 === */
var DEFAULT_BONUS_ITEMS = [{ char:'복', points:5 }, { char:'워', points:7 }];
// 교사용 게임 순위표(admin.html "🏆 게임 순위표", 2026-09-19 추가) — 학생용 getGameStatus는 상위 10명만 주지만
// 여기는 그 주의 전체 학생 순위 + 게임별 내역 + 최근 플레이 기록까지 다 내려줌. 기록 전체를 한 번 읽어서 주(weekKey) 목록도 같이 만듦.
api.getGameAdminBoard = function(db, p){
  var wantWeek = (p && p.weekKey) ? String(p.weekKey) : weekKeyOf();
  return db.collection('game_scores').get().then(function(snap){
    var all = docsToArr(snap);
    var weekSet = {};
    all.forEach(function(r){ if (r.weekKey) weekSet[r.weekKey] = true; });
    var weeks = Object.keys(weekSet).sort().reverse();
    if (weeks.indexOf(wantWeek) < 0) weeks.unshift(wantWeek);
    var rows = all.filter(function(r){ return r.weekKey === wantWeek; });
    var byStu = {}; // studentId -> { name, games:{gk:{best,total,plays}} }
    rows.forEach(function(r){
      var gk = r.gameKey || 'default';
      var st = byStu[r.studentId] || (byStu[r.studentId] = { studentId:r.studentId, studentName:r.studentName||'', games:{} });
      if (r.studentName) st.studentName = r.studentName;
      var g = st.games[gk] || (st.games[gk] = { best:0, total:0, plays:0 });
      g.best = Math.max(g.best, r.score||0); g.total += (r.score||0); g.plays++;
    });
    var overall = Object.keys(byStu).map(function(id){
      var st = byStu[id], total = 0, plays = 0;
      Object.keys(st.games).forEach(function(gk){ total += st.games[gk].best; plays += st.games[gk].plays; });
      return { studentId:id, studentName:st.studentName, score:total, plays:plays, games:st.games };
    }).sort(function(a,b){ return b.score-a.score; });
    var perGame = {}; // gk -> [{studentId, studentName, best, total, plays}] (best 순)
    Object.keys(byStu).forEach(function(id){
      var st = byStu[id];
      Object.keys(st.games).forEach(function(gk){
        (perGame[gk] = perGame[gk] || []).push({ studentId:id, studentName:st.studentName, best:st.games[gk].best, total:st.games[gk].total, plays:st.games[gk].plays });
      });
    });
    Object.keys(perGame).forEach(function(gk){
      perGame[gk].sort(function(a,b){ return (gk==='default') ? (b.total-a.total) : (b.best-a.best); });
    });
    var recent = rows.slice().sort(function(a,b){ return (b.createdAt||'') < (a.createdAt||'') ? -1 : 1; }).slice(0,100)
      .map(function(r){ return { studentId:r.studentId, studentName:r.studentName||'', gameKey:r.gameKey||'default', score:r.score||0, createdAt:r.createdAt||'', date:r.date||'' }; });
    return { weekKey:wantWeek, weeks:weeks, overall:overall, perGame:perGame, recent:recent, totalPlays:rows.length, playerCount:overall.length };
  });
};
api.getGameSettings = function(db){
  return db.collection('game_settings').doc('default').get().then(function(doc){
    var items = (doc.exists && Array.isArray(doc.data().bonusItems) && doc.data().bonusItems.length)
      ? doc.data().bonusItems : DEFAULT_BONUS_ITEMS;
    return { bonusItems: items };
  });
};
api.setGameSettings = function(db, p){
  var items = [];
  try { items = typeof p.bonusItems==='string' ? JSON.parse(p.bonusItems) : (p.bonusItems||[]); } catch(e) { items = []; }
  items = items.filter(function(it){ return it && String(it.char||'').trim(); })
    .map(function(it){ return { char:String(it.char).trim(), points:Number(it.points)||0 }; });
  if (!items.length) return Promise.resolve({ success:false, msg:'보너스 글자를 하나 이상 등록해주세요.' });
  return db.collection('game_settings').doc('default').set({ bonusItems:items })
    .then(function(){ return { success:true }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};

/* === 공수2 용어 타자 — 선생님이 뺀 용어 목록 (2026-10-22) === */
// 용어 자체는 mathterm-game.js에 들어있고, 여기엔 '게임에서 뺄 용어 이름'만 저장함(game_settings/mathterm.hidden)
api.getMathtermSettings = function(db){
  return db.collection('game_settings').doc('mathterm').get().then(function(doc){
    var h = (doc.exists && Array.isArray(doc.data().hidden)) ? doc.data().hidden : [];
    return { hidden: h };
  });
};
api.setMathtermHidden = function(db, p){
  var h = [];
  try { h = typeof p.hidden==='string' ? JSON.parse(p.hidden) : (p.hidden||[]); } catch(e) { h = []; }
  h = h.map(function(x){ return String(x||'').trim(); }).filter(Boolean);
  return db.collection('game_settings').doc('mathterm').set({ hidden:h, updatedAt:nowStr() })
    .then(function(){ return { success:true, hidden:h }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};

/* === 문장 빨리 쓰기 미니게임 — 문제(문장) 관리 === */
// 화면에 나온 문장을 그대로 똑같이 타이핑해서 맞히는 게임. '단어 빨리치기'와는 별도의 문제은행 사용.
api.addTypingSentence = function(db, p){
  var text = String(p.text||'').trim();
  if (!text) return Promise.resolve({ success:false, msg:'문장을 입력해주세요.' });
  var id = genId('ts');
  return db.collection('typing_sentences').doc(id).set({ id:id, text:text, createdAt:nowStr() })
    .then(function(){ return { success:true, id:id }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};
api.getTypingSentences = function(db){
  return db.collection('typing_sentences').get().then(function(snap){
    var items = docsToArr(snap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? 1 : -1; });
    return { sentences: items.map(function(r){ return { id:r.id, text:r.text||'' }; }) };
  });
};
api.deleteTypingSentence = function(db, p){
  return db.collection('typing_sentences').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

// ── 문제 유형 (2026-09-21 추가) ──
// 선생님이 등록해둔 유형 이름 목록(problem_types). 답안 등록 때 문항마다 유형을 붙이고(exam_keys.answerKey[].category),
// 학생에게 보여줄 수 있게 정답이 아닌 유형 이름만 exams.questionCategories 배열로 공개함.
api.getProblemTypes = function(db){
  return db.collection('problem_types').get().then(function(snap){
    var items = docsToArr(snap).sort(function(a,b){ return (a.order||0)-(b.order||0) || (a.createdAt||'')<(b.createdAt||'') ? -1 : 1; });
    // source: 'ai'(AI가 지어낸 이름) / 'mathflat'(매쓰플랫 PDF에서 그대로 읽음) / ''(선생님이 직접 입력)
    return { types: items.map(function(r){ return { id:r.id, name:r.name||'', group:r.group||'', source:r.source||'' }; }) };
  });
};
api.addProblemType = function(db, p){
  var name = String(p.name||'').trim();
  if (!name) return Promise.resolve({ success:false, msg:'유형 이름을 입력해주세요.' });
  var id = genId('pt');
  return db.collection('problem_types').doc(id).set({ id:id, name:name, group:String(p.group||'').trim(), source:String(p.source||'').trim(), createdAt:nowStr() })
    .then(function(){ return { success:true, id:id }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};
// 유형 이름 통일 (2026-11-28) — AI가 임의로 지은 이름을 매쓰플랫에서 읽어온 정식 이름으로 바꿈.
// 이름이 시험 문서에 글자 그대로 박혀 있으므로(exams.questionCategories / exam_keys.answerKey[].category)
// 그 둘을 같이 바꿔야 "자주 틀리는 유형" 집계가 끊기지 않고 한 유형으로 이어진다.
api.mergeProblemType = function(db, p){
  var from = String(p.fromName||'').trim(), to = String(p.toName||'').trim();
  if (!from || !to) return Promise.resolve({ success:false, msg:'바꿀 이름과 기준 이름이 모두 필요해요.' });
  if (from === to) return Promise.resolve({ success:true, exams:0, note:'같은 이름' });
  return db.collection('exams').where('questionCategories','array-contains',from).get().then(function(snap){
    var docs = snap.docs || [];
    return Promise.all(docs.map(function(d){
      var cats = (d.data().questionCategories||[]).map(function(c){ return String(c)===from ? to : c; });
      return d.ref.update({ questionCategories: cats })
        .then(function(){
          return db.collection('exam_keys').doc(d.id).get().then(function(kd){
            if (!kd.exists) return null;
            var key = kd.data().answerKey || [];
            if (!key.some(function(r){ return String(r.category||'')===from; })) return null;
            return kd.ref.update({ answerKey: key.map(function(r){
              if (String(r.category||'')===from) r.category = to;
              return r;
            }) });
          }).catch(function(){ return null; });
        });
    })).then(function(){ return docs.length; });
  }).then(function(examCount){
    // problem_types 정리: 기준 이름이 이미 있으면 옛 이름을 지우고, 없으면 옛 문서의 이름만 바꿔서 남김
    return db.collection('problem_types').get().then(function(snap){
      var all = docsToArr(snap);
      var fromDocs = all.filter(function(t){ return String(t.name||'').trim()===from; });
      var toExists = all.some(function(t){ return String(t.name||'').trim()===to; });
      var jobs = fromDocs.map(function(t, i){
        var ref = db.collection('problem_types').doc(t._docId||t.id);
        if (!toExists && i===0) return ref.update({ name:to, source:'mathflat', mergedFrom:from, mergedAt:nowStr() });
        return ref.delete();
      });
      return Promise.all(jobs).then(function(){ return { success:true, exams:examCount }; });
    });
  }).then(function(r){ return r; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};
api.updateProblemType = function(db, p){
  var name = String(p.name||'').trim();
  if (!name) return Promise.resolve({ success:false, msg:'유형 이름을 입력해주세요.' });
  return db.collection('problem_types').doc(String(p.id)).update({ name:name, group:String(p.group||'').trim() })
    .then(function(){ return { success:true }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};
/* === 틀린 문제 키 포인트 (2027-01-01) — 시험마다 exam_keys/{시험id}__O__0 문서 하나에 { points:{ 번호:{t,by} } } ===
   이름을 O__0으로 둔 이유: 원본 문제 그림(O__번호)과 같은 규칙이 적용돼, 그 시험을 낸 학생·학부모가 마감 뒤에만 읽을 수 있음(규칙 추가 불필요) */
function keyPointRef(db, eid){ return db.collection('exam_keys').doc(String(eid)+'__O__0'); }
// 폰으로 낸 학생이 틀린 번호별 인원수 + 지금까지 쓴 키 포인트
api.getKeyPoints = function(db, p){
  var eid = String(p.examId);
  return Promise.all([ db.collection('exam_submissions').where('examId','==',eid).get(), db.collection('scores').where('examId','==',eid).get(),
    keyPointRef(db,eid).get(), db.collection('exam_keys').doc(eid).get(), db.collection('exams').doc(eid).get() ]).then(function(r){
    var scores = {}, cnt = {}, pts = (r[2].exists && r[2].data().points)||{}, key = {}, ex = r[4].exists ? r[4].data() : {};
    r[1].forEach(function(d){ scores[d.data().studentId] = d.data(); });
    r[0].forEach(function(d){ var s = d.data(); (wrongOf(scores[s.studentId], s)||[]).forEach(function(q){ cnt[q] = (cnt[q]||0)+1; }); });
    ((r[3].exists && r[3].data().answerKey)||[]).forEach(function(a){ key[a.q] = a; });
    return { success:true, items:Object.keys(cnt).map(Number).sort(function(a,b){ return a-b; }).map(function(q){
      var a = key[q]||{}, pt = pts[q]||{};
      return { q:q, count:cnt[q], text:pt.t||'', by:pt.by||'', img:q<=Number(ex.setO||0), sol:q<=Number(ex.setS||0),
        answer:(a.correct==null?[]:[].concat(a.correct)).map(function(v){ return a.type!=='short' && /^[1-5]$/.test(String(v)) ? '①②③④⑤'[v-1] : String(v); }).join(', ') };
    }) };
  });
};
// by='ai'면 이미 적힌 번호는 안 덮음(선생님이 고친 글 보호). 빈 글로 저장하면 지워짐
api.saveKeyPoints = function(db, p){
  var ref = keyPointRef(db, p.examId), ai = p.by==='ai';
  return db.runTransaction(function(t){
    return t.get(ref).then(function(d){
      var pts = Object.assign({}, (d.exists && d.data().points)||{}), n = 0;
      (p.items||[]).forEach(function(it){
        var q = Number(it.q), text = String(it.text||'').trim().slice(0,600);
        if (!q || (ai && ((pts[q]||{}).t || !text))) return;
        if (text) pts[q] = { t:text, by:p.by==='teacher'?'teacher':'ai' }; else delete pts[q];
        n++;
      });
      if (n) t.set(ref, { set:'P', points:pts });
      return n;
    });
  }).then(function(n){ return { success:true, saved:n }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};
/* === 학생 "틀린 문제 다시보기" (2026-12-28) — 폰으로 본 시험만, 응시가 마감된 뒤에만 === */
function wrongOf(score, sub){ return score && Array.isArray(score.wrongQuestions) ? score.wrongQuestions : (sub && Array.isArray(sub.selfWrongQuestions) ? sub.selfWrongQuestions : null); }
function myExamRecords(db, sid){
  return Promise.all([ db.collection('exam_submissions').where('studentId','==',sid).get(), db.collection('scores').where('studentId','==',sid).get() ]).then(function(r){
    var subs = {}, scores = {};
    r[0].forEach(function(d){ subs[d.data().examId] = d.data(); });
    r[1].forEach(function(d){ scores[d.data().examId] = d.data(); });
    return { subs:subs, scores:scores };
  });
}
api.getMyWrongReview = function(db, p){
  return myExamRecords(db, String(p.studentId)).then(function(R){
    return Promise.all(Object.keys(R.subs).map(function(eid){
      var wrong = wrongOf(R.scores[eid], R.subs[eid]);
      if (!wrong) return null;
      return db.collection('exams').doc(eid).get().then(function(d){
        if (!d.exists || d.data().submitOpen===true) return null;
        var ex = d.data();
        return db.collection('sessions').doc(String(ex.sessionId||R.subs[eid].sessionId||'-')).get().catch(function(){ return null; }).then(function(s){
          s = s && s.exists ? s.data() : {};
          return { examId:eid, name:ex.name||'시험', date:s.date||'', count:Number(ex.questionCount||0), wrong:wrong.length };
        });
      });
    }));
  }).then(function(l){ return { success:true, exams:l.filter(Boolean).sort(function(a,b){ return a.date<b.date?1:a.date>b.date?-1:0; }) }; });
};
api.getMyWrongDetail = function(db, p){
  var eid = String(p.examId);
  return Promise.all([ myExamRecords(db, String(p.studentId)), db.collection('exams').doc(eid).get(), keyPointRef(db,eid).get().catch(function(){ return null; }) ]).then(function(r){
    var sub = r[0].subs[eid], ex = r[1].exists && r[1].data();
    if (!sub || !ex) return { success:false, msg:'시험 기록을 찾지 못했어요.' };
    if (ex.submitOpen===true) return { success:false, msg:'아직 응시 중인 시험이에요. 마감된 뒤에 볼 수 있어요.' };
    return db.collection('exam_keys').doc(eid).get().then(function(k){
      var key = {}, points = (r[2] && r[2].exists && r[2].data().points)||{};
      ((k.exists && k.data().answerKey)||[]).forEach(function(a){ key[a.q] = a; });
      var ans = sub.answers||{};
      return { success:true, name:ex.name||'시험', items:(wrongOf(r[0].scores[eid], sub)||[]).slice().sort(function(a,b){ return a-b; }).map(function(q){
        var a = key[q]||{}, cat = (ex.questionCategories||[])[q-1] || a.category || (ex.setOTypes||[])[q-1] || '';
        if (cat==='?') cat = '';
        return { q:q, mine: ans[q]==null?'':ans[q], correct: a.correct==null?[]:[].concat(a.correct), type:a.type||'mc', category:cat, point:(points[q]||{}).t||'', img:q<=Number(ex.setO||0), sol:q<=Number(ex.setS||0) };
      }) };
    });
  });
};
api.deleteProblemType = function(db, p){
  return db.collection('problem_types').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
// 학생별 "자주 틀리는 유형" 집계 — scores.wrongQuestions(채점 때 기록) + exams.questionCategories(공개)로 계산.
// 학생 본인(마이페이지)과 선생님(학생 상세) 둘 다 씀. 유형이 안 붙은 시험은 집계에서 빠짐.
api.getWeakTypes = function(db, p){
  var sid = String(p.studentId||'');
  if (!sid) return Promise.resolve({ types:[], exams:[] });
  return Promise.all([
    db.collection('scores').where('studentId','==',sid).get(),
    db.collection('exam_submissions').where('studentId','==',sid).get().catch(function(){ return null; })
  ]).then(function(res){
    var scores = docsToArr(res[0]).filter(function(s){ return s.examId && s.pass!=='absent' && s.pass!=='' ; });
    var subWrong = {};
    if (res[1]) res[1].forEach(function(d){ var r=d.data(); if (Array.isArray(r.selfWrongQuestions)) subWrong[r.examId]=r.selfWrongQuestions; });
    var examIds = [];
    scores.forEach(function(s){ if (examIds.indexOf(s.examId)<0) examIds.push(s.examId); });
    // 점수 기록에 차시 번호가 이미 있으므로 시험과 차시를 동시에 물어봄
    scores.forEach(function(s){ if (s.sessionId) db.collection('sessions').doc(String(s.sessionId)).get().catch(function(){}); });
    return Promise.all(examIds.map(function(id){ return db.collection('exams').doc(String(id)).get(); })).then(function(exDocs){
      var exMap = {};
      exDocs.forEach(function(d){ if (d.exists) exMap[d.id]=d.data(); });
      var sessIds = [];
      examIds.forEach(function(id){ var ex=exMap[id]; if (ex && ex.sessionId && sessIds.indexOf(ex.sessionId)<0) sessIds.push(ex.sessionId); });
      return Promise.all(sessIds.map(function(id){ return db.collection('sessions').doc(String(id)).get(); })).then(function(sesDocs){
        var sesMap = {};
        sesDocs.forEach(function(d){ if (d.exists) sesMap[d.id]=d.data(); });
        // 일일테스트(daily)와 실전 모의고사(mock)는 난이도·출제범위가 달라서 따로 집계함 (2026-11-15)
        var tally = {}, tallyBy = { daily:{}, mock:{} }, examRows = [];
        scores.forEach(function(s){
          var ex = exMap[s.examId]; if (!ex) return;
          var kind = (ex.examType==='mock') ? 'mock' : 'daily';
          var sub = tallyBy[kind];
          var cats = Array.isArray(ex.questionCategories) ? ex.questionCategories : [];
          if (!cats.some(function(c){ return c; })) return;
          var wrong = Array.isArray(s.wrongQuestions) ? s.wrongQuestions : (subWrong[s.examId] || null);
          if (!wrong) return; // 오답 기록이 없는 옛 채점은 집계 불가
          var ses = sesMap[ex.sessionId] || {};
          var wrongCats = [];
          cats.forEach(function(c, i){
            if (!c) return;
            var q = i+1;
            if (!tally[c]) tally[c] = { name:c, total:0, wrong:0 };
            if (!sub[c]) sub[c] = { name:c, total:0, wrong:0 };
            tally[c].total++; sub[c].total++;
            if (wrong.indexOf(q)>=0) { tally[c].wrong++; sub[c].wrong++; wrongCats.push(c+'('+q+'번)'); }
          });
          examRows.push({ examId:s.examId, examName:ex.name||'시험', examType:kind, date:ses.date||'', sessLabel:ses.label||(ses.sessionNum?ses.sessionNum+'차시':''), score:s.score, wrongCount:wrong.length, wrongCats:wrongCats });
        });
        // 정렬은 "많이 틀린 순"이 먼저 — 비율로 먼저 줄 세우면 1문항 나와서 1개 틀린 유형(100%)이
        // 10문항 중 6개 틀린 유형(60%)보다 위로 올라와서 "자주 틀리는 유형"이라는 뜻과 어긋남(2026-11-07 수정)
        function toList(obj){
          return Object.keys(obj).map(function(k){ var t=obj[k]; t.rate = t.total ? Math.round(t.wrong/t.total*100) : 0; return t; })
            .sort(function(a,b){ return b.wrong-a.wrong || b.rate-a.rate || b.total-a.total; });
        }
        var types = toList(tally);
        examRows.sort(function(a,b){ return (a.date||'')<(b.date||'') ? 1 : -1; });
        return { types:types, typesDaily:toList(tallyBy.daily), typesMock:toList(tallyBy.mock), exams:examRows };
      });
    });
  });
};

/* ── 증빙 자동완료를 브라우저에서도 실행 (2026-11-23 추가) ──
   원래는 Apps Script 5분 트리거만 하던 일인데, Apps Script 쪽 Firestore 호출이
   할당량(429)으로 통째로 막히면 자동완료가 영영 안 되는 사고가 반복됨.
   그래서 선생님/조교가 관리 페이지(숙제관리·재시험 관리)를 열 때 브라우저에서도
   같은 처리를 한 번 돌림 — Apps Script가 죽어 있어도 화면을 열면 처리됨.
   Apps Script 쪽과 겹쳐도 안전함(이미 완료된 건은 대상에서 빠짐). */
var AUTO_COMPLETE_HOURS = 6;
var AUTO_COMPLETE_DAYS = 30;
function acStampStr(msAgo){
  var d = new Date(Date.now() - msAgo);
  function p(n){ return (n<10?'0':'')+n; }
  return d.getFullYear()+'.'+p(d.getMonth()+1)+'.'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());
}
api.runAutoCompleteLocal = function(db){
  var start  = acStampStr(AUTO_COMPLETE_DAYS*24*60*60*1000);
  var cutoff = acStampStr(AUTO_COMPLETE_HOURS*60*60*1000);
  var today  = localDateStr();
  var note = '제출하신 증빙이 ' + AUTO_COMPLETE_HOURS + '시간 동안 확인되지 않아 자동으로 완료 처리되었습니다.';
  // 같은 필드에 범위 조건 2개 → 복합 색인 불필요 (한쪽만 막으면 오래된 기록이 앞을 다 채움)
  return Promise.all([
    db.collection('hw_status').where('submittedAt','>=',start).where('submittedAt','<=',cutoff).get(),
    db.collection('scores').where('examSubmittedAt','>=',start).where('examSubmittedAt','<=',cutoff).get()
  ]).then(function(snaps){
    var jobs = [], done = 0;
    docsToArr(snaps[0]).forEach(function(r){
      if (parseNowStrMs(r.submittedAt) === null) return;
      if (r.pass === 'complete' || r.pass === 'na') return;
      var f = { pass:'complete', autoCompleted:true, autoCompletedAt:today };
      if (!r.feedback) f.feedback = note;
      done++;
      jobs.push(db.collection('hw_status').doc(r._docId || r.id).set(f, {merge:true}));
    });
    docsToArr(snaps[1]).forEach(function(r){
      if (parseNowStrMs(r.examSubmittedAt) === null) return;
      if (r.alertResolved) return;
      var f = { alertResolved:true, autoCompleted:true, autoCompletedAt:today };
      if (!r.feedback) f.feedback = note;
      done++;
      jobs.push(db.collection('scores').doc(r._docId || r.id).set(f, {merge:true}));
    });
    return Promise.all(jobs).then(function(){ return { success:true, count:done }; });
  }).catch(function(e){ return { success:false, msg:String(e && e.message || e) }; });
};

api.getIncompleteHomeworks = function(db){
  var classesP = db.collection('classes').get(); classesP.catch(function(){});
  return Promise.all([
    db.collection('hw_status').where('pass','in',['incomplete','partial','notsub']).get(),
    db.collection('hw_status').where('autoCompleted','==',true).get()
  ]).then(function(snaps){
    var rows = docsToArr(snaps[0]);
    // 자동완료(6시간 경과)된 건도, 제출 후 12시간이 안 지났으면 "자동완료" 배지를 달고 계속 보여줌
    // (12시간 지나면 화면에서 자연스럽게 빠짐 — 별도 정리 작업 불필요, 매번 지금 시각 기준으로 다시 계산)
    var autoRows = docsToArr(snaps[1]).filter(function(r){
      var ms = parseNowStrMs(r.submittedAt);
      return ms !== null && (Date.now() - ms) < 12*60*60*1000;
    });
    rows = rows.concat(autoRows);
    if (!rows.length) return { items: [] };
    var hwIds=[], sessionIds=[], studentIds=[];
    rows.forEach(function(r){
      if (hwIds.indexOf(r.hwId) < 0) hwIds.push(r.hwId);
      if (sessionIds.indexOf(r.sessionId) < 0) sessionIds.push(r.sessionId);
      if (studentIds.indexOf(r.studentId) < 0) studentIds.push(r.studentId);
    });
    return Promise.all([
      Promise.all(hwIds.map(function(id){ return db.collection('homeworks').doc(id).get(); })),
      Promise.all(sessionIds.map(function(id){ return db.collection('sessions').doc(id).get(); })),
      Promise.all(studentIds.map(function(id){ return db.collection('students').doc(id).get(); }))
    ]).then(function(res){
      var hwMap={}; res[0].forEach(function(d){ if(d.exists) hwMap[d.id]=d.data(); });
      var sesMap={}; res[1].forEach(function(d){ if(d.exists) sesMap[d.id]=d.data(); });
      var stuMap={}; res[2].forEach(function(d){ if(d.exists) stuMap[d.id]=d.data(); });
      var classIds=[];
      Object.keys(sesMap).forEach(function(k){ var cid=String(sesMap[k].classId||''); if(cid && classIds.indexOf(cid)<0) classIds.push(cid); });
      return classesP.then(function(classDocs){
        var clsMap={}; classDocs.forEach(function(d){ if(d.exists) clsMap[d.id]=d.data(); });
        // 지운 학생(students 문서가 없는 사람)의 기록은 목록에 안 띄움 (2026-11-05)
        // — 기록 자체는 Firestore에 그대로 남아있고, 화면·배지 숫자에서만 빠짐
        var items = rows.filter(function(r){ return hwMap[r.hwId] && stuMap[r.studentId]; }).map(function(r){
          var hw=hwMap[r.hwId]||{}, ses=sesMap[r.sessionId]||{}, cls=clsMap[String(ses.classId||'')]||{}, stu=stuMap[r.studentId]||{};
          return {
            id:r.id, sessionId:String(r.sessionId), hwId:String(r.hwId), studentId:String(r.studentId),
            pass:r.pass||'', feedback:r.feedback||'', autoCompleted:r.autoCompleted===true,
            submissionUrls:hwUrlsToArray(r.submissionUrl), submittedAt:r.submittedAt||'',
            lastReminderAt:r.lastReminderAt||'', lastReminderBy:r.lastReminderBy||'', lastReminderText:r.lastReminderText||'', reminderLogs:r.reminderLogs||[],
            hwName:hw.name||'(삭제된 과제)', sessionNum:ses.sessionNum||'', sessionDate:ses.date||'', sessLabel:ses.label||'',
            classId:String(ses.classId||''), className:cls.name||'',
            studentName:stu.name||r.studentId, studentPhone:r.studentId, parentPhone:stu.parentPhone||''
          };
        });
        // 자동완료된 건 맨 아래로, 그 앞은 학생이 방금 사진을 올려 확인이 필요한 것부터, 그 다음 오래된 순
        items.sort(function(a,b){
          if (a.autoCompleted !== b.autoCompleted) return a.autoCompleted ? 1 : -1;
          var aSub=a.submissionUrls.length?1:0, bSub=b.submissionUrls.length?1:0;
          if (aSub!==bSub) return bSub-aSub;
          return (a.sessionDate||'') < (b.sessionDate||'') ? -1 : 1;
        });
        return { items: items };
      });
    });
  });
};

// 재시험 필요(미통과) / 미응시 시험 목록 (완료 처리 안 된 것만, 숙제관리의 getIncompleteHomeworks와 동일한 패턴)
api.getExamAlerts = function(db){
  var classesP = db.collection('classes').get(); classesP.catch(function(){});
  return Promise.all([
    db.collection('scores').where('pass','in',['nosub','absent']).get(),
    db.collection('scores').where('autoCompleted','==',true).get()
  ]).then(function(snaps){
    var rows = docsToArr(snaps[0]).filter(function(r){ return !r.alertResolved; });
    // 자동완료(6시간 경과)된 건도, 제출 후 12시간이 안 지났으면 "자동완료" 배지를 달고 계속 보여줌
    var autoRows = docsToArr(snaps[1]).filter(function(r){
      var ms = parseNowStrMs(r.examSubmittedAt);
      return ms !== null && (Date.now() - ms) < 12*60*60*1000;
    });
    rows = rows.concat(autoRows);
    if (!rows.length) return { items: [] };
    var examIds=[], sessionIds=[], studentIds=[];
    rows.forEach(function(r){
      if (examIds.indexOf(r.examId) < 0) examIds.push(r.examId);
      if (sessionIds.indexOf(r.sessionId) < 0) sessionIds.push(r.sessionId);
      if (studentIds.indexOf(r.studentId) < 0) studentIds.push(r.studentId);
    });
    return Promise.all([
      Promise.all(examIds.map(function(id){ return db.collection('exams').doc(id).get(); })),
      Promise.all(sessionIds.map(function(id){ return db.collection('sessions').doc(id).get(); })),
      Promise.all(studentIds.map(function(id){ return db.collection('students').doc(id).get(); }))
    ]).then(function(res){
      var examMap={}; res[0].forEach(function(d){ if(d.exists) examMap[d.id]=d.data(); });
      var sesMap={}; res[1].forEach(function(d){ if(d.exists) sesMap[d.id]=d.data(); });
      var stuMap={}; res[2].forEach(function(d){ if(d.exists) stuMap[d.id]=d.data(); });
      var classIds=[];
      Object.keys(sesMap).forEach(function(k){ var cid=String(sesMap[k].classId||''); if(cid && classIds.indexOf(cid)<0) classIds.push(cid); });
      return classesP.then(function(classDocs){
        var clsMap={}; classDocs.forEach(function(d){ if(d.exists) clsMap[d.id]=d.data(); });
        // 지운 학생의 기록은 목록에 안 띄움 (2026-11-05, 숙제관리와 동일)
        var items = rows.filter(function(r){ return stuMap[r.studentId]; }).map(function(r){
          var ex=examMap[r.examId]||{}, ses=sesMap[r.sessionId]||{}, cls=clsMap[String(ses.classId||'')]||{}, stu=stuMap[r.studentId]||{};
          return {
            id:r.id, sessionId:String(r.sessionId), examId:String(r.examId), studentId:String(r.studentId),
            kind:r.pass, score:r.score||'', feedback:r.feedback||'', autoCompleted:r.autoCompleted===true,
            lastReminderAt:r.retestReminderAt||'', lastReminderBy:r.retestReminderBy||'',
            submissionUrls:hwUrlsToArray(r.examSubmissionUrl), submittedAt:r.examSubmittedAt||'',
            examName:ex.name||'(삭제된 시험)', sessionNum:ses.sessionNum||'', sessionDate:ses.date||'',
            sessLabel: ses.label || (ses.sessionNum?ses.sessionNum+'차시':''),
            classId:String(ses.classId||''), className:cls.name||'',
            studentName:stu.name||r.studentId, studentPhone:r.studentId, parentPhone:stu.parentPhone||''
          };
        });
        // 자동완료된 건 맨 아래로, 그 앞은 학생이 방금 사진을 올려 확인이 필요한 것부터, 그 다음 오래된 순
        items.sort(function(a,b){
          if (a.autoCompleted !== b.autoCompleted) return a.autoCompleted ? 1 : -1;
          var aSub=a.submissionUrls.length?1:0, bSub=b.submissionUrls.length?1:0;
          if (aSub!==bSub) return bSub-aSub;
          return (a.sessionDate||'') < (b.sessionDate||'') ? -1 : 1;
        });
        return { items: items };
      });
    });
  });
};
api.markExamAlertResolved = function(db, p){
  return db.collection('scores').doc(String(p.id)).set({ alertResolved:true },{merge:true}).then(function(){ return { success:true }; });
};
// 실수로 "해결 처리"한 걸 되돌리기 — 다시 테스트 관리 목록에 뜨게 함
api.unmarkExamAlertResolved = function(db, p){
  return db.collection('scores').doc(String(p.id)).set({ alertResolved:false },{merge:true}).then(function(){ return { success:true }; });
};
api.markExamReminderSent = function(db, p){
  return db.collection('scores').doc(String(p.id)).set({ retestReminderAt:nowStr(), retestReminderBy:p.by||'' },{merge:true}).then(function(){ return { success:true }; });
};
// 학생이 재시험/보충 증빙 사진을 올리거나 지우면, 갱신된 전체 목록(최대 6장)을 통째로 저장 (숙제 증빙 제출과 동일한 패턴)
api.submitExamProof = function(db, p){
  var urls=[];
  try{ urls = JSON.parse(p.urls||'[]'); }catch(e){ urls=[]; }
  if (!Array.isArray(urls)) urls=[];
  urls = urls.filter(function(u){ return u; }).slice(0,12);
  return db.collection('scores').doc(String(p.id)).set({
    examSubmissionUrl:urls, examSubmittedAt:nowStr()
  },{merge:true}).then(function(){
    db.collection('students').doc(String(p.studentId)).get().then(function(d){
      var nm=d.exists?(d.data().name||p.studentId):p.studentId;
      logActivity(db, p.studentId, nm, 'student', nm+'(학생)님이 재시험 증빙 사진을 제출했습니다.', 'EXAM_SUBMIT');
      if (urls.length) notifyTeacherProofUpload('exam', nm, p.examName||'', urls.length);
    });
    return { success:true };
  });
};
// 학생 마이페이지: 내가 재시험/보충이 필요한 시험 목록 (미통과·미응시, 해결 처리 안 된 것만)
api.getMyExamAlerts = function(db, p){
  var classesP = db.collection('classes').get(); classesP.catch(function(){});
  var studentId = String(p.studentId);
  return db.collection('scores').where('studentId','==',studentId).where('pass','in',['nosub','absent']).get().then(function(snap){
    var rows = docsToArr(snap).filter(function(r){ return !r.alertResolved; });
    if (!rows.length) return { items: [] };
    var examIds=[], sessionIds=[];
    rows.forEach(function(r){
      if (examIds.indexOf(r.examId) < 0) examIds.push(r.examId);
      if (sessionIds.indexOf(r.sessionId) < 0) sessionIds.push(r.sessionId);
    });
    return Promise.all([
      Promise.all(examIds.map(function(id){ return db.collection('exams').doc(id).get(); })),
      Promise.all(sessionIds.map(function(id){ return db.collection('sessions').doc(id).get(); }))
    ]).then(function(res){
      var examMap={}; res[0].forEach(function(d){ if(d.exists) examMap[d.id]=d.data(); });
      var sesMap={}; res[1].forEach(function(d){ if(d.exists) sesMap[d.id]=d.data(); });
      var classIds=[];
      Object.keys(sesMap).forEach(function(k){ var cid=String(sesMap[k].classId||''); if(cid && classIds.indexOf(cid)<0) classIds.push(cid); });
      return classesP.then(function(classDocs){
        var clsMap={}; classDocs.forEach(function(d){ if(d.exists) clsMap[d.id]=d.data(); });
        var items = rows.filter(function(r){ return examMap[r.examId]; }).map(function(r){
          var ex=examMap[r.examId]||{}, ses=sesMap[r.sessionId]||{}, cls=clsMap[String(ses.classId||'')]||{};
          return {
            id:r.id, sessionId:String(r.sessionId), examId:String(r.examId),
            kind:r.pass, examName:ex.name||'', feedback:r.feedback||'',
            submissionUrls:hwUrlsToArray(r.examSubmissionUrl), submittedAt:r.examSubmittedAt||'',
            sessionNum:ses.sessionNum||'', sessionDate:ses.date||'',
            classId:String(ses.classId||''), className:cls.name||''
          };
        });
        items.sort(function(a,b){ return (a.sessionDate||'') < (b.sessionDate||'') ? 1 : -1; });
        return { items: items };
      });
    });
  });
};

// 지금까지 보낸 재촉 알림 전체 이력 (완료 처리된 학생 것도 포함, 최신순)
api.getAllHwReminders = function(db){
  // 재촉을 보낸 적 있는 기록에만 lastReminderAt이 있으므로 그것만 읽음(예전엔 숙제 기록 전체를 읽었음)
  return db.collection('hw_status').where('lastReminderAt','>','').get().then(function(snap){
    var rows = docsToArr(snap).filter(function(r){ return r.reminderLogs && r.reminderLogs.length; });
    if (!rows.length) return { logs: [] };
    var hwIds=[], studentIds=[];
    rows.forEach(function(r){
      if (hwIds.indexOf(r.hwId) < 0) hwIds.push(r.hwId);
      if (studentIds.indexOf(r.studentId) < 0) studentIds.push(r.studentId);
    });
    return Promise.all([
      Promise.all(hwIds.map(function(id){ return db.collection('homeworks').doc(id).get(); })),
      Promise.all(studentIds.map(function(id){ return db.collection('students').doc(id).get(); }))
    ]).then(function(res){
      var hwMap={}; res[0].forEach(function(d){ if(d.exists) hwMap[d.id]=d.data(); });
      var stuMap={}; res[1].forEach(function(d){ if(d.exists) stuMap[d.id]=d.data(); });
      var logs=[];
      rows.forEach(function(r){
        var hw=hwMap[r.hwId]||{}, stu=stuMap[r.studentId]||{};
        (r.reminderLogs||[]).forEach(function(l){
          logs.push({ studentName:stu.name||r.studentId, hwName:hw.name||'(삭제된 과제)', at:l.at||'', by:l.by||'', text:l.text||'' });
        });
      });
      logs.sort(function(a,b){ return (a.at||'') < (b.at||'') ? 1 : -1; });
      return { logs: logs };
    });
  });
};

/* === 자료실 === */
api.getMaterials = function(db, p){
  return db.collection('materials').where('classId','==',String(p.classId)).get().then(function(snap){
    // 정렬: 선생님이 직접 정한 순서(sortOrder)가 있으면 그게 우선, 없는 자료는 그 뒤에 올린 순서대로.
    // (순서를 한 번도 안 바꾼 자료실은 예전과 똑같이 "올린 순"으로 보임 — 2026-10-24 순서 변경 기능 추가)
    var mats = docsToArr(snap).sort(function(a,b){
        var ao = (typeof a.sortOrder==='number') ? a.sortOrder : null;
        var bo = (typeof b.sortOrder==='number') ? b.sortOrder : null;
        if (ao !== null && bo !== null && ao !== bo) return ao - bo;
        if (ao !== null && bo === null) return -1;
        if (ao === null && bo !== null) return 1;
        return (a.uploadDate||'') < (b.uploadDate||'') ? -1 : 1;
      })
      .map(function(r){
        return { id:String(r.id), classId:String(r.classId), category:r.category||'', name:r.name||'', url:r.url||'',
                 size:r.size||'', uploadDate:r.uploadDate||'', downloadCount:Number(r.downloadCount||0), memo:r.memo||'', wmLevel:r.wmLevel||'0', folder:r.folder||'',
                 sortOrder:(typeof r.sortOrder==='number'?r.sortOrder:null) };
      });
    return { materials: mats };
  });
};

// 자료 순서 저장 — 화면에 보이는 순서대로 id 목록을 받아 sortOrder(0,1,2…)를 기록 (2026-10-24 추가)
// 한 묶음(폴더 또는 폴더없음) 안의 순서만 넘기면 됨. 다른 묶음은 건드리지 않음.
api.setMaterialOrder = function(db, p){
  var ids=[];
  try{ ids = JSON.parse(p.ids||'[]'); }catch(e){ ids=[]; }
  if (!Array.isArray(ids) || !ids.length) return Promise.resolve({ success:false, msg:'순서 목록이 비어 있어요.' });
  var base = Number(p.base||0);
  var batch = db.batch();
  ids.slice(0,300).forEach(function(id, i){
    batch.set(db.collection('materials').doc(String(id)), { sortOrder: base + i }, { merge:true });
  });
  return batch.commit().then(function(){ return { success:true }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};

api.addMaterial = function(db, p){
  var id = genId('mat');
  return db.collection('materials').doc(id).set({
    id:id, classId:String(p.classId), category:p.category||'자습용 자료', name:p.name||'', url:p.url||'',
    size:p.size||'', uploadDate:nowStr(), downloadCount:0, memo:p.memo||'', wmLevel:p.wmLevel||'0', folder:p.folder||''
  }).then(function(){ return { success:true, id:id }; });
};

// 자료실 폴더(영상 자료/PDF 자료/손필기 자료 공통) — 아직 자료를 하나도 안 넣은 '빈 폴더'도
// 미리 만들어둘 수 있게 별도 컬렉션으로 관리. 실제 자료는 materials 문서의 folder 필드(폴더 이름)로만
// 연결되고, 이 컬렉션은 폴더 자체의 존재/이름/카테고리만 기록함(카테고리별로 폴더 목록이 안 섞이게).
api.addVideoFolder = function(db, p){
  var id = genId('vfolder');
  return db.collection('video_folders').doc(id).set({
    id:id, classId:String(p.classId), name:p.name||'', category:p.category||'영상 자료', createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.getVideoFolders = function(db, p){
  return db.collection('video_folders').where('classId','==',String(p.classId)).get().then(function(snap){
    var folders = docsToArr(snap)
      .filter(function(r){ return !p.category || (r.category||'영상 자료')===p.category; })
      .map(function(r){ return { id:String(r.id), name:r.name||'', category:r.category||'영상 자료' }; });
    return { folders: folders };
  });
};
api.updateVideoFolder = function(db, p){
  return db.collection('video_folders').doc(String(p.id)).update({ name:p.name||'' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
api.deleteVideoFolder = function(db, p){
  return db.collection('video_folders').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.updateMaterial = function(db, p){
  var data={};
  if(p.name!==undefined) data.name=p.name;
  if(p.memo!==undefined) data.memo=p.memo;
  if(p.folder!==undefined) data.folder=p.folder;
  return db.collection('materials').doc(String(p.id)).update(data)
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.setMaterialWm = function(db, p){
  return db.collection('materials').doc(String(p.id)).update({ wmLevel:String(p.wmLevel||'0') })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.deleteMaterial = function(db, p){
  return db.collection('materials').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.incDownload = function(db, p){
  var ref = db.collection('materials').doc(String(p.id));
  return ref.get().then(function(doc){
    if (!doc.exists) return { success:false };
    return ref.update({ downloadCount: Number(doc.data().downloadCount||0) + 1 }).then(function(){ return { success:true }; });
  });
};

/* === 영상 라이브러리 === */
api.getVideoLibrary = function(db){
  return db.collection('video_library').get().then(function(snap){
    var videos = docsToArr(snap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? -1 : 1; })
      .map(function(r){
        return { id:String(r.id), name:r.name||'', url:r.url||'', memo:r.memo||'', createdAt:r.createdAt||'', subject:r.subject||'', type:r.type||'' };
      });
    return { videos: videos };
  });
};

api.addVideoLibrary = function(db, p){
  var id = genId('vlib');
  return db.collection('video_library').doc(id).set({
    id:id, name:p.name||'', url:p.url||'', memo:p.memo||'', createdAt:nowStr(), subject:p.subject||'', type:p.type||''
  }).then(function(){ return { success:true, id:id }; });
};

api.deleteVideoLibrary = function(db, p){
  return db.collection('video_library').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.updateVideoLibrary = function(db, p){
  var data = {};
  ['name','url','memo','subject','type'].forEach(function(k){ if (p[k] !== undefined) data[k] = p[k]; });
  return db.collection('video_library').doc(String(p.id)).update(data)
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.getTextbookVideos = function(db){
  return db.collection('textbook_videos').get().then(function(snap){
    var videos = docsToArr(snap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? -1 : 1; })
      .map(function(r){
        return { id:String(r.id), grade:r.grade||'', subject:r.subject||'', book:r.book||'', unit:r.unit||'', name:r.name||'', url:r.url||'', memo:r.memo||'', createdAt:r.createdAt||'' };
      });
    return { videos: videos };
  });
};
api.addTextbookVideo = function(db, p){
  var id = genId('tbv');
  return db.collection('textbook_videos').doc(id).set({
    id:id, grade:p.grade||'', subject:p.subject||'', book:p.book||'', unit:p.unit||'', name:p.name||'', url:p.url||'', memo:p.memo||'', createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.updateTextbookVideo = function(db, p){
  var data = {};
  ['grade','subject','book','unit','name','url','memo'].forEach(function(k){ if (p[k] !== undefined) data[k] = p[k]; });
  return db.collection('textbook_videos').doc(String(p.id)).update(data)
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
api.deleteTextbookVideo = function(db, p){
  return db.collection('textbook_videos').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

/* === 의무클리닉 (정규 시간 변경 학생 명단 + 출결) === */
api.getMandatoryClinic = function(db){
  return db.collection('mandatory_clinic').get().then(function(snap){
    var list = docsToArr(snap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? -1 : 1; });
    return { list: list };
  });
};

// 학생/학부모 본인이 자기 의무클리닉 등록 현황만 조회 (마이페이지용)
api.getMyMandatoryClinic = function(db, p){
  return db.collection('mandatory_clinic').where('studentId','==',String(p.id||p.studentId||'')).get().then(function(snap){
    var list = docsToArr(snap);
    return { list: list };
  });
};

api.addMandatoryClinic = function(db, p){
  var id = genId('mclinic');
  return db.collection('mandatory_clinic').doc(id).set({
    id:id, studentId:String(p.studentId||''), name:p.name||'', type:p.type||'regular', date:p.date||'',
    day:p.day||'', targetDay:p.targetDay||'', time:p.time||'', memo:p.memo||'',
    classId:p.classId||'', className:p.className||'',
    attendance:{}, attendanceBy:{}, createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};

api.deleteMandatoryClinic = function(db, p){
  return db.collection('mandatory_clinic').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.setMandatoryClinicAttendance = function(db, p){
  var field = 'attendance.' + String(p.date);
  var byField = 'attendanceBy.' + String(p.date);
  var data = {};
  data[field] = p.status || '';
  data[byField] = p.by || '';
  return db.collection('mandatory_clinic').doc(String(p.id)).update(data)
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

// 의무클리닉 알림톡(재촉/출석/결석/귀가) 발송 기록 — 화면에 "마지막 알림톡: ..." 으로 바로 보여주기 위함
api.logMcAlimtalk = function(db, p){
  var ref = db.collection('mandatory_clinic').doc(String(p.id));
  var entry = { type:p.type||'', at:nowStr(), by:p.by||'' };
  var roleLabel = p.byRole==='assistant' ? '조교' : '선생님';
  return ref.get().then(function(doc){
    var logs = (doc.exists && doc.data().alimtalkLogs) || [];
    logs = logs.concat([entry]).slice(-30);
    return ref.set({ alimtalkLogs:logs }, {merge:true}).then(function(){
      logActivity(db, p.by||'', p.by||'', p.byRole||'teacher', (p.by||roleLabel)+'('+roleLabel+')님이 '+(p.studentName||'')+' 학생에게 의무클리닉 '+(p.type||'')+' 알림톡을 보냈습니다.', 'MC_ALIMTALK_SENT');
      return { success:true };
    });
  });
};

// 의무클리닉에서 본 맞춤 테스트 점수 기록 (날짜별). 저장 시 아직 '알림톡에 보고 안 됨' 상태로 시작.
api.setMandatoryClinicTestScore = function(db, p){
  var data = {};
  data['testScores.' + String(p.date)] = p.score || '';
  data['testReported.' + String(p.date)] = false;
  return db.collection('mandatory_clinic').doc(String(p.id)).update(data)
    .then(function(){ return { success:true }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};

// 여러 의무클리닉 문서의 특정 날짜 테스트 점수를, 방금 알림톡으로 실제 보고했다고 표시 (다음 메시지에 중복으로 안 뜨게)
api.markMandatoryClinicTestReported = function(db, p){
  var items = [];
  try{ items = JSON.parse(p.items||'[]'); }catch(e){ items=[]; }
  return Promise.all(items.map(function(it){
    var data = {};
    data['testReported.' + String(it.date)] = true;
    return db.collection('mandatory_clinic').doc(String(it.id)).update(data).catch(function(){});
  })).then(function(){ return { success:true }; });
};

// 의무클리닉 "오기 1시간 전" 자동 알림 — 같은 날짜에 중복으로 다시 보내지 않도록 표시해둠.
// 단순 최상위 필드로 둔 이유: Code.gs(Apps Script 예약 실행)의 Firestore REST 호출에서도 같은 필드를
// 건드리는데, 중첩 맵 필드(hourReminderSent.2026-09-04 같은)는 REST updateMask 경로 이스케이프가 까다로워서
// 실수하기 쉬움 — 그래서 날짜 하나만 저장하는 단순 문자열 필드로 통일함(하루 1번이면 충분하므로 날짜만 있으면 됨).
api.markMcHourReminderSent = function(db, p){
  return db.collection('mandatory_clinic').doc(String(p.id)).update({ lastHourReminderDate: String(p.date) })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

/* === 클리닉 === */
api.getClinics = function(db){
  return db.collection('clinics').get().then(function(snap){
    var clinics = docsToArr(snap).filter(function(r){ return r.status !== 'deleted'; });
    return { clinics: clinics };
  });
};

api.createClinic = function(db, p){
  var id = genId('clinic');
  var data = { id:id, status:'active', createdAt:nowStr() };
  Object.keys(p).forEach(function(k){ if (k !== 'action') data[k] = p[k]; });
  return db.collection('clinics').doc(id).set(data).then(function(){ return { success:true, id:id }; });
};

api.deleteClinic = function(db, p){
  return db.collection('clinics').doc(String(p.id)).delete().then(function(){
    return db.collection('clinic_bookings').where('clinicId','==',String(p.id)).get();
  }).then(function(snap){
    var deletes = [];
    snap.forEach(function(doc){ deletes.push(doc.ref.delete()); });
    return Promise.all(deletes);
  }).then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.getBookings = function(db, p){
  return db.collection('clinic_bookings').where('studentId','==',String(p.studentId)).get().then(function(snap){
    return { bookings: docsToArr(snap) };
  });
};

api.getAllBookings = function(db){
  return db.collection('clinic_bookings').get().then(function(snap){
    return { bookings: docsToArr(snap) };
  });
};

api.cancelBooking = function(db, p){
  return db.collection('clinic_bookings').doc(String(p.bookId)).update({ status:'취소' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

// 관리 화면(클리닉 관리)에서 "오늘 예약된 학생" 목록으로 보여주기 위함 — 의무클리닉 목록과 같은 패턴
api.getTodayClinicBookings = function(db){
  var today = localDateStr();
  var stuP = db.collection('students').where('role','==','student').get(); stuP.catch(function(){});
  return db.collection('clinic_bookings').where('date','==',today).get().then(function(snap){
    var rows = docsToArr(snap).filter(function(r){ return r.status!=='취소' && r.status!=='cancelled'; });
    if (!rows.length) return { list: [] };
    return stuP.then(function(sSnap){
      var stuMap={}; sSnap.forEach(function(d){ stuMap[d.id]=d.data(); });
      var list = rows.map(function(r){
        var s = stuMap[r.studentId]||{};
        return { id:r.id, clinicId:r.clinicId, clinicName:r.clinicName||'', studentId:r.studentId, name:r.studentName||s.name||r.studentId,
          date:r.date, time:r.time, status:r.status||'', studentPhone:r.studentId, parentPhone:s.parentPhone||'',
          alimtalkLogs:r.alimtalkLogs||[], lastHourReminderDate:r.lastHourReminderDate||'', attend:r.attend||'', testScore:r.testScore||'' };
      }).sort(function(a,b){ return (a.time||'')<(b.time||'')?-1:1; });
      return { list: list };
    });
  });
};
// 클리닉 알림톡(재촉 등) 발송 기록 — "마지막 알림톡: ..."으로 바로 보여주기 위함(의무클리닉과 동일 패턴)
api.logClinicAlimtalk = function(db, p){
  var ref = db.collection('clinic_bookings').doc(String(p.id));
  var entry = { type:p.type||'', at:nowStr(), by:p.by||'' };
  var roleLabel = p.byRole==='assistant' ? '조교' : '선생님';
  return ref.get().then(function(doc){
    var logs = (doc.exists && doc.data().alimtalkLogs) || [];
    logs = logs.concat([entry]).slice(-30);
    return ref.set({ alimtalkLogs:logs }, {merge:true}).then(function(){
      logActivity(db, p.by||'', p.by||'', p.byRole||'teacher', (p.by||roleLabel)+'('+roleLabel+')님이 '+(p.studentName||'')+' 학생에게 클리닉 '+(p.type||'')+' 알림톡을 보냈습니다.', 'CLINIC_ALIMTALK_SENT');
      return { success:true };
    });
  }, function(){ return { success:false }; });
};
// 클리닉 출석/결석 체크 (의무클리닉과 동일한 패턴 — 예약 취소 여부(status)와는 별개 필드)
api.setClinicAttendance = function(db, p){
  return db.collection('clinic_bookings').doc(String(p.id)).update({ attend: p.attend||'' })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
api.markClinicHourReminderSent = function(db, p){
  return db.collection('clinic_bookings').doc(String(p.id)).update({ lastHourReminderDate: String(p.date) })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
// 추가클리닉에서 본 테스트 점수 기록(예약 문서에 남김, 의무클리닉의 testScores와 같은 역할)
api.setClinicTestScore = function(db, p){
  return db.collection('clinic_bookings').doc(String(p.id)).set({ testScore: p.score||'', testScoreAt: nowStr(), testScoreBy: p.by||'' },{merge:true})
    .then(function(){ return { success:true }; }, function(e){ return { success:false, msg:(e&&e.message)||String(e) }; });
};

// 클리닉(의무/추가)에서 본 테스트 점수를 그 학생의 "가장 최근 시험" 성적 기록(scores)에도 같이 남김 (2026-09-20).
// 원래 점수(score/pass)는 건드리지 않고 clinicTestScore 등 별도 필드로 붙임 — 성적표(session.html)에서 🏥 배지로 보임.
// "가장 최근 시험" = 학생 반의 차시 중 날짜가 오늘 이하인 것을 최신순으로 훑어 시험이 하나라도 등록된 첫 차시의 시험(여러 개면 가장 나중에 만든 것).
api.recordClinicTestScoreToRecentExam = function(db, p){
  var studentId = String(p.studentId||'');
  var today = localDateStr();
  return db.collection('students').doc(studentId).get().then(function(sd){
    if (!sd.exists) return { success:false, msg:'학생 없음' };
    var classId = String(sd.data().classId||'');
    if (!classId) return { success:false, msg:'반 미배정' };
    return Promise.all([
      db.collection('sessions').where('classId','==',classId).get(),
      db.collection('classes').doc(classId).get()
    ]).then(function(res){
      var sessions = liveSessions(docsToArr(res[0])).filter(function(x){ return (x.date||'') <= today; })
        .sort(function(a,b){ if((a.date||'')!==(b.date||'')) return (a.date||'')<(b.date||'')?1:-1; return (Number(b.sessionNum)||0)-(Number(a.sessionNum)||0); });
      var className = res[1].exists ? (res[1].data().name||'') : '';
      var i = 0;
      function next(){
        if (i >= sessions.length) return { success:false, msg:'최근 시험 없음' };
        var ses = sessions[i++];
        return db.collection('exams').where('sessionId','==',String(ses.id)).get().then(function(esnap){
          var exams = docsToArr(esnap).sort(function(a,b){ return (a.createdAt||'') < (b.createdAt||'') ? 1 : -1; });
          if (!exams.length) return next();
          var ex = exams[0];
          var key = String(ses.id)+'__'+studentId+'__'+String(ex.id);
          return db.collection('scores').doc(key).set({
            id:key, sessionId:String(ses.id), studentId:studentId, examId:String(ex.id),
            clinicTestScore:String(p.score||''), clinicTestDate:String(p.date||today), clinicTestAt:nowStr(),
            clinicTestBy:p.by||'', clinicTestSource:p.source||''
          },{merge:true}).then(function(){
            return { success:true, examName:ex.name||'', sessLabel: ses.label || (ses.sessionNum?ses.sessionNum+'차시':''), className:className, sessionDate:ses.date||'' };
          });
        });
      }
      return next();
    });
  }).catch(function(e){ return { success:false, msg:(e&&e.message)||'' }; });
};

api.bookClinic = function(db, p){
  return Promise.all([
    db.collection('clinics').doc(String(p.clinicId)).get(),
    db.collection('clinic_bookings').where('clinicId','==',String(p.clinicId)).get()
  ]).then(function(res){
    var max = 10;
    if (res[0].exists) max = parseInt(res[0].data().maxPeople) || 10;
    var count = 0;
    res[1].forEach(function(doc){
      var b = doc.data();
      if (b.date === p.date && b.time === p.time && b.status !== '취소' && b.status !== 'cancelled') count++;
    });
    if (count >= max) return { success:false, msg:'해당 시간은 마감되었습니다.' };
    var id = genId('book');
    return db.collection('clinic_bookings').doc(id).set({
      id:id, clinicId:String(p.clinicId), clinicName:p.clinicName||'', studentId:String(p.studentId),
      studentName:p.studentName||'', date:p.date||'', time:p.time||'', status:'예약', createdAt:nowStr(),
      // 선생님이 학생 대신 잡아준 예약이면 누가 잡았는지 남김(학생이 직접 신청하면 빈 값)
      bookedBy: String(p.by||'')
    }).then(function(){
      var who = String(p.by||'');
      var log = who
        ? (who+'님이 '+(p.studentName||p.studentId)+' 학생의 클리닉을 대신 신청했습니다. ('+(p.date||'')+' '+(p.time||'')+')')
        : ((p.studentName||p.studentId)+'(학생)님이 클리닉을 신청했습니다. ('+(p.date||'')+' '+(p.time||'')+')');
      logActivity(db, p.studentId, p.studentName, 'student', log, 'CLINIC_BOOK');
      return { success:true };
    });
  });
};

api.getSlotCount = function(db, p){
  return db.collection('clinic_bookings').where('clinicId','==',String(p.clinicId)).get().then(function(snap){
    var counts = {};
    snap.forEach(function(doc){
      var b = doc.data();
      if (b.status === '취소' || b.status === 'cancelled') return;
      var key = b.date + '_' + b.time;
      counts[key] = (counts[key]||0) + 1;
    });
    return { counts: counts };
  });
};

/* === 조교 관리 === */
api.getAssistants = function(db){
  return db.collection('assistants').get().then(function(snap){
    return { assistants: docsToArr(snap).sort(function(a,b){return (a.createdAt||'')>(b.createdAt||'')?1:-1;})
      .map(function(r){ return { id:r.id, name:r.name||'', phone:r.phone||'', isAdmin:!!r.isAdmin,
        salaryType:r.salaryType||'hourly', workTypeIds:r.workTypeIds||[], studentIds:r.studentIds||[], active:r.active!==false, createdAt:r.createdAt||'' }; }) };
  });
};
api.addAssistant = function(db, p){
  var phone = String(p.phone||'');
  var id = phone || genId('ast');
  var pw = String(p.pw||'123456');
  var studentIds=[]; try{ studentIds=JSON.parse(p.studentIds||'[]'); }catch(e){}
  return db.collection('assistants').doc(id).set({
    id:id, name:p.name||'', phone:phone, isAdmin:false,
    salaryType:p.salaryType||'hourly', workTypeIds:[], studentIds:studentIds, active:true, createdAt:nowStr()
  }).then(function(){
    if(!phone) return { success:true, id:id };
    var secondary;
    try { secondary = firebase.app('mk-secondary'); }
    catch(e) { secondary = firebase.initializeApp(firebase.app().options, 'mk-secondary'); }
    return secondary.auth().createUserWithEmailAndPassword(toAuthEmail(phone), toAuthPassword(pw))
      .then(function(){ return secondary.auth().signOut(); })
      .catch(function(){})
      .then(function(){ return { success:true, id:id }; });
  });
};
api.updateAssistant = function(db, p){
  var data={};
  if(p.name!==undefined) data.name=p.name;
  if(p.phone!==undefined) data.phone=p.phone;
  if(p.isAdmin!==undefined) data.isAdmin=p.isAdmin;
  if(p.salaryType!==undefined) data.salaryType=p.salaryType;
  if(p.workTypeIds!==undefined) data.workTypeIds=Array.isArray(p.workTypeIds)?p.workTypeIds:JSON.parse(p.workTypeIds||'[]');
  if(p.studentIds!==undefined){ try{ data.studentIds=Array.isArray(p.studentIds)?p.studentIds:JSON.parse(p.studentIds||'[]'); }catch(e){ data.studentIds=[]; } }
  return db.collection('assistants').doc(String(p.id)).update(data).then(function(){ return { success:true }; });
};
api.setAssistantActive = function(db, p){
  return db.collection('assistants').doc(String(p.id)).update({ active:!!p.active }).then(function(){ return { success:true }; });
};
api.deleteAssistant = function(db, p){
  return db.collection('assistants').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};
/* === 조교 "오늘 할 일" 체크리스트 항목 관리 (2026-09-13 추가) === */
// 자주 시키는 일들을 미리 등록해두고, 발송할 때 그 중에서 골라 체크하는 용도. 목록 자체는 그냥 저장소 역할만 함
// (실제 발송은 클라이언트가 체크된 항목 텍스트를 모아서 sendAlimtalk을 직접 호출 — 이 API는 목록 관리 전용)
api.getAstTaskItems = function(db){
  return db.collection('ast_task_items').get().then(function(snap){
    return { items: docsToArr(snap).sort(function(a,b){return (a.createdAt||'')<(b.createdAt||'')?-1:1;})
      .map(function(r){ return { id:r.id, text:r.text||'' }; }) };
  });
};
api.addAstTaskItem = function(db, p){
  var text = String(p.text||'').trim();
  if (!text) return Promise.resolve({ success:false, msg:'항목을 입력해주세요.' });
  var id = genId('ati');
  return db.collection('ast_task_items').doc(id).set({ id:id, text:text, createdAt:nowStr() })
    .then(function(){ return { success:true, id:id }; });
};
api.deleteAstTaskItem = function(db, p){
  return db.collection('ast_task_items').doc(String(p.id)).delete()
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};
api.updateAstTaskItem = function(db, p){
  var text = String(p.text||'').trim();
  if (!text) return Promise.resolve({ success:false, msg:'항목을 입력해주세요.' });
  return db.collection('ast_task_items').doc(String(p.id)).update({ text:text })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.getWorkTypes = function(db){
  return db.collection('work_types').get().then(function(snap){
    return { workTypes: docsToArr(snap).sort(function(a,b){return (a.createdAt||'')>(b.createdAt||'')?1:-1;})
      .map(function(r){ return { id:r.id, name:r.name||'', color:r.color||'#64748b', hourlyRate:Number(r.hourlyRate||0), createdAt:r.createdAt||'' }; }) };
  });
};
api.addWorkType = function(db, p){
  var id = genId('wt');
  return db.collection('work_types').doc(id).set({
    id:id, name:p.name||'', color:p.color||'#64748b', hourlyRate:Number(p.hourlyRate||0), createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.updateWorkType = function(db, p){
  var data={};
  if(p.name!==undefined) data.name=p.name;
  if(p.color!==undefined) data.color=p.color;
  if(p.hourlyRate!==undefined) data.hourlyRate=Number(p.hourlyRate);
  return db.collection('work_types').doc(String(p.id)).update(data).then(function(){ return { success:true }; });
};
api.deleteWorkType = function(db, p){
  return db.collection('work_types').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};
api.getWorkLogs = function(db, p){
  var q = db.collection('work_logs').where('yearMonth','==',String(p.yearMonth||''));
  if(p.assistantId) q = q.where('assistantId','==',String(p.assistantId));
  return q.get().then(function(snap){
    return { logs: docsToArr(snap).sort(function(a,b){return (a.date+a.clockIn)<(b.date+b.clockIn)?-1:1;})
      .map(function(r){ return { id:r.id, assistantId:r.assistantId||'', date:r.date||'', clockIn:r.clockIn||'',
        clockOut:r.clockOut||'', workTypeId:r.workTypeId||'', breakMin:Number(r.breakMin||0),
        memo:r.memo||'', cost:Number(r.cost||0), yearMonth:r.yearMonth||'' }; }) };
  });
};
api.addWorkLog = function(db, p){
  var id = genId('wlog');
  return db.collection('work_logs').doc(id).set({
    id:id, assistantId:String(p.assistantId), date:p.date||'', clockIn:p.clockIn||'', clockOut:p.clockOut||'',
    workTypeId:String(p.workTypeId||''), breakMin:Number(p.breakMin||0), memo:p.memo||'', cost:Number(p.cost||0),
    yearMonth:(p.date||'').slice(0,7), createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.deleteWorkLog = function(db, p){
  return db.collection('work_logs').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};

// 조교 로그인/로그아웃 시 자동 출퇴근 체크
// 아직 퇴근 안 한 근무 기록 — 근무 현황 카드가 이미 실시간으로 붙잡고 있는 목록에서 골라냄(서버에 한 번 더 묻지 않아 바로 처리됨)
function myOpenLogs(assistantId){
  return _liveReady.then(function(ldb){ return ldb.collection('work_logs').where('assistantId','==',assistantId).get(); }).then(function(snap){
    var docs = snap.docs.filter(function(d){ return d.data().clockOut === ''; });
    return { empty:!docs.length, size:docs.length, docs:docs, forEach:function(f){ docs.forEach(f); } };
  });
}
api.clockIn = function(db, p){
  var assistantId = String(p.id);
  var astP = db.collection('assistants').doc(assistantId).get(); astP.catch(function(){});
  return myOpenLogs(assistantId).then(function(snap){
    if (!snap.empty) return { success:true, id:snap.docs[0].id, isNew:false }; // 이미 출근 중이면 중복 생성하지 않음
    return astP.then(function(aDoc){
      var workTypeId = (aDoc.exists && aDoc.data().workTypeIds && aDoc.data().workTypeIds[0]) || '';
      var now = new Date();
      var id = genId('wlog');
      var date = Utilities_formatDateLocal(now);
      return db.collection('work_logs').doc(id).set({
        id:id, assistantId:assistantId, assistantName:p.name||'', date:date,
        clockIn:formatTimeLocal(now), clockOut:'', workTypeId:workTypeId, breakMin:0,
        breakStartedAt:'', breakLogs:[],
        memo:'자동 출근(로그인)', cost:0, yearMonth:date.slice(0,7), createdAt:nowStr()
      }).then(function(){ return { success:true, id:id, isNew:true }; });
    });
  });
};
// 교사가 화면에서 조교를 강제로 퇴근 처리 (연락 안 되거나 깜빡하고 로그아웃 안 한 경우). clockOut과 달리 열려있는 기록을 전부(중복 출근 포함) 닫음.
api.forceClockOut = function(db, p){
  var assistantId = String(p.id);
  var wtP = db.collection('work_types').get(); wtP.catch(function(){});
  return db.collection('work_logs').where('assistantId','==',assistantId).where('clockOut','==','').get().then(function(snap){
    if (snap.empty) return { success:true, count:0 };
    return wtP.then(function(wtSnap){
      var rates={}; wtSnap.forEach(function(wt){ rates[wt.id]=Number(wt.data().hourlyRate||0); });
      var now = new Date();
      return Promise.all(snap.docs.map(function(doc){
        var d = doc.data();
        var clockInDate = parseDateTimeLocal(d.date, d.clockIn);
        var totalMin = Math.max(0, (now - clockInDate) / 60000);
        var breakMin = Number(d.breakMin||0);
        var breakLogs = d.breakLogs || [];
        if (d.breakStartedAt) {
          var bs = parseDateTimeLocal(d.date, d.breakStartedAt);
          breakMin += Math.max(0, Math.round((now - bs) / 60000));
          breakLogs = breakLogs.concat([d.breakStartedAt + '~' + formatTimeLocal(now)]);
        }
        var hours = Math.max(0, (totalMin - breakMin) / 60);
        var cost = Math.round(hours * (rates[d.workTypeId]||0));
        return doc.ref.update({ clockOut: formatTimeLocal(now), cost: cost, breakMin: breakMin, breakStartedAt:'', breakLogs: breakLogs, memo:(d.memo||'')+' (교사가 강제 퇴근 처리)' });
      })).then(function(){ return { success:true, count:snap.size }; });
    });
  });
};
// 휴식 시작/종료 — 조교 본인의 진행 중인 근무 기록에만 적용됨
api.startBreak = function(db, p){
  var assistantId = String(p.id);
  return db.collection('work_logs').where('assistantId','==',assistantId).where('clockOut','==','').get().then(function(snap){
    if (snap.empty) return { success:false, msg:'출근 중인 기록이 없습니다.' };
    var doc = snap.docs[0];
    if (doc.data().breakStartedAt) return { success:true }; // 이미 휴식 중이면 그대로
    return doc.ref.update({ breakStartedAt: formatTimeLocal(new Date()) }).then(function(){ return { success:true }; });
  });
};
api.endBreak = function(db, p){
  var assistantId = String(p.id);
  return db.collection('work_logs').where('assistantId','==',assistantId).where('clockOut','==','').get().then(function(snap){
    if (snap.empty) return { success:false, msg:'출근 중인 기록이 없습니다.' };
    var doc = snap.docs[0];
    var d = doc.data();
    if (!d.breakStartedAt) return { success:true }; // 휴식 중이 아니면 그대로
    var now = new Date();
    var startDate = parseDateTimeLocal(d.date, d.breakStartedAt);
    var addMin = Math.max(0, Math.round((now - startDate) / 60000));
    var breakLogs = (d.breakLogs || []).concat([d.breakStartedAt + '~' + formatTimeLocal(now)]);
    return doc.ref.update({ breakStartedAt:'', breakMin: Number(d.breakMin||0) + addMin, breakLogs: breakLogs })
      .then(function(){ return { success:true }; });
  });
};
api.getMyBreakStatus = function(db, p){
  var assistantId = String(p.id);
  return db.collection('work_logs').where('assistantId','==',assistantId).where('clockOut','==','').get().then(function(snap){
    if (snap.empty) return { onBreak:false, working:false };
    var d = snap.docs[0].data();
    return { onBreak: !!d.breakStartedAt, working:true, breakStartedAt: d.breakStartedAt||'' };
  });
};
api.clockOut = function(db, p){
  var assistantId = String(p.id);
  var wtP = db.collection('work_types').get(); wtP.catch(function(){});
  return myOpenLogs(assistantId).then(function(snap){
    if (snap.empty) return { success:true };
    var doc = snap.docs[0];
    var d = doc.data();
    var now = new Date();
    var clockInDate = parseDateTimeLocal(d.date, d.clockIn);
    var totalMin = Math.max(0, (now - clockInDate) / 60000);
    var breakMin = Number(d.breakMin||0);
    var breakLogs = d.breakLogs || [];
    // 휴식 종료를 안 누르고 퇴근하면 그 시점까지를 휴식으로 자동 마감
    if (d.breakStartedAt) {
      var bs = parseDateTimeLocal(d.date, d.breakStartedAt);
      breakMin += Math.max(0, Math.round((now - bs) / 60000));
      breakLogs = breakLogs.concat([d.breakStartedAt + '~' + formatTimeLocal(now)]);
    }
    var hours = Math.max(0, (totalMin - breakMin) / 60);
    return wtP.then(function(wtSnap){
      var rate = 0;
      wtSnap.forEach(function(wt){ if (wt.id === d.workTypeId) rate = Number(wt.data().hourlyRate||0); });
      var cost = Math.round(hours * rate);
      return doc.ref.update({ clockOut: formatTimeLocal(now), cost: cost, breakMin: breakMin, breakStartedAt:'', breakLogs: breakLogs })
        .then(function(){ return { success:true, hours:Math.round(hours*10)/10, cost:cost }; });
    });
  });
};
api.getMyWorkLogs = function(db, p){
  return db.collection('work_logs').where('assistantId','==',String(p.id)).get().then(function(snap){
    return { logs: docsToArr(snap).sort(function(a,b){return (a.date+a.clockIn)<(b.date+b.clockIn)?1:-1;}).slice(0,50) };
  });
};
api.getActiveWorkLogs = function(db){
  return db.collection('work_logs').where('clockOut','==','').get().then(function(snap){
    return { logs: docsToArr(snap) };
  });
};
function Utilities_formatDateLocal(d){
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function formatTimeLocal(d){
  return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
}
function parseDateTimeLocal(dateStr, timeStr){
  var dp = (dateStr||'').split('-'), tp = (timeStr||'0:0').split(':');
  return new Date(Number(dp[0]), Number(dp[1])-1, Number(dp[2]), Number(tp[0]), Number(tp[1]));
}
// 조교 급여를 10일마다 지급해서 달력 월 단위로는 매번 직접 더해야 하는 문제 — "마지막 입금완료 날짜 이후" 근무/비용 기록을
// 월 구분 없이 전부 모아서 내려줌(월 단위 계산은 기존 getWorkLogs/getExpenseLogs 그대로 유지, 이건 별도 누적용)
api.getAssistantPayrollData = function(db, p){
  var aid = String(p.assistantId);
  return Promise.all([
    db.collection('work_logs').where('assistantId','==',aid).get(),
    db.collection('expense_logs').where('assistantId','==',aid).get(),
    db.collection('assistants').doc(aid).get()
  ]).then(function(res){
    var logs = docsToArr(res[0]).map(function(r){
      return { id:r.id, date:r.date||'', clockIn:r.clockIn||'', clockOut:r.clockOut||'', workTypeId:r.workTypeId||'', breakMin:Number(r.breakMin||0) };
    });
    var exps = docsToArr(res[1]).map(function(r){
      return { id:r.id, date:r.date||'', amount:Number(r.amount||0), description:r.description||'' };
    });
    var paidThroughDate = (res[2].exists && res[2].data().paidThroughDate) || '';
    return { logs:logs, expenses:exps, paidThroughDate:paidThroughDate };
  });
};
api.setAssistantPaidThrough = function(db, p){
  return db.collection('assistants').doc(String(p.assistantId)).update({ paidThroughDate:String(p.date||'') })
    .then(function(){ return { success:true }; }, function(){ return { success:false }; });
};

api.getExpenseLogs = function(db, p){
  var q = db.collection('expense_logs').where('yearMonth','==',String(p.yearMonth||''));
  return q.get().then(function(snap){
    return { logs: docsToArr(snap).map(function(r){
      return { id:r.id, assistantId:r.assistantId||'', date:r.date||'', amount:Number(r.amount||0), description:r.description||'', memo:r.memo||'' };
    }) };
  });
};
api.addExpenseLog = function(db, p){
  var id = genId('exp');
  return db.collection('expense_logs').doc(id).set({
    id:id, assistantId:String(p.assistantId), date:p.date||'', amount:Number(p.amount||0),
    description:p.description||'', memo:p.memo||'', yearMonth:(p.date||'').slice(0,7), createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.deleteExpenseLog = function(db, p){
  return db.collection('expense_logs').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};

/* ---------- 반 게시판 (오탈자 및 정정사항 / 다음 시간까지의 과제) ---------- */
api.getClassPosts = function(db, p){
  var q = db.collection('class_posts').where('classId','==',String(p.classId));
  if (p.category) q = q.where('category','==',String(p.category));
  return q.get().then(function(snap){
    var posts = docsToArr(snap).map(function(r){
      return { id:String(r.id), classId:String(r.classId), category:r.category||'', title:r.title||'', content:r.content||'', createdAt:r.createdAt||'', createdBy:r.createdBy||'' };
    }).sort(function(a,b){ return (a.createdAt||'')<(b.createdAt||'')?1:-1; });
    return { posts: posts };
  });
};
api.addClassPost = function(db, p){
  var id = genId('cpost');
  return db.collection('class_posts').doc(id).set({
    id:id, classId:String(p.classId), category:p.category||'assignment', title:p.title||'', content:p.content||'', createdBy:p.createdBy||'', createdAt:nowStr()
  }).then(function(){ return { success:true, id:id }; });
};
api.updateClassPost = function(db, p){
  var data={};
  ['title','content','category'].forEach(function(k){ if(p[k]!==undefined) data[k]=p[k]; });
  return db.collection('class_posts').doc(String(p.id)).update(data).then(function(){ return { success:true }; });
};
api.deleteClassPost = function(db, p){
  return db.collection('class_posts').doc(String(p.id)).delete().then(function(){
    return db.collection('class_post_reads').where('postId','==',String(p.id)).get();
  }).then(function(snap){
    return Promise.all(snap.docs.map(function(d){ return d.ref.delete(); }));
  }).then(function(){ return { success:true }; });
};
api.markClassPostRead = function(db, p){
  var id = String(p.postId)+'__'+String(p.studentId);
  return db.collection('class_post_reads').doc(id).set({
    id:id, postId:String(p.postId), studentId:String(p.studentId), studentName:p.studentName||'', readAt:nowStr()
  },{merge:true}).then(function(){ return { success:true }; });
};
api.getClassPostReads = function(db, p){
  return Promise.all([
    db.collection('class_post_reads').where('postId','==',String(p.postId)).get(),
    db.collection('students').where('classId','==',String(p.classId)).get()
  ]).then(function(res){
    var reads = docsToArr(res[0]);
    var readMap = {}; reads.forEach(function(r){ readMap[r.studentId]=r.readAt||''; });
    var roster = docsToArr(res[1]).map(function(s){
      return { studentId:String(s.id), studentName:s.name||s.id, readAt: readMap[String(s.id)]||'' };
    }).sort(function(a,b){ return (a.studentName||'').localeCompare(b.studentName||'','ko'); });
    return { list: roster };
  });
};

/* ---------- 알림톡 발송 기록 (기기 상관없이 "이미 보냈는지" 확인용) ---------- */
api.addMsgSendLog = function(db, p){
  var id = genId('msglog');
  return db.collection('msg_send_logs').doc(id).set({
    id:id, sessionId:String(p.sessionId||''), classId:String(p.classId||''), className:p.className||'',
    sessionNum:p.sessionNum||'', count:Number(p.count||0), success:p.success!=='false', sentAt:nowStr(), sentBy:p.sentBy||''
  }).then(function(){ return { success:true }; });
};
api.getMsgSendLogs = function(db, p){
  return db.collection('msg_send_logs').where('sessionId','==',String(p.sessionId)).get().then(function(snap){
    var logs = docsToArr(snap).filter(function(r){ return r.success!==false; })
      .sort(function(a,b){ return (a.sentAt||'')<(b.sentAt||'')?1:-1; });
    return { logs: logs };
  });
};

/* ---------- 학생 상세 (수강/클리닉/질문/성적 이력) ---------- */
api.getStudentFullHistory = function(db, p){
  var classesP = db.collection('classes').get(); classesP.catch(function(){});
  var sid = String(p.studentId);
  return Promise.all([
    db.collection('attendance').where('studentId','==',sid).get(),
    db.collection('clinic_bookings').where('studentId','==',sid).get(),
    db.collection('mandatory_clinic').where('studentId','==',sid).get(),
    db.collection('qna').where('studentId','==',sid).get(),
    db.collection('scores').where('studentId','==',sid).get(),
    db.collection('hw_status').where('studentId','==',sid).get()
  ]).then(function(res){
    var attRows=docsToArr(res[0]), cbRows=docsToArr(res[1]), mcRows=docsToArr(res[2]), qnaRows=docsToArr(res[3]), scoreRows=docsToArr(res[4]), hwRows=docsToArr(res[5]);
    var sessionIds=[];
    attRows.forEach(function(r){ if(r.sessionId && sessionIds.indexOf(r.sessionId)<0) sessionIds.push(r.sessionId); });
    scoreRows.forEach(function(r){ if(r.sessionId && sessionIds.indexOf(r.sessionId)<0) sessionIds.push(r.sessionId); });
    hwRows.forEach(function(r){ if(r.sessionId && sessionIds.indexOf(r.sessionId)<0) sessionIds.push(r.sessionId); });
    var examIds=[];
    scoreRows.forEach(function(r){ if(r.examId && examIds.indexOf(r.examId)<0) examIds.push(r.examId); });
    var hwIds=[];
    hwRows.forEach(function(r){ if(r.hwId && hwIds.indexOf(r.hwId)<0) hwIds.push(r.hwId); });
    return Promise.all([
      Promise.all(sessionIds.map(function(id){ return db.collection('sessions').doc(id).get(); })),
      Promise.all(examIds.map(function(id){ return db.collection('exams').doc(id).get(); })),
      Promise.all(hwIds.map(function(id){ return db.collection('homeworks').doc(id).get(); }))
    ]).then(function(res2){
      var sesMap={}; res2[0].forEach(function(d){ if(d.exists) sesMap[d.id]=d.data(); });
      var examMap={}; res2[1].forEach(function(d){ if(d.exists) examMap[d.id]=d.data(); });
      var hwMap={}; res2[2].forEach(function(d){ if(d.exists) hwMap[d.id]=d.data(); });
      var classIds=[];
      Object.keys(sesMap).forEach(function(k){ var cid=String(sesMap[k].classId||''); if(cid && classIds.indexOf(cid)<0) classIds.push(cid); });
      return classesP.then(function(classDocs){
        var clsMap={}; classDocs.forEach(function(d){ if(d.exists) clsMap[d.id]=d.data(); });
        var attendance = attRows.map(function(r){
          var ses=sesMap[r.sessionId]||{}, cls=clsMap[String(ses.classId||'')]||{};
          return { sessionNum:ses.sessionNum||'', sessLabel:ses.label||'', date:ses.date||'', className:cls.name||'', status:r.status||'', memo:r.memo||'' };
        }).sort(function(a,b){ return (a.date||'')<(b.date||'')?1:-1; });
        var clinicHistory = cbRows.map(function(r){
          return { type:'클리닉 신청', name:r.clinicName||'클리닉', date:(r.date||'')+' '+(r.time||''), status:r.status||'', createdAt:r.createdAt||r.date||'' };
        }).concat(mcRows.map(function(r){
          var when = r.type==='temp' ? r.date : (r.day+'요일마다');
          return { type:'의무클리닉', name:when+' '+(r.time||'')+(r.targetDay?' ('+r.targetDay+'요일 몫)':''), date:'', status:'', createdAt:r.createdAt||'' };
        })).sort(function(a,b){ return (a.createdAt||'')<(b.createdAt||'')?1:-1; });
        var qna = qnaRows.filter(function(r){ return r.status!=='deleted'; }).map(function(r){
          return { title:r.title||'', date:r.date||'', answered: r.status==='answered' };
        }).sort(function(a,b){ return (a.date||'')<(b.date||'')?1:-1; });
        var scores = scoreRows.map(function(r){
          var exam=examMap[r.examId]||{}, ses=sesMap[r.sessionId]||{}, cls=clsMap[String(ses.classId||'')]||{};
          return { examName:exam.name||'(삭제된 시험)', className:cls.name||'', sessionNum:ses.sessionNum||0, date:ses.date||'', sessLabel:ses.label||'', score:r.score||'', pass:r.pass||'', feedback:r.feedback||'' };
        }).sort(function(a,b){ return bySessionDate(b,a); });
        // 이력 화면이라 삭제된 과제라도 걸러내지 않고 그대로 보여줌(이름만 "(삭제된 과제)") — 지금 처리할 것만
        // 보여주는 숙제관리 목록(getIncompleteHomeworks)과는 성격이 달라 필터링하지 않는다.
        var homework = hwRows.map(function(r){
          var hw=hwMap[r.hwId]||{}, ses=sesMap[r.sessionId]||{}, cls=clsMap[String(ses.classId||'')]||{};
          return { hwName:hw.name||'(삭제된 과제)', className:cls.name||'', sessionNum:ses.sessionNum||0, date:ses.date||'', sessLabel:ses.label||(ses.sessionNum?ses.sessionNum+'차시':''), pass:r.pass||'', feedback:r.feedback||'' };
        }).sort(function(a,b){ return bySessionDate(b,a); });
        return { attendance:attendance, clinicHistory:clinicHistory, qna:qna, scores:scores, homework:homework };
      });
    });
  });
};

/* ---------- 설문조사 ---------- */
function svParseArr(v){ if(Array.isArray(v)) return v; try{ var a=JSON.parse(v||'[]'); return Array.isArray(a)?a:[]; }catch(e){ return []; } }
function svNowIso(){
  var d=new Date();
  function p(n){ return (n<10?'0':'')+n; }
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+p(d.getHours())+':'+p(d.getMinutes());
}
api.getSurveys = function(db){
  return db.collection('surveys').get().then(function(snap){
    var list=docsToArr(snap).map(function(r){
      return { id:r.id, title:r.title||'', color:r.color||'#3b82f6', targetClassIds:r.targetClassIds||[],
        startAt:r.startAt||'', endAt:r.endAt||'', allowEdit:r.allowEdit!==false, buttonType:r.buttonType||'submit',
        maxResponses:Number(r.maxResponses||0), questions:r.questions||[], createdAt:r.createdAt||'' };
    });
    list.sort(function(a,b){ return (a.createdAt||'')<(b.createdAt||'')?1:-1; });
    return Promise.all(list.map(function(s){
      return db.collection('survey_responses').where('surveyId','==',s.id).get().then(function(rs){ s.responseCount=rs.size; });
    })).then(function(){ return { surveys:list }; });
  });
};
api.addSurvey = function(db, p){
  var id = genId('sv');
  var data = {
    id:id, title:p.title||'', color:p.color||'#3b82f6',
    targetClassIds: svParseArr(p.targetClassIds),
    startAt:p.startAt||'', endAt:p.endAt||'',
    allowEdit: p.allowEdit!=='0',
    buttonType: p.buttonType||'submit',
    maxResponses: Number(p.maxResponses||0),
    questions: svParseArr(p.questions),
    createdAt: nowStr()
  };
  return db.collection('surveys').doc(id).set(data).then(function(){ return { success:true, id:id }; });
};
api.updateSurvey = function(db, p){
  var data={};
  ['title','color','startAt','endAt','buttonType'].forEach(function(k){ if(p[k]!==undefined) data[k]=p[k]; });
  if(p.targetClassIds!==undefined) data.targetClassIds=svParseArr(p.targetClassIds);
  if(p.allowEdit!==undefined) data.allowEdit = p.allowEdit!=='0';
  if(p.maxResponses!==undefined) data.maxResponses=Number(p.maxResponses||0);
  if(p.questions!==undefined) data.questions=svParseArr(p.questions);
  return db.collection('surveys').doc(String(p.id)).update(data).then(function(){ return { success:true }; });
};
api.deleteSurvey = function(db, p){
  return db.collection('surveys').doc(String(p.id)).delete().then(function(){
    return db.collection('survey_responses').where('surveyId','==',String(p.id)).get();
  }).then(function(snap){
    return Promise.all(snap.docs.map(function(d){ return d.ref.delete(); }));
  }).then(function(){ return { success:true }; });
};
api.getSurveyResponses = function(db, p){
  return db.collection('survey_responses').where('surveyId','==',String(p.surveyId)).get().then(function(snap){
    var list=docsToArr(snap).sort(function(a,b){ return (a.submittedAt||'')<(b.submittedAt||'')?1:-1; });
    return { responses:list };
  });
};
api.getMySurveys = function(db, p){
  var studentId = String(p.studentId||'');
  var svP = db.collection('surveys').get(), rsP = db.collection('survey_responses').where('studentId','==',studentId).get();
  svP.catch(function(){}); rsP.catch(function(){});
  return db.collection('students').doc(studentId).get().then(function(sdoc){
    var classId = sdoc.exists ? String(sdoc.data().classId||'') : '';
    return svP.then(function(snap){
      var now = svNowIso();
      var list = docsToArr(snap).filter(function(s){
        var tc = s.targetClassIds||[];
        if(tc.length && tc.indexOf(classId)<0) return false;
        if(s.startAt && now < s.startAt) return false;
        if(s.endAt && now > s.endAt) return false;
        return true;
      });
      return rsP.then(function(rsnap){
        var respMap={}; rsnap.forEach(function(d){ var r=d.data(); respMap[r.surveyId]=r; });
        var items = list.map(function(s){
          var resp = respMap[s.id];
          return { id:s.id, title:s.title||'', color:s.color||'#3b82f6', buttonType:s.buttonType||'submit',
            allowEdit:s.allowEdit!==false, endAt:s.endAt||'', questions:s.questions||[],
            responded: !!resp, myAnswers: resp?(resp.answers||{}):{} };
        });
        items.sort(function(a,b){ return a.responded===b.responded ? 0 : (a.responded?1:-1); });
        return { items:items };
      });
    });
  });
};
api.submitSurveyResponse = function(db, p){
  var id = String(p.surveyId)+'__'+String(p.studentId);
  var answers={}; try{ answers=JSON.parse(p.answers||'{}'); }catch(e){}
  return db.collection('survey_responses').doc(id).set({
    id:id, surveyId:String(p.surveyId), studentId:String(p.studentId), studentName:p.studentName||'',
    answers:answers, submittedAt: nowStr()
  },{merge:true}).then(function(){
    logActivity(db, p.studentId, p.studentName, 'student', (p.studentName||p.studentId)+'(학생)님이 설문에 응답했습니다.', 'SURVEY_SUBMIT');
    return { success:true };
  });
};

// 활동 로그 (교사 전용) — 최신순 최대 300건
/* ---------- 공부모드 (2026-11-20) ----------
   학생이 마이페이지에서 "공부 시작"을 누르면 study_sessions 문서가 생기고, 공부 중에 다른 앱으로
   나가면(화면이 안 보이게 되면) 나간 시각·돌아온 시각을 기록한다. 폰을 잠그는 기능은 아님(웹은 불가)
   — "나가면 선생님 화면에 보인다"는 감시·기록용.
   규칙은 studentId가 아니라 authId(실제 로그인 아이디)로 본인 확인을 함 — 세션 id와 로그인 아이디의
   하이픈 형식이 다른 학생이 있어서(홈페이지 팝업 글쓰기 때 겪음) 그쪽이 안전함. */
function studyAuthId(){
  var u = firebase.auth().currentUser;
  return (u && u.email) ? u.email.split('@')[0] : '';
}
// 화면에서 보내는 상태값 중 저장할 것만 골라 숫자/문자로 정리
function studyCleanState(p){
  var leaves = [];
  try { leaves = typeof p.leaves === 'string' ? JSON.parse(p.leaves||'[]') : (p.leaves||[]); } catch(e){ leaves = []; }
  if (!Array.isArray(leaves)) leaves = [];
  leaves = leaves.slice(-200).map(function(x){
    return { out:Number(x.out)||0, back:Number(x.back)||0 };
  });
  return {
    leaveCount: Number(p.leaveCount)||0,
    awayMs: Number(p.awayMs)||0,
    away: String(p.away) === 'true' || p.away === true,
    awaySince: Number(p.awaySince)||0,
    leaves: leaves,
    lastPing: Number(p.at)||Date.now()
  };
}
api.startStudy = function(db, p){
  var authId = studyAuthId();
  if (!authId) return Promise.resolve({ success:false, msg:'로그인이 필요해요.' });
  var now = Date.now();
  var id = genId('study');
  var doc = {
    id:id, studentId:String(p.studentId||authId), authId:authId,
    studentName:String(p.studentName||''), classId:String(p.classId||''),
    date:localDateStr(), startAt:now, endAt:0, status:'active',
    goalMin:Number(p.goalMin)||0,
    leaveCount:0, awayMs:0, away:false, awaySince:0, leaves:[], lastPing:now, focusMs:0
  };
  return db.collection('study_sessions').doc(id).set(doc).then(function(){
    logActivity(db, doc.studentId, doc.studentName, 'student', (doc.studentName||doc.studentId)+'(학생)님이 공부모드를 시작했습니다.', 'STUDY_START');
    return { success:true, item:doc };
  });
};
// 공부 중 상태 갱신(나감/돌아옴/1분마다 살아있음 표시) — 화면이 들고 있는 전체 상태를 그대로 덮어씀
api.studyUpdate = function(db, p){
  var st = studyCleanState(p);
  return db.collection('study_sessions').doc(String(p.id)).update(st).then(function(){ return { success:true }; });
};
// 공부 끝내기 — 학생 본인 또는 선생님(강제 종료, endedBy에 이름)
api.endStudy = function(db, p){
  var ref = db.collection('study_sessions').doc(String(p.id));
  return ref.get().then(function(d){
    if (!d.exists) return { success:false, msg:'기록을 찾을 수 없어요.' };
    var cur = d.data();
    if (cur.status !== 'active') return { success:true, item:cur };
    var upd = (p.leaveCount !== undefined) ? studyCleanState(p) : {};
    var awayMs = upd.awayMs !== undefined ? upd.awayMs : (cur.awayMs||0);
    var away = upd.away !== undefined ? upd.away : cur.away;
    var awaySince = upd.awaySince !== undefined ? upd.awaySince : cur.awaySince;
    var endAt = Number(p.endAt) || Date.now();
    if (away && awaySince && endAt > awaySince) awayMs += endAt - awaySince; // 나가 있던 채로 끝나면 그 시간도 나간 시간으로
    upd.away = false; upd.awaySince = 0; upd.awayMs = awayMs;
    upd.endAt = endAt; upd.status = 'done';
    upd.endedBy = String(p.endedBy||'');
    upd.focusMs = Math.max(0, endAt - (cur.startAt||endAt) - awayMs);
    return ref.update(upd).then(function(){
      var item = Object.assign({}, cur, upd);
      if (!p.endedBy) logActivity(db, cur.studentId, cur.studentName, 'student', (cur.studentName||cur.studentId)+'(학생)님이 공부모드를 끝냈습니다. (집중 '+Math.round(upd.focusMs/60000)+'분, 나감 '+(item.leaveCount||0)+'번)', 'STUDY_END');
      return { success:true, item:item };
    });
  });
};
// 내 공부 기록 — 진행 중인 것 + 오늘/이번 주 합계
api.getMyStudy = function(db, p){
  var authId = studyAuthId();
  if (!authId) return Promise.resolve({ success:false, msg:'로그인이 필요해요.' });
  // 학부모가 볼 때는 parentView=1 + 자녀 아이디로 조회 (규칙이 자기 자녀인지 확인함)
  var q = p.parentView ? db.collection('study_sessions').where('studentId','==',String(p.studentId||'')) : db.collection('study_sessions').where('authId','==',authId);
  return q.get().then(function(snap){
    var arr = docsToArr(snap);
    var today = localDateStr(), wk = weekKeyOf();
    var active = null, todayMs = 0, weekMs = 0, todayCount = 0;
    arr.forEach(function(s){
      if (s.status === 'active') { if (!active || s.startAt > active.startAt) active = s; return; }
      if (s.date === today) { todayMs += s.focusMs||0; todayCount++; }
      if (s.date >= wk) weekMs += s.focusMs||0;
    });
    var recent = arr.filter(function(s){ return s.status==='done'; })
      .sort(function(a,b){ return (b.startAt||0)-(a.startAt||0); }).slice(0,5);
    return { success:true, active:active, todayMs:todayMs, weekMs:weekMs, todayCount:todayCount, recent:recent };
  });
};
// 선생님 화면 — 그날 기록 전부 + 그 주 학생별 합계
api.getStudyBoard = function(db, p){
  var date = String(p.date || localDateStr());
  var wk = weekKeyOf(new Date(date+'T12:00:00'));
  var wkEnd = localDateStr(new Date(new Date(wk+'T12:00:00').getTime()+6*86400000));
  return db.collection('study_sessions').where('date','>=',wk).get().then(function(snap){
    var arr = docsToArr(snap).filter(function(s){ return s.date <= wkEnd; });
    var day = arr.filter(function(s){ return s.date === date; })
      .sort(function(a,b){ return (b.startAt||0)-(a.startAt||0); });
    var byStu = {};
    arr.forEach(function(s){
      if (s.status !== 'done') return;
      var k = s.studentId;
      if (!byStu[k]) byStu[k] = { studentId:k, studentName:s.studentName||k, focusMs:0, count:0, leaveCount:0 };
      byStu[k].focusMs += s.focusMs||0; byStu[k].count++; byStu[k].leaveCount += s.leaveCount||0;
    });
    var week = Object.keys(byStu).map(function(k){ return byStu[k]; })
      .sort(function(a,b){ return b.focusMs - a.focusMs; });
    return { success:true, date:date, weekKey:wk, items:day, week:week, now:Date.now() };
  });
};
api.deleteStudySession = function(db, p){
  return db.collection('study_sessions').doc(String(p.id)).delete().then(function(){ return { success:true }; });
};

api.getActivityLogs = function(db){
  // 기록이 계속 쌓이는 컬렉션이라 최근 300건만 읽음(전체를 읽으면 하루 읽기 한도를 크게 잡아먹음)
  return db.collection('activity_logs').orderBy('createdAt','desc').limit(300).get().then(function(snap){
    var list = docsToArr(snap);
    list.sort(function(a,b){ return (b.createdAt||'') < (a.createdAt||'') ? -1 : 1; });
    return { items: list.slice(0,300) };
  });
};

/* ---------- 외부 노출 (페이지에서 직접 Firestore 사용) ---------- */
window.mkdbReady = _dbReady;
window.mkGenId = genId;
window.mkNowStr = nowStr;
// 조교 출퇴근 시 선생님에게 카카오 알림톡 발송 (Apps Script sendAlimtalk 재사용)
var TEACHER_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbxuC16lPtzh8jcU1dUC2TKUjF7AW33PizaOHEwpTk8Bl5W92B1MQwXHTzBBgBMDRQZS/exec';
var TEACHER_NOTIFY_PHONE = '01062519244';
function notifyTeacherAssistantEvent(type, assistantName){
  try{
    var now = new Date();
    function p(n){ return (n<10?'0':'')+n; }
    var dateStr = now.getFullYear()+'-'+p(now.getMonth()+1)+'-'+p(now.getDate());
    var timeStr = p(now.getHours())+':'+p(now.getMinutes());
    var TITLES={in:'조교 출근 알림', out:'조교 퇴근 알림', breakstart:'조교 휴식 시작 알림', breakend:'조교 휴식 종료 알림'};
    var VERBS={in:'출근', out:'퇴근', breakstart:'휴식을 시작', breakend:'휴식을 종료'};
    var title = TITLES[type]||'조교 알림';
    var verb = VERBS[type]||'';
    var body = {
      action:'sendAlimtalk',
      appToken: APP_SHARED_TOKEN,
      messages:[{ phone:TEACHER_NOTIFY_PHONE, name:assistantName||'', className:title, sessionNum:dateStr+' '+timeStr, message:(assistantName||'')+' 조교님이 '+verb+'했습니다.' }]
    };
    return (typeof _origFetch==='function'?_origFetch:window.fetch)(TEACHER_APPS_SCRIPT_URL, { method:'POST', body: JSON.stringify(body) }).catch(function(){});
  }catch(e){}
}
window.mkNotifyAssistantEvent = notifyTeacherAssistantEvent;
// 학생이 질의응답에 새 질문을 올리면 선생님 폰으로 카카오 알림톡 발송 (2026-09-08 추가, 실제 발송 비용 발생)
function notifyTeacherNewQuestion(studentName, title){
  try{
    var now = new Date();
    function p(n){ return (n<10?'0':'')+n; }
    var dateStr = now.getFullYear()+'-'+p(now.getMonth()+1)+'-'+p(now.getDate());
    var timeStr = p(now.getHours())+':'+p(now.getMinutes());
    var body = {
      action:'sendAlimtalk',
      appToken: APP_SHARED_TOKEN,
      messages:[{ phone:TEACHER_NOTIFY_PHONE, name:studentName||'', className:'질의응답 새 질문', sessionNum:dateStr+' '+timeStr, message:(studentName||'')+'님이 질문을 남겼습니다. ('+(title||'')+')' }]
    };
    return (typeof _origFetch==='function'?_origFetch:window.fetch)(TEACHER_APPS_SCRIPT_URL, { method:'POST', body: JSON.stringify(body) }).catch(function(){});
  }catch(e){}
}
// 학생이 숙제·재시험 증빙 사진을 올리면 선생님 번호로 알림톡 1통 (2026-10-24 추가)
// ⚠ 사진을 "지운" 경우(urls가 0장)에는 부르지 않음 — 올렸을 때만.
// 사진 여러 장을 한 번에 올려도 제출 1건이므로 1통(mypage가 목록 전체를 한 번에 저장하는 구조).
function notifyTeacherProofUpload(kind, studentName, itemName, count){
  try{
    var now = new Date();
    function p(n){ return (n<10?'0':'')+n; }
    var dateStr = now.getFullYear()+'-'+p(now.getMonth()+1)+'-'+p(now.getDate());
    var timeStr = p(now.getHours())+':'+p(now.getMinutes());
    var body = {
      action:'sendAlimtalk',
      appToken: APP_SHARED_TOKEN,
      messages:[{
        phone: TEACHER_NOTIFY_PHONE,
        name: studentName||'',
        className: (kind==='exam' ? '재시험 사진 제출' : '숙제 사진 제출'),
        sessionNum: dateStr+' '+timeStr,
        message: (studentName||'')+'님이 '+(kind==='exam'?'재시험':'숙제')+' 사진을 올렸습니다.'
                 + (itemName?' ('+itemName+')':'')
                 + (count?' '+count+'장':'')
                 + ' 6시간 안에 확인하지 않으면 자동으로 완료 처리됩니다.'
      }]
    };
    return (typeof _origFetch==='function'?_origFetch:window.fetch)(TEACHER_APPS_SCRIPT_URL, { method:'POST', body: JSON.stringify(body) }).catch(function(){});
  }catch(e){}
}
// 조교 로그인/로그아웃 시 자동 출퇴근 체크(각 페이지의 로그인/로그아웃 처리에서 호출)
window.mkClockIn = function(session){
  return _dbReady.then(function(db){ return api.clockIn(db, { id:session.id, name:session.name }); })
    .then(function(r){ if (r && r.isNew) notifyTeacherAssistantEvent('in', session.name); return r; })
    .catch(function(err){ saveFailed('clockIn'); console.error('[mkClockIn] 출근 기록 실패:', err); });
};
window.mkClockOut = function(session){
  if (!session || session.role !== 'assistant') return Promise.resolve();
  return _dbReady.then(function(db){ return api.clockOut(db, { id:session.id }); })
    .then(function(r){ notifyTeacherAssistantEvent('out', session.name); return r; })
    .catch(function(){});
};
// 모바일(폰/태블릿) 기기 판별 — 학생 자동 로그아웃을 폰에서만 끄기 위해 사용
window.mkIsMobile = function(){
  return /Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile|BlackBerry|Windows Phone/i.test(navigator.userAgent || '');
};

/* ---------- 누르면 바로 반응 (2026-12-26) ---------- */
var _lastTap = 0;
['pointerdown','keydown','change'].forEach(function(t){ document.addEventListener(t, function(){ _lastTap = Date.now(); }, { capture:true, passive:true }); });
document.addEventListener('touchstart', function(){}, { passive:true }); // 아이폰에서 :active가 먹게 함
(function(){
  var st = document.createElement('style');
  st.textContent = 'button,a,[onclick],label,select{touch-action:manipulation}button:active:not(:disabled),a:active{opacity:.6}'
    +'#mk-busy{position:fixed;top:0;left:0;height:3px;width:100%;z-index:2147483647;pointer-events:none;background:linear-gradient(90deg,transparent,#3b6cf7,transparent);background-size:40% 100%;background-repeat:no-repeat;animation:mkbusy .9s linear infinite;display:none}'
    +'@keyframes mkbusy{from{background-position:-60% 0}to{background-position:160% 0}}'
    +'#mk-toast{position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;background:#1e293b;color:#fff;font-size:14px;font-weight:700;padding:11px 18px;border-radius:12px;max-width:88vw;text-align:center;line-height:1.45;display:none}'
    +'@media print{#mk-busy,#mk-toast{display:none!important}}';
  (document.head || document.documentElement).appendChild(st);
})();
function uiBox(id){ var e = document.getElementById(id); if (!e && document.body) { e = document.createElement('div'); e.id = id; document.body.appendChild(e); } return e; }
var _toastT = 0, _busyN = 0;
function mkToast(msg, ms){
  var e = uiBox('mk-toast'); if (!e) return;
  clearTimeout(_toastT); e.textContent = msg||''; e.style.display = msg ? 'block' : 'none';
  if (msg && ms) _toastT = setTimeout(function(){ e.style.display = 'none'; }, ms);
}
window.mkToast = mkToast;
// 사람이 누른 직후의 요청이 0.12초 넘게 걸리면 화면 맨 위에 파란 진행 줄 표시(자동 새로고침에는 안 뜸)
function withBusy(p){
  if (Date.now()-_lastTap > 1500) return p;
  var shown = false, t = setTimeout(function(){ shown = true; _busyN++; var e = uiBox('mk-busy'); if (e) e.style.display = 'block'; }, 120);
  var end = function(){ clearTimeout(t); if (shown) { _busyN--; if (_busyN <= 0) { _busyN = 0; var e = uiBox('mk-busy'); if (e) e.style.display = 'none'; } } };
  p.then(end, end);
  return p;
}
// 카톡 발송·파일 올리기·AI는 구글/카카오 서버가 1초 이상 걸려서, 누른 즉시 "하는 중"을 보여줌
var SLOW_LABEL = { sendAlimtalk:'📨 알림톡 보내는 중…', uploadFile:'⬆ 파일 올리는 중…', aiReadAnswerKey:'🤖 정답을 읽는 중…', aiClassifyExam:'🤖 유형을 읽는 중…' };
var _sameNow = {}; // 같은 내용의 저장·발송이 이미 가는 중이면 한 번 더 보내지 않음(두 번 누름 → 중복 등록·중복 유료 발송 방지)
function once(key, start){
  if (_sameNow[key]) return _sameNow[key];
  var p = _sameNow[key] = start();
  var end = function(){ delete _sameNow[key]; };
  p.then(end, end);
  return p;
}
function runApi(action, params, key){
  if (isReadAction(action)) return withBusy(_liveReady.then(function(ldb){ return api[action](ldb, params); }).then(fakeResponse).catch(function(err){ return failResponse(action, err); }));
  if (action === 'changeStudentId') mkToast('번호를 바꾸고 기록을 옮기는 중이에요. 창을 닫지 마세요…', 60000);
  return withBusy(once(key, function(){
    return _dbReady.then(function(db){ return api[action](db, params); }).then(function(result){
      if (action === 'changeStudentId') mkToast('');
      if (result && result.success === false && !result.msg && action !== 'login') saveFailed();
      return fakeResponse(result);
    }).catch(function(err){ saveFailed(action); return failResponse(action, err); });
  }));
}
// 저장이 거부됐는데 화면이 아무 말도 안 하고 넘어가는 것을 막음(누른 직후의 저장에만)
function saveFailed(a){ if (/^get/.test(a||'')) return; if (Date.now()-_lastTap < 8000) mkToast('⚠️ 저장되지 않았어요. 인터넷을 확인하고 다시 눌러주세요.', 4500); }
function failResponse(action, err){
  console.error('[firebase-api] ' + action + ' 오류:', err);
  return fakeResponse({ success:false, msg:(err&&err.message)||String(err), error:String(err) });
}

/* ---------- fetch 가로채기 ---------- */
var _origFetch = window.fetch.bind(window);

function parseParams(url){
  var q = url.split('?')[1] || '';
  var params = {};
  q.split('&').forEach(function(pair){
    if (!pair) return;
    var i = pair.indexOf('=');
    var k = i < 0 ? pair : pair.slice(0,i);
    var v = i < 0 ? '' : pair.slice(i+1);
    try { params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g,' ')); }
    catch(e) { params[k] = v; }
  });
  return params;
}

function fakeResponse(obj){
  return {
    ok: true, status: 200,
    json: function(){ return Promise.resolve(obj); },
    text: function(){ return Promise.resolve(JSON.stringify(obj)); }
  };
}

window.fetch = function(url, opts){
  if (typeof url === 'string' && url.indexOf('script.google.com') !== -1) {
    if (opts && opts.method && opts.method.toUpperCase() === 'POST') {
      // POST body에서 action 파싱
      var bodyStr = opts.body || '';
      var bodyObj = {};
      try { bodyObj = JSON.parse(bodyStr); } catch(e) {}
      var postAction = bodyObj.action || '';
      // 파일 업로드(uploadFile)와 알림톡 발송(sendAlimtalk)만 진짜 Apps Script로 통과
      // (외부에서 이 주소를 직접 호출해 알림톡을 무단 발송/파일을 무단 업로드하지 못하도록 앱 전용 토큰을 자동으로 붙여서 보냄)
      if (postAction === 'uploadFile' || postAction === 'sendAlimtalk' || postAction === 'getFileBase64' || postAction === 'aiDraftAnswer' || postAction === 'aiNoteImage' || postAction === 'aiHwVideo' || postAction === 'aiReadAnswerKey' || postAction === 'aiClassifyExam' || postAction === 'aiKeyPoints' || !postAction) {
        if (postAction) {
          bodyObj.appToken = APP_SHARED_TOKEN;
          opts = Object.assign({}, opts, { body: JSON.stringify(bodyObj) });
        }
        var label = SLOW_LABEL[postAction];
        if (label) mkToast(label, 90000);
        // 응답 본문은 한 번만 읽을 수 있어서, 같이 기다리는 쪽마다 복사본을 줌
        return withBusy(once('gs|'+opts.body, function(){
          var p = _origFetch(url, opts), hide = function(){ if (label) { var e = document.getElementById('mk-toast'); if (e && e.textContent === label) mkToast(''); } };
          p.then(hide, hide);
          return p;
        })).then(function(res){ return res.clone(); });
      }
      // 나머지 POST(submitQuestion, submitAnswer 등)는 Firestore로 처리
      if (api[postAction]) return runApi(postAction, bodyObj, postAction+'|'+bodyStr);
      return _origFetch(url, opts);
    }
    var params = parseParams(url);
    var action = params.action || '';
    if (api[action]) return runApi(action, params, url);
    console.warn('[firebase-api] 미구현 액션: ' + action + ' → Apps Script로 전달');
    return _origFetch(url, opts);
  }
  return _origFetch(url, opts);
};

})();
