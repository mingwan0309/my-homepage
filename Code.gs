// 홈페이지(firebase-api.js)만 아는 토큰. 이 값이 없거나 틀리면 전부 거부한다.
// (완벽한 보안은 아니지만, 이 주소를 직접 알아낸 외부인이 아무 확인 없이 알림톡을 보내거나
//  파일을 올리는 걸 막는 최소한의 방어선 — firebase-api.js의 APP_SHARED_TOKEN과 반드시 같아야 함)
var APP_SHARED_TOKEN = 'mkmath-2026-app-a91f3c';

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    if (data.appToken !== APP_SHARED_TOKEN) {
      return json({ success: false, error: 'forbidden' });
    }
    if (data.action === 'sendAlimtalk') return sendAlimtalk(data);
    if (data.action === 'aiDraftAnswer') return json(aiDraftAnswer(data));
    if (data.action === 'aiNoteImage') return json(aiNoteImage(data));
    if (data.action === 'aiHwVideo') return json(aiHwVideo(data));
    if (data.action === 'aiReadAnswerKey') return json(aiReadAnswerKey(data));
    if (data.action === 'aiClassifyExam') return json(aiClassifyExam(data));
    if (data.action === 'aiKeyPoints') return json(aiKeyPoints(data));
    if (data.action === 'getFileBase64') {
      // 큰 파일(수 MB)을 한 번에 통째로 응답하면 Apps Script가 내부적으로
      // script.googleusercontent.com 으로 리다이렉트시키는데, 이 리다이렉트가
      // 종종 404로 실패한다(특히 파일이 클수록). 그래서 start/length가 오면
      // 그 구간만 잘라서 작게 응답하고, 클라이언트가 여러 번 나눠 받아 이어붙인다.
      var gid = data.fileId;
      var gfile = DriveApp.getFileById(gid);
      var gblob = gfile.getBlob();
      var allBytes = gblob.getBytes();
      var totalSize = allBytes.length;
      var mimeType = gblob.getContentType() || 'application/octet-stream';
      var fname = gfile.getName();
      if (data.start !== undefined && data.length !== undefined) {
        var start = Number(data.start);
        var length = Number(data.length);
        var slice = allBytes.slice(start, Math.min(start + length, totalSize));
        return json({ success: true, base64: Utilities.base64Encode(slice), totalSize: totalSize, mimeType: mimeType, name: fname });
      }
      return json({ success: true, base64: Utilities.base64Encode(allBytes), totalSize: totalSize, mimeType: mimeType, name: fname });
    }
    if (data.action === 'uploadFile') {
      var folderName = 'MKMath 자료실';
      var folders = DriveApp.getFoldersByName(folderName);
      var folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
      var decoded = Utilities.base64Decode(data.fileData);
      var blob = Utilities.newBlob(decoded, data.mimeType || 'application/octet-stream', data.fileName);
      var file = folder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      var url = 'https://drive.google.com/file/d/' + file.getId() + '/view';
      return ContentService.createTextOutput(JSON.stringify({ success: true, url: url }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify({ error: 'unknown action' }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch(err) {
    Logger.log('[doPost] 예외: ' + err + ' / ' + (err && err.stack));
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: 'doPost 예외: ' + err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function authDrive() {
  var folder = DriveApp.getRootFolder();
  Logger.log('Drive 권한 OK: ' + folder.getName());
}

// 예전 구글시트 기반 백엔드는 Firebase로 완전히 이전 완료(2026-07-10)되어 더 이상 쓰지 않음.
// 로그인 확인 없이 학생추가/성적입력/질문삭제 등을 그대로 실행하는 코드였어서 보안 위험이 컸음
// (2026-08-05 점검 후 전부 비활성화). 절대 다시 살리지 말 것 — 필요하면 firebase-api.js의
// api 객체에 Firestore 기반으로 새로 만들 것.
function doGet(e) {
  return json({ error: 'disabled' });
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function login(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('students') || ss.getSheets()[0];
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id) && String(rows[i][1]) === String(params.password)) {
      var role = rows[i][2] || 'student';
      var name = rows[i][3] || rows[i][0];
      var classId = ''; var className = '';
      if (role === 'student') {
        classId = String(rows[i][6] || '');
        if (classId) {
          var clsSh = ss.getSheetByName('classes');
          if (clsSh && clsSh.getLastRow() >= 2) {
            var clsRows = clsSh.getDataRange().getValues();
            for (var k = 1; k < clsRows.length; k++) {
              if (String(clsRows[k][0]) === classId) { className = clsRows[k][1]; break; }
            }
          }
        }
      }
      return json({ success: true, role: role, name: name, classId: classId, className: className });
    }
  }
  return json({ success: false });
}

function addStudent(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('students') || ss.getSheets()[0];
  var rows = sheet.getDataRange().getValues();
  var sid = params.sid || params.studentPhone || '';
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(sid)) return json({ success: false, msg: '이미 존재하는 아이디입니다.' });
  }
  var pw = params.spw || '1234';
  var name = params.sname || '';
  var parentPhone = params.parentPhone || '';
  sheet.appendRow([sid, pw, 'student', name, parentPhone, '', '']);
  return json({ success: true });
}

function getStudents(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('students') || ss.getSheets()[0];
  if (sheet.getLastRow() < 2) return json({ students: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var students = rows.filter(function(r){ return r[0] && r[2] === 'student'; }).map(function(r){
    return { id: String(r[0]), studentPhone: String(r[0]), parentPhone: r[4]||'', name: r[3]||'', school: r[5]||'', classId: String(r[6]||'') };
  });
  return json({ students: students });
}

function changePassword(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('students') || ss.getSheets()[0];
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) {
      if (String(rows[i][1]) !== String(params.oldPw)) return json({ success: false, msg: '현재 비밀번호가 틀렸습니다.' });
      sheet.getRange(i+1,2).setValue(params.newPw);
      return json({ success: true });
    }
  }
  return json({ success: false, msg: '사용자를 찾을 수 없습니다.' });
}

function getStudentInfo(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('students') || ss.getSheets()[0];
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) {
      return json({ success: true, name: rows[i][3]||'', school: rows[i][5]||'', cls: rows[i][6]||'' });
    }
  }
  return json({ success: false });
}

function getReviews(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('reviews');
  if (!sheet || sheet.getLastRow() < 2) return json({ reviews: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var reviews = rows.filter(function(r){ return r[0] && r[3] !== 'true' && String(r[3]) !== 'TRUE'; })
    .map(function(r){ return { id: r[0], text: r[1], studentId: r[2]||'' }; });
  return json({ reviews: reviews });
}
function addReview(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('reviews');
  if (!sheet) { sheet = ss.insertSheet('reviews'); sheet.appendRow(['id','text','studentId','hidden']); }
  sheet.appendRow(['rv_'+Date.now(), params.text||'', params.studentId||'', false]);
  return json({ success: true });
}
function hideReview(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('reviews');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { sheet.getRange(i+1,4).setValue('true'); return json({ success: true }); }
  }
  return json({ success: false });
}
function initReviews(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('reviews');
  if (!sheet) { sheet = ss.insertSheet('reviews'); }
  if (sheet.getLastRow() > 1) return json({ msg: '이미 데이터가 있습니다.' });
  if (sheet.getLastRow() === 0) sheet.appendRow(['id','text','studentId','hidden']);
  var hardcoded = [
    '선생님 덕분에 이번에 또 100점을 받게 되었습니다. 수강 전에는 고난도 문제를 풀지 못했는데, 다양한 문제를 접하고 새로운 풀이를 배우면서 실력을 길렀습니다. 중하위권 학생들에게 성적을 크게 끌어올릴 수 있는 수업이라고 추천하고 싶습니다!',
    '개념설명을 하나씩 자세히 설명해주셔서 굳이 여러바퀴 안돌리고 1바퀴만 돌리고 시험봐도 충분히 2등급은 나올정도로 설명을 깔끔히 잘 해주시고 학생 개개인마다 난이도에 맞는 문제를 주셔서 숙제도 부담없이 할 수 있어요.',
    '수업에서는 학생들이 생각할 수 있는 시간을 충분히 주면서 수업했고 이해하지 못하는 학생이 있으면 선생님께서 그 학생에 맞춰 설명을 해주셔서 더욱 깊게 개념을 이해할 수 있었습니다!!',
    '처음에 수학을 포기하려 했는데 선생님 수업 듣고 나서 수학이 재미있어졌어요. 설명이 정말 친절하고 이해하기 쉬워요.',
    '자체 워크북이 정말 유용해요. 시험 전에 워크북만 풀어도 충분히 커버가 됩니다.',
    '클리닉 시스템이 너무 좋아요. 모르는 거 생기면 바로바로 해결할 수 있어서 개념이 쌓이지 않아요.',
    '선생님이 각 학생 수준에 맞게 문제를 골라주셔서 부담 없이 공부할 수 있었습니다.',
    '수업 방식이 단순 암기가 아니라 이해 중심이라 나중에 응용문제도 잘 풀 수 있게 됐어요.',
    '처음엔 수포자였는데 지금은 수학이 제일 자신있는 과목이 됐습니다. 감사합니다!',
    '과제 피드백을 꼼꼼하게 해주셔서 어디서 틀렸는지 정확히 알 수 있어요.'
  ];
  hardcoded.forEach(function(t, i) { sheet.appendRow(['rv_init_'+i, t, '', false]); });
  return json({ success: true });
}

function submitQuestion(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('qna');
  if (!sheet) { sheet = ss.insertSheet('qna'); sheet.appendRow(['id','제목','내용','학생id','학생이름','작성일시','상태','비밀글']); }
  var id = 'q_'+Date.now();
  var now = Utilities.formatDate(new Date(),'Asia/Seoul','yyyy.MM.dd HH:mm');
  sheet.appendRow([id, params.title||'', params.content||'', params.studentId||'', params.studentName||'', now, 'open', params.secret||'false']);
  return json({ success: true, id: id });
}
function getQuestions(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('qna');
  if (!sheet || sheet.getLastRow() < 2) return json({ questions: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var isTeacher = params.role === 'teacher';
  var myId = params.studentId || '';
  var questions = rows.filter(function(r){ return r[0] && r[6] !== 'deleted'; }).map(function(r){
    var isSecret = String(r[7]) === 'true';
    var isOwner = String(r[3]) === myId;
    var canSee = isTeacher || isOwner || !isSecret;
    return { id: r[0], title: canSee ? r[1] : '비밀글입니다.', studentId: r[3], studentName: canSee ? (r[4]||'') : '비밀', date: r[5], status: r[6], secret: isSecret, canSee: canSee };
  }).reverse();
  return json({ questions: questions });
}
function getQuestion(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('qna');
  var ansSheet = ss.getSheetByName('qna_answers');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  var q = null; var qRow = -1;
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { q = rows[i]; qRow = i; break; }
  }
  if (!q) return json({ success: false });
  var isTeacher = params.role === 'teacher';
  var myId = params.studentId || '';
  var isSecret = String(q[7]) === 'true';
  var isOwner = String(q[3]) === myId;
  if (isSecret && !isTeacher && !isOwner) return json({ success: false, msg: '비밀글입니다.' });
  var answer = null;
  if (ansSheet && ansSheet.getLastRow() >= 2) {
    var aRows = ansSheet.getDataRange().getValues().slice(1);
    for (var j = 0; j < aRows.length; j++) {
      if (String(aRows[j][1]) === String(params.id)) { answer = { id: aRows[j][0], questionId: aRows[j][1], content: aRows[j][2], date: aRows[j][3] }; break; }
    }
  }
  var otherQs = [];
  for (var k = 1; k < rows.length; k++) {
    if (k !== qRow && String(rows[k][3]) === String(q[3]) && rows[k][6] !== 'deleted') {
      otherQs.push({ id: rows[k][0], title: rows[k][1], date: rows[k][5], status: rows[k][6] });
      if (otherQs.length >= 5) break;
    }
  }
  var stuSheet = ss.getSheetByName('students') || ss.getSheets()[0];
  var stuRows = stuSheet.getDataRange().getValues();
  var school = ''; var cls = '';
  for (var m = 1; m < stuRows.length; m++) {
    if (String(stuRows[m][0]) === String(q[3])) { school = stuRows[m][5]||''; cls = stuRows[m][6]||''; break; }
  }
  return json({ success: true, question: { id: q[0], title: q[1], content: q[2], studentId: q[3], studentName: q[4], date: q[5], status: q[6], secret: isSecret }, answer: answer, otherQuestions: otherQs, studentInfo: { school: school, cls: cls } });
}
function deleteQuestion(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('qna');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { sheet.getRange(i+1,7).setValue('deleted'); return json({ success: true }); }
  }
  return json({ success: false });
}
function submitAnswer(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('qna_answers');
  if (!sheet) { sheet = ss.insertSheet('qna_answers'); sheet.appendRow(['id','질문id','내용','작성일시']); }
  var now = Utilities.formatDate(new Date(),'Asia/Seoul','yyyy.MM.dd HH:mm');
  sheet.appendRow(['a_'+Date.now(), params.questionId||'', params.content||'', now]);
  var qSheet = ss.getSheetByName('qna');
  if (qSheet) { var rows = qSheet.getDataRange().getValues(); for (var i = 1; i < rows.length; i++) { if (String(rows[i][0]) === String(params.questionId)) { qSheet.getRange(i+1,7).setValue('answered'); break; } } }
  return json({ success: true });
}
function updateAnswer(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('qna_answers');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) {
      sheet.getRange(i+1,3).setValue(params.content||'');
      sheet.getRange(i+1,4).setValue(Utilities.formatDate(new Date(),'Asia/Seoul','yyyy.MM.dd HH:mm'));
      return json({ success: true });
    }
  }
  return json({ success: false });
}
function deleteAnswer(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('qna_answers');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) {
      var qId = rows[i][1]; sheet.deleteRow(i+1);
      var qSheet = ss.getSheetByName('qna');
      if (qSheet) { var qRows = qSheet.getDataRange().getValues(); for (var j = 1; j < qRows.length; j++) { if (String(qRows[j][0]) === String(qId)) { qSheet.getRange(j+1,7).setValue('open'); break; } } }
      return json({ success: true });
    }
  }
  return json({ success: false });
}

function getClasses() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('classes');
  if (!sheet || sheet.getLastRow() < 2) return json({ classes: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var classes = rows.filter(function(r){ return r[0]; }).map(function(r){
    return { id: String(r[0]), name: r[1]||'', time: r[2]||'', start: r[3]||'', end: r[4]||'', status: r[5]||'active' };
  });
  return json({ classes: classes });
}
function addClass(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('classes');
  if (!sheet) { sheet = ss.insertSheet('classes'); sheet.appendRow(['id','name','time','startDate','endDate','status']); }
  var id = 'cls_'+Date.now();
  sheet.appendRow([id, params.name||'', params.time||'', params.start||'', params.end||'', 'active']);
  return json({ success: true, id: id });
}
function deleteClass(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('classes');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { sheet.deleteRow(i+1); return json({ success: true }); }
  }
  return json({ success: false });
}
function toggleClassStatus(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('classes');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) {
      sheet.getRange(i+1,6).setValue((rows[i][5]||'active') === 'past' ? 'active' : 'past');
      return json({ success: true });
    }
  }
  return json({ success: false });
}
function assignStudentClass(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('students') || ss.getSheets()[0];
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.studentId)) { sheet.getRange(i+1,7).setValue(params.classId||''); return json({ success: true }); }
  }
  return json({ success: false });
}
function getClassStudents(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var clsSheet = ss.getSheetByName('classes');
  var stuSheet = ss.getSheetByName('students') || ss.getSheets()[0];
  var classInfo = null;
  if (clsSheet && clsSheet.getLastRow() >= 2) {
    var clsRows = clsSheet.getDataRange().getValues().slice(1);
    for (var i = 0; i < clsRows.length; i++) {
      if (String(clsRows[i][0]) === String(params.classId)) {
        classInfo = { id: String(clsRows[i][0]), name: clsRows[i][1], time: clsRows[i][2]||'', start: clsRows[i][3]||'', end: clsRows[i][4]||'', status: clsRows[i][5]||'active' };
        break;
      }
    }
  }
  if (!classInfo) return json({ classInfo: null, students: [] });
  var students = [];
  if (stuSheet.getLastRow() >= 2) {
    var stuRows = stuSheet.getDataRange().getValues().slice(1);
    students = stuRows.filter(function(r){ return r[0] && String(r[6]) === String(params.classId); })
      .map(function(r){ return { id: String(r[0]), name: r[3]||'', school: r[5]||'', studentPhone: String(r[0]), parentPhone: r[4]||'' }; });
  }
  return json({ classInfo: classInfo, students: students });
}

function getSessions(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('sessions');
  if (!sheet || sheet.getLastRow() < 2) return json({ sessions: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var sessions = rows.filter(function(r){ return r[0] && String(r[1]) === String(params.classId); })
    .map(function(r){ return { id: String(r[0]), classId: String(r[1]), sessionNum: Number(r[2]), date: r[3]||'' }; })
    .sort(function(a,b){ return b.sessionNum - a.sessionNum; });
  return json({ sessions: sessions });
}
function addSession(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('sessions');
  if (!sheet) { sheet = ss.insertSheet('sessions'); sheet.appendRow(['id','classId','sessionNum','date']); }
  var maxNum = 0;
  if (sheet.getLastRow() >= 2) {
    sheet.getDataRange().getValues().slice(1).filter(function(r){ return String(r[1]) === String(params.classId); })
      .forEach(function(r){ if (Number(r[2]) > maxNum) maxNum = Number(r[2]); });
  }
  var id = 'ses_'+Date.now();
  var sessionNum = maxNum + 1;
  sheet.appendRow([id, params.classId, sessionNum, params.date||'']);
  return json({ success: true, id: id, sessionNum: sessionNum });
}
function deleteSession(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('sessions');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { sheet.deleteRow(i+1); return json({ success: true }); }
  }
  return json({ success: false });
}
function getSession(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('sessions');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) {
      return json({ success: true, session: { id: String(rows[i][0]), classId: String(rows[i][1]), sessionNum: Number(rows[i][2]), date: rows[i][3]||'' } });
    }
  }
  return json({ success: false });
}

function setAttendance(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('attendance');
  if (!sheet) { sheet = ss.insertSheet('attendance'); sheet.appendRow(['id','sessionId','studentId','status','memo']); }
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][1]) === String(params.sessionId) && String(rows[i][2]) === String(params.studentId)) {
      sheet.getRange(i+1,4).setValue(params.status||'');
      sheet.getRange(i+1,5).setValue(params.memo||'');
      return json({ success: true });
    }
  }
  sheet.appendRow(['att_'+Date.now(), params.sessionId, params.studentId, params.status||'', params.memo||'']);
  return json({ success: true });
}
function getAttendance(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('attendance');
  if (!sheet || sheet.getLastRow() < 2) return json({ attendance: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var att = rows.filter(function(r){ return r[0] && String(r[1]) === String(params.sessionId); })
    .map(function(r){ return { sessionId: String(r[1]), studentId: String(r[2]), status: r[3]||'', memo: r[4]||'' }; });
  return json({ attendance: att });
}
function getAttendanceHistory(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sesSheet = ss.getSheetByName('sessions');
  var attSheet = ss.getSheetByName('attendance');
  if (!sesSheet || !attSheet) return json({ history: [] });
  var sesRows = sesSheet.getDataRange().getValues().slice(1);
  var sessionIds = sesRows.filter(function(r){ return String(r[1]) === String(params.classId); })
    .sort(function(a,b){ return Number(b[2]) - Number(a[2]); }).slice(0,20)
    .map(function(r){ return { id: String(r[0]), sessionNum: Number(r[2]) }; });
  var attRows = attSheet.getDataRange().getValues().slice(1);
  var history = sessionIds.map(function(s){
    var found = attRows.find(function(r){ return String(r[1]) === s.id && String(r[2]) === String(params.studentId); });
    return { sessionNum: s.sessionNum, status: found ? (found[3]||'미정') : '미정' };
  });
  return json({ history: history });
}

function setScore(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('scores');
  if (!sheet) { sheet = ss.insertSheet('scores'); sheet.appendRow(['id','sessionId','studentId','examId','score','pass','feedback']); }
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][1]) === String(params.sessionId) && String(rows[i][2]) === String(params.studentId) && String(rows[i][3]) === String(params.examId)) {
      sheet.getRange(i+1,5).setValue(params.score||'');
      sheet.getRange(i+1,6).setValue(params.pass||'');
      sheet.getRange(i+1,7).setValue(params.feedback||'');
      return json({ success: true });
    }
  }
  sheet.appendRow(['sc_'+Date.now(), params.sessionId, params.studentId, params.examId, params.score||'', params.pass||'', params.feedback||'']);
  return json({ success: true });
}
function getScores(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('scores');
  if (!sheet || sheet.getLastRow() < 2) return json({ scores: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var scores = rows.filter(function(r){ return r[0] && String(r[1]) === String(params.sessionId); })
    .map(function(r){ return { sessionId: String(r[1]), studentId: String(r[2]), examId: String(r[3]), score: r[4]||'', pass: r[5]||'', feedback: r[6]||'' }; });
  return json({ scores: scores });
}

function addExam(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('exams');
  if (!sheet) { sheet = ss.insertSheet('exams'); sheet.appendRow(['id','sessionId','name','createdAt']); }
  var id = 'exam_'+Date.now();
  var now = Utilities.formatDate(new Date(),'Asia/Seoul','yyyy.MM.dd HH:mm');
  sheet.appendRow([id, params.sessionId, params.name||'시험', now]);
  return json({ success: true, id: id });
}
function getExams(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('exams');
  if (!sheet || sheet.getLastRow() < 2) return json({ exams: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var exams = rows.filter(function(r){ return r[0] && String(r[1]) === String(params.sessionId); })
    .map(function(r){ return { id: String(r[0]), sessionId: String(r[1]), name: r[2]||'', createdAt: r[3]||'' }; });
  return json({ exams: exams });
}
function deleteExam(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('exams');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { sheet.deleteRow(i+1); return json({ success: true }); }
  }
  return json({ success: false });
}

function getMaterials(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('materials');
  if (!sheet || sheet.getLastRow() < 2) return json({ materials: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var mats = rows.filter(function(r){ return r[0] && String(r[1]) === String(params.classId); })
    .map(function(r){ return { id:String(r[0]), classId:String(r[1]), category:r[2]||'', name:r[3]||'', url:r[4]||'', size:r[5]||'', uploadDate:r[6]||'', downloadCount:Number(r[7]||0), memo:r[8]||'' }; });
  return json({ materials: mats });
}
function addMaterial(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('materials');
  if (!sheet) { sheet = ss.insertSheet('materials'); sheet.appendRow(['id','classId','category','name','url','size','uploadDate','downloadCount','memo']); }
  var now = Utilities.formatDate(new Date(),'Asia/Seoul','yyyy.MM.dd HH:mm');
  var id = 'mat_'+Date.now();
  sheet.appendRow([id, params.classId, params.category||'자습용 자료', params.name||'', params.url||'', params.size||'', now, 0, params.memo||'']);
  return json({ success: true, id: id });
}
function deleteMaterial(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('materials');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { sheet.deleteRow(i+1); return json({ success: true }); }
  }
  return json({ success: false });
}
function incDownload(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('materials');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) {
      sheet.getRange(i+1,8).setValue(Number(rows[i][7]||0)+1);
      return json({ success: true });
    }
  }
  return json({ success: false });
}

// ── 영상 라이브러리 ──
function getVideoLibrary() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('video_library');
  if (!sheet || sheet.getLastRow() < 2) return json({ videos: [] });
  var rows = sheet.getDataRange().getValues().slice(1);
  var videos = rows.filter(function(r){ return r[0]; }).map(function(r){
    return { id: String(r[0]), name: r[1]||'', url: r[2]||'', memo: r[3]||'', createdAt: r[4]||'', subject: r[5]||'', type: r[6]||'' };
  });
  return json({ videos: videos });
}
function addVideoLibrary(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('video_library');
  if (!sheet) { sheet = ss.insertSheet('video_library'); sheet.appendRow(['id','name','url','memo','createdAt','subject','type']); }
  var now = Utilities.formatDate(new Date(),'Asia/Seoul','yyyy.MM.dd HH:mm');
  var id = 'vlib_'+Date.now();
  sheet.appendRow([id, params.name||'', params.url||'', params.memo||'', now, params.subject||'', params.type||'']);
  return json({ success: true, id: id });
}
function deleteVideoLibrary(params) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('video_library');
  if (!sheet) return json({ success: false });
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(params.id)) { sheet.deleteRow(i+1); return json({ success: true }); }
  }
  return json({ success: false });
}

// ── 솔라피 카카오 알림톡 발송 ──
// doPost(웹사이트에서 호출)와 sendMcHourReminders(예약 실행, 아래)가 둘 다 이 핵심 로직을 쓰도록
// sendAlimtalkMessages()로 분리해둠. doPost용 sendAlimtalk(data)는 이걸 감싸서 JSON 응답만 만들어줌.
function sendAlimtalk(data) {
  var result = sendAlimtalkMessages(data.messages || []);
  return json(result);
}
// 날짜별 알림톡 발송 수(alimtalk_날짜)가 쌓여 스크립트 속성이 50개를 넘으면 설정 화면이 읽기 전용이 됨(2026-12-22에 겪음).
// 지난 날짜 것만 지움(오늘 것과 API 키 등 다른 속성은 안 건드림). 매일 첫 발송 때 자동 실행, 편집기에서 직접 실행해도 됨.
function cleanProps() {
  var props = PropertiesService.getScriptProperties();
  var today = 'alimtalk_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  var old = props.getKeys().filter(function(k){ return /^alimtalk_\d{4}-\d{2}-\d{2}$/.test(k) && k < today; });
  old.forEach(function(k){ props.deleteProperty(k); });
  Logger.log('지난 발송 기록 ' + old.length + '개를 지웠어요. 남은 속성: ' + props.getKeys().length + '개');
}
// 솔라피 키는 코드에 적지 않고 스크립트 속성(SOLAPI_API_KEY / SOLAPI_API_SECRET)에서만 읽음 — 저장소가 공개라 코드에 적으면 남이 가져다 씀.
function solapiAuth_() {
  var props = PropertiesService.getScriptProperties();
  var key = String(props.getProperty('SOLAPI_API_KEY') || '').trim(), secret = String(props.getProperty('SOLAPI_API_SECRET') || '').trim();
  if (!key || !secret) return '';
  var date = new Date().toISOString(), salt = Utilities.getUuid();
  var signature = Utilities.computeHmacSha256Signature(date + salt, secret).map(function(b){ return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  return 'HMAC-SHA256 apiKey=' + key + ', date=' + date + ', salt=' + salt + ', signature=' + signature;
}
// 편집기에서 직접 실행 — 알림톡을 보내지 않고 잔액만 물어봐서 새 키가 맞는지 확인(무료). 키는 로그에 안 남김.
function checkSolapiKey() {
  var auth = solapiAuth_();
  if (!auth) { Logger.log('❌ 스크립트 속성에 SOLAPI_API_KEY 또는 SOLAPI_API_SECRET이 없어요. 이름을 똑같이 적었는지 확인해주세요.'); return; }
  var res = UrlFetchApp.fetch('https://api.solapi.com/cash/v1/balance', { headers: { 'Authorization': auth }, muteHttpExceptions: true });
  var body = {}; try { body = JSON.parse(res.getContentText()); } catch (e) {}
  if (res.getResponseCode() === 200) Logger.log('✅ 새 키가 잘 돼요. 남은 잔액: ' + body.balance + '원, 포인트: ' + body.point);
  else Logger.log('❌ 솔라피가 키를 거부했어요: ' + (body.errorMessage || body.message || 'HTTP ' + res.getResponseCode()));
}
function sendAlimtalkMessages(rawMessages) {
  var FROM        = '01062519244';
  var PF_ID       = 'KA01PF2607190425102129N0TXUNtwry';
  var TEMPLATE_ID = 'KA01TP2607190503373353cDTp0aqGdv';

  // 하루 발송 개수 상한 (혹시 모를 오남용/사고 시 피해를 제한하기 위한 안전장치)
  var DAILY_LIMIT = 300;
  var props = PropertiesService.getScriptProperties();
  var todayKey = 'alimtalk_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  var sentToday = Number(props.getProperty(todayKey) || 0);
  if (!sentToday) { try { cleanProps(); } catch (e) { Logger.log('[cleanProps] ' + e); } }
  var requestCount = (rawMessages || []).length;
  if (sentToday + requestCount > DAILY_LIMIT) {
    return { success: false, msg: '하루 발송 한도(' + DAILY_LIMIT + '건)를 초과했습니다. 내일 다시 시도해주세요.' };
  }

  var messages = (rawMessages || []).filter(function(m){ return m.phone; }).map(function(m){
    return {
      to:   String(m.phone).replace(/[^0-9]/g, ''),
      from: FROM,
      kakaoOptions: {
        pfId:       PF_ID,
        templateId: TEMPLATE_ID,
        variables: {
          '#{강의}':    String(m.className  || ''),
          '#{차시}':    String(m.sessionNum || ''),
          '#{이름}':    String(m.name       || ''),
          '#{전달사항}': String(m.message    || '')
        }
      }
    };
  });

  if (!messages.length) return { success: false, msg: '유효한 발송 대상이 없습니다.' };

  var authHeader = solapiAuth_();
  if (!authHeader) return { success: false, msg: '솔라피 키가 없어요. Apps Script 프로젝트 설정 → 스크립트 속성에 SOLAPI_API_KEY와 SOLAPI_API_SECRET을 넣어주세요.' };

  var response = UrlFetchApp.fetch('https://api.solapi.com/messages/v4/send-many/detail', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': authHeader },
    payload: JSON.stringify({ messages: messages }),
    muteHttpExceptions: true
  });

  var code = response.getResponseCode();
  var result = {};
  try { result = JSON.parse(response.getContentText()); } catch(e) {}
  if (code === 200) {
    props.setProperty(todayKey, String(sentToday + messages.length));
    return { success: true, count: messages.length };
  }
  return { success: false, msg: result.errorMessage || result.message || ('HTTP ' + code) };
}

// ══════════════════════════════════════════════════════════════════
// 의무클리닉 "오기 1시간 전" 자동 알림 (예약 실행 전용, 2026-09-04 추가)
//
// 웹사이트 화면을 아무도 안 켜놔도 자동으로 보내지도록, Apps Script의 "트리거"
// (시계 아이콘)에서 5분마다 sendMcHourReminders 함수가 저절로 실행되게 등록해두는 방식.
// Firestore를 Apps Script가 직접 읽고 써야 해서, 아래 firestore* 함수들로 REST API를 호출함
// (Firebase JS SDK가 아니라 Google Cloud의 OAuth 토큰으로 직접 호출 — ScriptApp.getOAuthToken()).
//
// ⚠️ 이 기능이 작동하려면 반드시:
//  1) 프로젝트 설정에서 "appsscript.json 매니페스트 파일을 편집기에서 표시" 체크
//  2) appsscript.json의 oauthScopes에 Firestore 접근 권한(datastore) 추가
//  3) 트리거(시계 아이콘) → 이 함수(sendMcHourReminders)를 몇 분마다 실행하도록 등록
//  (챗봇이 채팅으로 설정 방법을 안내함 — 이 파일 저장만으로는 자동 실행 안 됨)
// ══════════════════════════════════════════════════════════════════

var FIRESTORE_PROJECT_ID = 'mkmath-54f5d';
var KOR_DAY_NAMES = ['일','월','화','수','목','금','토'];
// 의무클리닉/클리닉 1시간 전 알림을 선생님 본인 번호로도 같이 보내기 위함 (2026-09-10 추가)
var TEACHER_NOTIFY_PHONE = '01062519244';

function firestoreBaseUrl() {
  return 'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents';
}

// 🔎 점검용 (2026-11-21) — Apps Script에서 Firestore를 못 읽을 때 "어디서 막히는지" 알아내려고 만듦.
// 아무것도 바꾸지 않고 읽기만 해봄. 편집기에서 이 함수를 골라 ▶ 실행하고 실행 로그를 보면 됨.
function 진단_Firestore() {
  var token = ScriptApp.getOAuthToken();
  Logger.log('프로젝트: ' + FIRESTORE_PROJECT_ID + ' / 토큰 길이: ' + (token ? token.length : 0));

  function 시도(이름, url, payload) {
    var opt = { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, muteHttpExceptions: true };
    if (payload) { opt.method = 'POST'; opt.payload = JSON.stringify(payload); } else { opt.method = 'GET'; }
    try {
      var res = UrlFetchApp.fetch(url, opt);
      var code = res.getResponseCode();
      var body = String(res.getContentText() || '').replace(/\s+/g, ' ').slice(0, 220);
      Logger.log('[' + 이름 + '] HTTP ' + code + ' → ' + (code === 200 ? '성공' : body));
      return code;
    } catch (e) {
      Logger.log('[' + 이름 + '] 예외: ' + e);
      return -1;
    }
  }

  // ① 문서 1개만 단순 읽기 (쿼리 아님)
  시도('①문서1개', firestoreBaseUrl() + '/app_settings/mclinic');
  // ② 목록 1건만 (쿼리 아님)
  시도('②목록1건', firestoreBaseUrl() + '/hw_status?pageSize=1');
  // ③ 조건 1개짜리 쿼리
  시도('③단순쿼리', firestoreBaseUrl() + ':runQuery', {
    structuredQuery: { from: [{ collectionId: 'hw_status' }], limit: 1 }
  });
  // ④ 지금 자동완료가 쓰는 범위 쿼리
  시도('④범위쿼리', firestoreBaseUrl() + ':runQuery', {
    structuredQuery: {
      from: [{ collectionId: 'hw_status' }],
      where: { compositeFilter: { op: 'AND', filters: [
        { fieldFilter: { field: { fieldPath: 'submittedAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: '2000.01.01 00:00' } } },
        { fieldFilter: { field: { fieldPath: 'submittedAt' }, op: 'LESS_THAN_OR_EQUAL',    value: { stringValue: '2099.01.01 00:00' } } }
      ] } },
      orderBy: [{ field: { fieldPath: 'submittedAt' }, direction: 'ASCENDING' }],
      limit: 1
    }
  });
  Logger.log('— 점검 끝. 위 네 줄의 HTTP 번호를 알려주세요 —');
}
function firestoreValueToJs(v) {
  if (!v) return null;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.doubleValue !== undefined) return Number(v.doubleValue);
  if (v.booleanValue !== undefined) return v.booleanValue;
  if (v.nullValue !== undefined) return null;
  if (v.mapValue !== undefined) {
    var m = {}; var f = v.mapValue.fields || {};
    Object.keys(f).forEach(function(k){ m[k] = firestoreValueToJs(f[k]); });
    return m;
  }
  if (v.arrayValue !== undefined) {
    return (v.arrayValue.values || []).map(firestoreValueToJs);
  }
  return null;
}
function firestoreDocToObj(doc) {
  var obj = { id: doc.name.split('/').pop() };
  var fields = doc.fields || {};
  Object.keys(fields).forEach(function(k){ obj[k] = firestoreValueToJs(fields[k]); });
  return obj;
}
// 컬렉션 전체를 읽어옴 (이 프로젝트 컬렉션들은 크지 않아서 한 페이지로 충분)
// ⚠️ 2026-10-29 수정 — 예전엔 pageSize=1000으로 "한 번만" 읽고 nextPageToken을 무시했음.
// Firestore는 한 번에 최대 한 페이지만 주므로, 기록이 1000개를 넘으면 그 뒤 문서는 조용히 안 보였고
// 그 결과 **증빙 사진 자동완료가 안 되는 사고**가 났음(박지수 학생 숙제 사진, 3일이 지나도 그대로).
// 같은 이유로 주간 요약·결석자 안내·기한 초과 안내도 일부 기록을 못 보고 있었음.
// 앞으로 nextPageToken을 끝까지 따라가야 하니 이 반복문을 절대 제거하지 말 것.
function firestoreListAll(collection) {
  var token = ScriptApp.getOAuthToken();
  var out = [];
  var pageToken = '';
  var pages = 0;
  do {
    var url = firestoreBaseUrl() + '/' + collection + '?pageSize=1000';
    if (pageToken) url += '&pageToken=' + encodeURIComponent(pageToken);
    var res = UrlFetchApp.fetch(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) {
      Logger.log('[firestoreListAll] ' + collection + ' 조회 실패(' + (pages + 1) + '번째 페이지): ' + res.getContentText());
      break;
    }
    var data = JSON.parse(res.getContentText());
    (data.documents || []).forEach(function(d){ out.push(firestoreDocToObj(d)); });
    pageToken = data.nextPageToken || '';
    pages++;
  } while (pageToken && pages < 50); // 안전장치: 5만 건까지만(무한 반복·실행시간 초과 방지)
  if (pageToken && pages >= 50) Logger.log('[firestoreListAll] ' + collection + ' 이 50페이지(5만 건)를 넘어서 일부를 못 읽었습니다. 페이지 상한을 올리거나 조건 조회로 바꿔야 합니다.');
  return out;
}
// 최상위(중첩 아닌) 문자열 필드 하나만 갱신 — 중첩 맵 필드는 REST 경로 이스케이프가 까다로워서
// 일부러 단순한 최상위 필드만 씀(하루 1번 표시하는 용도라 날짜 문자열 하나면 충분)
function firestorePatchStringField(collection, docId, fieldName, value) {
  var token = ScriptApp.getOAuthToken();
  var url = firestoreBaseUrl() + '/' + collection + '/' + docId + '?updateMask.fieldPaths=' + fieldName;
  var body = { fields: {} };
  body.fields[fieldName] = { stringValue: String(value) };
  var res = UrlFetchApp.fetch(url, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    Logger.log('[firestorePatchStringField] ' + collection + '/' + docId + ' 갱신 실패: ' + res.getContentText());
    return false;
  }
  return true; // 호출한 쪽에서 "표시 저장 성공했을 때만 발송" 판단에 씀
}
// 조건에 맞는 문서만 골라서 읽어옴(필드 하나 = 값 비교). firestoreListAll은 컬렉션을 통째로
// 읽어서 문서 수만큼 읽기 비용이 발생하는데, 5분마다 도는 검사에서 hw_status/scores 같은 큰
// 컬렉션을 매번 통째로 읽으면 Firestore 무료 한도를 금방 넘김 — 자주 도는 기능에서는 반드시 이걸 쓸 것.
function firestoreQueryEq(collection, field, value) {
  var token = ScriptApp.getOAuthToken();
  var body = {
    structuredQuery: {
      from: [{ collectionId: collection }],
      where: {
        fieldFilter: {
          field: { fieldPath: field },
          op: 'EQUAL',
          value: { stringValue: String(value) }
        }
      },
      limit: 1000
    }
  };
  var res = UrlFetchApp.fetch(firestoreBaseUrl() + ':runQuery', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    Logger.log('[firestoreQueryEq] ' + collection + '.' + field + ' 조회 실패: ' + res.getContentText());
    return [];
  }
  var out = [];
  var rows = JSON.parse(res.getContentText()) || [];
  rows.forEach(function(r){ if (r.document) out.push(firestoreDocToObj(r.document)); });
  return out;
}
// 특정 문자열 필드가 기준값 "이하"인 문서만 읽기 (2026-11-03 추가)
// 제출 시각("YYYY.MM.DD HH:MM")은 글자순 정렬 = 시간순 정렬이라, 이 조회 하나로
// "기한이 지난 제출"만 바로 골라올 수 있음. 게다가 그 필드가 아예 없는 문서는
// 범위 조회에서 자동으로 빠지므로, 사진을 안 낸 수천 건을 읽지 않아도 됨.
// ⚠ 컬렉션을 통째로 읽는 firestoreListAll로 되돌리지 말 것 — 문서가 쌓이면
//   읽기 한도·실행시간에 걸려 자동완료가 통째로 멈춤(2026-10-29, 2026-11-03 두 번 사고).
function firestoreQueryLte(collection, field, value, limit) {
  var token = ScriptApp.getOAuthToken();
  var body = {
    structuredQuery: {
      from: [{ collectionId: collection }],
      where: {
        fieldFilter: {
          field: { fieldPath: field },
          op: 'LESS_THAN_OR_EQUAL',
          value: { stringValue: String(value) }
        }
      },
      orderBy: [{ field: { fieldPath: field }, direction: 'ASCENDING' }],
      limit: limit || 300
    }
  };
  var res = UrlFetchApp.fetch(firestoreBaseUrl() + ':runQuery', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    Logger.log('[firestoreQueryLte] ' + collection + '.' + field + ' 조회 실패: ' + res.getContentText());
    return null;   // null = 조회 실패(빈 결과와 구분해야 "성공했다"고 잘못 표시하지 않음)
  }
  var out = [];
  var rows = JSON.parse(res.getContentText()) || [];
  rows.forEach(function(r){ if (r.document) out.push(firestoreDocToObj(r.document)); });
  return out;
}
// 🚨 같은 필드의 "범위"(시작~끝)로 조회 (2026-11-21 추가)
// firestoreQueryLte는 "기준보다 이른 것 전부"를 오래된 순 300건만 가져와서,
// 이미 처리된 옛날 기록이 300칸을 다 채우면 **최근 제출이 조회에 아예 안 들어오는** 사고가 있었음.
// (실제로 11/20 제출이 자동완료 안 됨 — 조회된 최신 기록이 5월이었음)
// 그래서 "최근 N일 안 + 기한 지난 것"처럼 양쪽을 다 막아 창을 좁게 유지함.
// 같은 필드에 대한 범위 조건 2개라 복합 색인이 필요 없음.
function firestoreQueryRange(collection, field, gte, lte, limit) {
  var token = ScriptApp.getOAuthToken();
  var body = {
    structuredQuery: {
      from: [{ collectionId: collection }],
      where: { compositeFilter: { op: 'AND', filters: [
        { fieldFilter: { field: { fieldPath: field }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: String(gte) } } },
        { fieldFilter: { field: { fieldPath: field }, op: 'LESS_THAN_OR_EQUAL',    value: { stringValue: String(lte) } } }
      ] } },
      orderBy: [{ field: { fieldPath: field }, direction: 'ASCENDING' }],
      limit: limit || 500
    }
  };
  var res = UrlFetchApp.fetch(firestoreBaseUrl() + ':runQuery', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    Logger.log('[firestoreQueryRange] ' + collection + '.' + field + ' 조회 실패: ' + res.getContentText());
    return null;
  }
  var out = [];
  var rows = JSON.parse(res.getContentText()) || [];
  rows.forEach(function(r){ if (r.document) out.push(firestoreDocToObj(r.document)); });
  return out;
}
// 문서 1개만 읽기
function firestoreGetDoc(collection, docId) {
  var token = ScriptApp.getOAuthToken();
  var res = UrlFetchApp.fetch(firestoreBaseUrl() + '/' + collection + '/' + encodeURIComponent(String(docId)), {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return null;
  return firestoreDocToObj(JSON.parse(res.getContentText()));
}
// 최상위 필드 여러 개를 한 번에 갱신(문자열/불리언 지원) — firestorePatchStringField와 같은 이유로
// 여전히 최상위(중첩 아닌) 필드만 지원함
function firestorePatchFields(collection, docId, fieldsObj) {
  var token = ScriptApp.getOAuthToken();
  var keys = Object.keys(fieldsObj);
  var maskParams = keys.map(function(k){ return 'updateMask.fieldPaths=' + encodeURIComponent(k); }).join('&');
  var url = firestoreBaseUrl() + '/' + collection + '/' + docId + '?' + maskParams;
  var body = { fields: {} };
  keys.forEach(function(k){
    var v = fieldsObj[k];
    if (typeof v === 'boolean') body.fields[k] = { booleanValue: v };
    else body.fields[k] = { stringValue: String(v) };
  });
  var res = UrlFetchApp.fetch(url, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    Logger.log('[firestorePatchFields] ' + collection + '/' + docId + ' 갱신 실패: ' + res.getContentText());
  }
}
// "YYYY.MM.DD HH:MM" 형식(nowStr(), 학생 기기 시각 기준)을 Date로 변환 — 못 읽으면 null
function parseKstTimestamp(s) {
  var m = String(s || '').match(/^(\d{4})\.(\d{2})\.(\d{2})\s+(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  // 학생 기기가 대부분 한국 시간이라고 가정하고, UTC 값 그대로 "그 시각"으로 취급해서
  // mcTodayInfoSeoul()과 같은 방식(UTC+9를 더한 값)으로 지금 시각과 비교할 수 있게 함
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])));
}
// "17:00", "17시" 처럼 자유롭게 입력된 시간 문자열에서 시:분(하루 중 몇 분째)을 최대한 느슨하게 뽑아냄
function mcParseTimeToMinutes(t) {
  var m = String(t || '').match(/(\d{1,2})\s*[:시]\s*(\d{0,2})/);
  if (!m) return null;
  var h = parseInt(m[1], 10);
  var mi = m[2] ? parseInt(m[2], 10) : 0;
  if (isNaN(h) || h < 0 || h > 23) return null;
  return h * 60 + (isNaN(mi) ? 0 : mi);
}
// 오늘로부터 n일 전/후의 한국 날짜 문자열("YYYY-MM-DD") — mcTodayInfoSeoul과 같은 방식(UTC+9)
function kstDateStrOffset(days) {
  var d = new Date(Date.now() + 9 * 60 * 60 * 1000 + (days || 0) * 24 * 60 * 60 * 1000);
  var pad = function(n){ return (n < 10 ? '0' : '') + n; };
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}
// 서버(Apps Script)가 어느 시간대에서 돌든 흔들리지 않게, UTC 시각에 9시간을 더해 "한국 시각처럼 읽는" 방식
function mcTodayInfoSeoul() {
  var now = new Date();
  var kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  var pad = function(n){ return (n < 10 ? '0' : '') + n; };
  return {
    dateStr: kst.getUTCFullYear() + '-' + pad(kst.getUTCMonth() + 1) + '-' + pad(kst.getUTCDate()),
    dayName: KOR_DAY_NAMES[kst.getUTCDay()],
    nowMins: kst.getUTCHours() * 60 + kst.getUTCMinutes()
  };
}

// 트리거에 등록해서 5~10분마다 실행시키는 함수. 오늘 실제로 오는(시간대가 바뀐) 학생 중
// 도착 50~60분 전인 학생에게 자동으로 알림톡을 보내고, 같은 날 중복 발송을 막기 위해 표시해둠.
// 의무클리닉을 통째로 쉬는 기간인지 확인 (2026-10-02 추가)
// 관리 페이지 "⏸ 시험기간 — 의무클리닉 전체 쉬기"로 켜두면 app_settings/mclinic.paused = true가 되고,
// 그동안 "오기 1시간 전" 알림톡이 나가지 않음. 기간(startDate~endDate)을 넣었으면 그 기간에만 멈춤.
// ⛔ 의무클리닉(시간대 변경 클리닉) "오기 1시간 전" 알림톡 강제 중지 스위치 (2026-10-05 켜둠 → 2026-10-22 선생님 지시로 해제)
// true면 관리 페이지 버튼이나 기간 설정과 상관없이 무조건 멈춤. 지금은 false라 평소대로 발송됨
// (단 관리 페이지 "⏸ 시험기간 — 의무클리닉 전체 쉬기"를 켜둔 기간에는 그쪽 설정에 따라 여전히 안 나감).
var MCLINIC_ALERT_OFF = false;
function isMclinicPaused() {
  try {
    var d = firestoreGetDoc('app_settings', 'mclinic');
    if (!d || d.paused !== true) return false;
    var today = mcTodayInfoSeoul().dateStr;
    if (d.startDate && today < d.startDate) return false;
    if (d.endDate && today > d.endDate) return false;
    return true;
  } catch (err) {
    Logger.log('[isMclinicPaused] 오류(멈추지 않은 것으로 처리): ' + err);
    return false;   // 설정을 못 읽으면 평소대로 보냄 — 알림이 조용히 사라지는 쪽보다 안전
  }
}
function sendMcHourReminders() {
  try {
    runMcHourRemindersOnly();
  } catch (err) {
    Logger.log('[sendMcHourReminders] 오류: ' + err);
  }
  runMcTailTasks();
}
// 의무클리닉 "오기 1시간 전" 알림만 담당하는 부분.
// 🚨 예전엔 이 내용이 sendMcHourReminders 안에 그대로 들어 있어서, 보낼 의무클리닉이 없으면
//    (= 5분 실행의 대부분) 아래 `return` 한 번에 함수가 통째로 끝나버려서 추가클리닉 알림·조교 알림·
//    결석자 안내·증빙 기한 안내·자동완료·주간 요약·강사 할 일까지 전부 같이 건너뛰어졌음.
//    "자동으로 돼야 하는데 안 된다"던 사고들의 진짜 원인. 별도 함수로 떼어내서 여기서 return해도
//    뒤쪽 작업은 계속 돌게 고침(2026-10-05). **이 구조를 다시 한 함수로 합치지 말 것.**
function runMcHourRemindersOnly() {
    var today = mcTodayInfoSeoul();
    if (MCLINIC_ALERT_OFF || isMclinicPaused()) {
      Logger.log('[의무클리닉] 중지 상태 — 1시간 전 알림 건너뜀');
      return;
    }
    // ⚠ 5분마다 도는 함수라 컬렉션을 통째로 읽으면 안 됨 — 하루 288번이라 Firestore 읽기 한도(5만/일)를
    //   순식간에 태움(2026-11-03에 실제로 한도 초과로 모든 자동작업이 멈췄음).
    //   오늘 해당되는 것만 두 번의 조건 조회로 가져온다: 매주 반복(day=오늘 요일) + 이번 주만(date=오늘).
    var byDay = firestoreQueryEq('mandatory_clinic', 'day', today.dayName) || [];
    var byDate = firestoreQueryEq('mandatory_clinic', 'date', today.dateStr) || [];
    var seen = {}, todays = [];
    byDay.concat(byDate).forEach(function(m){
      if (!m || seen[m.id]) return;
      seen[m.id] = true;
      if (m.type === 'temp' ? m.date === today.dateStr : m.day === today.dayName) todays.push(m);
    });
    if (!todays.length) return;

    var candidates = todays.filter(function(m){
      if (m.lastHourReminderDate === today.dateStr) return false;
      var mins = mcParseTimeToMinutes(m.time);
      if (mins === null) return false;
      var diff = mins - today.nowMins;
      return diff <= 60 && diff >= 0; // 1시간 미만 남았을 때 등록된 건도 놓치지 않게(2026-09-20)
    });
    if (!candidates.length) return;

    // 대상 학생만 1건씩 읽음(보통 0~3명) — students 전체를 읽으면 5분마다 수십 건씩 낭비됨
    var studentsById = {};
    candidates.forEach(function(m){
      if (m.studentId && !studentsById[m.studentId]) studentsById[m.studentId] = firestoreGetDoc('students', m.studentId) || null;
    });

    candidates.forEach(function(m){
      var student = studentsById[m.studentId];
      if (!student) return;
      var changeLabel = (m.targetDay && m.day) ? (m.targetDay + '요일→' + m.day + '요일로 변경된 ') : '';
      var text = m.name + ' 학생, ' + changeLabel + '의무클리닉 1시간 전(' + m.time + ')입니다. 잊지 말고 와주세요!';
      var msgs = [];
      // ⚠️ 학생 번호는 students 문서의 studentPhone이 아니라 문서 ID(=m.studentId) 자체임.
      // studentPhone은 화면용 API가 문서 ID로 만들어서 내려주는 값일 뿐 Firestore에 저장돼 있지 않아서,
      // 예전엔 여기서 항상 빈 값이 나와 학생 본인에게만 알림이 안 갔음(2026-09-16 수정).
      // 이 줄을 다시 student.studentPhone으로 되돌리지 말 것.
      if (m.studentId)          msgs.push({ phone: m.studentId,          name: m.name, className: '의무클리닉', sessionNum: today.dateStr, message: text });
      if (student.parentPhone)  msgs.push({ phone: student.parentPhone,  name: m.name, className: '의무클리닉', sessionNum: today.dateStr, message: text });
      msgs.push({ phone: TEACHER_NOTIFY_PHONE, name: m.name, className: '의무클리닉', sessionNum: today.dateStr, message: text });
      if (!msgs.length) return;

      // '보냈음' 표시를 먼저 남기고 발송(2026-09-18) — 반대 순서면 표시 저장이 실패할 때 5분마다 같은 알림이 반복됨.
      if (!firestorePatchStringField('mandatory_clinic', m.id, 'lastHourReminderDate', today.dateStr)) {
        Logger.log('[sendMcHourReminders] ' + m.name + ' 발송 표시 저장 실패 → 발송 건너뜀'); return;
      }
      var result = sendAlimtalkMessages(msgs);
      if (!result.success) Logger.log('[sendMcHourReminders] ' + m.name + ' 발송 실패: ' + result.msg);
    });
}
// 5분 트리거에 같이 얹혀 도는 나머지 자동 작업들 — 의무클리닉 알림이 있든 없든, 꺼져 있든 항상 실행됨.
function runMcTailTasks() {

  // 클리닉(추가클리닉 등) "오기 1시간 전" 자동 알림도 같은 트리거(5분마다)에 얹어서 같이 실행 —
  // 별도 트리거를 새로 등록할 필요 없이 여기 이 함수 안에서 이어서 돈다.
  try {
    sendClinicHourReminders();
  } catch (err) {
    Logger.log('[sendClinicHourReminders 호출] 오류: ' + err);
  }

  // 조교 출근 1시간 후 "아직 체크 안 된 것" 알림도 같은 트리거에 얹어서 실행(별도 트리거 불필요).
  try {
    sendAssistantCheckNudges();
  } catch (err) {
    Logger.log('[sendAssistantCheckNudges 호출] 오류: ' + err);
  }

  // 결석자 "영상으로 대체 공부하세요" 안내(밤 10시 30분)도 같은 트리거에 얹어서 실행.
  try {
    sendAbsentVideoNotices();
  } catch (err) {
    Logger.log('[sendAbsentVideoNotices 호출] 오류: ' + err);
  }

  // 증빙 사진 제출 기한(수업 후 2일) 초과자 안내(밤 9시)도 같은 트리거에 얹어서 실행.
  try {
    sendProofOverdueNotices();
  } catch (err) {
    Logger.log('[sendProofOverdueNotices 호출] 오류: ' + err);
  }

  // 증빙 사진 자동완료도 여기서 같이 돌린다 (2026-09-27 추가).
  // 원래는 autoCompleteOldSubmissions 전용 "1시간마다" 트리거에만 의존했는데, 그 트리거가 빠져 있어서
  // 6일이 지나도 자동완료가 안 된 사례가 있었음(양지우 학생 재시험 사진 건). 5분 트리거는 알림톡이 실제로
  // 나가고 있으니 확실히 도는 게 검증됨 → 여기에 얹되, 무거운 조회(scores/hw_status 전체)라
  // 실제 검사는 "한 시간에 한 번"만 하도록 ScriptProperties로 막아둠.
  try {
    runAutoCompleteHourly();
  } catch (err) {
    Logger.log('[runAutoCompleteHourly 호출] 오류: ' + err);
  }

  // 주간 요약 알림톡(일요일 낮)도 같은 5분 트리거에 얹음 (2026-09-27 추가).
  // 원래 "주 단위 화요일" 전용 트리거에만 의존했는데 그 트리거도 등록돼 있지 않아서 한 번도 안 나갔음.
  try {
    runWeeklySummaryIfDue();
  } catch (err) {
    Logger.log('[runWeeklySummaryIfDue 호출] 오류: ' + err);
  }

  // 강사 "월별 할 일"(구글 시트) 알림 — 매달 1일·25일 오전 (2026-10-02 추가)
  try {
    runSeasonTodoIfDue();
  } catch (err) {
    Logger.log('[runSeasonTodoIfDue 호출] 오류: ' + err);
  }
}

// ══════════════════════════════════════════════════════════════════
// 강사 할 일 알림톡 (2026-10-02 추가, 같은 날 특강·홍보·시험 주차 추가)
// 선생님이 정리해둔 구글 시트 "강사" → "해야할것들" 탭을 읽어서 선생님 번호로만 보냄.
//  · 매달 1일 9시대: "이번 달 할 일" (6월 1일엔 [특강] 1·2학년 여름, 12월 1일엔 1·2학년 겨울을 같이 붙임)
//  · 매달 25일 9시대: "다음 달 미리보기" + 월말 안내카톡 확인
//  · 3·5·8월 첫 화요일 / 10월 셋째 화요일부터 8주 동안 매주 화요일 9시대: [시험] 주차별 전체 계획 +
//    "전체 8주 중 N주차이므로 이번 주에는 ○○" 안내
//  · 위 세 알림 모두 맨 아래에 [홍보] 목록을 붙임
// 시트만 고치면 알림 내용도 같이 바뀜(코드 수정 불필요).
// 시트 구조: 맨 위 "[1월]~[12월]" 줄 → 시즌 줄 → 그 달 할 일들 / A열이 "[특강]"처럼 대괄호로
// 시작하는 줄부터는 아래쪽 블록([특강]/[홍보]/[시험]/[클리닉]/[수업전]/[수업후]).
// 별도 트리거 불필요 — sendMcHourReminders(5분마다) 안에서 호출됨.
// ⚠️ 발송 대상은 선생님 본인(TEACHER_NOTIFY_PHONE) 1명뿐 — 늘리지 말 것.
// ══════════════════════════════════════════════════════════════════
var SEASON_TODO_SHEET_ID = '1GcAawj41v3iM3i6wGN-fbf7sm9srh3DVYKgFgx-4jF8';
var SEASON_TODO_TAB = '해야할것들';
var SEASON_TODO_HOUR = 9;               // 보낼 시각(한국시간 9시대)
var SEASON_TODO_PREVIEW_DAY = 25;       // 다음 달 미리보기를 보낼 날짜
// 시험대비 1주차가 시작하는 달과 "몇째 주 화요일"인지 — 10월만 셋째 화요일(사용자 지정, 2026-10-02)
var EXAM_PREP_STARTS = [{ month: 3, nthTue: 1 }, { month: 5, nthTue: 1 }, { month: 8, nthTue: 1 }, { month: 10, nthTue: 3 }];
var EXAM_PREP_WEEKS = 8;
var SEASON_TODO_MAX_LEN = 900;          // 알림톡 길이 제한(템플릿 고정 문구 포함 1000자) 여유분

function stClean(v) { return String(v || '').replace(/\s+/g, ' ').trim(); }

// 시트 전체를 읽되, 합쳐진 칸은 그 안의 모든 칸에 같은 값을 채워서 돌려줌
// (1~2주차처럼 칸을 합쳐 적은 내용이 두 주차 모두에 잡히게)
function readSeasonGrid() {
  var sheet = SpreadsheetApp.openById(SEASON_TODO_SHEET_ID).getSheetByName(SEASON_TODO_TAB);
  if (!sheet) throw new Error('시트 탭 "' + SEASON_TODO_TAB + '"을 찾을 수 없음');
  var range = sheet.getDataRange();
  var rows = range.getDisplayValues();
  range.getMergedRanges().forEach(function(mr){
    var r0 = mr.getRow() - 1, c0 = mr.getColumn() - 1;
    var v = rows[r0] && rows[r0][c0];
    for (var r = r0; r < r0 + mr.getNumRows() && r < rows.length; r++)
      for (var c = c0; c < c0 + mr.getNumColumns() && c < rows[r].length; c++) rows[r][c] = v;
  });
  return rows;
}

// 아래쪽 블록이 시작하는 줄(A열이 "["로 시작하는 첫 줄, 월 머리 줄 이후)
function stBlockRow(rows, after) {
  for (var r = after; r < rows.length; r++) if (/^\[/.test(stClean(rows[r][0]))) return r;
  return rows.length;
}
function stMonthOf(v) { var m = stClean(v).match(/^\[?\s*(\d{1,2})\s*월\s*\]?$/); return m ? Number(m[1]) : 0; }
function stHeadRow(rows) {
  for (var r = 0; r < rows.length; r++) {
    if (rows[r].filter(function(v){ return stMonthOf(v) > 0; }).length >= 6) return r;
  }
  throw new Error('월 머리 줄([1월]~[12월])을 찾을 수 없음');
}
// 한 열에서 fromRow부터 끝까지 비어있지 않은 칸(중복 제외)
function stColItems(rows, col, fromRow) {
  var seen = {}, out = [];
  for (var r = fromRow; r < rows.length; r++) {
    var t = stClean(rows[r][col]);
    if (t && !seen[t]) { seen[t] = true; out.push(t); }
  }
  return out;
}

// month: 1~12 → { season, items[] } (못 찾으면 null)
function readSeasonTodo(rows, month) {
  var headRow = stHeadRow(rows);
  var head = rows[headRow];
  var startCol = -1, endCol = head.length - 1;
  for (var c = 0; c < head.length; c++) {
    var mo = stMonthOf(head[c]);
    if (mo === month) { if (startCol < 0) startCol = c; }
    else if (startCol >= 0 && mo > 0) { endCol = c - 1; break; }
  }
  if (startCol < 0) return null;
  var endRow = stBlockRow(rows, headRow + 2);
  var season = stClean(rows[headRow + 1] && rows[headRow + 1][startCol]).replace(/^\[|\]$/g, '');
  var seen = {}, items = [];
  for (var r = headRow + 2; r < endRow; r++) {
    for (var c2 = startCol; c2 <= endCol; c2++) {
      var t = stClean(rows[r][c2]);
      if (!t || /^\[[^\]]*\]$/.test(t) || seen[t]) continue; // "[시험]" 같은 소제목만 있는 칸은 건너뜀
      seen[t] = true; items.push(t);
    }
  }
  return { season: season, items: items };
}

// [특강] 블록: "1학년여름" 같은 소제목 열 아래 내용. season: '여름' | '겨울' → [{label, items}]
function readSpecialLectures(rows, season) {
  var b = stBlockRow(rows, stHeadRow(rows) + 2);
  var sub = rows[b + 1] || [];
  var out = [];
  for (var c = 0; c < sub.length; c++) {
    var m = stClean(sub[c]).match(/^(\d)\s*학년\s*(여름|겨울)$/);
    if (!m || m[2] !== season) continue;
    out.push({ label: m[1] + '학년 ' + m[2], items: stColItems(rows, c, b + 2) });
  }
  return out;
}

// [홍보] 블록: 블록 머리가 "[홍보]"인 열의 소제목 줄부터 끝까지
function readPromoItems(rows) {
  var b = stBlockRow(rows, stHeadRow(rows) + 2);
  var head = rows[b] || [];
  for (var c = 0; c < head.length; c++) {
    if (stClean(head[c]) === '[홍보]') return stColItems(rows, c, b + 1);
  }
  return [];
}

// [시험] 블록: "1주차"~"8주차"가 적힌 열의 바로 오른쪽 칸이 그 주 할 일,
// "추가로 해야 할 것들" 아래는 추가 목록 → { weeks: {1:'…',…}, extras: [] }
function readExamPlan(rows) {
  var b = stBlockRow(rows, stHeadRow(rows) + 2);
  var weeks = {}, weekCol = -1, lastWeekRow = -1;
  for (var r = b; r < rows.length; r++) {
    for (var c = 0; c < rows[r].length - 1; c++) {
      var m = stClean(rows[r][c]).match(/^(\d+)\s*주차$/);
      if (!m) continue;
      weekCol = c; lastWeekRow = r;
      weeks[Number(m[1])] = String(rows[r][c + 1] || '').split(/\n/).map(stClean).filter(Boolean).join(' / ');
    }
  }
  var extras = [];
  if (weekCol >= 0) {
    var contentCol = weekCol + 1, started = false;
    for (var r2 = lastWeekRow + 1; r2 < rows.length; r2++) {
      var t = stClean(rows[r2][contentCol]);
      if (!t) continue;
      if (/추가로\s*해야/.test(t)) { started = true; continue; }
      if (started && extras.indexOf(t) < 0) extras.push(t);
    }
  }
  return { weeks: weeks, extras: extras };
}

// 홍보는 항상 맨 아래. 길이가 넘치면 홍보 바로 위 부분(body)을 잘라서 홍보는 지킴
function stFinish(bodyLines, rows) {
  var promo = readPromoItems(rows);
  var tail = promo.length ? '\n\n[홍보 체크]\n' + promo.join(', ') : '';
  var body = bodyLines.join('\n');
  if (body.length + tail.length > SEASON_TODO_MAX_LEN) {
    body = body.slice(0, Math.max(0, SEASON_TODO_MAX_LEN - tail.length - 15)) + '\n…(시트에서 확인)';
  }
  return body + tail;
}

function buildSeasonTodoMessage(kind, month, rows) {
  rows = rows || readSeasonGrid();
  var info = readSeasonTodo(rows, month);
  var lines = [];
  var title = month + '월' + (info && info.season ? ' · ' + info.season + ' 시즌' : '');
  lines.push(kind === 'preview' ? '[다음 달 미리보기] ' + title : '[이번 달 할 일] ' + title);
  if (!info || !info.items.length) lines.push('· 시트에 적힌 할 일이 없어요');
  else info.items.forEach(function(t){ lines.push('· ' + t); });

  // 6월 초엔 여름 특강, 12월 초엔 겨울 특강 준비 목록을 같이
  if (kind === 'month' && (month === 6 || month === 12)) {
    var sp = readSpecialLectures(rows, month === 6 ? '여름' : '겨울');
    if (sp.length) {
      lines.push('');
      lines.push('[' + (month === 6 ? '여름' : '겨울') + ' 특강 준비]');
      sp.forEach(function(g){ lines.push('· ' + g.label + ': ' + (g.items.length ? g.items.join(', ') : '(비어있음)')); });
    }
  }
  if (kind === 'preview') {
    lines.push('');
    lines.push('미리 준비할 게 있는지 확인해보세요.');
    lines.push('이번 달 학부모 월말 안내카톡도 잊지 마세요!');
  }
  return stFinish(lines, rows);
}

// 시험대비 주차 계산: 오늘(한국 날짜)이 3·5·8·10월 첫 화요일부터 몇 주차인지 → { startMonth, week } 또는 null
function examPrepWeekOf(kstDate) {
  var y = kstDate.getUTCFullYear();
  var todayUtc = Date.UTC(y, kstDate.getUTCMonth(), kstDate.getUTCDate());
  for (var i = 0; i < EXAM_PREP_STARTS.length; i++) {
    var m = EXAM_PREP_STARTS[i].month;
    var first = new Date(Date.UTC(y, m - 1, 1));
    var firstTue = Date.UTC(y, m - 1, 1 + ((2 - first.getUTCDay() + 7) % 7) + 7 * ((EXAM_PREP_STARTS[i].nthTue || 1) - 1));
    var diffDays = Math.round((todayUtc - firstTue) / 86400000);
    if (diffDays < 0) continue;
    var week = Math.floor(diffDays / 7) + 1;
    if (week <= EXAM_PREP_WEEKS) return { startMonth: m, week: week, firstTue: new Date(firstTue) };
  }
  return null;
}

function buildExamPrepMessage(week, startMonth, rows) {
  rows = rows || readSeasonGrid();
  var plan = readExamPlan(rows);
  var lines = [];
  var thisWeek = plan.weeks[week] || '';
  lines.push('[시험 대비 ' + week + '주차] ' + startMonth + '월 시작');
  lines.push('전체 ' + EXAM_PREP_WEEKS + '주 중 ' + week + '주차이므로 이번 주에는');
  lines.push(thisWeek ? '→ ' + thisWeek + ' 을(를) 해야 합니다.' : '→ 정해진 할 일이 없어요. 지난 주차 마무리와 아래 추가 할 일을 챙겨주세요.');
  lines.push('');
  lines.push('[전체 ' + EXAM_PREP_WEEKS + '주 계획]');
  for (var w = 1; w <= EXAM_PREP_WEEKS; w++) {
    lines.push((w === week ? '▶ ' : '· ') + w + '주차: ' + (plan.weeks[w] || '-'));
  }
  if (plan.extras.length) {
    lines.push('');
    lines.push('[추가로 해야 할 것들]');
    lines.push(plan.extras.join(', '));
  }
  return stFinish(lines, rows);
}

function sendTeacherTodo(className, label, text) {
  var result = sendAlimtalkMessages([{
    phone: TEACHER_NOTIFY_PHONE,
    name: '김민관 선생님',
    className: className,
    sessionNum: label,
    message: text
  }]);
  if (!result.success) Logger.log('[sendTeacherTodo] ' + className + ' 발송 실패: ' + result.msg);
  return result;
}
function sendSeasonTodo(kind, month) {
  return sendTeacherTodo(kind === 'preview' ? '다음 달 미리보기' : '이번 달 할 일', month + '월', buildSeasonTodoMessage(kind, month));
}
function sendExamPrep(week, startMonth) {
  return sendTeacherTodo('시험 대비 할 일', week + '주차', buildExamPrepMessage(week, startMonth));
}

// 5분 트리거에서 호출 — 9시대에 하루 한 번만 확인(ScriptProperties로 중복 방지)
// 표시 먼저 → 발송 (실패해도 5분마다 반복 발송되지 않게)
function runSeasonTodoIfDue() {
  var kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
  if (kstNow.getUTCHours() !== SEASON_TODO_HOUR) return;
  var today = mcTodayInfoSeoul().dateStr;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('seasonTodoDate') === today) return;
  props.setProperty('seasonTodoDate', today);

  var day = kstNow.getUTCDate();
  var month = kstNow.getUTCMonth() + 1;
  if (day === 1) sendSeasonTodo('month', month);
  if (day === SEASON_TODO_PREVIEW_DAY) sendSeasonTodo('preview', month === 12 ? 1 : month + 1);
  if (kstNow.getUTCDay() === 2) {
    var ep = examPrepWeekOf(kstNow);
    if (ep) sendExamPrep(ep.week, ep.startMonth);
  }
}

// 편집기에서 직접 실행해서 확인하는 용도 — 알림톡은 안 보내고 "실행 로그"에 내용만 보여줌
function previewSeasonTodo() {
  var rows = readSeasonGrid();
  var m = new Date(Date.now() + 9 * 60 * 60 * 1000).getUTCMonth() + 1;
  Logger.log(buildSeasonTodoMessage('month', m, rows));
  Logger.log('---------');
  Logger.log(buildSeasonTodoMessage('preview', m === 12 ? 1 : m + 1, rows));
  Logger.log('--------- (6월 1일 예시)');
  Logger.log(buildSeasonTodoMessage('month', 6, rows));
  Logger.log('--------- (12월 1일 예시)');
  Logger.log(buildSeasonTodoMessage('month', 12, rows));
  Logger.log('--------- (시험 대비 3주차 예시)');
  var msg = buildExamPrepMessage(3, 10, rows);
  Logger.log(msg);
  Logger.log('(글자 수: ' + msg.length + ')');
  var ep = examPrepWeekOf(new Date(Date.now() + 9 * 60 * 60 * 1000));
  Logger.log(ep ? '오늘은 ' + ep.startMonth + '월 시작 시험대비 ' + ep.week + '주차 기간' : '오늘은 시험대비 8주 기간이 아님');
}
// 편집기에서 직접 실행하면 이번 달 할 일 알림톡 1통을 지금 바로 보냄(테스트용)
function sendSeasonTodoNow() {
  var m = new Date(Date.now() + 9 * 60 * 60 * 1000).getUTCMonth() + 1;
  return sendSeasonTodo('month', m);
}
// 편집기에서 직접 실행하면 시험 대비 알림톡 1통을 지금 바로 보냄(테스트용 — 기간이 아니면 1주차 예시로)
function sendExamPrepNow() {
  var ep = examPrepWeekOf(new Date(Date.now() + 9 * 60 * 60 * 1000));
  return ep ? sendExamPrep(ep.week, ep.startMonth) : sendExamPrep(1, 10);
}

// 일요일 낮 12시대(2026-12-27 화→일 변경)에 주간 요약을 딱 한 번 보냄. 날짜를 ScriptProperties에 남겨 그날 두 번 나가지 않게 막음.
// (발송 대상은 sendWeeklySummary 안에서 선생님 번호 1명으로 고정 — 여기서 대상을 늘리지 말 것.)
function runWeeklySummaryIfDue() {
  var today = mcTodayInfoSeoul();
  if (today.dayName !== '일') return;
  var kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
  var hour = kstNow.getUTCHours();
  if (hour < WEEKLY_SUMMARY_HOUR || hour >= WEEKLY_SUMMARY_HOUR + 1) return;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('weeklySummaryDate') === today.dateStr) return;
  props.setProperty('weeklySummaryDate', today.dateStr);
  sendWeeklySummary();
}

// 한 시간에 한 번만 autoCompleteOldSubmissions를 실행 (5분 트리거 위에서 돌기 때문에 필요한 제한).
// 전용 1시간 트리거가 따로 등록돼 있어도 같은 문서를 두 번 처리할 뿐 결과는 같으므로(이미 완료된 건은 대상에서 제외됨) 겹쳐도 안전함.
function runAutoCompleteHourly() {
  var props = PropertiesService.getScriptProperties();
  var kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
  var hourKey = mcTodayInfoSeoul().dateStr + ' ' + kstNow.getUTCHours();
  if (props.getProperty('autoCompleteLastHour') === hourKey) return;
  // ⚠ "이번 시간 했음" 표시는 실제로 끝난 뒤에만 남긴다.
  //   예전엔 실행 "전"에 표시해서, 조회가 실패하거나 시간 초과로 죽으면 그 시간은 통째로 건너뛰어졌고
  //   매번 같은 자리에서 죽으면 자동완료가 영영 안 됐음(2026-11-03 김하음 학생 숙제 사진 건).
  autoCompleteOldSubmissions();
  props.setProperty('autoCompleteLastHour', hourKey);
}
// 편집기에서 직접 실행해서 밀린 것을 지금 바로 처리할 때 쓰는 버튼 (시간 제한 무시)
function runAutoCompleteNow() {
  autoCompleteOldSubmissions();
  Logger.log('[자동완료] 수동 실행 끝 — 위 로그에서 처리 건수를 확인하세요.');
}

// 클리닉(추가클리닉 등, clinic_bookings) "오기 1시간 전" 자동 알림 — 의무클리닉과 동일한 패턴.
// sendMcHourReminders() 안에서 같이 호출되므로 별도 트리거 등록이 필요 없음.
function sendClinicHourReminders() {
  try {
    var today = mcTodayInfoSeoul();
    // ⚠ 예약은 계속 쌓이는 컬렉션이라 전체를 읽으면 안 됨(5분마다 수천 건 → 읽기 한도 초과).
    //   오늘 날짜 예약만 조건 조회로 가져온다.
    var all = firestoreQueryEq('clinic_bookings', 'date', today.dateStr) || [];
    var todays = all.filter(function(b){
      return b.status !== '취소' && b.status !== 'cancelled';
    });
    if (!todays.length) return;

    var candidates = todays.filter(function(b){
      if (b.lastHourReminderDate === today.dateStr) return false;
      var mins = mcParseTimeToMinutes(b.time);
      if (mins === null) return false;
      var diff = mins - today.nowMins;
      // 예전엔 50~60분 전 10분 창에서만 보내서, 1시간 미만 남았을 때 잡힌 예약은 창을 지나 영영 안 나갔음
      // (2026-09-20 이현지 건). 이제 "시작 전 60분 안이면 아직 안 보낸 건 바로 한 번" 보냄(lastHourReminderDate로 1회 보장).
      return diff <= 60 && diff >= 0;
    });
    if (!candidates.length) return;

    var studentsById = {};
    candidates.forEach(function(b){
      if (b.studentId && !studentsById[b.studentId]) studentsById[b.studentId] = firestoreGetDoc('students', b.studentId) || null;
    });

    candidates.forEach(function(b){
      var student = studentsById[b.studentId];
      var name = b.studentName || (student && student.name) || b.studentId;
      var text = name + ' 학생, 클리닉(' + (b.clinicName || '') + ') 1시간 전(' + b.time + ')입니다. 잊지 말고 와주세요!';
      var msgs = [];
      msgs.push({ phone: b.studentId, name: name, className: '클리닉', sessionNum: today.dateStr, message: text });
      if (student && student.parentPhone) msgs.push({ phone: student.parentPhone, name: name, className: '클리닉', sessionNum: today.dateStr, message: text });
      msgs.push({ phone: TEACHER_NOTIFY_PHONE, name: name, className: '클리닉', sessionNum: today.dateStr, message: text });

      // '보냈음' 표시를 먼저 남기고 발송(2026-09-18, 위 의무클리닉과 동일)
      if (!firestorePatchStringField('clinic_bookings', b.id, 'lastHourReminderDate', today.dateStr)) {
        Logger.log('[sendClinicHourReminders] ' + name + ' 발송 표시 저장 실패 → 발송 건너뜀'); return;
      }
      var result = sendAlimtalkMessages(msgs);
      if (!result.success) Logger.log('[sendClinicHourReminders] ' + name + ' 발송 실패: ' + result.msg);
    });
  } catch (err) {
    Logger.log('[sendClinicHourReminders] 오류: ' + err);
  }
}

// ── 숙제/재시험 증빙 사진 6시간 자동 완료 처리 (2026-09-14 추가, 자동완료 후 12시간까지는
// 목록에 "자동완료" 배지를 달고 계속 보이도록 2026-09-14 수정) ──
// 학생이 숙제 증빙(hw_status) 또는 재시험 증빙(scores) 사진을 올렸는데 선생님/조교가
// 6시간 안에 확인해서 완료 처리를 안 하면, 자동으로 완료 처리해줌 — 트리거에 등록해서
// 1시간마다 실행시키는 함수(의무클리닉 1시간 전 알림 트리거와는 별개로 새로 등록 필요).
var WEEKLY_SUMMARY_HOUR = 12; // 주간 요약을 보낼 시각(한국시간 12시대). 요일은 runWeeklySummaryIfDue의 '일'
var HW_AUTO_COMPLETE_HOURS = 6;
// 한쪽이 실패해도 다른 쪽은 돌리되, 실패했으면 마지막에 오류를 다시 던져서
// runAutoCompleteHourly가 "이번 시간 했음" 표시를 남기지 않게 함(= 5분 뒤 다시 시도).
function autoCompleteOldSubmissions() {
  var failed = [];
  try { autoCompleteOldHwProofs(); } catch (err) { failed.push('숙제: ' + err); Logger.log('[autoCompleteOldHwProofs] 오류: ' + err); }
  try { autoCompleteOldExamProofs(); } catch (err) { failed.push('재시험: ' + err); Logger.log('[autoCompleteOldExamProofs] 오류: ' + err); }
  if (failed.length) throw new Error(failed.join(' / '));
}
// 지금(한국시각)에서 HW_AUTO_COMPLETE_HOURS시간 전 시각을 "YYYY.MM.DD HH:MM"로 — 조회 기준값
function autoCompleteCutoffStr() {
  var d = new Date(Date.now() + 9 * 60 * 60 * 1000 - HW_AUTO_COMPLETE_HOURS * 60 * 60 * 1000);
  function p(n){ return (n < 10 ? '0' : '') + n; }
  return d.getUTCFullYear() + '.' + p(d.getUTCMonth() + 1) + '.' + p(d.getUTCDate())
       + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}
// 자동완료 검사를 "최근 며칠 치"로만 제한 — 이 창 밖(아주 오래된)은 어차피 이미 처리됐거나
// 화면 노출 기간(12시간)도 한참 지난 것들이라 볼 필요가 없음 (2026-11-21)
var AUTO_COMPLETE_WINDOW_DAYS = 30;
function autoCompleteWindowStartStr() {
  var d = new Date(Date.now() + 9 * 60 * 60 * 1000 - AUTO_COMPLETE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  function p(n){ return (n < 10 ? '0' : '') + n; }
  return d.getUTCFullYear() + '.' + p(d.getUTCMonth() + 1) + '.' + p(d.getUTCDate()) + ' 00:00';
}
function autoCompleteOldHwProofs() {
  // 🚨 "기준보다 이른 것 전부"(firestoreQueryLte)로 하면 오래된 기록이 300칸을 채워서
  //    최근 제출이 조회에 안 들어옴 — 반드시 최근 N일 창으로 양쪽을 막을 것 (2026-11-21 사고)
  var list = firestoreQueryRange('hw_status', 'submittedAt', autoCompleteWindowStartStr(), autoCompleteCutoffStr());
  if (list === null) throw new Error('hw_status 조회 실패');   // 다음 실행에서 다시 시도하게 함
  var targets = list.filter(function(r){
    if (!parseKstTimestamp(r.submittedAt)) return false;   // 빈 값·형식 이상은 건드리지 않음
    return r.pass !== 'complete' && r.pass !== 'na';
  });
  Logger.log('[자동완료] 숙제 대상 ' + targets.length + '건 (조회 ' + list.length + '건)');
  targets.forEach(function(r){
    // autoCompleted(불리언)는 화면에서 "6시간 지나 자동완료됐지만 아직 12시간(제출 후) 안 지난 것"을
    // 수동완료와 구분해서 계속 보여주는 용도 — pass는 그대로 'complete'로 둬서 급여/리더보드 등
    // 기존 로직에는 영향 없게 함.
    var fields = { pass: 'complete', autoCompleted: true, autoCompletedAt: mcTodayInfoSeoul().dateStr };
    if (!r.feedback) fields.feedback = '제출하신 증빙이 ' + HW_AUTO_COMPLETE_HOURS + '시간 동안 확인되지 않아 자동으로 완료 처리되었습니다.';
    firestorePatchFields('hw_status', r.id, fields);
  });
}
function autoCompleteOldExamProofs() {
  var list = firestoreQueryRange('scores', 'examSubmittedAt', autoCompleteWindowStartStr(), autoCompleteCutoffStr());
  if (list === null) throw new Error('scores 조회 실패');
  var targets = list.filter(function(r){
    if (!parseKstTimestamp(r.examSubmittedAt)) return false;
    return !r.alertResolved;
  });
  Logger.log('[자동완료] 재시험 대상 ' + targets.length + '건 (조회 ' + list.length + '건)');
  targets.forEach(function(r){
    var fields = { alertResolved: true, autoCompleted: true, autoCompletedAt: mcTodayInfoSeoul().dateStr };
    if (!r.feedback) fields.feedback = '제출하신 증빙이 ' + HW_AUTO_COMPLETE_HOURS + '시간 동안 확인되지 않아 자동으로 완료 처리되었습니다.';
    firestorePatchFields('scores', r.id, fields);
  });
}

// ── 주간 요약 알림톡 (2026-09-16 추가) ──
// 일요일 낮에 주 1회 5분 트리거 안에서 실행 — 선생님 번호로만 요약 1통을 보냄.
// 학생 기록은 전혀 건드리지 않고 숫자만 세서 보내는 구조라, 계산이 틀려도 사고가 안 나는 안전한 자동화.
// ⚠️ 발송 대상은 반드시 선생님 본인(TEACHER_NOTIFY_PHONE) 1명뿐 — 학생/학부모에게는 절대 보내지 말 것.
var NAESIN_REPORT_FROM = '2027-02-15'; // 이 날짜부터 일요일마다 내신 오답 현황을 같이 보고
function dashAdd(s, n) { var d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dashOf(s) { return String(s || '').replace(/\./g, '-').slice(0, 10); }
// 길면 앞의 몇 줄만 + "외 N명"
function capLines(list, max) { return list.slice(0, max).concat(list.length > max ? ['· 외 ' + (list.length - max) + '명'] : []); }
// 이번 주(오늘=일요일 ~ 토요일)에 시험 본 지 2주가 되는 학생 + 내신 오답 개수.
// ⚠ 규칙은 firebase-api.js getReviewDue/wrongStatus/getWrongBank와 같아야 함 — 한쪽만 고치지 말 것.
// ⚠ exam_keys는 문제 그림이 들어 있어 매우 크므로 여기서 절대 통째로 읽지 말 것(문항 수는 exams.setA/setB에 있음).
function buildWrongSheetLines(todayStr, students, sessions, scores) {
  var exams = {}, ses = {}, sc = {}, sb = {}, to = dashAdd(todayStr, 6), lines = [];
  sessions.forEach(function(s){ ses[s.id] = s; });
  firestoreListAll('exams').forEach(function(e){ if (e.examType !== 'mock') exams[e.id] = e; });
  scores.forEach(function(r){ if (r.examId) sc[r.examId + '__' + r.studentId] = r; });
  firestoreListAll('exam_submissions').forEach(function(r){ sb[r.examId + '__' + r.studentId] = r; });
  function status(eid, sid, date) {
    var a = sc[eid + '__' + sid], b = sb[eid + '__' + sid];
    var took = !!b || !!(a && a.pass !== 'absent' && ((a.score !== '' && a.score != null) || Array.isArray(a.wrongQuestions)));
    if (!took) return { none: !a, full: true, date: date, n: 0 };
    var w = (a && Array.isArray(a.wrongQuestions) && a.pass !== 'absent') ? a.wrongQuestions : ((b && b.selfWrongQuestions) || []);
    return { full: false, date: b && b.submittedAtMs ? new Date(Number(b.submittedAtMs) + 9 * 3600000).toISOString().slice(0, 10) : date, n: w.length };
  }
  var stu = students.filter(function(s){ return s.role === 'student' && s.active !== false; });

  var due = {}, noB = {};
  Object.keys(exams).forEach(function(eid){
    var e = exams[eid], s = ses[e.sessionId], date = s && dashOf(s.date);
    if (!s || s.deleted === true || !date || date < dashAdd(todayStr, -60) || date > to) return;
    if (!(Number(e.setA || 0) + Number(e.setB || 0))) return;
    stu.forEach(function(t){
      if (String(t.classId || '') !== String(s.classId) && !sb[eid + '__' + t.id]) return;
      var st = status(eid, t.id, date);
      if (st.none && dashOf(t.createdAt) > date) return;
      var d = dashAdd(st.date, 14);
      if (d < todayStr || d > to || (!st.full && !st.n)) return;
      if (!Number(e.setB || 0)) { noB[e.name || '시험'] = 1; return; }
      (due[t.id] = due[t.id] || { name: t.name || t.id, list: [] }).list.push(st.full ? '전 문항' : st.n + '문제');
    });
  });
  var dueLines = Object.keys(due).map(function(k){ return '· ' + due[k].name + ' ' + due[k].list.join(' + '); }).sort();
  if (dueLines.length) lines.push('', '[이번 주 2주 복습 시험지 ' + dueLines.length + '명]', capLines(dueLines, 12).join('\n'));
  if (Object.keys(noB).length) lines.push('· 변형 2차를 안 올린 시험: ' + Object.keys(noB).slice(0, 3).join(', '));

  if (todayStr >= NAESIN_REPORT_FROM) {
    var cnt = stu.map(function(t){ return { id: t.id, name: t.name || t.id, n: 0 }; }), at = {};
    cnt.forEach(function(c){ at[c.id] = c; });
    scores.forEach(function(r){
      var e = exams[r.examId]; if (!e || !at[r.studentId]) return;
      at[r.studentId].n += status(r.examId, r.studentId, '').n;
    });
    var top = cnt.filter(function(c){ return c.n > 0; }).sort(function(a, b){ return b.n - a.n; });
    if (top.length) lines.push('', '[내신 대비 — 쌓인 오답]', capLines(top.map(function(c){ return '· ' + c.name + ' ' + c.n + '문제'; }), 12).join('\n'));
  }
  if (lines.length) lines.push('', '뽑기: 관리 페이지 → 관리 → 오답 시험지');
  return lines;
}
// 편집기에서 직접 실행하면 주간 요약 1통을 지금 바로 보냄(확인용)
function sendWeeklySummaryNow() { sendWeeklySummary(); }
function sendWeeklySummary() {
  try {
    var todayStr = mcTodayInfoSeoul().dateStr;
    var startStr = kstDateStrOffset(-7);
    var inRange = function(d){ var s = String(d || ''); return s && s >= startStr && s <= todayStr; };

    // 학생 이름 표
    var nameById = {};
    var studentsAll = firestoreListAll('students');
    studentsAll.forEach(function(s){ nameById[s.id] = s.name || s.id; });

    // 1) 지난 7일 결석 — attendance에는 날짜가 없고 sessionId만 있어서 sessions의 date로 기간을 판단함
    var sesInRange = {};
    var sessionsAll = firestoreListAll('sessions');
    sessionsAll.forEach(function(s){ if (s.deleted !== true && inRange(s.date)) sesInRange[s.id] = true; });
    var absentNames = [];
    firestoreListAll('attendance').forEach(function(a){
      if (!sesInRange[a.sessionId]) return;
      if (a.status !== '결석') return;
      absentNames.push(nameById[a.studentId] || a.studentId);
    });

    // 2) 지난 7일 클리닉 신청(취소된 건 제외)
    var clinicCount = firestoreListAll('clinic_bookings').filter(function(b){
      return inRange(b.date) && b.status !== '취소';
    }).length;

    // 3) 숙제: 지금 밀려있는 건수 + 지난 7일 자동완료 건수 (같은 컬렉션이라 한 번만 읽어서 재사용)
    var hwAll = firestoreListAll('hw_status');
    var hwPending = hwAll.filter(function(r){
      return r.pass === 'incomplete' || r.pass === 'partial' || r.pass === 'notsub';
    }).length;
    var autoCount = hwAll.filter(function(r){ return inRange(r.autoCompletedAt); }).length;

    // 4) 재시험: 아직 해결 처리 안 된 것 + 지난 7일 자동완료 건수
    var scoresAll = firestoreListAll('scores');
    var retestPending = scoresAll.filter(function(r){
      return (r.pass === 'nosub' || r.pass === 'absent') && !r.alertResolved;
    }).length;
    autoCount += scoresAll.filter(function(r){ return inRange(r.autoCompletedAt); }).length;

    // 5) 아직 답변 안 한 질문
    var qnaOpen = firestoreListAll('qna').filter(function(q){ return q.status === 'open'; }).length;

    var absentText = absentNames.length
      ? absentNames.length + '건 (' + absentNames.slice(0, 5).join(', ')
        + (absentNames.length > 5 ? ' 외 ' + (absentNames.length - 5) + '명' : '') + ')'
      : '0건';

    var lines = [];
    lines.push('[지난 7일] ' + startStr + ' ~ ' + todayStr);
    lines.push('· 결석 ' + absentText);
    lines.push('· 클리닉 신청 ' + clinicCount + '건');
    lines.push('· 증빙 자동완료 ' + autoCount + '건');
    lines.push('');
    lines.push('[지금 밀려있는 것]');
    lines.push('· 숙제 미이행·미제출 ' + hwPending + '건');
    lines.push('· 재시험 안 끝난 학생 ' + retestPending + '명');
    lines.push('· 답변 안 한 질문 ' + qnaOpen + '개');
    if (!hwPending && !retestPending && !qnaOpen) {
      lines.push('');
      lines.push('밀린 것 없이 다 처리됐어요!');
    }
    // 오답 시험지 쪽에서 오류가 나도 기존 요약은 그대로 나가게 따로 감쌈
    try { lines = lines.concat(buildWrongSheetLines(todayStr, studentsAll, sessionsAll, scoresAll)); }
    catch (err) { Logger.log('[buildWrongSheetLines] 오류: ' + err); }

    var result = sendAlimtalkMessages([{
      phone: TEACHER_NOTIFY_PHONE,
      name: '김민관 선생님',
      className: '주간 요약',
      sessionNum: todayStr,
      message: lines.join('\n')
    }]);
    if (!result.success) Logger.log('[sendWeeklySummary] 발송 실패: ' + result.msg);
  } catch (err) {
    Logger.log('[sendWeeklySummary] 오류: ' + err);
  }
}

// ── 조교 출근 1시간 후 "아직 체크 안 된 것" 알림 (2026-09-16 추가) ──
// 조교가 출근 버튼을 누르고 1시간이 지났는데 오늘 수업의 출석·시험·숙제가 아직 처리 안 됐으면,
// 선생님 + 그 조교에게 명단과 함께 "쉬는시간에 교실 가서 체크하라"는 안내를 보냄.
// 별도 트리거 필요 없음 — sendMcHourReminders(5분마다) 안에서 같이 호출됨.
// ⚠️ 발송 비용: 한 번 보낼 때 (선생님 1통 + 출근한 조교 수만큼). 하루에 조교 1명당 최대 1번만 발송됨
//    (work_logs 문서에 checkNudgeSent 표시를 남겨서 같은 근무에 다시 안 보냄).
var ASSISTANT_CHECK_AFTER_MIN = 60;
function sendAssistantCheckNudges() {
  var today = mcTodayInfoSeoul();

  // 1) 오늘 출근했고, 출근 1시간이 지났고, 아직 알림을 안 보낸 근무 기록만 추림
  //    (대부분의 실행은 여기서 끝나서 요청 1번으로 끝남 — 5분마다 돌아도 부담 없게 하려는 구조)
  var logs = firestoreQueryEq('work_logs', 'date', today.dateStr).filter(function(w){
    if (w.checkNudgeSent === true) return false;
    if (w.clockOut) return false; // 이미 퇴근했으면 보낼 이유 없음
    var inMins = mcParseTimeToMinutes(w.clockIn);
    if (inMins === null) return false;
    return (today.nowMins - inMins) >= ASSISTANT_CHECK_AFTER_MIN;
  });
  if (!logs.length) return;

  // 2) 오늘 차시 중 아직 처리 안 된 학생 명단 만들기
  var blocks = buildTodayUncheckedBlocks(today);
  // 2-1) 오늘 클리닉 오는 학생 명단(추가클리닉 예약 + 의무클리닉 시간대 변경) — 2026-09-18 추가.
  //      출근한 조교가 오늘 누가 몇 시에 클리닉 오는지 폰에서 바로 보게 하려는 것.
  var clinicBlock = buildTodayClinicBlock(today);

  // 처리할 것도, 오늘 클리닉 명단도 하나도 없으면 알림을 아예 안 보냄(조용함 = 정상). 단, 같은 근무에
  // 계속 다시 확인하지 않도록 표시는 남겨둠.
  if (!blocks.length && !clinicBlock) {
    logs.forEach(function(w){ firestorePatchFields('work_logs', w.id, { checkNudgeSent: true }); });
    return;
  }

  var text;
  if (blocks.length) {
    text = '아직 처리 안 된 학생이 있어요.\n\n'
      + blocks.join('\n\n')
      + '\n\n쉬는시간에 교실로 가서 출석과 과제를 다시 체크해주세요.';
    if (clinicBlock) text += '\n\n' + clinicBlock;
  } else {
    text = '오늘 출석·과제는 모두 처리됐어요.\n\n' + clinicBlock;
  }

  var msgs = [{ phone: TEACHER_NOTIFY_PHONE, name: '김민관 선생님', className: '출결·과제 점검', sessionNum: today.dateStr, message: text }];
  logs.forEach(function(w){
    if (!w.assistantId) return;
    msgs.push({ phone: w.assistantId, name: (w.assistantName || '조교') + '님', className: '출결·과제 점검', sessionNum: today.dateStr, message: text });
  });

  var result = sendAlimtalkMessages(msgs);
  if (result.success) {
    logs.forEach(function(w){ firestorePatchFields('work_logs', w.id, { checkNudgeSent: true }); });
  } else {
    // 발송 실패 시에는 표시를 남기지 않아서 다음 실행(5분 뒤)에 다시 시도됨
    Logger.log('[sendAssistantCheckNudges] 발송 실패: ' + result.msg);
  }
}

// 오늘 클리닉 오는 학생 명단 문단 — [추가클리닉] clinic_bookings(오늘 날짜, 취소 제외) + [변경 클리닉] mandatory_clinic
// (오늘 실제로 오는 시간대 변경 학생만 — 참고용 "오늘 아님" 항목은 제외). 둘 다 비어 있으면 빈 문자열.
function buildTodayClinicBlock(today) {
  var lines = [];
  try {
    var bookings = firestoreQueryEq('clinic_bookings', 'date', today.dateStr).filter(function(b){
      return b.status !== '취소' && b.status !== 'cancelled';
    }).sort(function(a, b){ return String(a.time || '') < String(b.time || '') ? -1 : 1; });
    if (bookings.length) {
      lines.push('[오늘 추가클리닉 ' + bookings.length + '명]');
      bookings.forEach(function(b){
        lines.push('· ' + (b.studentName || b.studentId) + ' ' + (b.time || '') + (b.clinicName ? ' (' + b.clinicName + ')' : ''));
      });
    }
  } catch (e) { Logger.log('[buildTodayClinicBlock] 추가클리닉 조회 오류: ' + e); }
  try {
    var mcs = firestoreListAll('mandatory_clinic').filter(function(m){
      return m.type === 'temp' ? m.date === today.dateStr : m.day === today.dayName;
    }).sort(function(a, b){ return String(a.time || '') < String(b.time || '') ? -1 : 1; });
    if (mcs.length) {
      if (lines.length) lines.push('');
      lines.push('[오늘 변경 클리닉 ' + mcs.length + '명]');
      mcs.forEach(function(m){
        var tag = m.type === 'temp' ? '임시' : (m.targetDay ? m.targetDay + '요일분' : '정규변경');
        lines.push('· ' + (m.name || m.studentId) + ' ' + (m.time || '') + ' (' + tag + ')');
      });
    }
  } catch (e) { Logger.log('[buildTodayClinicBlock] 변경클리닉 조회 오류: ' + e); }
  return lines.join('\n');
}

// 오늘 날짜 차시들을 훑어서 "아직 처리 안 된 학생"을 반별 문단으로 만들어 돌려줌.
// 처리할 게 없는 차시는 아예 문단을 안 만듦.
function buildTodayUncheckedBlocks(today) {
  var blocks = [];
  var sessions = firestoreQueryEq('sessions', 'date', today.dateStr).filter(function(s){ return s.deleted !== true; });

  sessions.forEach(function(ses){
    var cls = firestoreGetDoc('classes', ses.classId);
    // 아직 수업 시작 전인 반은 건너뜀 — 조교가 수업 훨씬 전에 출근한 경우
    // "아무도 출석 체크가 안 됐다"고 잘못 알리는 걸 막기 위함(시간 형식을 못 읽으면 그냥 포함).
    var startMins = cls ? mcParseTimeToMinutes(cls.time) : null;
    if (startMins !== null && today.nowMins < startMins) return;

    var roster = firestoreQueryEq('students', 'classId', String(ses.classId)).filter(function(s){
      return s.active !== false && (s.role || 'student') === 'student';
    });
    if (!roster.length) return;
    var nameOf = function(s){ return s.name || s.id; };

    // 출석: 기록이 없거나 '미정'이면 아직 체크 안 된 것
    var attBy = {};
    firestoreQueryEq('attendance', 'sessionId', ses.id).forEach(function(a){ attBy[a.studentId] = a.status || ''; });
    var noAtt = roster.filter(function(s){
      var v = attBy[s.id];
      return !v || v === '미정';
    }).map(nameOf);

    // 시험 미응시: 오늘 차시에 등록된 시험 중, 점수 기록이 아예 없거나 '미응시'로 찍힌 게 있으면
    var noExam = [];
    var exams = firestoreQueryEq('exams', 'sessionId', ses.id);
    if (exams.length) {
      var scoreBy = {};
      firestoreQueryEq('scores', 'sessionId', ses.id).forEach(function(sc){ scoreBy[sc.examId + '__' + sc.studentId] = sc; });
      roster.forEach(function(s){
        var missing = exams.some(function(ex){
          var sc = scoreBy[ex.id + '__' + s.id];
          return !sc || sc.pass === 'absent';
        });
        if (missing) noExam.push(nameOf(s));
      });
    }

    // 숙제 미제출: 기록이 없거나, 상태가 비어있거나, '미제출'인 경우
    // (이행함/일부미이행/미이행/해당없음은 이미 확인이 끝난 것이므로 제외)
    var noHw = [];
    var hws = firestoreQueryEq('homeworks', 'sessionId', ses.id);
    if (hws.length) {
      var hwBy = {};
      firestoreQueryEq('hw_status', 'sessionId', ses.id).forEach(function(h){ hwBy[h.hwId + '__' + h.studentId] = h; });
      roster.forEach(function(s){
        var missing = hws.some(function(hw){
          var h = hwBy[hw.id + '__' + s.id];
          return !h || !h.pass || h.pass === 'notsub';
        });
        if (missing) noHw.push(nameOf(s));
      });
    }

    if (!noAtt.length && !noExam.length && !noHw.length) return;

    var title = ((cls && cls.name) ? cls.name : '반 미배정') + ' ' + (ses.label || (ses.sessionNum ? ses.sessionNum + '차시' : ''));
    var lines = ['[' + title.trim() + ']'];
    if (noAtt.length)  lines.push('· 출석 미체크: ' + joinNames(noAtt));
    if (noExam.length) lines.push('· 시험 미응시: ' + joinNames(noExam));
    if (noHw.length)   lines.push('· 숙제 미제출: ' + joinNames(noHw));
    blocks.push(lines.join('\n'));
  });

  return blocks;
}

// 알림톡 전달사항 길이 제한(900자)이 있어서 이름이 너무 많으면 잘라서 "외 N명"으로 줄임
function joinNames(names) {
  if (names.length <= 10) return names.join(', ');
  return names.slice(0, 10).join(', ') + ' 외 ' + (names.length - 10) + '명';
}

// ── 결석자 "영상으로 대체 공부하세요" 안내 알림톡 (2026-09-16 추가) ──
// 그날 밤 10시 30분에, 오늘 수업에서 '결석'으로 체크된 학생의 학생·학부모 번호로 발송.
// 수업이 끝나고 영상·과제를 올린 뒤에 나가도록 늦은 시간으로 잡았음(선생님 요청).
// ⚠️ '지각'·'조퇴'·'출석'은 발송 대상이 아님 — 오직 '결석'만.
// 별도 트리거 필요 없음 — sendMcHourReminders(5분마다) 안에서 같이 호출되며,
// 앱스 스크립트 트리거가 분 단위 지정을 못 해서 "지금이 10:30~11:00 사이인가"를 직접 확인하는 방식.
var ABSENT_NOTICE_START_MIN = 22 * 60 + 30; // 밤 10시 30분
var ABSENT_NOTICE_WINDOW_MIN = 30;          // 11시까지 사이에 한 번 발송(실행이 한 번 건너뛰어도 따라잡게)
function sendAbsentVideoNotices() {
  var today = mcTodayInfoSeoul();
  if (today.nowMins < ABSENT_NOTICE_START_MIN) return;
  if (today.nowMins >= ABSENT_NOTICE_START_MIN + ABSENT_NOTICE_WINDOW_MIN) return;

  // 오늘 차시 중 아직 안 보낸 것만 (차시 문서에 보낸 날짜를 남겨서 중복 발송 방지)
  var sessions = firestoreQueryEq('sessions', 'date', today.dateStr).filter(function(s){
    return s.deleted !== true && s.absentNoticeSent !== today.dateStr;
  });
  if (!sessions.length) return;

  var todayDots = today.dateStr.replace(/-/g, '.'); // 자료 업로드 시각이 "2026.09.16 21:30" 형식이라

  sessions.forEach(function(ses){
    var absentIds = firestoreQueryEq('attendance', 'sessionId', ses.id)
      .filter(function(a){ return a.status === '결석'; })
      .map(function(a){ return String(a.studentId); });

    // 결석자가 없으면 발송할 게 없으니 표시만 남기고 끝(5분마다 다시 확인하지 않게)
    if (!absentIds.length) {
      firestorePatchStringField('sessions', ses.id, 'absentNoticeSent', today.dateStr);
      return;
    }

    var cls = firestoreGetDoc('classes', ses.classId);
    var className = (cls && cls.name) || '';
    var sessLabel = ses.label || (ses.sessionNum ? ses.sessionNum + '차시' : '');

    // 오늘 올라온 영상 자료 이름 + 이 차시에 등록된 과제 이름 (없으면 이름 없이 일반 안내만 나감)
    var videoNames = firestoreQueryEq('materials', 'classId', String(ses.classId))
      .filter(function(m){ return m.category === '영상 자료' && String(m.uploadDate || '').indexOf(todayDots) === 0; })
      .map(function(m){ return m.name || ''; })
      .filter(function(n){ return n; });
    var hwNames = firestoreQueryEq('homeworks', 'sessionId', ses.id)
      .map(function(h){ return h.name || ''; })
      .filter(function(n){ return n; });

    var body = '오늘 수업에 결석했어요.\n자료실에 올라온 수업 영상과 과제를 꼭 확인해서 공부해주세요.';
    if (videoNames.length) body += '\n\n[영상] ' + videoNames.join(', ');
    if (hwNames.length)    body += '\n[과제] ' + hwNames.join(', ');
    body += '\n\n마이페이지 → 내 반 → 자료실에서 볼 수 있어요.';

    var msgs = [];
    absentIds.forEach(function(sid){
      var stu = firestoreGetDoc('students', sid);
      var nm = (stu && stu.name) || sid;
      // 학생 로그인 아이디(=문서ID)가 곧 학생 전화번호임.
      // ⚠️ students 문서에는 studentPhone이라는 필드가 없음(화면용 API가 문서ID로 만들어서 내려주는 값일 뿐) —
      //    Firestore에서 직접 읽을 때 stu.studentPhone을 쓰면 항상 undefined라서 학생에게 발송이 안 됨.
      msgs.push({ phone: sid, name: nm, className: className, sessionNum: sessLabel, message: body });
      if (stu && stu.parentPhone) {
        msgs.push({ phone: stu.parentPhone, name: nm, className: className, sessionNum: sessLabel, message: body });
      }
    });
    if (!msgs.length) return;

    var result = sendAlimtalkMessages(msgs);
    if (result.success) {
      firestorePatchStringField('sessions', ses.id, 'absentNoticeSent', today.dateStr);
    } else {
      // 표시를 안 남기므로 5분 뒤(발송 시간대 안이면) 다시 시도됨
      Logger.log('[sendAbsentVideoNotices] ' + className + ' 발송 실패: ' + result.msg);
    }
  });
}

// ── 증빙 사진 제출 기한(수업 후 2일) 초과자 안내 (2026-09-16 추가) ──
// 마이페이지 D-2 팝업에 적혀있던 "기한 안에 제출하지 않으면 선생님과 부모님께 알림이 발송됩니다"를
// 실제로 구현한 기능. 밤 9시에 하루 한 번, 사진을 한 장도 안 올린 채 기한(수업일+2일)이 지난
// 숙제·재시험 증빙을 찾아서 학생별로 묶어 학부모+선생님께 발송함.
// ⚠️ PROOF_DUE_DAYS는 mypage.html의 같은 이름 상수와 반드시 같아야 함 — 마이페이지 팝업에
//    "D-2"라고 뜬 게 실제로는 기한이 지나지 않은 걸로 처리되는 일이 없도록 값을 맞춰서 고칠 것.
var PROOF_DUE_DAYS = 2;
// 증빙 기한 안내에서 거슬러 확인할 기간 — 이보다 오래된 차시는 이미 안내가 나갔으므로 안 읽음
// (예전엔 hw_status·scores를 통째로 읽어 읽기 한도를 태웠음, 2026-11-21)
var PROOF_OVERDUE_SCAN_DAYS = 21;
var PROOF_OVERDUE_NOTICE_START_MIN = 21 * 60; // 밤 9시
var PROOF_OVERDUE_NOTICE_WINDOW_MIN = 30;
// 수업일(YYYY-MM-DD) + PROOF_DUE_DAYS가 오늘보다 전이면(=오늘이 더 나중이면) 기한이 지난 것
// (mypage.html의 proofDueInfo와 동일한 기준: daysLeft<0 ⇔ dueDate<today)
function isProofOverdue(sessionDateStr, todayStr) {
  var m = String(sessionDateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + PROOF_DUE_DAYS);
  var pad = function(n){ return (n < 10 ? '0' : '') + n; };
  var dueStr = d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  return todayStr > dueStr;
}
function sendProofOverdueNotices() {
  var today = mcTodayInfoSeoul();
  if (today.nowMins < PROOF_OVERDUE_NOTICE_START_MIN) return;
  if (today.nowMins >= PROOF_OVERDUE_NOTICE_START_MIN + PROOF_OVERDUE_NOTICE_WINDOW_MIN) return;

  // hw_status/scores 전체를 훑는 무거운 조회라, 발송 시간대(30분) 안에서도 하루에 딱 한 번만
  // 실제로 돌게 ScriptProperties에 실행한 날짜를 남겨둠(5분마다 도는 트리거에 얹혀 있으므로).
  var props = PropertiesService.getScriptProperties();
  var doneKey = 'proofOverdueNoticeDate';
  if (props.getProperty(doneKey) === today.dateStr) return;

  try {
    var sessById = {};
    firestoreListAll('sessions').forEach(function(s){ if (s.deleted !== true) sessById[s.id] = s; });
    var classNameById = {};
    firestoreListAll('classes').forEach(function(c){ classNameById[c.id] = c.name || ''; });
    var nameById = {}, parentById = {};
    firestoreListAll('students').forEach(function(s){ nameById[s.id] = s.name || s.id; parentById[s.id] = s.parentPhone || ''; });
    var hwById = {};
    firestoreListAll('homeworks').forEach(function(h){ hwById[h.id] = h; });
    var examById = {};
    firestoreListAll('exams').forEach(function(e){ examById[e.id] = e; });

    var sessLabelOf = function(ses){
      return (classNameById[ses.classId] || '') + ' ' + (ses.label || (ses.sessionNum ? ses.sessionNum + '차시' : ''));
    };

    // 학생별로 밀린 항목 문구를 모음
    var byStudent = {};
    function addItem(studentId, label) {
      if (!byStudent[studentId]) byStudent[studentId] = [];
      byStudent[studentId].push(label);
    }

    // 🚨 예전엔 hw_status·scores를 통째로(firestoreListAll) 읽었는데, 이 둘이 가장 큰 컬렉션이라
    //    하루 읽기 한도(5만)를 태우는 주범이었음 (2026-11-21 사고). 이제 "기한이 지난 최근 차시"의
    //    기록만 차시별로 조회함 — 아주 오래된 차시는 이미 안내가 나갔으므로 볼 필요가 없음.
    var scanSessIds = Object.keys(sessById).filter(function(sid){
      var ses = sessById[sid];
      return ses && ses.date
        && isProofOverdue(ses.date, today.dateStr)          // 기한(수업일+2일)이 지난 차시만
        && ses.date >= kstDateStrOffset(-PROOF_OVERDUE_SCAN_DAYS); // 너무 오래된 차시는 제외
    });
    Logger.log('[증빙 기한 안내] 확인할 차시 ' + scanSessIds.length + '개');
    var hwAll = [], scoresAll = [];
    for (var si = 0; si < scanSessIds.length; si++) {
      var hwRows = firestoreQueryEq('hw_status', 'sessionId', scanSessIds[si]);
      if (hwRows === null) throw new Error('hw_status 조회 실패');
      hwAll = hwAll.concat(hwRows);
      var scRows = firestoreQueryEq('scores', 'sessionId', scanSessIds[si]);
      if (scRows === null) throw new Error('scores 조회 실패');
      scoresAll = scoresAll.concat(scRows);
    }

    // 숙제 증빙 — mypage.html의 collectPendingProofs()와 같은 기준(완료/해당없음 제외, 사진 없음, 기한 지남)
    var hwOverdue = hwAll.filter(function(r){
      if (r.overdueNotifySent) return false;
      if (r.pass === 'complete' || r.pass === 'na') return false;
      if (r.submissionUrl && r.submissionUrl.length) return false;
      var ses = sessById[r.sessionId];
      if (!ses || !ses.date) return false;
      return isProofOverdue(ses.date, today.dateStr);
    });
    hwOverdue.forEach(function(r){
      var ses = sessById[r.sessionId] || {};
      var hw = hwById[r.hwId] || {};
      addItem(r.studentId, sessLabelOf(ses).trim() + ' 숙제(' + (hw.name || '과제') + ')');
    });

    // 재시험 증빙 — getMyExamAlerts와 같은 기준(미통과/미응시, 해결 안 됨, 사진 없음, 기한 지남)
    var scOverdue = scoresAll.filter(function(r){
      if (r.examOverdueNotifySent) return false;
      if (r.pass !== 'nosub' && r.pass !== 'absent') return false;
      if (r.alertResolved) return false;
      if (r.examSubmissionUrl && r.examSubmissionUrl.length) return false;
      var ses = sessById[r.sessionId];
      if (!ses || !ses.date) return false;
      return isProofOverdue(ses.date, today.dateStr);
    });
    scOverdue.forEach(function(r){
      var ses = sessById[r.sessionId] || {};
      var ex = examById[r.examId] || {};
      addItem(r.studentId, sessLabelOf(ses).trim() + ' 재시험(' + (ex.name || '시험') + ')');
    });

    var studentIds = Object.keys(byStudent);
    if (!studentIds.length) { props.setProperty(doneKey, today.dateStr); return; }

    var msgs = [];
    studentIds.forEach(function(sid){
      var nm = nameById[sid] || sid;
      var itemsText = byStudent[sid].map(function(x){ return '- ' + x; }).join('\n');
      var text = nm + ' 학생이 증빙 사진 제출 기한(수업 후 ' + PROOF_DUE_DAYS + '일)을 넘겼어요.\n\n'
        + itemsText + '\n\n추가 클리닉 신청 부탁드립니다.';
      if (parentById[sid]) msgs.push({ phone: parentById[sid], name: nm, className: '증빙 기한 초과', sessionNum: today.dateStr, message: text });
      msgs.push({ phone: TEACHER_NOTIFY_PHONE, name: nm, className: '증빙 기한 초과', sessionNum: today.dateStr, message: text });
    });

    // 🚨 예전엔 "발송 성공"일 때만 표시를 남겨서, 보낼 게 없거나 발송이 실패하면
    //    5분 뒤 큰 컬렉션들을 처음부터 다시 읽었음(30분 창에서 최대 6번) → 읽기 한도 초과의 주범.
    //    이제 무거운 조회를 한 번 끝냈으면 결과와 상관없이 그날은 다시 안 돌게 표시함 (2026-11-21).
    var result = msgs.length ? sendAlimtalkMessages(msgs) : { success: true, msg: '보낼 대상 없음' };
    props.setProperty(doneKey, today.dateStr);
    if (result.success) {
      hwOverdue.forEach(function(r){ firestorePatchFields('hw_status', r.id, { overdueNotifySent: true }); });
      scOverdue.forEach(function(r){ firestorePatchFields('scores', r.id, { examOverdueNotifySent: true }); });
      Logger.log('[증빙 기한 안내] ' + msgs.length + '건 발송(또는 대상 없음)');
    } else {
      Logger.log('[sendProofOverdueNotices] 발송 실패(오늘은 다시 시도 안 함): ' + result.msg);
    }
  } catch (err) {
    // 조회 자체가 실패(예: 읽기 한도 초과)하면 표시를 안 남겨서 다음 날 정상적으로 다시 시도됨
    Logger.log('[sendProofOverdueNotices] 오류: ' + err);
  }
}

// ── 질의응답 AI 풀이 초안 (2026-09-17 추가, 2026-09-18 Gemini Pro 우선으로 전환) ──
// 학생이 질문을 올리면 firebase-api.js가 이 액션을 호출 → AI로 풀이 초안을 만들어
// Firestore qna_ai_drafts/{questionId}에 저장. 학생에게는 절대 직접 안 보여주고(규칙: 교사/조교만 읽기),
// 선생님이 qna.html에서 질문을 열 때 "🤖 AI 초안"으로 보고 확인 후 답변에 쓰는 구조.
// ⚠️ API 키는 코드에 안 박음 — Apps Script 편집기 → 프로젝트 설정(⚙) → 스크립트 속성에 저장해야 작동함.
//    - GEMINI_API_KEY 가 있으면 Gemini Pro 로 먼저 시도(사용자가 Gemini Pro 를 원함).
//    - Gemini 가 실패(키 없음/오류)하면 ANTHROPIC_API_KEY 가 있을 때 Claude 로 한 번 더 시도(예비).
//    - 둘 다 없으면 초안에 안내 문구만 남기고 조용히 끝남.
//    - 스크립트 속성 GEMINI_DRAFT_MODEL 로 모델 이름을 바꿀 수 있음(없으면 아래 후보를 순서대로 시도, 404면 다음 후보).
var AI_DRAFT_MODEL = 'claude-sonnet-5';               // Claude 예비용 모델
var AI_DRAFT_GEMINI_MODELS = ['gemini-3.1-pro-preview', 'gemini-3-pro-preview', 'gemini-2.5-pro']; // 앞에서부터 시도
// 위 후보가 전부 404(모델 없음)로 실패할 때를 대비해, 키로 실제 쓸 수 있는 모델 목록을 Gemini에 물어봐서 뒤에 붙임.
// (2026-09-23 추가 — 구글이 모델 이름을 바꾸면 위 목록이 통째로 404가 나서 모든 AI 기능이 멈추던 문제.
//  결과는 6시간 캐시. generateContent를 지원하는 모델만, pro→flash 순으로 정렬해서 씀.)
// ── AI 하루 한도 (2027-01-01) ── 이 주소와 토큰은 공개라, 누가 마구 불러도 AI 요금이 계속 나가지 않게 하는 안전장치(빼지 말 것).
// AI를 부르는 기능을 새로 만들면 여기에 한 줄 넣고, AI를 부르기 "직전에" aiTake_로 먼저 셀 것.
// 세는 값은 스크립트 속성 {이름}DailyCount 하나에 "날짜|개수"로 저장(속성이 날마다 늘지 않게).
var AI_DAILY_LIMITS = {
  draft:     [50,  '질문 풀이 초안'],
  noteImage: [40,  '노트 사진'],
  hwScript:  [40,  '풀이 영상 대본'],
  answerKey: [60,  '정답 읽기'],
  classify:  [60,  '유형 분류'],
  keyPoint:  [300, '키 포인트']
};
// 쓸 수 있으면 빈 글자, 못 쓰면 이유를 돌려줌
function aiTake_(name, n) {
  var lim = AI_DAILY_LIMITS[name], lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return '지금 사용이 몰려 있어요. 잠시 뒤 다시 눌러주세요.';
  try {
    var props = PropertiesService.getScriptProperties(), today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    var used = String(props.getProperty(name + 'DailyCount') || '').split('|'), cnt = (used[0] === today ? (+used[1] || 0) : 0) + (n || 1);
    if (cnt > lim[0]) return '오늘 쓸 수 있는 ' + lim[1] + ' 횟수(' + lim[0] + '번)를 다 썼어요. 내일 다시 해주세요.';
    props.setProperty(name + 'DailyCount', today + '|' + cnt);
    return '';
  } finally { lock.releaseLock(); }
}

function aiGeminiListModels(apiKey) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('geminiModels');
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  try {
    var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
      method: 'GET', headers: { 'x-goog-api-key': apiKey }, muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) { Logger.log('[aiGeminiListModels] HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300)); return []; }
    var body = JSON.parse(res.getContentText());
    var names = (body.models || []).filter(function(m){
      return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0;
    }).map(function(m){ return String(m.name || '').replace(/^models\//, ''); })
      .filter(function(n){ return n && n.indexOf('embedding') < 0 && n.indexOf('imagen') < 0 && n.indexOf('-image') < 0; });
    // pro를 먼저, 그 다음 flash, 나머지 순
    var rank = function(n){ return n.indexOf('pro') >= 0 ? 0 : (n.indexOf('flash') >= 0 ? 1 : 2); };
    names.sort(function(a, b){ return rank(a) - rank(b); });
    cache.put('geminiModels', JSON.stringify(names), 21600);
    Logger.log('[aiGeminiListModels] 사용 가능: ' + names.join(', '));
    return names;
  } catch (e) { Logger.log('[aiGeminiListModels] 오류: ' + e); return []; }
}
// 시도할 모델 목록 = (스크립트 속성 지정) + 기본 후보 + (키로 실제 쓸 수 있는 목록)
function aiGeminiModelCandidates(apiKey) {
  var override = PropertiesService.getScriptProperties().getProperty('GEMINI_DRAFT_MODEL');
  var list = (override ? [override] : []).concat(AI_DRAFT_GEMINI_MODELS, aiGeminiListModels(apiKey));
  var seen = {}, out = [];
  list.forEach(function(m){ m = String(m || '').trim(); if (m && !seen[m]) { seen[m] = 1; out.push(m); } });
  return out;
}
var AI_DRAFT_MAX_IMAGES = 4;
var AI_DRAFT_SYSTEM = '당신은 한국 고등학교 수학 학원의 보조 선생님입니다. 학생이 올린 수학 질문(글과 사진)을 읽고 풀이 초안을 작성하세요.\n'
  + '규칙:\n'
  + '- 한국어로, 학생이 그대로 읽을 수 있는 친절한 말투로 씁니다.\n'
  + '- ★ 짧고 간결하게 씁니다. 노트 한 장에 손글씨로 들어가야 하므로 전체 15줄 이내, 한 줄은 25자 이내로 씁니다.\n'
  + '- 핵심 단계만 번호를 붙여 3~5단계로 씁니다. 각 단계는 식 한두 줄이면 충분하고, 이유는 꼭 필요할 때만 아주 짧게(반 줄) 덧붙입니다.\n'
  + '- 당연한 계산 과정, 개념 설명, 검산, 다른 풀이법은 쓰지 않습니다. 설명보다 식을 보여주는 쪽을 택합니다.\n'
  + '- 마크다운·LaTeX를 쓰지 마세요. 수식은 일반 텍스트로 쓰되 √, ², ³, ×, ÷, ≤, ≥, π 같은 유니코드 기호와 분수는 a/b 형태를 씁니다.\n'
  + '- 마지막 줄에 "답: ..." 형태로 최종 답을 씁니다.\n'
  + '- 사진이 흐리거나 문제를 확실히 읽을 수 없으면 추측하지 말고 "문제를 정확히 읽기 어려워요. (어느 부분)" 이라고 먼저 밝히고, 읽을 수 있는 범위에서만 풀이합니다.\n'
  + '- 이 초안은 선생님이 검토한 뒤 학생에게 전달됩니다. 불필요한 인사말 없이 풀이만 씁니다.';

function aiHtmlToText(html) {
  var s = String(html || '');
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n').replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  return s.replace(/\n{3,}/g, '\n\n').trim();
}
// 질문 본문에 들어있는 구글 드라이브 이미지 id들 (file/d/ID 또는 thumbnail?id=ID 두 형식 모두)
function aiExtractDriveIds(html) {
  var ids = [], re = /(?:drive\.google\.com\/file\/d\/|drive\.google\.com\/thumbnail\?id=|[?&]id=)([A-Za-z0-9_-]{20,})/g, m;
  while ((m = re.exec(String(html || ''))) !== null) { if (ids.indexOf(m[1]) < 0) ids.push(m[1]); }
  return ids.slice(0, AI_DRAFT_MAX_IMAGES);
}
// ===== AI 풀이 초안 → "노트 사진" 이미지 생성 (Gemini 이미지 모델, 2026-09-17) =====
// 선생님이 질의응답에서 "📷 AI 노트 사진으로 넣기"를 누르면, 문제 사진 + 풀이 초안 글을 Gemini에 보내
// "스프링 노트에 검은 펜으로 손글씨로 쓴 사진"을 생성해서 드라이브에 저장하고 주소를 돌려줌.
// API 키는 코드에 없음 — Apps Script 프로젝트 설정 → 스크립트 속성에 GEMINI_API_KEY 로 저장해야 작동.
// (homework.html에 하드코딩돼 있던 옛 GEMINI_KEY는 2026-09-17 확인 결과 이미 죽은 키라 여기선 안 씀)
// 모델은 스크립트 속성 GEMINI_IMAGE_MODEL 로 바꿀 수 있음(없으면 아래 기본값). 글씨 정확도가 중요해서 기본은 Pro.
// ⚠️ 이미지 생성 AI는 한글·수식·숫자를 틀리게 그릴 수 있음 — 선생님이 반드시 눈으로 확인 후 답변 등록할 것.
var AI_NOTE_IMAGE_MODEL_DEFAULT = 'gemini-3-pro-image';
var AI_NOTE_IMAGE_PROMPT = 'A realistic top-down photo of a math solution handwritten on a spiral-bound notebook lying on a wooden desk. '
  + 'Cream-white lined paper with light blue-gray horizontal rules and a thin red vertical margin line on the left; large silver spiral coils on the left edge. '
  + 'The attached image is a clipping of the math problem: it is taped to the top-left area of the page with four strips of translucent masking tape. '
  + 'Reproduce that clipping EXACTLY as it is (it is a printed capture — do not retype, redraw or alter it). '
  + 'To the right of the clipping, starting with "풀이)", and continuing below it across the full width, the solution is handwritten in neat, tidy, rounded Korean handwriting with a black gel pen (not a font look, real pen strokes, consistent size). '
  + 'Numbered step titles like "1.", "2." with the lines under each step slightly indented. Fractions are written stacked (numerator over denominator with a bar), exponents as small raised digits. '
  + 'The final answer line starts with a check mark and is double-underlined. Natural soft daylight, slight paper texture, no watermark, no hands, no other objects. 16:9 landscape.\n'
  + 'Write everything on this ONE single page: do not split the solution across two pages or show a second sheet. '
  + 'Keep the handwriting comfortably large and well spaced so it stays easy to read on a phone; the text is short, so do not shrink it to fill the page.\n\n'
  + 'IMPORTANT: The handwritten solution on the page must be EXACTLY the following Korean text, in this order, with every number, symbol, variable and formula copied precisely. Do not add, omit, translate or paraphrase anything:\n\n';

function aiNoteImage(data) {
  var props = PropertiesService.getScriptProperties();
  var apiKey = props.getProperty('GEMINI_API_KEY');
  if (!apiKey) return { success: false, msg: 'GEMINI_API_KEY가 Apps Script 스크립트 속성에 없어요. 프로젝트 설정(⚙) → 스크립트 속성에 추가해주세요.' };
  var model = props.getProperty('GEMINI_IMAGE_MODEL') || AI_NOTE_IMAGE_MODEL_DEFAULT;
  var draft = String(data.draftText || '').trim();
  if (!draft) return { success: false, msg: '풀이 초안 글이 비어있어요.' };
  try {
    // 질문에 첨부된 첫 번째 사진을 "문제 조각"으로 같이 보냄
    var problem = null;
    var ids = aiExtractDriveIds(data.content);
    for (var i = 0; i < ids.length && !problem; i++) {
      try {
        var blob = DriveApp.getFileById(ids[i]).getBlob();
        var mime = blob.getContentType() || '';
        if (mime.indexOf('image/') !== 0) continue;
        var bytes = blob.getBytes();
        if (bytes.length > 6 * 1024 * 1024) continue;
        problem = { mime: mime === 'image/jpg' ? 'image/jpeg' : mime, b64: Utilities.base64Encode(bytes) };
      } catch (e) { Logger.log('[aiNoteImage] 이미지 읽기 실패 ' + ids[i] + ': ' + e); }
    }
    var prompt = AI_NOTE_IMAGE_PROMPT + draft;
    if (!problem) prompt = prompt.replace(/The attached image is a clipping[^\n]*?alter it\)\. /, 'There is no problem clipping; the handwriting starts at the top of the page. ');

    var full = aiTake_('noteImage');
    if (full) return { success: false, msg: full };

    // 모델·호출방식을 차례로 시도: (설정 모델 → flash 계열) × (새 Interactions API → 예전 generateContent)
    // 어느 조합이 되는지는 계정/지역/결제 상태에 따라 달라서, 전부 실패하면 각 시도의 실제 오류를 모아서 돌려줌(진단용)
    var models = [model];
    ['gemini-3.1-flash-image', 'gemini-2.5-flash-image'].forEach(function(m){ if (models.indexOf(m) < 0) models.push(m); });
    var errors = [], body = null, code = 0, res = null;
    outer:
    for (var mi = 0; mi < models.length; mi++) {
      var mdl = models[mi];
      var attempts = [
        { name: 'interactions', url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
          payload: (function(){ var input = [{ type: 'text', text: prompt }]; if (problem) input.push({ type: 'image', mime_type: problem.mime, data: problem.b64 });
            return { model: mdl, input: input, response_format: { type: 'image', mime_type: 'image/jpeg', aspect_ratio: '16:9', image_size: '1K' } }; })() },
        { name: 'generateContent', url: 'https://generativelanguage.googleapis.com/v1beta/models/' + mdl + ':generateContent',
          payload: (function(){ var parts = []; if (problem) parts.push({ inline_data: { mime_type: problem.mime, data: problem.b64 } }); parts.push({ text: prompt });
            return { contents: [{ parts: parts }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9' } } }; })() }
      ];
      for (var ai = 0; ai < attempts.length; ai++) {
        var at = attempts[ai];
        try {
          res = UrlFetchApp.fetch(at.url, { method: 'POST', headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' }, payload: JSON.stringify(at.payload), muteHttpExceptions: true });
        } catch (fe) { errors.push(mdl + '/' + at.name + ': ' + fe); continue; }
        code = res.getResponseCode(); body = null;
        var raw = res.getContentText() || '';
        try { body = JSON.parse(raw); } catch (e) {}
        if (code === 200 && body) { model = mdl; break outer; }
        var em = (body && body.error && (body.error.message || body.error.status)) || raw.replace(/\s+/g, ' ').slice(0, 160) || ('HTTP ' + code);
        errors.push(mdl + '/' + at.name + ' → ' + code + ': ' + em);
        Logger.log('[aiNoteImage] ' + errors[errors.length - 1]);
      }
    }
    if (code !== 200 || !body) {
      return { success: false, msg: '이미지 생성 API가 전부 실패했어요.\n' + errors.join('\n') };
    }
    // 응답 어디에 있든 base64 이미지 블록을 찾음(Interactions: outputs/steps 안 {type:'image',data}, 구형: parts[].inlineData)
    var img = aiFindImageBlock(body);
    if (!img) {
      Logger.log('[aiNoteImage] 이미지 없음: ' + res.getContentText().slice(0, 600));
      return { success: false, msg: '이미지가 안 만들어졌어요 (응답에 이미지 없음). 프롬프트가 차단됐거나 모델이 글만 돌려줬을 수 있어요.' };
    }
    var outMime = img.mime || 'image/jpeg';
    var ext = outMime.indexOf('png') >= 0 ? 'png' : 'jpg';
    var folderName = 'MKMath 자료실';
    var folders = DriveApp.getFoldersByName(folderName);
    var folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
    var file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(img.data), outMime, 'ai_note_' + Date.now() + '.' + ext));
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    var url = 'https://drive.google.com/file/d/' + file.getId() + '/view';
    // 질문 id가 있으면 초안 문서에도 사진 주소를 남겨서, 선생님이 질문을 열 때 바로 사진이 보이게
    if (data.questionId) { try { firestorePatchFields('qna_ai_drafts', String(data.questionId), { imageUrl: url, imageError: '', imageModel: model }); } catch (e) {} }
    return { success: true, url: url, fileId: file.getId(), model: model };
  } catch (err) {
    Logger.log('[aiNoteImage] 예외: ' + err);
    return { success: false, msg: String(err) };
  }
}
function aiFindImageBlock(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (var i = 0; i < node.length; i++) { var r = aiFindImageBlock(node[i]); if (r) return r; } return null; }
  if (node.type === 'image' && typeof node.data === 'string' && node.data.length > 100) return { mime: node.mime_type || node.mimeType, data: node.data };
  var inl = node.inlineData || node.inline_data;
  if (inl && typeof inl.data === 'string' && inl.data.length > 100) return { mime: inl.mimeType || inl.mime_type, data: inl.data };
  for (var k in node) { if (node.hasOwnProperty(k)) { var r2 = aiFindImageBlock(node[k]); if (r2) return r2; } }
  return null;
}

// Gemini(generateContent) 호출 — 성공하면 {ok:true, text, model}, 실패하면 {ok:false, err}
function aiDraftCallGemini(apiKey, images, text) {
  var models = aiGeminiModelCandidates(apiKey);
  var parts = images.map(function(im){ return { inline_data: { mime_type: im.mime, data: im.data } }; });
  parts.push({ text: text });
  var lastErr = '';
  for (var i = 0; i < models.length; i++) {
    var model = models[i];
    try {
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        payload: JSON.stringify({
          system_instruction: { parts: [{ text: AI_DRAFT_SYSTEM }] },
          contents: [{ role: 'user', parts: parts }],
          // 생각(thinking) 토큰이 출력 한도를 다 먹고 정작 답이 빈 채로 오는 일이 없게 넉넉히
          generationConfig: { maxOutputTokens: 16000, temperature: 0.3 }
        }),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      var body = {};
      try { body = JSON.parse(res.getContentText()); } catch (e) {}
      if (code === 404) { lastErr = model + ': 모델 없음(404)'; continue; } // 모델 이름이 바뀐 경우 다음 후보로
      if (code !== 200) { lastErr = model + ': ' + ((body.error && body.error.message) || ('HTTP ' + code)); continue; }
      var cand = (body.candidates || [])[0] || {};
      var out = ((cand.content || {}).parts || [])
        .filter(function(pt){ return pt.text && !pt.thought; }) // thought:true 는 생각 과정이라 제외
        .map(function(pt){ return pt.text; }).join('\n').trim();
      if (!out) { lastErr = model + ': 응답에 글이 없음 (finishReason: ' + (cand.finishReason || '?') + ')'; continue; }
      return { ok: true, text: out, model: model };
    } catch (e) { lastErr = model + ': ' + e; }
  }
  return { ok: false, err: 'Gemini 실패 — ' + lastErr };
}
// Claude(messages) 호출 — 예비용
function aiDraftCallClaude(apiKey, images, text) {
  var content = images.map(function(im){ return { type: 'image', source: { type: 'base64', media_type: im.mime, data: im.data } }; });
  content.push({ type: 'text', text: text });
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    // thinking disabled: 이 모델은 답하기 전 "생각" 단계가 기본으로 켜져 있어서, 그게 max_tokens를 다 먹고
    // 정작 답이 빈 채로 오는 문제가 있었음(stop_reason: max_tokens, content에 thinking 블록만). 풀이 초안엔 불필요.
    payload: JSON.stringify({ model: AI_DRAFT_MODEL, max_tokens: 6000, thinking: { type: 'disabled' }, system: AI_DRAFT_SYSTEM, messages: [{ role: 'user', content: content }] }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) {}
  if (code !== 200) return { ok: false, err: 'Claude 실패 — ' + ((body.error && body.error.message) || ('HTTP ' + code)) };
  var out = (body.content || []).filter(function(c){ return c.type === 'text'; }).map(function(c){ return c.text; }).join('\n').trim();
  if (!out) return { ok: false, err: 'Claude 실패 — 응답에 글이 없음 (stop_reason: ' + (body.stop_reason || '?') + ')' };
  return { ok: true, text: out, model: AI_DRAFT_MODEL };
}

function aiDraftAnswer(data) {
  var qid = String(data.questionId || '');
  if (!qid) return { success: false, msg: 'questionId 없음' };
  var startedMs = Date.now();
  var props = PropertiesService.getScriptProperties();
  var geminiKey = props.getProperty('GEMINI_API_KEY');
  var claudeKey = props.getProperty('ANTHROPIC_API_KEY');
  var nowKst = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy.MM.dd HH:mm');
  if (!geminiKey && !claudeKey) {
    firestorePatchFields('qna_ai_drafts', qid, { questionId: qid, text: '', error: 'GEMINI_API_KEY(또는 ANTHROPIC_API_KEY)가 Apps Script 스크립트 속성에 없어서 초안을 만들지 못했어요.', createdAt: nowKst, model: '' });
    return { success: false, msg: 'no api key' };
  }
  var full = aiTake_('draft');
  if (full) {
    firestorePatchFields('qna_ai_drafts', qid, { questionId: qid, error: full, createdAt: nowKst }); // 이미 있는 초안 글은 안 지움
    return { success: false, msg: full };
  }
  try {
    // 질문에 첨부된 사진들(드라이브)을 base64로 — Gemini/Claude 공통
    var images = [];
    aiExtractDriveIds(data.content).forEach(function(id){
      try {
        var blob = DriveApp.getFileById(id).getBlob();
        var mime = blob.getContentType() || '';
        if (mime.indexOf('image/') !== 0) return;
        var bytes = blob.getBytes();
        if (bytes.length > 4.5 * 1024 * 1024) return; // 이미지 크기 한도 근처는 건너뜀
        images.push({ mime: mime === 'image/jpg' ? 'image/jpeg' : mime, data: Utilities.base64Encode(bytes) });
      } catch (e) { Logger.log('[aiDraftAnswer] 이미지 읽기 실패 ' + id + ': ' + e); }
    });
    var text = '학생 이름: ' + (data.studentName || '') + '\n제목: ' + (data.title || '') + '\n\n질문 내용:\n' + aiHtmlToText(data.content);
    if (images.length) text += '\n\n(위에 첨부된 사진 ' + images.length + '장이 문제 사진입니다.)';

    // Gemini Pro 먼저 → 실패하면 Claude 예비
    var r = null, errs = [];
    if (geminiKey) { r = aiDraftCallGemini(geminiKey, images, text); if (!r.ok) { errs.push(r.err); r = null; } }
    if (!r && claudeKey) { r = aiDraftCallClaude(claudeKey, images, text); if (!r.ok) { errs.push(r.err); r = null; } }
    if (!r) {
      var msg = errs.join(' / ');
      firestorePatchFields('qna_ai_drafts', qid, { questionId: qid, text: '', error: msg, createdAt: nowKst, model: '' });
      return { success: false, msg: msg };
    }
    firestorePatchFields('qna_ai_drafts', qid, { questionId: qid, text: r.text, error: '', createdAt: nowKst, model: r.model, imageUrl: '', imageError: '' });

    // 글 초안이 나오면 곧바로 "노트 사진"까지 자동 생성 (2026-09-18 — 선생님이 버튼을 안 눌러도 사진이 준비돼 있게)
    // aiNoteImage가 questionId를 받으면 성공 시 imageUrl을 초안 문서에 직접 남김. 실패하면 여기서 imageError만 기록.
    var img = { success: false, msg: '' };
    try { img = aiNoteImage({ questionId: qid, content: data.content, draftText: r.text }); }
    catch (e) { img = { success: false, msg: String(e) }; }
    if (!img.success) { try { firestorePatchFields('qna_ai_drafts', qid, { imageError: String(img.msg || '알 수 없는 오류').slice(0, 800) }); } catch (e) {} }

    // 이어서 선생님 목소리 + 손글씨 풀이 영상도 자동으로 (2026-12-21). 질문이 처음 올라왔을 때만 —
    // 선생님이 "초안 다시 만들기"(silent)를 누를 때마다 크레딧이 또 나가지 않게 함(영상은 따로 버튼으로 다시 만듦).
    // Apps Script는 한 번에 6분까지라, 이미 4분이 지났으면 건너뜀.
    var hw = null;
    if (!data.silent && props.getProperty('ELEVENLABS_API_KEY') && props.getProperty('ELEVENLABS_VOICE_ID') && Date.now() - startedMs < 240000) {
      hw = aiHwVideo({ questionId: qid, title: data.title, content: data.content, draftText: r.text });
    }

    // 준비되면 선생님 폰으로 알림톡 — 질문 올라왔을 때 가는 알림과 별개로 "이제 확인하고 답변 달면 된다"는 신호
    if (!data.silent) {
      try {
        var who = (data.studentName || '학생') + '님 질문 "' + String(data.title || '').slice(0, 30) + '"';
        var msg2 = img.success
          ? who + '의 AI 풀이 노트 사진이 준비됐어요. 질의응답에서 열어 확인 후 답변에 넣어주세요.'
          : who + '의 AI 풀이 초안(글)은 준비됐는데 노트 사진 만들기는 실패했어요. 질의응답에서 확인해주세요.';
        if (hw) msg2 += hw.success ? ' 손글씨 풀이 영상도 만들어졌어요.' : ' (풀이 영상은 만들지 못했어요)';
        sendAlimtalkMessages([{ phone: TEACHER_NOTIFY_PHONE, name: String(data.studentName || ''), className: img.success ? 'AI 노트 사진 준비됨' : 'AI 초안 준비됨(사진 실패)', sessionNum: nowKst, message: msg2 }]);
      } catch (e) { Logger.log('[aiDraftAnswer] 알림톡 실패: ' + e); }
    }
    return { success: true, image: img.success };
  } catch (err) {
    Logger.log('[aiDraftAnswer] 오류: ' + err);
    try { firestorePatchFields('qna_ai_drafts', qid, { questionId: qid, text: '', error: String(err), createdAt: nowKst, model: '' }); } catch (e) {}
    return { success: false, msg: String(err) };
  }
}

// ── 선생님 목소리 + 손글씨 풀이 영상 (2026-12-21 추가) ──
// 영상 파일을 만드는 게 아니라 "목소리(mp3) + 무엇을 언제 쓸지"만 만들어 저장하고, 실제 글씨는
// 화면(hw-player.js)이 목소리에 맞춰 그 자리에서 씀. (Apps Script는 영상을 못 만들고, 이미지·영상 AI는 수식을 틀림)
// 흐름: Gemini가 대본 JSON 작성 → 일레븐랩스가 선생님 복제 목소리로 읽음(글자별 시각 포함) → qna_ai_drafts/{질문id}__hw 에 저장.
// 스크립트 속성: ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID (필수) / ELEVENLABS_MODEL, ELEVENLABS_STABILITY, ELEVENLABS_SPEED (선택)
// ⚠️ 한 번 만들 때마다 대본 글자 수만큼 일레븐랩스 크레딧이 나감(1분 ≈ 400).
var HW_FONT_FILE = 'minkwan_hand_strokes.json'; // 선생님 손글씨 획 데이터(드라이브에만 있음, 공개 저장소에 올리지 말 것)
var HW_MAX_CHARS = 900;
var HW_DAILY_LIMIT = 20; // 하루에 만들 수 있는 최대 개수 — 누가 이 주소를 마구 호출해도 크레딧이 다 나가지 않게 하는 안전장치(빼지 말 것)
var HW_SCRIPT_SYSTEM = [
  '당신은 한국 고등학교 수학 선생님입니다. 학생 한 명에게 공책에 써 가며 말로 설명하는 1분 안팎의 풀이 영상 대본을 만듭니다.',
  '검토된 풀이 초안이 주어지면 그 풀이와 답을 따르되, 초안에 계산 실수가 있으면 바로잡으세요.',
  '',
  '출력은 JSON 하나만: {"problem":"...","steps":[{"cap":"...","parts":[{"say":"...","write":"...","same":false,"color":"k","circle":false}]}]}',
  '',
  '[구성]',
  '- steps는 5~8개. 한 step은 한두 문장. 첫 step은 "자, 이 문제 같이 볼게요."처럼 문제를 짚어 주고, 마지막 step은 핵심을 한 문장으로 정리합니다.',
  '- 말 전체(say를 모두 합친 것)는 공백 포함 300~600자. 짧고 차분한 "~해요" 말투.',
  '- 질문한 학생이 막힌 부분이 질문에 적혀 있으면 그 부분을 가장 자세히 설명합니다.',
  '',
  '[parts — 말과 글씨를 맞추는 단위]',
  '- 한 step을 여러 part로 나눕니다. write는 바로 그 part의 say를 말하는 동안 써지므로, 말하는 내용과 쓰는 내용이 같아야 합니다.',
  '- 쓰지 않고 말만 하는 part는 write를 넣지 않습니다.',
  '- same:false면 새 줄에 쓰고, same:true면 바로 앞 글씨의 오른쪽에 이어 씁니다. 긴 식은 say와 write를 둘셋으로 쪼개 same:true로 이어 쓰세요.',
  '- 한 줄(same으로 이은 것 포함)은 18글자를 넘기지 않습니다. 전체는 5~8줄.',
  '- color: "k" 검정(기본), "r" 빨강(중요한 값·최종 답), "b" 파랑(짧은 메모).',
  '- 최종 답을 쓰는 part 하나에만 circle:true.',
  '',
  '[say 규칙 — 소리 내어 읽을 글]',
  '- 숫자·기호·영문자를 절대 쓰지 말고 전부 한글 발음으로 씁니다. 예: x²-4x+k → "엑스 제곱, 마이너스 사 엑스, 플러스 케이" / f(x) → "에프 엑스" / 1/2 → "이분의 일" / √3 → "루트 삼" / (x-2)² → "엑스 마이너스 이의 제곱" / a₁ → "에이 원" / ≤ → "작거나 같다".',
  '- 식을 읽을 때는 항마다 쉼표를 넣어 또박또박 읽히게 합니다.',
  '- 문장은 반드시 마침표로 끝냅니다. 느낌표와 물음표는 꼭 필요할 때만.',
  '',
  '[write 규칙 — 손글씨로 쓸 글]',
  '- 식 위주로 짧게. 한글은 "~일 때", "최솟값"처럼 꼭 필요한 낱말만.',
  '- LaTeX와 역슬래시를 쓰지 말고 이 표기만 씁니다: 지수 x^{2}, 아래첨자 a_{1}, 분수 frac{분자}{분모}, 루트 sqrt{3}. 나머지는 유니코드 기호(× · ≤ ≥ ≠ ± π → ∴ ∪ ∩ ∈ ∞ Σ ∫ θ α β).',
  '- 표·그래프·도형은 그리지 못하므로 쓰지 않습니다.',
  '',
  '[cap] 화면 아래 자막. 그 step의 말을 수식 표기로 적은 것. 유니코드 지수(², ³)와 a/b를 씁니다. frac{}, ^{} 같은 표기는 쓰지 않습니다.',
  '[problem] 문제를 한두 문장으로 옮겨 적은 것(자막과 같은 표기).',
  '',
  '문제를 확실히 읽을 수 없으면 추측하지 말고 {"error":"읽기 어려운 이유"}만 출력합니다.',
  '',
  '[예시] y = x² - 4x + k의 최솟값이 3일 때 k의 값',
  '{"problem":"이차함수 y = x² - 4x + k의 최솟값이 3일 때, 상수 k의 값을 구하시오.","steps":[',
  '{"cap":"자, 이 문제 같이 볼게요. 이차함수의 최솟값이 3이라고 했죠.","parts":[{"say":"자, 이 문제 같이 볼게요. 이차함수의 최솟값이 삼이라고 했죠."}]},',
  '{"cap":"먼저 식을 그대로 써 볼게요. y = x² - 4x + k","parts":[{"say":"먼저 식을 그대로 써 볼게요."},{"say":"와이는, 엑스 제곱,","write":"y = x^{2}"},{"say":"마이너스 사 엑스, 플러스 케이.","write":"- 4x + k","same":true}]},',
  '{"cap":"-4의 절반은 -2. 그래서 (x - 2)²으로 쓰고, 4를 다시 빼 줘요.","parts":[{"say":"마이너스 사의 절반은, 마이너스 이."},{"say":"그래서 엑스 마이너스 이의 제곱으로 쓰고,","write":"= (x - 2)^{2}"},{"say":"사를 다시 빼 줘요. 케이는 그대로 써 주고요.","write":"- 4 + k","same":true}]},',
  '{"cap":"제곱은 0보다 작아질 수 없으니까, 최솟값은 k - 4예요.","parts":[{"say":"제곱은 영보다 작아질 수 없으니까,"},{"say":"최솟값은, 케이 마이너스 사예요.","write":"최솟값 k - 4","color":"b"}]},',
  '{"cap":"이 값이 3이니까, k - 4 = 3","parts":[{"say":"이 값이 삼이니까,"},{"say":"케이 마이너스 사는 삼.","write":"k - 4 = 3"}]},',
  '{"cap":"따라서 k = 7이에요.","parts":[{"say":"따라서 케이는 칠이에요.","write":"k = 7","color":"r","circle":true}]},',
  '{"cap":"최솟값 문제는 완전제곱식으로 바꾸는 게 핵심이에요.","parts":[{"say":"최솟값 문제는, 완전제곱식으로 바꾸는 게 핵심이에요."}]}]}'
].join('\n');

// AI가 준 대본을 검사해서 정리. 문제가 있으면 예외.
function hwCleanScript(o) {
  if (o && o.error) throw new Error('AI가 문제를 읽지 못했어요: ' + String(o.error).slice(0, 200));
  var steps = [];
  ((o && o.steps) || []).slice(0, 12).forEach(function(s){
    var parts = [];
    ((s && s.parts) || []).forEach(function(p){
      var say = String((p && p.say) || '').replace(/\s+/g, ' ').trim();
      // LaTeX가 섞여 와도 깨지지 않게: 역슬래시 제거(JSON에서 \f·\t로 먹힌 frac/times도 복구)
      var w = String((p && p.write) || '').replace(/\f(?=rac)/g, 'f').replace(/\t(?=imes)/g, 't').replace(/\$/g, '')
        .replace(/\\?times\b/g, '×').replace(/\\(?:cdot)/g, '·').replace(/\\pm\b/g, '±').replace(/\\(?:to|rightarrow)\b/g, '→').replace(/\\therefore\b/g, '∴').replace(/\\cup\b/g, '∪').replace(/\\cap\b/g, '∩').replace(/\\in\b/g, '∈').replace(/\\infty\b/g, '∞').replace(/\\theta\b/g, 'θ').replace(/\\alpha\b/g, 'α').replace(/\\sum\b/g, 'Σ').replace(/\\int\b/g, '∫').replace(/\\leq?\b/g, '≤').replace(/\\geq?\b/g, '≥').replace(/\\neq?\b/g, '≠')
        .replace(/\\pi\b/g, 'π').replace(/\\d?frac/g, 'frac').replace(/\\sqrt/g, 'sqrt').replace(/\\(?:left|right)/g, '').replace(/\\/g, '')
        .replace(/\s+/g, ' ').trim();
      if (!say) { if (w && parts.length && !parts[parts.length - 1].w) parts[parts.length - 1].w = w; return; }
      var q = { say: say };
      if (w) { q.w = w; if (p.same === true) q.same = 1; if (p.color === 'r' || p.color === 'b') q.c = p.color; if (p.circle === true) q.circle = 1; }
      parts.push(q);
    });
    if (parts.length) steps.push({ cap: String(s.cap || '').replace(/\s+/g, ' ').trim(), parts: parts });
  });
  if (steps.length < 2) throw new Error('대본이 너무 짧게 나왔어요.');
  if (!steps.some(function(s){ return s.parts.some(function(p){ return p.w; }); })) throw new Error('대본에 쓸 식이 하나도 없어요.');
  return { problem: String(o.problem || '').trim(), steps: steps };
}
// 읽을 글 한 덩어리로 합치면서 part마다 글자 위치(from~to)를 기억
function hwJoinText(script) {
  var text = '';
  script.steps.forEach(function(s, si){
    if (si) text += '\n\n';
    s.parts.forEach(function(p, pi){ if (pi) text += ' '; p.from = text.length; text += p.say; p.to = text.length; });
  });
  return text;
}
// 일레븐랩스가 준 글자별 시각 → part마다 시작/끝(초)
function hwApplyTimes(script, text, al) {
  var S = al.character_start_times_seconds, E = al.character_end_times_seconds, n = S.length;
  if (!n) throw new Error('목소리 시각 정보가 비어 있어요.');
  var k = (al.characters || []).join('').length === text.length && n === text.length ? 1 : n / text.length;
  var at = function(i){ return Math.max(0, Math.min(n - 1, Math.floor(i * k))); };
  script.steps.forEach(function(s){ s.parts.forEach(function(p){
    p.s = Math.round(S[at(p.from)] * 100) / 100; p.e = Math.round(E[at(p.to - 1)] * 100) / 100;
    delete p.from; delete p.to; delete p.say;
  }); });
  return Math.round(E[n - 1] * 100) / 100;
}
// 영상에 실제로 쓰인 글자의 획만 드라이브 글씨 파일에서 꺼냄 (없으면 화면이 비슷한 손글씨 폰트로 대신 씀)
function hwPickGlyphs(script) {
  var it = DriveApp.getFilesByName(HW_FONT_FILE);
  if (!it.hasNext()) return null;
  var all = JSON.parse(it.next().getBlob().getDataAsString('UTF-8')).g, out = {};
  script.steps.forEach(function(s){ s.parts.forEach(function(p){
    String(p.w || '').split('').forEach(function(c){ if (all[c] && c !== ' ') out[c] = all[c]; });
  }); });
  return out;
}
function hwSaveDoc(docId, fields) {
  var body = { fields: {} };
  Object.keys(fields).forEach(function(k){ body.fields[k] = typeof fields[k] === 'number' ? { integerValue: String(fields[k]) } : { stringValue: String(fields[k]) }; });
  var res = UrlFetchApp.fetch(firestoreBaseUrl() + '/qna_ai_drafts/' + encodeURIComponent(docId), {
    method: 'PATCH', headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'Content-Type': 'application/json' },
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('저장 실패: ' + res.getContentText().slice(0, 200));
}
function hwAskScript(apiKey, images, text) {
  var models = aiGeminiModelCandidates(apiKey), lastErr = '';
  var parts = images.map(function(im){ return { inline_data: { mime_type: im.mime, data: im.data } }; });
  parts.push({ text: text });
  for (var i = 0; i < models.length && i < 6; i++) {
    try {
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent', {
        method: 'POST', headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        payload: JSON.stringify({ system_instruction: { parts: [{ text: HW_SCRIPT_SYSTEM }] }, contents: [{ role: 'user', parts: parts }],
          generationConfig: { maxOutputTokens: 16000, temperature: 0.3, responseMimeType: 'application/json' } }),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode(), body = {};
      try { body = JSON.parse(res.getContentText()); } catch (e) {}
      if (code !== 200) { lastErr = models[i] + ': ' + ((body.error && body.error.message) || ('HTTP ' + code)); continue; }
      var cand = (body.candidates || [])[0] || {};
      var out = ((cand.content || {}).parts || []).filter(function(pt){ return pt.text && !pt.thought; }).map(function(pt){ return pt.text; }).join('');
      var m = out.match(/\{[\s\S]*\}/);
      if (!m) { lastErr = models[i] + ': 대본이 비어 있음'; continue; }
      return hwCleanScript(JSON.parse(m[0]));
    } catch (e) { lastErr = models[i] + ': ' + (e && e.message || e); }
  }
  throw new Error('대본 만들기 실패 — ' + lastErr);
}
function hwSpeak(props, text) {
  var key = props.getProperty('ELEVENLABS_API_KEY'), voice = String(props.getProperty('ELEVENLABS_VOICE_ID') || '').trim();
  var num = function(k, d){ var v = parseFloat(props.getProperty(k)); return isNaN(v) ? d : v; };
  var models = [], lastErr = '';
  [props.getProperty('ELEVENLABS_MODEL'), 'eleven_v4', 'eleven_multilingual_v2'].forEach(function(m){ if (m && models.indexOf(m) < 0) models.push(m); });
  for (var i = 0; i < models.length; i++) {
    var payload = { text: text, model_id: models[i], voice_settings: { stability: num('ELEVENLABS_STABILITY', 0.99), similarity_boost: num('ELEVENLABS_SIMILARITY', 0.8), speed: num('ELEVENLABS_SPEED', 1) } };
    if (models[i] !== 'eleven_multilingual_v2') payload.language_code = 'ko';
    var res = UrlFetchApp.fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voice) + '/with-timestamps?output_format=mp3_44100_64', {
      method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json' }, payload: JSON.stringify(payload), muteHttpExceptions: true
    });
    var code = res.getResponseCode(), body = {};
    try { body = JSON.parse(res.getContentText()); } catch (e) {}
    if (code === 200 && body.audio_base64 && (body.alignment || body.normalized_alignment)) return { audio: body.audio_base64, al: body.alignment || body.normalized_alignment, model: models[i] };
    var d = body.detail, why = (d && (d.message || d.status)) || (typeof d === 'string' ? d : (d ? JSON.stringify(d) : '')) || ('HTTP ' + code);
    lastErr = String(why).slice(0, 200);
    if (code === 401 || code === 403) { lastErr = '일레븐랩스 키가 틀리거나 권한·크레딧이 부족해요 (' + lastErr + ')'; break; }
    if (code === 404) { lastErr = '음성 ID를 찾을 수 없어요. ELEVENLABS_VOICE_ID를 확인해 주세요 (' + lastErr + ')'; break; }
  }
  throw new Error('목소리 만들기 실패 — ' + lastErr);
}

function aiHwVideo(data) {
  var qid = String(data.questionId || ''), props = PropertiesService.getScriptProperties();
  if (!qid) return { success: false, msg: 'questionId 없음' };
  var docId = qid + '__hw', nowKst = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy.MM.dd HH:mm');
  try {
    if (!props.getProperty('ELEVENLABS_API_KEY')) throw new Error('ELEVENLABS_API_KEY가 Apps Script 스크립트 속성에 없어요.');
    if (!props.getProperty('ELEVENLABS_VOICE_ID')) throw new Error('ELEVENLABS_VOICE_ID(음성 ID)가 Apps Script 스크립트 속성에 없어요.');
    var geminiKey = props.getProperty('GEMINI_API_KEY');
    if (!geminiKey) throw new Error('GEMINI_API_KEY가 Apps Script 스크립트 속성에 없어요.');
    var images = [];
    aiExtractDriveIds(data.content).forEach(function(id){
      try {
        var blob = DriveApp.getFileById(id).getBlob(), mime = blob.getContentType() || '';
        if (mime.indexOf('image/') !== 0) return;
        var bytes = blob.getBytes();
        if (bytes.length <= 4.5 * 1024 * 1024) images.push({ mime: mime === 'image/jpg' ? 'image/jpeg' : mime, data: Utilities.base64Encode(bytes) });
      } catch (e) { Logger.log('[aiHwVideo] 이미지 읽기 실패 ' + id + ': ' + e); }
    });
    var ask = '제목: ' + (data.title || '') + '\n질문 내용:\n' + aiHtmlToText(data.content)
      + (images.length ? '\n(첨부된 사진 ' + images.length + '장이 문제 사진입니다.)' : '')
      + '\n\n[풀이 초안]\n' + String(data.draftText || '(없음 — 직접 푸세요)')
      + (data.note ? '\n\n[선생님 요청 — 반드시 반영]\n' + String(data.note).slice(0, 500) : '');
    var full = aiTake_('hwScript'); // 대본도 AI 요금이 나가므로 아래 영상 한도와 별개로 먼저 셈
    if (full) throw new Error(full);
    var script = hwAskScript(geminiKey, images, ask);
    var text = hwJoinText(script);
    if (text.length > HW_MAX_CHARS) throw new Error('대본이 너무 길게 나왔어요(' + text.length + '자). 다시 만들기를 눌러 주세요.');
    var lock = LockService.getScriptLock(); lock.waitLock(10000);
    try {
      var today = nowKst.slice(0, 10), used = String(props.getProperty('hwDailyCount') || '').split('|'), cnt = used[0] === today ? (+used[1] || 0) : 0;
      if (cnt >= HW_DAILY_LIMIT) throw new Error('오늘 만들 수 있는 영상 수(' + HW_DAILY_LIMIT + '개)를 다 썼어요. 내일 다시 만들어 주세요.');
      props.setProperty('hwDailyCount', today + '|' + (cnt + 1));
    } finally { lock.releaseLock(); }
    var sp = hwSpeak(props, text);
    script.dur = hwApplyTimes(script, text, sp.al);
    var glyphs = null;
    try { glyphs = hwPickGlyphs(script); } catch (e) { Logger.log('[aiHwVideo] 글씨 파일 읽기 실패: ' + e); }
    script.glyphs = glyphs || {};
    // Firestore 문서 하나는 1MB까지라 목소리는 나눠 저장(목소리 먼저, 목록 문서는 맨 마지막)
    var CH = 700000, n = Math.ceil(sp.audio.length / CH);
    for (var i = 0; i < n; i++) hwSaveDoc(docId + '_a' + i, { d: sp.audio.substr(i * CH, CH) });
    hwSaveDoc(docId, { data: JSON.stringify(script), audioN: n, error: '', createdAt: nowKst, voiceModel: sp.model, chars: text.length, noFont: glyphs ? '' : '1' });
    return { success: true, chars: text.length };
  } catch (err) {
    var msg = String(err && err.message || err);
    Logger.log('[aiHwVideo] ' + msg);
    // 예전에 만든 영상이 있으면 지우지 않고 오류만 같이 남김
    try { firestorePatchFields('qna_ai_drafts', docId, { error: msg.slice(0, 500), errorAt: nowKst }); } catch (e) {}
    return { success: false, msg: msg };
  }
}

// ── 정답표 사진/PDF에서 문항별 정답 자동 읽기 (2026-09-21 추가) ──
// session.html "답안 등록" 창의 "📷 정답표 사진/PDF로 채우기"가 호출. 문제집 정답표·해설지 첫 장 등
// "정답이 인쇄된 것"을 올리면 Gemini가 읽어서 [{q, answer, points?}] JSON으로 돌려줌.
// ⚠️ 문제 자체를 AI가 풀어서 답을 만드는 게 아님 — 반드시 정답이 적힌 자료여야 함(프롬프트에도 명시).
//    AI가 ①/④ 같은 기호를 잘못 읽을 수 있으므로 화면에서는 "채워만 주고 선생님이 확인 후 저장"하는 구조.
var AI_ANSWERKEY_SYSTEM = [
  '너는 수학 시험 정답표를 읽어서 구조화하는 도우미다.',
  '주어진 이미지/PDF에는 문항 번호와 정답이 인쇄되어 있다. 문제를 풀지 말고, 인쇄된 정답만 그대로 옮겨 적어라.',
  '출력은 반드시 JSON 배열 하나만: [{"q":1,"answer":"3"},{"q":2,"answer":"12"}] 형태. 다른 설명·마크다운·코드펜스 금지.',
  '객관식 정답은 ①②③④⑤ → "1".."5" 숫자 문자열로. 주관식(숫자·분수·식)은 보이는 그대로 문자열로(예: "12", "-3", "1/2", "√2").',
  // ⚠️ 2026-11-04 추가: 이게 없으면 "04 4"(주관식 4)가 객관식 ④로 들어가서 채점이 전부 틀어짐.
  '문항마다 "type"을 반드시 넣어라: 인쇄된 정답이 ①②③④⑤ 처럼 동그라미면 "type":"mc", 동그라미가 아닌 맨숫자·분수·식이면 "type":"short".',
  '특히 "4", "1", "15" 처럼 동그라미 없는 맨숫자는 절대 객관식이 아니다 — 반드시 "type":"short"로 하라. 1~5 사이 숫자여도 마찬가지다.',
  '예: 정답표에 "03 -12, 04 4, 06 ④" 가 있으면 → [{"q":3,"answer":"-12","type":"short"},{"q":4,"answer":"4","type":"short"},{"q":6,"answer":"4","type":"mc"}]',
  '한 문항에 정답이 여러 개면 "answer"를 배열로: {"q":7,"answer":["2","4"]}.',
  '배점이 함께 인쇄되어 있으면 "points": 숫자 로 같이 넣어라. 없으면 생략.',
  '읽을 수 없거나 확신이 없는 문항은 넣지 말고 건너뛰어라(추측 금지).',
  '문항 번호는 1부터 시작하는 정수로만.'
].join('\n');

function aiReadAnswerKey(data) {
  var props = PropertiesService.getScriptProperties();
  var apiKey = props.getProperty('GEMINI_API_KEY');
  if (!apiKey) return { success: false, msg: 'GEMINI_API_KEY가 Apps Script 스크립트 속성에 없어요.' };
  var mime = String(data.mimeType || 'image/jpeg');
  var b64  = String(data.fileData || '');
  if (!b64) return { success: false, msg: '파일이 비어 있어요.' };
  if (b64.length > 12000000) return { success: false, msg: '파일이 너무 커요. 8MB보다 작은 파일로 올려주세요.' };
  // 이미지/PDF 모두 inline_data로 그대로 전달 가능
  var images = [{ mime: mime, data: b64 }];
  var hint = data.qcount ? ('이 시험은 ' + Number(data.qcount) + '문항이다. ') : '';
  var text = hint + '이 자료에 인쇄된 문항별 정답을 JSON 배열로만 출력해라.';

  var full = aiTake_('answerKey');
  if (full) return { success: false, msg: full };
  var models = aiGeminiModelCandidates(apiKey);
  var parts = images.map(function(im){ return { inline_data: { mime_type: im.mime, data: im.data } }; });
  parts.push({ text: text });
  var lastErr = '';
  for (var i = 0; i < models.length; i++) {
    var model = models[i];
    try {
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        payload: JSON.stringify({
          system_instruction: { parts: [{ text: AI_ANSWERKEY_SYSTEM }] },
          contents: [{ role: 'user', parts: parts }],
          generationConfig: { maxOutputTokens: 4000, temperature: 0 }
        }),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      var body = {};
      try { body = JSON.parse(res.getContentText()); } catch (e) {}
      if (code === 404) { lastErr = model + ': 모델 없음(404)'; continue; }
      if (code !== 200) { lastErr = model + ': ' + ((body.error && body.error.message) || ('HTTP ' + code)); continue; }
      var cand = (body.candidates || [])[0] || {};
      var out = ((cand.content || {}).parts || [])
        .filter(function(pt){ return pt.text && !pt.thought; })
        .map(function(pt){ return pt.text; }).join('\n').trim();
      if (!out) { lastErr = model + ': 응답 비어 있음'; continue; }
      // 코드펜스나 앞뒤 설명이 섞여 와도 첫 [ ... ] 덩어리만 뽑아서 파싱
      var m = out.match(/\[[\s\S]*\]/);
      if (!m) { lastErr = model + ': JSON 배열을 못 찾음'; continue; }
      var arr;
      try { arr = JSON.parse(m[0]); } catch (e) { lastErr = model + ': JSON 파싱 실패'; continue; }
      if (!Array.isArray(arr)) { lastErr = model + ': 배열 아님'; continue; }
      var cleaned = arr.map(function(r){
        var q = parseInt(r && r.q, 10);
        if (!q || q < 1 || q > 100) return null;
        var ans = r.answer;
        if (ans == null) return null;
        var arrAns = Array.isArray(ans) ? ans : [ans];
        arrAns = arrAns.map(function(a){ return String(a).trim(); }).filter(function(a){ return a; });
        if (!arrAns.length) return null;
        var o = { q: q, answer: arrAns };
        if (r.points != null && !isNaN(Number(r.points))) o.points = Number(r.points);
        return o;
      }).filter(function(x){ return x; });
      return { success: true, answers: cleaned, model: model };
    } catch (e) { lastErr = model + ': ' + e; }
  }
  return { success: false, msg: 'AI 읽기 실패 — ' + lastErr + ' (시도한 모델: ' + models.join(', ') + ')' };
}

// ── 시험지 사진/PDF로 문항별 유형 분류 (2026-09-21 추가) ──
// session.html 답안 등록 창의 "🏷 시험지 올려서 유형 붙이기"가 호출. 선생님이 관리 페이지에 등록한 유형 이름 목록(types)을
// 그대로 넘겨주면 Gemini가 문항마다 그 목록 중 하나를 골라 [{q, category}]로 돌려줌. 목록에 없는 이름은 클라이언트가 버림.
// 학생별 "자주 틀리는 유형" 집계용이라 정답을 만들거나 풀지 않음 — 유형만 붙임.
// ── 틀린 문제 키 포인트 (2027-01-01) ── 학생 "틀린 문제 다시보기"에 붙는 🔑·⚠️ 글.
// 유형 이름이 아니라 그 문제 그림과 해설 그림을 직접 보고 문제마다 씀. 누군가 틀린 문제만 한 번 만들어
// 홈페이지가 exam_keys/{시험id}__O__0 에 저장하고 계속 씀(wrong-sheet.js fillKeyPoints). 한 번에 최대 3문제.
var AI_KEYPOINT_SYSTEM = [
  '너는 한국 고등학교 수학 선생님이다. 문제마다 [문제 그림], [해설 그림], 정답이 주어진다.',
  '그 문제를 틀린 학생이 다시 풀 때 읽을 키 포인트를 쓴다. 유형에 대한 일반 설명이 아니라 바로 그 문제에만 맞는 말이어야 한다.',
  'key: 이 문제를 푸는 열쇠. 무엇을 눈치채야 하고 어떤 식·값으로 이어지는지 1~2문장, 90자 이내. 문제에 나온 실제 식과 숫자를 쓴다.',
  'warn: 이 문제에서 실제로 틀리기 쉬운 곳(경계값 포함·제외, 조건 놓침, 묻는 것 착각 등) 1~2문장, 80자 이내. 뚜렷한 함정이 없으면 빈 문자열.',
  '해설에 나온 풀이와 숫자를 근거로만 쓴다. 해설을 통째로 옮기지 말고, 그림이 안 읽히거나 해설과 정답이 서로 안 맞으면 추측하지 말고 key를 빈 문자열로 둔다.',
  '말투는 짧고 담백하게("~하면 된다", "~는 제외"). 인사말·격려·마크다운·LaTeX·이모지 금지. 수식은 √(1−x), x², a/b, ≤ 같은 일반 글자로 쓴다.',
  '좋은 예: {"q":18,"key":"판별식 문제가 아니다. 제1사분면에 있는 그래프의 양 끝, (0, 4)와 (1, 7)만 보면 된다.","warn":"(0, 4)는 y축 위의 점이라 제1사분면이 아니다. k=4는 제외, k=8은 포함."}',
  '출력은 반드시 JSON 배열 하나만: [{"q":번호,"key":"...","warn":"..."}]. q는 주어진 번호 그대로.'
].join('\n');
function aiKeyPoints(data) {
  var apiKey = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!apiKey) return { success: false, msg: 'GEMINI_API_KEY가 Apps Script 스크립트 속성에 없어요.' };
  var items = (Array.isArray(data.items) ? data.items : []).slice(0, 3);
  if (!items.length) return { success: false, msg: '문제가 비어 있어요.' };
  var parts = [], asked = {};
  function pic(url) {
    if (String(url || '').length > 1500000) return null; // 저장된 문제 그림은 1MB를 넘을 수 없음
    var m = String(url || '').match(/^data:(image\/[a-z]+);base64,(.+)$/);
    return m ? { inline_data: { mime_type: m[1], data: m[2] } } : null;
  }
  items.forEach(function(it) {
    var q = parseInt(it && it.q, 10), p = pic(it && it.img), s = pic(it && it.sol);
    if (!q || !p || !s) return;
    asked[q] = 1;
    parts.push({ text: '=== ' + q + '번 ===\n정답: ' + String(it.answer || '(해설 참고)').slice(0, 100) + '\n[문제 그림]' }, p, { text: '[' + q + '번 해설 그림]' }, s);
  });
  if (!parts.length) return { success: false, msg: '문제나 해설 그림이 없어요.' };
  var full = aiTake_('keyPoint', Object.keys(asked).length);
  if (full) return { success: false, msg: full };
  var models = aiGeminiModelCandidates(apiKey), lastErr = '';
  for (var i = 0; i < models.length; i++) {
    try {
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent', {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        payload: JSON.stringify({
          system_instruction: { parts: [{ text: AI_KEYPOINT_SYSTEM }] },
          contents: [{ role: 'user', parts: parts }],
          generationConfig: { maxOutputTokens: 12000, temperature: 0, responseMimeType: 'application/json' }
        }),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode(), body = {};
      try { body = JSON.parse(res.getContentText()); } catch (e) {}
      if (code !== 200) { lastErr = models[i] + ': ' + ((body.error && body.error.message) || ('HTTP ' + code)); continue; }
      var out = ((((body.candidates || [])[0] || {}).content || {}).parts || []).filter(function(pt){ return pt.text && !pt.thought; }).map(function(pt){ return pt.text; }).join('');
      var m = out.match(/\[[\s\S]*\]/);
      if (!m) { lastErr = models[i] + ': JSON 배열을 못 찾음'; continue; }
      var made = JSON.parse(m[0]).map(function(r) {
        var key = String((r && r.key) || '').trim().slice(0, 250), warn = String((r && r.warn) || '').trim().slice(0, 250);
        return { q: parseInt(r && r.q, 10), text: key ? '🔑 ' + key + (warn ? '\n⚠️ ' + warn : '') : '' };
      }).filter(function(r){ return asked[r.q] && r.text; });
      return { success: true, items: made, model: models[i] }; // 못 읽은 문제는 빠져서 옴 — 다른 모델로 또 부르지 않음(요금)
    } catch (e) { lastErr = models[i] + ': ' + e; }
  }
  return { success: false, msg: 'AI 키 포인트 실패 — ' + lastErr };
}

var AI_CLASSIFY_SYSTEM = [
  '너는 수학 시험지를 보고 각 문항이 어떤 유형인지 분류하는 도우미다.',
  '문제를 풀지 마라. 각 문항이 어떤 유형인지만 고른다.',
  '유형 목록이 주어지면 그 중에 맞는 게 있는지 먼저 보고, 있으면 그 이름을 글자 그대로 써라(줄이거나 바꾸지 말 것).',
  '목록에 맞는 게 하나도 없을 때만 새 유형 이름을 네가 지어라. 새 이름은 한국어로 짧게(공백 포함 20자 이내), 교과서에서 쓰는 단원·유형 용어로 쓴다(예: "원의 방정식", "삼각함수 그래프"). 문제 번호·지문 내용을 그대로 옮기지 마라.',
  '같은 시험 안에서 같은 유형이면 반드시 똑같은 이름을 써라(표기를 섞지 말 것).',
  '출력은 반드시 JSON 배열 하나만: [{"q":1,"category":"이차함수 최대최소"},{"q":2,"category":"원의 방정식"}]. 다른 설명·마크다운·코드펜스 금지.',
  '문항 번호는 시험지에 인쇄된 번호(1부터 시작하는 정수)를 그대로 쓴다.'
].join('\n');

function aiClassifyExam(data) {
  var props = PropertiesService.getScriptProperties();
  var apiKey = props.getProperty('GEMINI_API_KEY');
  if (!apiKey) return { success: false, msg: 'GEMINI_API_KEY가 Apps Script 스크립트 속성에 없어요.' };
  var mime = String(data.mimeType || 'image/jpeg');
  var b64  = String(data.fileData || '');
  if (!b64) return { success: false, msg: '파일이 비어 있어요.' };
  if (b64.length > 12000000) return { success: false, msg: '파일이 너무 커요. 8MB보다 작은 파일로 올려주세요.' };
  var types = Array.isArray(data.types) ? data.types.map(function(t){ return String(t||'').trim(); }).filter(function(t){ return t; }) : [];
  var hint = data.qcount ? ('이 시험은 ' + Number(data.qcount) + '문항이다. ') : '';
  // 등록된 유형이 하나도 없어도 동작해야 함 — 실전 모의고사처럼 유형이 시험지에 안 적힌 경우
  // AI가 새 이름을 지어오고, 화면에서 그걸 새 유형으로 등록한다(2026-11-28).
  var text = hint + (types.length
      ? ('이미 쓰고 있는 유형 목록(여기 맞는 게 있으면 반드시 이 이름 그대로 쓸 것):\n- ' + types.join('\n- ') + '\n\n')
      : '아직 등록된 유형이 없다. 모두 새 이름을 지어라.\n\n')
    + '이 시험지의 문항별 유형을 JSON 배열로만 출력해라.';

  var full = aiTake_('classify');
  if (full) return { success: false, msg: full };
  var models = aiGeminiModelCandidates(apiKey);
  var parts = [{ inline_data: { mime_type: mime, data: b64 } }, { text: text }];
  var lastErr = '';
  for (var i = 0; i < models.length; i++) {
    var model = models[i];
    try {
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        payload: JSON.stringify({
          system_instruction: { parts: [{ text: AI_CLASSIFY_SYSTEM }] },
          contents: [{ role: 'user', parts: parts }],
          generationConfig: { maxOutputTokens: 4000, temperature: 0 }
        }),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      var body = {};
      try { body = JSON.parse(res.getContentText()); } catch (e) {}
      if (code === 404) { lastErr = model + ': 모델 없음(404)'; continue; }
      if (code !== 200) { lastErr = model + ': ' + ((body.error && body.error.message) || ('HTTP ' + code)); continue; }
      var cand = (body.candidates || [])[0] || {};
      var out = ((cand.content || {}).parts || [])
        .filter(function(pt){ return pt.text && !pt.thought; })
        .map(function(pt){ return pt.text; }).join('\n').trim();
      if (!out) { lastErr = model + ': 응답 비어 있음'; continue; }
      var m = out.match(/\[[\s\S]*\]/);
      if (!m) { lastErr = model + ': JSON 배열을 못 찾음'; continue; }
      var arr;
      try { arr = JSON.parse(m[0]); } catch (e) { lastErr = model + ': JSON 파싱 실패'; continue; }
      if (!Array.isArray(arr)) { lastErr = model + ': 배열 아님'; continue; }
      var items = arr.map(function(r){
        var q = parseInt(r && r.q, 10);
        var c = String((r && r.category) || '').trim();
        if (!q || q < 1 || q > 100 || !c) return null;
        return { q: q, category: c };
      }).filter(function(x){ return x; });
      return { success: true, items: items, model: model };
    } catch (e) { lastErr = model + ': ' + e; }
  }
  return { success: false, msg: 'AI 분류 실패 — ' + lastErr + ' (시도한 모델: ' + models.join(', ') + ')' };
}
