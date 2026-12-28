/* 학생 화면 맨 아래 메뉴 (2026-12-28) — 홈 / 수업 / 질문 / 성적 / 나
   - 마이페이지에서는 새로 열지 않고 그 자리에서 화면만 바뀜: 카드마다 data-tab="home" 처럼 적어두면 그 칸에서만 보임.
     data-tab이 없는 카드(지금 응시할 테스트)는 어느 칸에서든 보임. 카드의 display:none(해당 없음)은 그대로 존중됨.
   - 질의응답·클리닉·부교재 페이지에서는 같은 메뉴가 마이페이지의 그 칸으로 데려감.
   - 게임(game.html)에는 일부러 안 넣음 — 하다가 잘못 눌러 날아가지 않게. class/homework는 학생이 들어가면 마이페이지로 넘어가는 곳이라 필요 없음.
   고치면 넣은 HTML들의 student-tabbar.js?v=N 을 올릴 것. */
(function(){
'use strict';
var TABS = [
  ['home','홈','<path d="M4 11l8-7 8 7v8.5a.5.5 0 0 1-.5.5H15v-6H9v6H4.5a.5.5 0 0 1-.5-.5z"/>'],
  ['lesson','수업','<path d="M12 6.5C10 5 7 4.6 3.5 5v13.5c3.500-.4 6.500 0 8.500 1.500 2-1.500 5-1.900 8.500-1.500V5C17 4.600 14 5 12 6.500zM12 6.500V20"/>'],
  ['qna','질문','<path d="M4.500 5h15a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5H11l-4.500 4v-4h-2a.5.5 0 0 1-.5-.5v-10a.5.5 0 0 1 .5-.5z"/>'],
  ['grade','성적','<path d="M5 20v-6M12 20V5M19 20V10"/>'],
  ['me','나','<circle cx="12" cy="8" r="4"/><path d="M4.500 20.500c.7-4 3.700-6 7.500-6s6.800 2 7.500 6"/>']
];
var page = location.pathname.split('/').pop().replace('.html','');
var isMy = page === 'mypage';

function init(){
  var s = null; try { s = JSON.parse(localStorage.getItem('mkmath_session')||'null'); } catch(e) {}
  var preview = isMy && s && s.role==='teacher' && new URLSearchParams(location.search).get('previewStudentId');
  if (!s || (s.role!=='student' && !preview)) return;

  var st = document.createElement('style');
  st.textContent =
    '#mk-tabbar{position:fixed;left:0;right:0;bottom:0;z-index:95;display:flex;background:#fff;border-top:1px solid #e2e8f0;box-shadow:0 -3px 16px rgba(15,23,42,.07);padding:6px 6px calc(6px + env(safe-area-inset-bottom));box-sizing:border-box;}'
    +'#mk-tabbar a{flex:1;min-width:0;min-height:50px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;border-radius:14px;color:#64748b;font-size:12px;font-weight:700;line-height:1;text-decoration:none;position:relative;-webkit-tap-highlight-color:transparent;}'
    +'#mk-tabbar a.on{background:#e8efff;color:#1d4ed8;}'
    +'#mk-tabbar svg{width:23px;height:23px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;display:block;}'
    +'#mk-tabbar .bd{display:none;position:absolute;top:3px;left:calc(50% + 6px);min-width:17px;height:17px;padding:0 4px;box-sizing:border-box;border-radius:9px;background:#ef4444;color:#fff;font-size:11px;font-weight:800;align-items:center;justify-content:center;}'
    +'body.mk-tabs{padding-bottom:calc(76px + env(safe-area-inset-bottom)) !important;}'
    +'body.mk-tabs #mk-chat-bubble{bottom:calc(78px + env(safe-area-inset-bottom));}'
    +'body.mk-tabs #mk-chat-panel{bottom:calc(142px + env(safe-area-inset-bottom));max-height:62vh;}'
    +'body.mk-typing #mk-tabbar{display:none;}'
    +'@media(min-width:769px){#mk-tabbar{left:50%;right:auto;bottom:16px;width:440px;transform:translateX(-50%);border:1px solid #e2e8f0;border-radius:20px;padding:6px;}body.mk-tabs{padding-bottom:100px !important;}body.mk-tabs #mk-chat-bubble{bottom:20px;}body.mk-tabs #mk-chat-panel{bottom:88px;}}'
    +'@media print{#mk-tabbar{display:none;}}';
  document.head.appendChild(st);

  var bar = document.createElement('nav'); bar.id = 'mk-tabbar'; bar.setAttribute('aria-label','학생 메뉴');
  bar.innerHTML = TABS.map(function(t){
    return '<a data-k="'+t[0]+'" href="'+(t[0]==='qna' ? 'qna.html' : (isMy?'':'mypage.html')+'#'+t[0])+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+t[2]+'</svg>'+t[1]
      +(t[0]==='qna'?'<span class="bd" id="mk-tab-qna-badge"></span>':t[0]==='home'?'<span class="bd" id="mk-tab-todo-badge"></span>':'')+'</a>';
  }).join('');
  document.body.appendChild(bar);
  document.body.classList.add('mk-tabs');

  function mark(k){ bar.querySelectorAll('a').forEach(function(a){ var on=a.dataset.k===k; a.classList.toggle('on',on); if(on) a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current'); }); }

  // 글을 쓰는 동안엔 메뉴를 숨김(폰 키보드 위로 올라와 입력칸을 가리는 것 방지)
  function isText(e){ return e && (e.isContentEditable || e.tagName==='TEXTAREA' || (e.tagName==='INPUT' && !/^(checkbox|radio|file|button|submit|date|range)$/.test(e.type))); }
  document.addEventListener('focusin', function(e){ if (isText(e.target) && window.innerWidth<=768) document.body.classList.add('mk-typing'); });
  document.addEventListener('focusout', function(){ setTimeout(function(){ if (!isText(document.activeElement)) document.body.classList.remove('mk-typing'); }, 80); });

  if (!isMy) { mark(page==='qna' ? 'qna' : page==='clinic' ? 'home' : 'lesson'); return; }

  st.textContent += TABS.map(function(t){ return 'body[data-mktab="'+t[0]+'"] [data-tab]:not([data-tab="'+t[0]+'"]){display:none !important;}'; }).join('');
  var pos = {}, cur = '';
  function show(){
    var k = location.hash.slice(1).split('/')[0]; // #grade/시험id = 성적 칸 안의 자세히 보기
    if (k==='qna' || !TABS.some(function(t){ return t[0]===k; })) k = 'home';
    if (k === cur) return;
    if (cur) pos[cur] = lastY;
    cur = k; document.body.dataset.mktab = k; mark(k);
    window.scrollTo(0, lastY = pos[k]||0);
    if (window.onMkTab) window.onMkTab(k);
  }
  var lastY = 0;
  window.addEventListener('scroll', function(){ lastY = window.scrollY; }, { passive:true });
  bar.addEventListener('click', function(e){ // 지금 보고 있는 칸을 또 누르면 맨 위로
    var a = e.target.closest('a'); if (a && a.dataset.k===cur && location.hash.indexOf('/')<0) { e.preventDefault(); window.scrollTo({ top:0, behavior:'smooth' }); }
  });
  window.addEventListener('hashchange', show);
  window.mkTabNow = function(){ return cur; };
  show();

  // 홈에 남은 할 일(숙제·시험 피드백) 개수를 메뉴에도 표시
  var bs = ['hw-badge','exam-badge'].map(function(id){ return document.getElementById(id); }).filter(Boolean);
  function todo(){
    var n = bs.reduce(function(a,b){ return a + (b.style.display==='none' ? 0 : (parseInt(b.textContent,10)||0)); }, 0), el = document.getElementById('mk-tab-todo-badge');
    el.textContent = n>9 ? '9+' : n; el.style.display = n ? 'flex' : 'none';
  }
  bs.forEach(function(b){ new MutationObserver(todo).observe(b, { attributes:true, childList:true, characterData:true, subtree:true }); });
  todo();
}
if (document.readyState==='loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
