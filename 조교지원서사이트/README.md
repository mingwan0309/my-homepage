# 조교 지원서 사이트
- `index.html` 지원서 작성(로그인 없음) / `admin.html` 선생님 전용 열람
- 저장: Firebase `mkmath-54f5d`의 `ta_applications`. 비로그인은 새로 쓰기만, 읽기·수정·삭제는 선생님만(규칙 v18).
- 입력 칸을 늘리면 index.html의 `FIELDS`와 Firebase 규칙의 목록·길이 제한을 같이 고쳐야 제출됨.
- 배포: `gh-pages` 브랜치가 실제 사이트임. 고치면 `main`에 올린 뒤 `git push origin main:gh-pages`까지 해야 반영됨.
- 첫 화면의 선생님 사진은 `teacher.jpg`, 이력은 index.html의 `CAREER`(한 줄에 하나씩).
