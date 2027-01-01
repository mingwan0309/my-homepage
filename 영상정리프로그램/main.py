# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = ["yt-dlp[default,deno]", "faster-whisper", "openpyxl", "imageio-ffmpeg"]
# ///
"""선생님 풀이 영상을 유형별 폴더로 정리하는 프로그램 (전부 내 컴퓨터에서, 무료)
  python main.py analyze : 링크.txt + 원본 폴더 -> 확인표.xlsx
  python main.py cut     : 확인표.xlsx 에서 '사용' 칸이 O 인 줄 -> 결과/과목/단원/유형/
"""
import json, re, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
LINKS, TYPES, SHEET = HERE / "링크.txt", HERE / "유형표.xlsx", HERE / "확인표.xlsx"
SRC, OUT, CACHE = HERE / "원본", HERE / "결과", HERE / "받아쓰기"
EXTRA = HERE / "유형표_보충.xlsx"   # 나중에 책으로 확인해 고친 단원만
MODEL = "small"          # 더 정확하게: "medium" (대신 느림)
MIN_PROBLEM_SEC = 40     # 이보다 짧은 간격으로는 문제를 나누지 않음
VIDEO_EXT = {".mp4", ".mkv", ".webm", ".mov", ".m4v"}
HEAD = ["사용", "추천", "과목", "단원", "유형", "문제", "시작", "끝", "확인할 점", "앞부분 말", "영상파일"]
UNKNOWN = "유형모름"


class Stop(Exception):
    """사용자에게 그대로 보여줄 안내"""


def ffmpeg():
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def norm(s):
    return re.sub(r"[\s·,()\[\]\-_/.]", "", str(s or "")).lower()


def safe(s):
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]', " ", str(s or ""))
    return re.sub(r"\s+", " ", s).strip(" .")[:80] or "이름없음"


def hms(sec):
    sec = max(0, int(round(sec)))
    h, m, s = sec // 3600, sec % 3600 // 60, sec % 60
    return f"{h}:{m:02}:{s:02}" if h else f"{m}:{s:02}"


def to_sec(v):
    """'3:20' '1:02:03' '95' 를 초로. 엑셀이 시각으로 바꿔버린 칸은 분:초로 되돌린다."""
    if hasattr(v, "hour"):
        # 엑셀은 3:20 을 3시 20분으로 저장한다 -> 3분 20초
        return v.hour * 60 + v.minute if not v.second else v.hour * 3600 + v.minute * 60 + v.second
    n = 0.0
    for p in str(v).strip().split(":"):
        n = n * 60 + float(p)
    return n


# ---------- 유형표 ----------
def read_types(path):
    from openpyxl import load_workbook
    rows = []
    for r in load_workbook(path, read_only=True).active.iter_rows(min_row=2, values_only=True):
        r = [str(c).strip() if c is not None else "" for c in (list(r) + [None] * 4)[:4]]
        if r[0] and r[1] and r[2]:
            keys = [k.strip() for k in r[3].split(",") if k.strip()]
            rows.append({"subject": r[0], "unit": r[1], "type": r[2], "keys": keys or [r[2]]})
    return rows


def load_types():
    if not TYPES.exists():
        raise Stop("유형표.xlsx 가 없어요.")
    rows = read_types(TYPES)
    if EXTRA.exists():          # 보충 파일에 있는 단원은 유형표.xlsx 대신 보충 파일 것을 쓴다
        extra = read_types(EXTRA)
        units = {(norm(r["subject"]), norm(r["unit"])) for r in extra}
        rows = [r for r in rows if (norm(r["subject"]), norm(r["unit"])) not in units] + extra
    if not rows:
        raise Stop("유형표.xlsx 에 과목·단원·유형을 한 줄 이상 적어주세요.")
    return rows


def parse_title(name):
    """[공통수학2][올림포스유형편]7.유리함수와무리함수_17번 -> 과목, 단원, 문제번호"""
    name = re.sub(r"\s*\[[\w-]{11}\]$", "", name)      # 유튜브 id 꼬리
    subj = re.match(r"\s*\[([^\]]+)\]", name)
    unit = re.search(r"\]\s*(\d+\s*\.\s*[^_\]]+)_", name)
    num = re.search(r"_\s*([가-힣]{0,3}\s*\d+)\s*번\s*$", name)
    return (subj and subj[1].strip(), unit and unit[1].strip(), num and num[1].replace(" ", "") + "번")


def unit_key(s):
    return re.sub(r"^\d+", "", norm(s))


SUBJECT_ALIAS = {"공수1": "공통수학1", "공수2": "공통수학2", "확통": "확률과통계", "미적1": "미적분1"}
UNSET = "유형미정"        # 유형표에 아직 쎈 유형을 못 옮긴 단원


def candidates(types, subject, unit):
    """제목에 과목·단원이 있으면 그 안에서만 고른다. (후보, 단원까지 좁혔는지)
    교재마다 단원을 다르게 묶어서 '유리함수와무리함수'는 유리함수·무리함수가 든 단원을 모두 본다."""
    if subject:
        s = norm(subject)
        s = SUBJECT_ALIAS.get(s, s)
        types = [t for t in types if norm(t["subject"]) == s]
    if not unit:
        return types, True
    u = unit_key(unit)
    exact = [t for t in types if unit_key(t["unit"]) == u]
    if exact:
        return exact, True
    words = [w for w in re.split(r"[와과]", u) if len(w) >= 2]
    if "경우의수" in u:
        words += ["순열", "조합"]
    near = [t for t in types if any(w in unit_key(t["unit"]) for w in words)]
    return (near, True) if near else (types, False)


def classify(text, types):
    """낱말이 나온 횟수로 유형을 고른다. (유형, 애매한지)"""
    body = norm(text)
    scored = []
    for t in types:
        hits = [min(body.count(norm(k)), 3) for k in t["keys"] if norm(k)]
        scored.append((sum(hits) + sum(1 for h in hits if h), t))
    scored.sort(key=lambda x: -x[0])
    if not scored or scored[0][0] == 0:
        return None, True
    second = scored[1][0] if len(scored) > 1 else 0
    return scored[0][1], scored[0][0] < 3 or scored[0][0] - second < 2


# ---------- 문제 나누기 ----------
START = re.compile(r"다음\s*문제|(?<!\d)(\d{1,3})\s*번\s*(?:문제|(?:을|를|도|부터)?\s*(?:한번\s*)?(?:풀어|볼게|보겠|갈게|가보|시작))"
                   r"|문제\s*(\d{1,3})\s*번")


def split_problems(segs, whole):
    """받아쓴 문장 묶음을 문제별로 나눈다. whole=True 면 영상 하나가 문제 하나."""
    segs = [s for s in segs if s["text"].strip()]
    if not segs:
        return []
    groups, cur, num = [], [], None
    for s in segs:
        m = None if whole or "답" in s["text"] else START.search(s["text"])
        if m:
            # "다음 문제 13번 문제"처럼 번호가 뒤에 나오는 경우까지 찾는다
            n = next((x[1] or x[2] for x in START.finditer(s["text"]) if x[1] or x[2]), None)
            if cur and s["start"] - cur[0]["start"] >= MIN_PROBLEM_SEC and not (n and n == num):
                groups.append((num, cur))
                cur, num = [], None
            num = n or num
        cur.append(s)
    groups.append((num, cur))
    return groups


SLIP = re.compile(r"아니다|잘못\s*(?:썼|봤|풀|적)|틀렸네|미안|잠깐만|다시\s*(?:쓸|쓰|풀|할)게")


def quality(segs):
    """풀이가 '맞는지'가 아니라 매끄러운지만 본다: (말 실수 표현 수, 긴 침묵 초)"""
    slips = sum(len(SLIP.findall(s["text"])) for s in segs)
    quiet = sum(max(0, b["start"] - a["end"] - 5) for a, b in zip(segs, segs[1:]))
    return slips, quiet


# ---------- 받기 / 받아쓰기 ----------
def download():
    urls = []
    if LINKS.exists():
        for line in LINKS.read_text(encoding="utf-8-sig").splitlines():
            if line.strip().startswith("http"):
                urls.append(line.split()[0])
    if not urls:
        return
    import yt_dlp
    print(f"\n[1] 유튜브에서 받는 중 (링크 {len(urls)}개, 이미 받은 것은 건너뜀)")
    opts = {"outtmpl": str(SRC / "%(title).100B [%(id)s].%(ext)s"), "windowsfilenames": True,
            "format": "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080]/b",
            "merge_output_format": "mp4", "ffmpeg_location": ffmpeg(), "ignoreerrors": True,
            "download_archive": str(SRC / "받은목록.txt")}
    with yt_dlp.YoutubeDL(opts) as y:
        if y.download(urls):
            print("\n  ! 못 받은 영상이 있어요. '비공개'면 '일부 공개'로 바꾸거나,"
                  "\n    유튜브 스튜디오에서 직접 다운로드해서 '원본' 폴더에 넣어주세요.\n")


_model = None


def transcribe(path, hint):
    global _model
    cache = CACHE / (path.name + ".json")
    if cache.exists():
        return json.loads(cache.read_text(encoding="utf-8"))
    if _model is None:
        from faster_whisper import WhisperModel
        print("    받아쓰기 도구 준비 중 (처음 한 번은 내려받느라 오래 걸려요)")
        _model = WhisperModel(MODEL, device="cpu", compute_type="int8")
    segs, _ = _model.transcribe(str(path), language="ko", vad_filter=True, initial_prompt=hint,
                                condition_on_previous_text=False)
    data = [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segs]
    tmp = cache.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(cache)
    return data


# ---------- 1단계 ----------
def analyze_video(path, types):
    subject, unit, num = parse_title(path.stem)
    cand, unit_ok = candidates(types, subject, unit)
    hint = "수학 문제 풀이. " + ", ".join(dict.fromkeys(k for t in cand for k in t["keys"]))[:150]
    rows = []
    for n, segs in split_problems(transcribe(path, hint), whole=bool(num)):
        text = " ".join(s["text"] for s in segs)
        t, unsure = classify(text, cand)
        slips, quiet = quality(segs)
        notes = []
        if t is None:
            notes.append("유형을 못 찾음" if cand else "유형표에 이 과목이 없음")
        elif t["type"].startswith(UNSET):
            unsure = True
            notes.append("이 단원은 유형표에 유형이 아직 없음")
        elif unsure:
            notes.append("유형 애매함")
        if t and not unit_ok:
            unsure = True
            notes.append("단원을 못 찾아 과목 전체에서 고름")
        if slips:
            notes.append(f"말 실수 표현 {slips}번")
        if quiet >= 20:
            notes.append(f"긴 침묵 {int(quiet)}초")
        rows.append({"과목": t["subject"] if t else subject or "과목모름",
                     "단원": t["unit"] if t else unit or "단원모름",
                     "유형": t["type"] if t else UNKNOWN, "문제": num or (n and n + "번") or "",
                     "시작": hms(max(0, segs[0]["start"] - 1)), "끝": hms(segs[-1]["end"] + 2),
                     "확인할 점": ", ".join(notes), "앞부분 말": text[:80], "영상파일": path.name,
                     "사용": "", "추천": "", "_bad": slips * 20 + quiet, "_sure": bool(t) and not unsure})
    if not rows:
        rows.append({**dict.fromkeys(HEAD, ""), "확인할 점": "말소리가 없음", "영상파일": path.name,
                     "_bad": 0, "_sure": False})
    return rows


def recommend(rows):
    best = {}
    for r in rows:
        if r["_sure"]:
            k = (r["과목"], r["단원"], r["유형"])
            if k not in best or r["_bad"] < best[k]["_bad"]:
                best[k] = r
    for r in best.values():
        r["추천"], r["사용"] = "★", "O"


def cmd_analyze():
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Font, PatternFill
    types = load_types()
    for d in (SRC, CACHE):
        d.mkdir(exist_ok=True)
    if SHEET.exists():          # 선생님이 고친 줄은 건드리지 않고 새 영상만 아래에 붙인다
        wb = load_workbook(SHEET)
        ws = wb.active
        done = {r[HEAD.index("영상파일")] for r in ws.iter_rows(min_row=2, max_col=len(HEAD), values_only=True)}
    else:
        wb = Workbook()
        ws = wb.active
        ws.append(HEAD)
        for c, w in zip("ABCDEFGHIJK", (6, 6, 12, 22, 30, 9, 9, 9, 26, 60, 50)):
            ws.column_dimensions[c].width = w
        for c in ws[1]:
            c.font, c.fill = Font(bold=True), PatternFill("solid", fgColor="DCE6F8")
        ws.freeze_panes = "A2"
        done = set()
    download()
    todo = sorted(p for p in SRC.iterdir() if p.suffix.lower() in VIDEO_EXT and p.name not in done)
    if not todo:
        raise Stop("새로 정리할 영상이 없어요. 링크.txt 에 링크를 넣거나 '원본' 폴더에 영상을 넣어주세요.")
    print(f"\n[2] 말소리 받아쓰고 유형 나누는 중 (영상 {len(todo)}개)")
    rows, failed = [], []
    for i, p in enumerate(todo, 1):
        print(f"  ({i}/{len(todo)}) {p.name}", flush=True)
        try:
            rows += analyze_video(p, types)
        except Exception as e:
            failed.append(p.name)
            print("    ! 건너뜀:", e)
    recommend(rows)
    for r in rows:
        ws.append([r[h] for h in HEAD])
        for c in ws[ws.max_row]:
            c.number_format = "@"      # 3:20 이 시각으로 바뀌지 않게 글자로 고정
            c.data_type = "s"
    try:
        wb.save(SHEET)
    except PermissionError:
        raise Stop("확인표.xlsx 가 엑셀에 열려 있어요. 닫고 1번을 다시 눌러주세요. (받아쓰기는 저장돼 있어 금방 끝나요)")
    print(f"\n끝! 확인표.xlsx 에 {len(rows)}줄을 적었어요." + (f" 실패 {len(failed)}개는 다시 1번을 누르면 재시도해요." if failed else ""))
    print("엑셀에서 유형·시작·끝을 확인하고, 쓸 줄의 '사용' 칸에 O 를 적어 저장한 뒤 2번을 누르세요.")


# ---------- 2단계 ----------
def cmd_cut():
    from openpyxl import load_workbook
    if not SHEET.exists():
        raise Stop("확인표.xlsx 가 없어요. 1번을 먼저 눌러주세요.")
    made = skipped = 0
    bad = []
    for i, r in enumerate(load_workbook(SHEET, data_only=True).active.iter_rows(min_row=2, max_col=len(HEAD), values_only=True), 2):
        d = dict(zip(HEAD, r))
        if str(d["사용"] or "").strip().upper() not in ("O", "ㅇ", "0", "○"):
            continue
        src = SRC / str(d["영상파일"])
        try:
            a, b = to_sec(d["시작"]), to_sec(d["끝"])
        except ValueError:
            bad.append(f"{i}번째 줄: 시작·끝은 3:20 처럼 적어주세요")
            continue
        if not src.is_file():
            bad.append(f"{i}번째 줄: 원본 폴더에 영상이 없어요")
            continue
        if b <= a:
            bad.append(f"{i}번째 줄: 끝이 시작보다 빨라요")
            continue
        folder = OUT / safe(d["과목"]) / safe(d["단원"]) / safe(d["유형"])
        stem = re.sub(r"\s*\[[\w-]{11}\]$", "", src.stem)
        if d["문제"] and str(d["문제"]) not in stem:
            stem += f"_{d['문제']}"
        dst = folder / f"{safe(stem)} ({hms(a).replace(':', '.')}-{hms(b).replace(':', '.')}).mp4"
        if dst.exists():
            skipped += 1
            continue
        folder.mkdir(parents=True, exist_ok=True)
        print("  자르는 중:", dst.relative_to(OUT), flush=True)
        tmp = dst.with_name("_작업중.mp4")
        p = subprocess.run([ffmpeg(), "-y", "-loglevel", "error", "-ss", str(a), "-i", str(src), "-t", str(b - a),
                            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                            "-c:a", "aac", "-movflags", "+faststart", str(tmp)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        if p.returncode:
            tmp.unlink(missing_ok=True)
            bad.append(f"{i}번째 줄: 자르기 실패 {p.stderr.strip()[-150:]}")
            continue
        tmp.replace(dst)
        made += 1
    print(f"\n끝! 새로 만든 영상 {made}개, 이미 있던 것 {skipped}개. '결과' 폴더를 보세요.")
    if bad:
        print("\n확인이 필요한 줄:\n  " + "\n  ".join(bad))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    try:
        {"analyze": cmd_analyze, "cut": cmd_cut}[sys.argv[1] if len(sys.argv) > 1 else "analyze"]()
    except Stop as e:
        print("\n!", e)
        sys.exit(1)
