#!/usr/bin/env python3
"""LITERA newsletter: once a week a fixed frame is filled from open sources and written to letter/data/ (the site reads it,
and letter/send.py mails it).
  the week's picture   an open-access (CC0) painting from a museum's collection API (the Art Institute of Chicago, then
                       Cleveland): landscapes and still lifes only, by their titles and subjects
  the week's news      everything the sources in letter/sources.json put out in the week (government press releases) is
                       given a score out of 100 on six counts — subject, reader, timing, scale, interest (the ministry's
                       own view counts), detail — and the highest few are carried: the first six with a sentence or two,
                       written by an open model run inside this job (Ollama) from the release's opening alone and checked
                       (length, banned words, no figure that is not in the release, its words found in the release, its
                       tense); when a check fails, the release's own first sentence is used. The next few as titles.
  dates                what the releases and the city's notices say will happen in the coming three weeks
  a figure             a number from one of the week's titles
  pieces of LITERA     two pieces of the issue, different ones each week (from the site's idx.*.json)
The letter belongs to a week (its Monday's date). It is made on Sunday morning (for those who take it on Sunday) and
kept as it is on Monday; a run started by hand or by a change to this file makes it again.
Nothing here needs a key or an account. python3 letter/make.py [--date YYYY-MM-DD] [--force]
Env: LETTER_OUT (default letter/data), LETTER_FIXTURE (json with feeds/art already fetched: for trying it without a network),
     LETTER_AI=none to skip the model, OLLAMA_MODEL to name one, LETTER_NEW_ART=1 to choose the week's picture again,
     LETTER_EVENT (the job's event: 'schedule' keeps a letter that is already there), LETTER_BASE (the site's address)."""
import os, re, io, sys, json, html, glob, math, time, random, zipfile, hashlib, datetime, urllib.request, urllib.parse, email.utils
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.environ.get('LETTER_OUT', os.path.join(ROOT, 'letter', 'data'))
BASE = os.environ.get('LETTER_BASE', 'https://tyooni1.github.io/Litera/')
FIX = json.load(open(os.environ['LETTER_FIXTURE'], encoding='utf-8')) if os.environ.get('LETTER_FIXTURE') else None
KST = datetime.timezone(datetime.timedelta(hours=9))
LOG = []
def log(*a):
    s = ' '.join(str(x) for x in a); LOG.append(s); print(s, flush=True)

# ------------------------------------------------------------------ small tools
UA = {'User-Agent': 'Mozilla/5.0 (compatible; LITERA-letter/1.0; +%s)' % BASE, 'Accept': '*/*', 'Accept-Language': 'ko,en;q=0.8'}
def fetch(url, timeout=40, limit=4_000_000, tries=1, headers=None):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=dict(UA, **(headers or {}))), timeout=timeout) as r:
                return r.read(limit), r.headers.get('Content-Type', '')
        except Exception:
            if k + 1 >= tries: raise
            time.sleep(6)                   # (the ministry's site drops a connection now and then; the next try goes through)
def get_json(url): return json.loads(fetch(url)[0].decode('utf-8'))
def text_of(s):
    s = re.sub(r'(?is)<(script|style)[^>]*>.*?</\1>', ' ', s or '')
    s = html.unescape(re.sub(r'(?s)<[^>]+>', ' ', s))
    return re.sub(r'\s+', ' ', html.unescape(s)).strip()
BANNED = re.compile(r'정치|정당|보수|진보|여당|야당|국회의원')
def week_title(d):                          # '12월 둘째 주 뉴스레터' (by the Monday's date)
    return f"{d.month}월 {['첫', '둘', '셋', '넷', '다섯'][(d.day - 1) // 7]}째 주 뉴스레터"
SPLIT = r'(?<=다\.)\s+|(?<=요\.)\s+|(?<=[?!])\s+'
def sents(t): return [x.strip() for x in re.split(SPLIT, t or '') if x.strip()]
def sentences(t, n=170):                    # the first sentence of a text (two when the first is short); a long one is cut at a word, with an ellipsis
    out = ''
    for s in sents(t):
        if out and len(out) + len(s) + 1 > n: break
        out = (out + ' ' + s).strip()
        if len(out) >= 60: break
    if len(out) > n: out = out[:n - 1].rsplit(' ', 1)[0].rstrip(' ,·') + '…'
    return out

# ------------------------------------------------------------------ reading the sources
DULL = ['인사', '채용', '입찰', '장관', '차관', '대통령', '국회', '의원', '동정', '면담', '회담', '간담회', '협약', '예산', '감사', '설명자료', '해명', '보도참고', '정정',
        '공고', '개정', '입법', '시행령', '위원회', '회의', '수상', '시상', '표창', '포상', '㈜', '(주)', '주식회사', '종교', '종무', '훈장', '추서', '별세', '입적', '서거',
        '노사', '수사', '고발', '처분', '제재', '적발', '단속']      # appointments, meetings, awards, companies, faith, cases: not for this letter
BOILER = re.compile(r'공공누리|저작물|자유이용|출처표시|문의|담당자|붙임|첨부|보도자료')
TITLED = re.compile(r'장관|차관|대통령|총리|의원|청장|위원장')
def body_of(t):                             # a release's words without the lines every release carries (licence, contacts, attachments)
    t = re.sub(r'\s*\((?:장관|차관|청장|원장|위원장|관장|이사장|사장|대표|회장)[^()]{0,40}\)', '', t or '')      # '(장관 아무개, 이하 문체부)'
    return ' '.join(x for x in sents(t) if not BOILER.search(x))
def parse_feed(raw):
    try: root = ET.fromstring(raw)
    except ET.ParseError:
        root = ET.fromstring(re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', raw.decode('utf-8', 'replace')).encode('utf-8'))
    items = []
    for it in root.iter():
        tag = it.tag.split('}')[-1]
        if tag not in ('item', 'entry'): continue
        f = {}
        for c in it:
            k = c.tag.split('}')[-1]
            if k == 'link' and not (c.text or '').strip(): f.setdefault('link', c.get('href') or '')
            else: f.setdefault(k, (c.text or '').strip())
        when = None
        for k in ('pubDate', 'date', 'published', 'updated'):
            v = f.get(k)
            if not v: continue
            try: when = email.utils.parsedate_to_datetime(v)
            except Exception:
                m = re.search(r'(\d{4})[-./](\d{1,2})[-./](\d{1,2})', v)
                if m: when = datetime.datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)), tzinfo=KST)
            if when: break
        if when is not None and when.tzinfo is None: when = when.replace(tzinfo=KST)
        url = re.sub(r'^http://(www\.mcst\.go\.kr)', r'https://\1', (f.get('link') or '').strip())
        desc = body_of(re.sub(r'EMPTY_CLOB\(\)', '', text_of(f.get('description') or f.get('summary') or f.get('content') or '')))
        items.append(dict(t=re.sub(r'\s+', ' ', text_of(f.get('title', ''))), cat=text_of(f.get('category', '')), url=url, desc=desc,
                          when=when.astimezone(KST).date() if when else None, views=None))
    return [i for i in items if i['t'] and i['url'].startswith('http')]
def hwpx_paras(raw):                        # the paragraphs of a .hwpx file (a zip of XML): (inside a table?, text), in order
    z = zipfile.ZipFile(io.BytesIO(raw)); out = []
    def walk(el, tbl):
        for c in el:
            tag = c.tag.split('}')[-1]
            if tag == 'p':
                t = ''.join(''.join(x.itertext()) for r in c if r.tag.split('}')[-1] == 'run' for x in r if x.tag.split('}')[-1] == 't')
                t = re.sub(r'\s+', ' ', t).strip()
                if t: out.append((tbl, t))
            walk(c, tbl or tag == 'tbl')
    for n in sorted(x for x in z.namelist() if re.match(r'Contents/section\d+\.xml$', x)):
        if z.getinfo(n).file_size < 30_000_000: walk(ET.fromstring(z.read(n)), False)
    return out
def release_body(paras):                    # the sentences of the release itself: the paragraphs outside the tables (the head of a release is a table)
    body = [t for tbl, t in paras if not tbl and len(t) >= 30]
    if sum(map(len, body)) < 200: body = [t for tbl, t in paras if len(t) >= 30]
    body = [re.sub(r'^[\s□○ㅇ◦▲△■◆◇▷▶\-–·*※]+', '', t) for t in body if not re.search(r'[은는]\s*[“"]', t[:60])]      # (not what an official is quoted as saying)
    return body_of(' '.join(t for t in body if re.search(r'다\.', t)))[:2400]
MCST, MSIT = 'https://www.mcst.go.kr', 'https://www.msit.go.kr'
def kogl(s):                                # the KOGL type a page shows (0–4), or None
    m = re.search(r'공공누리\s*제?\s*(\d)\s*유형', s); return int(m.group(1)) if m else None
def release(i):                             # -> (licence type or None, the release's words): the page carries the mark, the attached .hwpx the words
    url = i['url']
    try: s = fetch(url, limit=1_500_000, tries=3)[0].decode('utf-8', 'replace')
    except Exception as e: log('  page failed:', url[-12:], repr(e)[:100]); return None, ''
    if url.startswith(MCST):
        m = re.search(r'(?s)open-nuri-type.{0,600}?공공누리\s*(\d)\s*유형', s); lic = int(m.group(1)) if m else None
        m = re.search(r"file_download\('([^']+\.hwpx)',\s*'([^']+)',\s*'([^']*)'\)", s, re.I)
        f = m and f'{MCST}/servlets/eduport/front/upload/UplDownloadFile?pFileName={m.group(1)}&pRealName={urllib.parse.quote(m.group(2))}&pPath={urllib.parse.quote(m.group(3))}'
    else:
        lic = kogl(s); m = re.search(r"fn_download\('(\d+)',\s*'(\d+)',\s*'hwpx'\)", s)
        f = m and f'{MSIT}/ssm/file/fileDown.do?atchFileNo={m.group(1)}&fileOrd={m.group(2)}'
    if not f: log('  no .hwpx on the page:', url[-12:]); return lic, ''
    time.sleep(2)
    try:
        paras = hwpx_paras(fetch(f, limit=80_000_000, timeout=120, tries=3, headers={'Referer': url})[0]); body = release_body(paras)
        log(f'  release {url[-12:]}: licence type {lic}, {len(paras)} paragraphs, {len(body)} letters'); return lic, body
    except Exception as e: log('  file failed:', url[-12:], repr(e)[:120]); return lic, ''
def mcst_list(src, pages):                  # the ministry's own list: every release of the last weeks, with the day and how often it was opened
    rows = []
    for pg in range(1, pages + 1):
        if pg > 1: time.sleep(3)
        try: s = fetch(f"{src['list']}?pCurrentPage={pg}", limit=1_500_000, tries=4)[0].decode('utf-8', 'replace')
        except Exception as e: log('  list page failed:', pg, repr(e)[:100]); continue
        for r in re.findall(r'(?s)<tr.*?</tr>', s):
            m = re.search(r'pSeq=(\d+)"\s+title="([^"]+)"', r); d = re.search(r'(\d{4})\.(\d{2})\.(\d{2})\.', r); v = re.search(r'조회수">\s*([\d,]+)', r)
            if not (m and d): continue
            rows.append(dict(t=re.sub(r'\s+', ' ', html.unescape(m.group(2))).strip(), cat='', desc='', views=int(v.group(1).replace(',', '')) if v else None,
                             url=f'{MCST}/web/s_notice/press/pressView.jsp?pMenuCD=0302000000&pSeq={m.group(1)}', when=datetime.date(int(d.group(1)), int(d.group(2)), int(d.group(3)))))
    return rows
def gather(today):                          # everything the sources put out lately: [{t, cat, url, desc, when, views, src, kind}]
    srcs = (FIX.get('sources') if FIX else None) or json.load(open(os.path.join(ROOT, 'letter', 'sources.json'), encoding='utf-8'))['feeds']
    pool = []
    for f in srcs:
        kind = f.get('kind', 'feed'); items = []
        try:
            raw = FIX['feeds'][f['feed']].encode('utf-8') if FIX else fetch(f['feed'], tries=4)[0]
            items = parse_feed(raw)
        except Exception as e: log('feed failed:', f['name'], repr(e)[:160])
        if kind == 'mcst' and not FIX:
            cats = {re.search(r'pSeq=(\d+)', i['url']).group(1): i['cat'] for i in items if 'pSeq=' in i['url']}
            rows = mcst_list(f, f.get('pages', 3))
            for r in rows: r['cat'] = cats.get(re.search(r'pSeq=(\d+)', r['url']).group(1), '')
            if rows: items = rows
        log('source', f['name'], len(items), 'items')
        for i in items: i['src'] = f['name']; i['kind'] = kind
        pool += items
    seen = set(); out = []
    for i in pool:
        if i['url'] in seen or i['when'] is None or not (0 <= (today - i['when']).days <= 21): continue
        seen.add(i['url']); out.append(i)
    return out

# ------------------------------------------------------------------ what a release says will happen, and when
def _day(y, m, d):
    try: return datetime.date(y, m, d)
    except ValueError: return None
def event_dates(text, today):               # -> (start, end) of the first date or span of dates in the text, or None
    t = text or ''; Y = today.year
    def near(m, d, base=None):              # a month and a day without a year: the one nearest today (or after the start of the span)
        c = [x for x in (_day(Y - 1, m, d), _day(Y, m, d), _day(Y + 1, m, d)) if x]
        if base: c = [x for x in c if x >= base] or c
        return min(c, key=lambda x: abs((x - (base or today)).days)) if c else None
    pats = [
        (r"(?:(20\d\d)|['’](\d\d))\.\s?(\d{1,2})\.\s?(\d{1,2})\.?(?:\([^)]{1,3}\))?\s?[~∼～–-]\s?(?:(?:(20\d\d)|['’](\d\d))\.\s?)?(?:(\d{1,2})\.\s?)?(\d{1,2})\.?", 'ymd'),
        (r"(?:(20\d\d)|['’](\d\d))\.\s?(\d{1,2})\.\s?(\d{1,2})\.?", 'ymd1'),
        (r'(\d{1,2})월\s?(\d{1,2})일(?:\([^)]{1,3}\))?(?:부터|에서)?\s?[~∼～–-]?\s?(?:(\d{1,2})월\s?)?(\d{1,2})일(?:\([^)]{1,3}\))?\s?까지', 'kr2'),
        (r'(\d{1,2})월\s?(\d{1,2})일', 'kr1'),
        (r'(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.(?:\([^)]{1,3}\))?\s?[~∼～–-]\s?(?:(\d{1,2})\.\s?)?(\d{1,2})\.', 'md2'),
        (r'(?<![\d.])(\d{1,2})\.\s(\d{1,2})\.(?!\d)', 'md1'),
    ]
    best = None
    for pat, kind in pats:
        m = re.search(pat, t)
        if not m: continue
        g = m.groups(); a = b = None
        try:
            if kind in ('ymd', 'ymd1'):
                y = int(g[0]) if g[0] else 2000 + int(g[1]); a = _day(y, int(g[2]), int(g[3])); b = a
                if kind == 'ymd' and a:
                    y2 = int(g[4]) if g[4] else (2000 + int(g[5]) if g[5] else y); m2 = int(g[6]) if g[6] else a.month; b = _day(y2, m2, int(g[7])) or a
            elif kind == 'kr2': a = near(int(g[0]), int(g[1])); b = a and (near(int(g[2]) if g[2] else a.month, int(g[3]), a) or a)
            elif kind == 'kr1': a = b = near(int(g[0]), int(g[1]))
            elif kind == 'md2': a = near(int(g[0]), int(g[1])); b = a and (near(int(g[2]) if g[2] else a.month, int(g[3]), a) or a)
            else: a = b = near(int(g[0]), int(g[1]))
        except (ValueError, TypeError): a = None
        if a and b and b >= a and (b - a).days <= 200 and (best is None or m.start() < best[0]): best = (m.start(), a, b)
    return (best[1], best[2]) if best else None
def when_ko(a, b):                          # '12. 2.–6.', '12. 28.–1. 3.', '12. 7.'
    if a == b: return f'{a.month}. {a.day}.'
    return f'{a.month}. {a.day}.–{b.day}.' if a.month == b.month and a.year == b.year else f'{a.month}. {a.day}.–{b.month}. {b.day}.'

# ------------------------------------------------------------------ how much a release matters to this letter: six counts, 100 in all
TOPIC = [(13, ['문학', '도서', '독서', '작가', '출판', '도서관', '한글', '국어', '번역', '글쓰기', '시인', '소설']),
         (12, ['미술', '전시', '박물관', '미술관', '공연', '음악', '영화', '연극', '무용', '웹툰', '만화', '애니메이션', '게임', '콘텐츠', '디자인', '사진', '예술']),
         (10, ['문화유산', '국가유산', '전통', '역사', '민화', '한복', '케이-컬처', '한류']),
         (10, ['인공지능', 'AI', '과학', '우주', '로봇', '양자', '바이오', '기후', '소프트웨어', '디지털', '데이터', '연구', '기술', '로켓', '발사', '위성', '탐사', '노벨', '천문', '화석', '유전자']),
         (6, ['축제', '체육', '스포츠', '관광', '여행', '문화'])]
READER = [(7, ['청소년', '학생', '고등학생', '중고생', '학교', '교실', '청년', '대학생', '진로', '교육', '수업']),
          (5, ['무료', '누구나', '참가', '참여', '신청', '공모', '모집', '체험', '관람', '대회', '공개']),
          (3, ['도서관', '박물관', '미술관', '축제', '페스티벌', '전시', '도서전'])]
SCALE = [(4, ['전국', '세계', '국제', '글로벌', '해외', '아시아', '유럽', '월드']), (3, ['최초', '첫', '최대', '역대', '돌파', '신기록'])]
FIGURE = r'\d[\d,.]*\s?(?:만|억|조)?\s?(?:여\s?)?(?:명|원|개국|개소|개|곳|편|건|종|권|점|%|배|위)'
def has(text, words): return any(w in text for w in words)
def score1(i, today, vpd_rank):             # from the title, the day and the view count
    x = i['t'] + ' ' + i['cat']
    topic = min(25, sum(w for w, ws in TOPIC if has(x, ws)))
    reader = min(15, sum(w for w, ws in READER if has(x, ws)))
    age = (today - i['when']).days
    timing = round(12 * max(0.0, 1 - age / 9))
    scale = min(10, sum(w for w, ws in SCALE if has(x, ws)) + (3 if re.search(FIGURE, i['t']) else 0))
    interest = round(20 * vpd_rank) if vpd_rank is not None else 8
    return dict(topic=topic, reader=reader, timing=timing, scale=scale, interest=interest, detail=0)
def score2(i, today):                       # once the release has been read: is the thing still ahead, and how much is said
    sc = i['sc']; lead = ' '.join(sents(i.get('body', ''))[:2])
    ev = event_dates(i['t'], today) or event_dates(lead, today)
    if ev:
        a, b = ev; i['ev'] = ev
        if a >= today and (a - today).days <= 14: sc['timing'] = min(20, sc['timing'] + 8)
        elif a < today <= b: sc['timing'] = min(20, sc['timing'] + 6)
        elif b < today: sc['timing'] = max(0, sc['timing'] - 4)
    sc['detail'] = (4 if len(i.get('body', '')) >= 300 else 0) + (2 if ev else 0) + (2 if re.search(r'에서\s', lead) else 0) + (2 if re.search(FIGURE, lead) else 0)
def total(i): return sum(i['sc'].values())
def grams(t): w = re.sub(r'[^가-힣A-Za-z0-9]', '', t); return {w[k:k + 2] for k in range(len(w) - 1)}
def alike(a, b):
    x, y = grams(a), grams(b); return len(x & y) / max(1, min(len(x), len(y))) >= 0.5
def rank(pool, today):                      # -> the releases in order of their score, the ones not for this letter left out
    c = [i for i in pool if i['kind'] != 'titles' and (today - i['when']).days <= 9 and not BANNED.search(i['t']) and not has(i['t'] + ' ' + i['cat'], DULL)]
    viewed = sorted(i['views'] / ((today - i['when']).days + 0.7) for i in c if i['views'] is not None)
    for i in c:
        r = None
        if i['views'] is not None and len(viewed) > 1:
            v = i['views'] / ((today - i['when']).days + 0.7); r = sum(1 for x in viewed if x <= v) / len(viewed)
        i['sc'] = score1(i, today, r)
    c.sort(key=lambda i: (-total(i), -i['when'].toordinal()))
    return c

# ------------------------------------------------------------------ the open model (Ollama, inside the job): a release's opening -> a sentence or two
SYSTEM = ("너는 고등학생이 만드는 잡지 '리테라'의 뉴스레터를 돕는다. 아래는 보도자료의 첫머리다. 이것이 알리는 일이 무엇인지 {n}, {c}자 이내로 쓴다. "
          "'~습니다'로 끝낸다. 보도자료에 적힌 낱말을 써서 쓰고, 보도자료에 없는 사실, 숫자, 평가, 전망, 인사말을 더하지 않는다. "
          "때도 보도자료를 따른다: '개최한다'처럼 앞으로 할 일이면 '개최합니다', '개최했다'처럼 이미 한 일이면 '개최했습니다'로 쓴다. "
          "행사나 사업의 이름, 날짜, 장소는 보도자료에 적힌 대로 쓴다. 사람 이름과 직함, 회사 이름은 쓰지 않는다. {m}")
def ollama_model():
    if os.environ.get('LETTER_AI') == 'none' or FIX and not FIX.get('ai'): return None
    try:
        tags = json.loads(urllib.request.urlopen('http://127.0.0.1:11434/api/tags', timeout=5).read())
        names = [m['name'] for m in tags.get('models', [])]
        want = os.environ.get('OLLAMA_MODEL')
        return want if want in names else (names[0] if names else None)
    except Exception as e:
        log('no model:', repr(e)[:100]); return None
def ask(model, source, title, two):
    sysm = SYSTEM.format(n='두 문장' if two else '한 문장', c=170 if two else 90,
                         m='첫 문장은 무슨 일인지, 둘째 문장은 그 내용 가운데 하나를 쓴다. 문장 둘만 쓴다.' if two else '문장 하나만 쓴다.')
    body = json.dumps(dict(model=model, stream=False, options=dict(temperature=0, num_predict=220 if two else 140),
                           messages=[dict(role='system', content=sysm), dict(role='user', content=f'제목: {title}\n보도자료: {source[:1800]}')])).encode('utf-8')
    r = urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:11434/api/chat', data=body, headers={'Content-Type': 'application/json'}), timeout=420)
    return json.loads(r.read())['message']['content']
def chat(model, sysm, user, n):
    body = json.dumps(dict(model=model, stream=False, options=dict(temperature=0, num_predict=n),
                           messages=[dict(role='system', content=sysm), dict(role='user', content=user)])).encode('utf-8')
    r = urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:11434/api/chat', data=body, headers={'Content-Type': 'application/json'}), timeout=420)
    return json.loads(r.read())['message']['content']
PAST = r'(?:[했었았였됐렸혔졌왔냈났섰겼꿨췄]|하였|되었)'
def good_sentence(s, source, first=True):   # -> (the sentence, None) or (None, why not)
    if not (20 <= len(s) <= 130): return None, f'length {len(s)}'
    if not re.search(r'다[.!]?$', s): return None, 'not a sentence'
    if BANNED.search(s) or BOILER.search(s) or TITLED.search(s): return None, 'a word the letter does not use'
    if re.search(r'[A-Za-z]{12,}|[一-鿿]{3,}|[぀-ヿ]', s): return None, 'not Korean'
    src = re.sub(r'[\s,]', '', source)
    for n in re.findall(r'\d[\d,]*', s):
        if n.replace(',', '') not in src: return None, f'a figure the release does not have ({n})'
    words = re.findall(r'[가-힣]{2,}', s); g = [w[k:k + 2] for w in words for k in range(len(w) - 1)]
    share = sum(x in src for x in g) / len(g) if g else 0
    if share < 0.72: return None, f'only {share:.0%} of its words are the release\'s'
    lead = (sents(source) or [''])[0]       # the release's first sentence says whether the thing has happened yet
    if first and re.search(PAST + r'습니다[.!]?$', s) and not re.search(PAST + r'다\.?$', lead): return None, 'says it has happened; the release says it will'
    return (s if s.endswith(('.', '!')) else s + '.'), None
def good_summary(s, source, two=False):     # one sentence, or two when two were asked for (a second that fails is dropped)
    s = re.sub(r'\s+', ' ', re.sub(r'(?s)<think>.*?</think>', '', s or '')).strip().strip('"“”\'')
    s = re.sub(r'^(요약|요약문)\s*[:：]\s*', '', s)
    parts = sents(s)
    if not parts: return None, 'nothing'
    if len(parts) > (2 if two else 1): return None, 'more sentences than asked'
    a, why = good_sentence(parts[0], source)
    if not a: return None, why
    if len(parts) == 2:
        b, _ = good_sentence(parts[1], source, first=False)
        if b: a += ' ' + b
    return a, None

# ------------------------------------------------------------------ the week's picture
SUBJECTS = ['landscape', 'still life', 'flowers', 'seascape', 'garden', 'mountains', 'river', 'trees', 'snow', 'harbor',
            'clouds', 'village', 'orchard', 'waves', 'autumn', 'spring', 'forest', 'lake', 'coast', 'meadow']
WANT = re.compile(r'landscape|view|river|mountain|seascape|\bsea\b|harbou?r|flowers|still life|garden|trees|forest|lake|snow|autumn|spring|winter|summer|'
                  r'clouds|coast|valley|field|meadow|bridge|village|waves|orchard|sunset|sunrise|morning|evening|haystack|poppies|irises|water lil', re.I)
NOT_TAG = re.compile(r'nud|death|dead|crucifi|suffering|violence|battle|corpse|erotic|portrait|\bmen\b|women|boys|girls|human|figure|saint|christ|virgin|angel|\bwar\b|skull|religio|myth', re.I)
NOT_TITLE = re.compile(r'nude|bather|venus|crucifix|martyr|death|dead|battle|portrait|saint|madonna|christ|\bwar\b|woman|women|\bman\b|\bmen\b|girl|boy|lady|'
                       r'mother|child|king|queen|emperor|soldier|reverse|verso|recto|calligraphy|fragment|study for|sketch', re.I)
def year_ko(d):                             # '1836' -> '1836년', 'c. 1782–1783' and 'c. 1643–c. 1645' -> '1782–1783년 무렵'
    d = (d or '').strip(); core = re.sub(r'\b(c\.|circa|about)\s*', '', d, flags=re.I).strip()
    m = re.fullmatch(r'(\d{3,4})(?:\s*[–/-]\s*(\d{2,4}))?', core)
    if not m: return d
    return m.group(1) + ('–' + m.group(2) if m.group(2) else '') + '년' + (' 무렵' if core != d else '')
MEDIUM = [(r'oil on canvas', '캔버스에 유채'), (r'oil on (?:wood |oak |poplar )?panel|oil on wood', '패널에 유채'), (r'oil on copper', '동판에 유채'), (r'oil on paper', '종이에 유채'),
          (r'tempera on (?:wood )?panel', '패널에 템페라'), (r'watercolor', '수채'), (r'pastel', '파스텔'), (r'ink and colou?r on silk', '비단에 먹과 채색'),
          (r'ink and colou?r on paper', '종이에 먹과 채색'), (r'ink on paper', '종이에 먹'), (r'ink on silk', '비단에 먹')]
PLACE = {'france': '프랑스', 'netherlands': '네덜란드', 'holland': '네덜란드', 'united states': '미국', 'america': '미국', 'italy': '이탈리아', 'england': '영국',
         'united kingdom': '영국', 'germany': '독일', 'spain': '스페인', 'japan': '일본', 'china': '중국', 'belgium': '벨기에', 'flanders': '플랑드르',
         'austria': '오스트리아', 'switzerland': '스위스', 'denmark': '덴마크', 'norway': '노르웨이', 'russia': '러시아', 'korea': '한국'}
def facts(medium, place, size):             # what the museum says of the work, in Korean where the words are known
    out = []
    for pat, ko in MEDIUM:
        if re.search(pat, medium or '', re.I): out.append(ko); break
    p = (place or '').lower()
    for en, ko in PLACE.items():
        if en in p: out.append(ko); break
    m = re.search(r'([\d.]+)\s*[×x]\s*([\d.]+)\s*cm', size or '')
    if m: out.append(f'{m.group(1)}×{m.group(2)}cm')
    return ', '.join(out)
AIC_UA = {'AIC-User-Agent': 'LITERA school magazine newsletter (%s)' % BASE}     # the museum asks for this header; without it its images answer 403
def art_aic(week, rnd):                     # the Art Institute of Chicago: public-domain works are CC0
    q = urllib.parse.urlencode({'q': SUBJECTS[week % len(SUBJECTS)], 'limit': 100, 'query[term][is_public_domain]': 'true',
                                'fields': 'id,title,artist_title,date_display,image_id,is_public_domain,artwork_type_title,subject_titles,classification_titles,medium_display,place_of_origin,dimensions'})
    rows = json.loads(fetch('https://api.artic.edu/api/v1/artworks/search?' + q, headers=AIC_UA)[0]).get('data') or []; rnd.shuffle(rows)
    for o in rows:
        tags = ' | '.join((o.get('subject_titles') or []) + (o.get('classification_titles') or []))
        if not o.get('is_public_domain') or not o.get('image_id') or o.get('artwork_type_title') != 'Painting' or not o.get('artist_title'): continue
        if NOT_TITLE.search(o.get('title') or '') or NOT_TAG.search(tags) or not (WANT.search(o.get('title') or '') or WANT.search(tags)): continue
        return dict(src=f"https://www.artic.edu/iiif/2/{o['image_id']}/full/843,/0/default.jpg", head=AIC_UA, title=o['title'], artist=o['artist_title'],
                    date=year_ko(str(o.get('date_display') or '')), credit='시카고 미술관 소장. 퍼블릭 도메인(CC0)', url=f"https://www.artic.edu/artworks/{o['id']}",
                    facts=facts(o.get('medium_display'), o.get('place_of_origin'), o.get('dimensions')))
    return None
def art_cma(week, rnd):                     # the Cleveland Museum of Art's open access (CC0)
    j = get_json('https://openaccess-api.clevelandart.org/api/artworks/?cc0=1&has_image=1&type=Painting&limit=100&q=' + urllib.parse.quote(SUBJECTS[week % len(SUBJECTS)]))
    rows = j.get('data') or []; rnd.shuffle(rows)
    for o in rows:
        web = (o.get('images') or {}).get('web') or {}; im = web.get('url'); title = o.get('title') or ''
        who = re.sub(r'\s*\(.*$', '', (o.get('creators') or [{}])[0].get('description', ''))
        try: ratio = float(web.get('width')) / float(web.get('height'))
        except Exception: ratio = 1.0
        if not im or not who or not WANT.search(title) or NOT_TITLE.search(title) or not (0.6 <= ratio <= 2.0): continue
        return dict(src=im, title=title, artist=who, date=year_ko(str(o.get('creation_date') or '')),
                    credit='클리블랜드 미술관 소장. 퍼블릭 도메인(CC0)', url=o.get('url') or '',
                    facts=facts(o.get('technique'), ' '.join(o.get('culture') or []), o.get('measurements')))
    return None
def gather_art(day, week):
    if FIX:
        a = dict(FIX['art']); raw = open(os.path.join(os.path.dirname(os.environ['LETTER_FIXTURE']), a.pop('file')), 'rb').read()
    else:
        a = raw = None; rnd = random.Random(day.isoformat())
        for f in (art_aic, art_cma):        # (the Metropolitan's search answered 410 Gone when this was written)
            try:
                a = f(week, rnd)
                if not a: log('no picture from', f.__name__); continue
                raw = fetch(a.pop('src'), limit=3_000_000, tries=2, headers=a.pop('head', None))[0]
                if raw[:3] == b'\xff\xd8\xff': break
                log('picture is not a JPEG:', f.__name__); a = raw = None
            except Exception as e: log('picture source failed:', f.__name__, repr(e)[:160]); a = raw = None
        if not a: return None
    os.makedirs(os.path.join(OUT, 'img'), exist_ok=True)
    open(os.path.join(OUT, 'img', f'{day.isoformat()}.jpg'), 'wb').write(raw)
    a['img'] = f'img/{day.isoformat()}.jpg'; a.pop('src', None); a.pop('head', None); return a

# ------------------------------------------------------------------ pieces of LITERA, different ones each week
# ------------------------------------------------------------------ the week's news in the papers
# The papers' feeds are read to see what several of them wrote about in the week: how many papers, on how many days.
# That count is the measure of weight. Nothing of an article goes into the letter: a topic is given in the letter's own
# short line (made of the words the headlines share) and by links to the papers' own pages.
NEWS_OUT = re.compile('|'.join([
    r'국회|의원|정당|민주당|국민의힘|혁신당|개혁신당|정의당|진보당|여야|총선|대선|선거|공천|탄핵|특검|청문회|대통령실|총리|장관 후보|내각|개헌|계엄',
    r'검찰|경찰|구속|기소|재판|판결|선고|혐의|수사|체포|압수|고소|고발|징역|벌금|살인|살해|성폭력|성범죄|성추행|성매매|불법 촬영|마약|폭행|학대|사기|횡령|음주운전|숨져|숨진|사망|참사|추락|실종|시신',
    r'전쟁|공습|미사일|포격|북한|김정은|트럼프|시진핑|푸틴|정상회담|제재|관세|휴전|쿠데타|테러|총격|난민',
    r'주가|코스피|코스닥|증시|상장|공모주|부동산|아파트|분양|전세|금리|환율|비트코인|가상자산|실적|영업이익|매출|투자 유치|인수|합병',
    r'열애|결혼|이혼|임신|출산|득남|득녀|다이어트|컴백|데뷔|아이돌|걸그룹|보이그룹|팬미팅|음원|차트|예능|시청률|근황|셀카|화보|공항패션|몸매|성형|논란|해명|사과문|하차|복귀|입대|전역|별세|부고|빈소',
    r'감독 선임|선수|리그|우승|올림픽|월드컵|야구|축구|농구|배구|골프|홈런|득점|이적|FA',
    r'날씨|기온|한파|폭설|폭염|장마|태풍|미세먼지|황사',
    r'음악방송|일침|소신 발언|저격|폭로|심경|스캔들|결별|신임|회장에|취임|선임|임명|내정|추서|훈장|개인정보 유출|행운의|오늘의 운',
    r'할인|특가|출시|이벤트|프로모션|쿠폰|오픈런|신제품|론칭|협찬|맛집|레시피|운세|띠별|별자리|로또|포토|화보|영상\]|인사\]|부고\]|사설|칼럼|기고|오피니언|시론|만평|TV조선|방송 예고']))
HEAD_TAG = re.compile(r'^\s*(?:\[[^\]]{1,14}\]|\([^)]{1,10}\)|<[^>]{1,14}>|【[^】]{1,14}】)\s*|\s*(?:\[[^\]]{1,14}\]|\([^)]{1,10}\))\s*$')
def clean_head(t):
    t = html.unescape(re.sub(r'\s+', ' ', t or '')).strip()
    for _ in range(3): t = HEAD_TAG.sub('', t).strip()
    return t
def clean_url(u):                           # a link without the feed's own tracking words (utm_…)
    u = re.sub(r'(?<=[?&])utm_[a-z_]+=[^&#]*&?', '', u)
    return re.sub(r'[?&]+(?=#|$)', '', u)
def tri(t): return {w[k:k + 3] for w in re.findall(r'[가-힣A-Za-z0-9]+', t) for k in range(len(w) - 2)}
def near(a, b):                             # two headlines on the same thing: many shared letter pairs, and a shared run or two of three letters (a name)
    s = len(a['g'] & b['g']) / max(1, min(len(a['g']), len(b['g'])))
    return s >= 0.36 and len(a['r'] & b['r']) >= 2
def press(today):                           # the week's headlines that may go into a count: [{t, url, when, paper, sec}]
    feeds = (FIX.get('press') if FIX else None)
    if feeds is None: feeds = json.load(open(os.path.join(ROOT, 'letter', 'sources.json'), encoding='utf-8')).get('press') or []
    items, seen, papers = [], set(), set()
    for f in feeds:
        try:
            raw = FIX['feeds'][f['feed']].encode('utf-8') if FIX else fetch(f['feed'], timeout=25, tries=2)[0]
            got = parse_feed(raw)
        except Exception as e: log('paper failed:', f['name'], f.get('sec', ''), repr(e)[:120]); continue
        n = 0; undated = bool(got) and all(i['when'] is None for i in got) and len(got) <= 60
        for i in got:
            t = clean_head(i['t'])
            when = i['when'] or (today if undated else None)         # (a feed without days holds the last day or two)
            if when is None or not (0 <= (today - when).days <= 7) or i['url'] in seen or len(t) < 8: continue
            if NEWS_OUT.search(t) or BANNED.search(t) or TITLED.search(t): continue
            seen.add(i['url']); n += 1
            items.append(dict(t=t, url=clean_url(i['url']), when=when, paper=f['name'], sec=f.get('sec', ''), g=grams(t), r=tri(t)))
        if n: papers.add(f['name'])
        log('paper', f['name'], f.get('sec', ''), n, 'of', len(got))
    return items, len(papers)
def clusters(items):                        # the headlines in groups, each on one thing; kept when two papers or more are in it
    cs = []
    for i in sorted(items, key=lambda i: (i['when'], i['url'])):
        best = None
        for c in cs:
            k = sum(near(i, j) for j in c)
            if k and k * 2 >= len(c) and (best is None or k > best[0]): best = (k, c)
        if best: best[1].append(i)
        else: cs.append([i])
    return [c for c in cs if len({j['paper'] for j in c}) >= 2]
PNAMES = dict(interest='보도', lasting='지속', topic='주제', reader='독자', timing='시의')
def press_score(c, today):
    x = ' '.join(j['t'] for j in c); n = len({j['paper'] for j in c}); days = len({j['when'] for j in c})
    m = [w for w, ws in TOPIC if has(x, ws)]
    return dict(interest=min(35, 7 * n), lasting=min(10, 5 * (days - 1)), topic=min(25, round(max(m) * 1.6) + 2 * (len(m) - 1)) if m else 0,
                reader=min(15, sum(w for w, ws in READER if has(x, ws))), timing=round(15 * max(0.0, 1 - (today - max(j['when'] for j in c)).days / 7)))
PRESS_SYS = ("너는 고등학생이 만드는 잡지 '리테라'의 뉴스레터를 돕는다. 아래는 같은 일을 다룬 여러 신문의 기사 제목이다. 제목들이 함께 전하는 사실 하나를 "
             "한 문장, 60자 이내로 쓴다. '~습니다'로 끝낸다. 제목에 있는 낱말만 쓰고, 제목에 없는 사실, 숫자, 평가를 더하지 않는다. "
             "제목 하나를 골라 그 제목이 전하는 사실만 쓰고, 여러 제목의 내용을 섞지 않는다. '오늘', '내일', '내달'처럼 기사를 쓴 날을 기준으로 한 말은 쓰지 않는다. "
             "따옴표, 말줄임표, 물음표, 사람의 직함을 쓰지 않는다. 짧게, 문장 하나만 쓴다.")
REL_DAY = re.compile(r'오늘|내일|모레|어제|그제|금일|익일|내달|다음 ?달|이달|이번 ?주|다음 ?주|지난 ?주|내주|올해|내년|작년|지난해')
PLAIN = re.compile(r'(?:모입|모였|모여|모인|맺어|맺었|맺습|쌓아|만든|만들|열려|마련|선보|소개|이어|담은|담았|나온|나왔|펼쳐|펼칩|꾸며|찾아|돌아|이끌|오른|올린|내놓|등과|등에|등은|등도|수상|선정|개최|개막|폐막|발표|공개|출간|출판|체결|참여|참가|진행|예정|결정|지정|확정|시작|마무리|올랐|올라|차지|뽑혔|받았|받습|열립|열렸|열리|나섰|나서|맡았|됩니|됐습|되었|했습|하였|합니|입니|있습|였습|이번|올해|내달|다음|함께|각각|모두|통해|위해|대한|대해|관련|가운데|그리고|또한|한편|등이|등을|등의|에서|으로|이며|이고|밝혔|전했|알려|따르|새로|처음|최초)')
ROLEW = re.compile(r'(?:작가|감독|소설가|시인|화가|배우|영화|소설|전시|공연|책|미국|한국|일본|중국|영국|프랑스|독일|이탈리아)(?:[은는이가을를의와과도로]|에게|에서|으로)?$')      # plain words for who or what, whole
HANJA = {'美': '미국', '韓': '한국', '日': '일본', '中': '중국', '英': '영국', '佛': '프랑스', '獨': '독일', '伊': '이탈리아', '北': '북한', '百': '백화점', '國': '국', '展': '전', '號': '호', '前': '전', '故': '고', '對': '대', '新': '신', '軍': '군', '與': '여', '野': '야'}
def plainhead(t): return re.sub(r'[\s,]', '', ''.join(HANJA.get(c, c) for c in re.sub(r'(\d)國', r'\1개국', t)))
ODD = re.compile(r'등과 함께|하게 됩니다|하게 되었습니다|것으로 보입니다|것으로 알려졌습니다|라고 합니다')
NOT_SUBJ = {'소설가', '작가', '화가', '평론가', '예술가', '음악가', '전문가', '만화가', '건축가', '번역가', '사진가', '무용가', '안무가', '작곡가', '국가', '평가', '추가', '증가', '휴가', '여가', '물가', '대가', '누군가'}
def has_subject(s): return any(w.strip('‘’“”()') not in NOT_SUBJ for w in re.findall(r'(\S*[가-힣)’”\d][은는이가])\s', s))     # a word with a subject's ending (not a word that just ends so)
JOSA = re.compile(r'(?:으로|에서|에게|까지|부터|이라는|라는|이다|은|는|이|가|을|를|의|에|와|과|도|로|만)$')
def press_words(c):                         # the words two papers or more put in their headlines, in the order of the first headline
    per = {}
    for j in c:
        for w in set(re.findall(r'[가-힣A-Za-z0-9]{2,}', j['t'])):
            w = JOSA.sub('', w) if len(w) > 2 else w
            if len(w) >= 2: per.setdefault(w, set()).add(j['paper'])
    keep = [w for w, ps in per.items() if len(ps) >= 2 and not re.search(r'^(?:번째|위해|통해|대한|관련)$|^.{1,2}[다요까]$', w)]
    first = ' '.join(j['t'] for j in c)
    keep.sort(key=lambda w: first.find(w)); out = []
    for w in keep:
        if not any(w in o or o in w for o in out): out.append(w)
    return out[:5]
def press_line(model, c):                   # -> (the letter's own line for the topic, was it the model's?)
    heads = []
    for j in c:
        if j['paper'] not in {h[0] for h in heads}: heads.append((j['paper'], j['t']))
    src = ' '.join(t for _, t in heads); why = ''; got = ''
    if model:
        try:
            got = ''; got = chat(model, PRESS_SYS, '\n'.join('- ' + t for _, t in heads[:4]), 200)
            s = re.sub(r'\s+', ' ', re.sub(r'(?s)<think>.*?</think>', '', got or '')).strip().strip('"“”\'‘’')
            flat = plainhead(src)
            ws = [w for w in re.findall(r'[가-힣]{2,}|[A-Za-z]{2,}', s) if not PLAIN.match(w) and not ROLEW.match(w)]
            strange = min(([w for w in ws if w[:2] not in plainhead(t)] for _, t in heads), key=len)      # the words no single headline has (a line that mixes headlines is not used)
            if not (14 <= len(s) <= 80) or len(sents(s)) != 1: why = f'length {len(s)}'
            elif not re.search(r'니다\.?$', s): why = 'not a sentence'
            elif BANNED.search(s) or TITLED.search(s) or NEWS_OUT.search(s) or re.search(r'[?…"“”]|[A-Za-z]{14,}|[一-鿿]{3,}', s): why = 'a word or mark the letter does not use'
            elif any(n.replace(',', '') not in flat for n in re.findall(r'\d[\d,]*', s)): why = 'a figure the headlines do not have'
            elif strange: why = 'words no one headline has: ' + ' '.join(strange[:4])
            elif REL_DAY.search(s): why = 'a day counted from the article\'s own'
            elif ODD.search(s) or not has_subject(s): why = 'no clear subject'      # ('…등과 함께 …수상하게 됩니다': who?)
            elif any(len(grams(s) & grams(t)) / max(1, len(grams(t))) > 0.92 for _, t in heads): why = 'a headline as it stands'
            else: return (s if s.endswith('.') else s + '.'), True
        except Exception as e: why = 'the model failed: ' + repr(e)[:100]
        log('  line not used:', heads[0][1][:30], '|', why, '|', re.sub(r'\s+', ' ', got or '')[:110])
    return ' · '.join(press_words(c)), False
def press_news(today, model, n=7):
    items, papers = press(today)
    if not items: return [], 0, 0
    cs = clusters(items); log('headlines', len(items), 'from', papers, 'papers | topics two or more wrote of:', len(cs))
    for c in cs: c[0]['sc'] = press_score(c, today)
    cs = [c for c in cs if c[0]['sc']['topic'] > 0 or len({j['paper'] for j in c}) >= 4]
    cs.sort(key=lambda c: (-sum(c[0]['sc'].values()), -max(j['when'] for j in c).toordinal()))
    out = []
    for c in cs:
        if len(out) >= n: break
        links, got = [], set()
        for j in sorted(c, key=lambda j: (-j['when'].toordinal(), j['paper'])):
            if j['paper'] not in got: got.add(j['paper']); links.append(dict(p=j['paper'], u=j['url']))
        line, ai = press_line(model, c)
        if not line: continue
        sc = c[0]['sc']; log(f"  {sum(sc.values()):3d}  " + ' '.join(f'{PNAMES[k]} {v}' for k, v in sc.items()) + f' | {len(got)}곳 | {line[:50]}')
        out.append(dict(line=line, ai=ai, n=len(got), d=max(j['when'] for j in c).isoformat(), links=links[:4], sc=dict(sc, total=sum(sc.values()))))
    return out, len(cs), papers
def week_book(today):                         # the piece on a book that comes out this week (written ahead; kept in shelf/stock.json)
    try: stock = json.load(open(os.path.join(ROOT, 'shelf', 'stock.json'), encoding='utf-8'))
    except Exception: return None
    due = [e for e in stock if 0 <= (today - datetime.date.fromisoformat(e['at'])).days <= 7]
    if not due: return None
    e = max(due, key=lambda e: e['at'])
    return dict(id=e['id'], t=e['t'], w=e.get('w', ''), q=e.get('q', ''), x=e.get('x', ''), url=BASE + 'shelf/p/?id=' + e['id'])

def gather_picks(week):
    fs = sorted(glob.glob(os.path.join(ROOT, 'idx.*.json')), key=os.path.getmtime)
    if not fs: return []
    idx = sorted(json.load(open(fs[-1], encoding='utf-8')), key=lambda p: hashlib.sha256(p['id'].encode()).hexdigest())
    pic = [p for p in idx if p.get('p')]; rest = [p for p in idx if not p.get('p')] or idx
    out = [pic[week % len(pic)]] if pic else []
    out.append(rest[week % len(rest)])
    return [dict(id=p['id'], t=p['t'], x=p['x'], an=p.get('an', ''), **({'p': p['p']} if p.get('p') else {})) for p in out]

# ------------------------------------------------------------------ the letter
NAMES = dict(topic='주제', reader='독자', timing='시의', scale='규모', interest='관심도', detail='구체성')
def main():
    now = datetime.datetime.now(KST)
    if '--date' in sys.argv: now = datetime.datetime.fromisoformat(sys.argv[sys.argv.index('--date') + 1]).replace(tzinfo=KST)
    today = now.date()
    day = today + datetime.timedelta(days=1) if today.weekday() == 6 else today - datetime.timedelta(days=today.weekday())   # the week's Monday (Sunday's letter is the coming week's)
    week = day.toordinal() // 7
    os.makedirs(OUT, exist_ok=True)
    log('letter for the week of', day, '| made on', today)
    lp = os.path.join(OUT, day.isoformat() + '.json')
    try: old = json.load(open(lp, encoding='utf-8'))
    except Exception: old = {}
    kept = bool(old.get('news') or old.get('press')) and os.environ.get('LETTER_EVENT') == 'schedule' and '--force' not in sys.argv
    if '--need' in sys.argv: return 1 if kept else 0            # (for the job: is there a letter to make?)
    if kept: log('this week\'s letter is already there (made', old.get('made'), '): kept'); return 0

    pool = gather(today); cands = rank(pool, today); model = ollama_model(); log('candidates', len(cands), 'of', len(pool), '| model:', model)
    for n, i in enumerate(cands[:10]):      # the ten highest are read; what they say settles the order
        if FIX or len(i['desc']) >= 80: i['lic'], i['body'] = 1, i['desc']
        else:
            if n: time.sleep(3)
            i['lic'], i['body'] = release(i)
        if i['lic'] not in (0, 1, 2): i['body'] = ''        # no mark, or one that forbids changing the work: the title and the link only
        score2(i, today)
    top = sorted(cands[:10], key=lambda i: (-total(i), -i['when'].toordinal())) + cands[10:]
    chosen = []
    for i in top:                           # not the same thing twice, not one office only
        if any(alike(i['t'], j['t']) for j in chosen): continue
        if sum(j['src'] == i['src'] for j in chosen) >= 5 and len({j['src'] for j in top[:12]}) > 1: continue
        chosen.append(i)
        if len(chosen) >= 12: break
    for i in chosen: log(f"  {total(i):3d}  " + ' '.join(f'{NAMES[k]} {v}' for k, v in i['sc'].items()) + f" | {i['src']} | {i['t'][:44]}")
    rows, by_ai, lics = [], 0, set()
    for n, i in enumerate(chosen[:6]):
        source = i.get('body', ''); s = None; ai = False; two = n < 2
        if model and len(source) >= 80:
            lead = ' '.join(sents(source)[:4 if two else 2])[:900]; got = why = ''
            try: got = ask(model, lead, i['t'], two); s, why = good_summary(got, lead + ' ' + i['t'], two)      # only the opening: less to get wrong
            except Exception as e: why = 'the model failed: ' + repr(e)[:100]
            if s: by_ai += 1; ai = True
            else: log('  summary not used for:', i['t'][:30], '|', why, *(['|', re.sub(r'\s+', ' ', got)[:240]] if os.environ.get('LETTER_DEBUG') else []))
        if not s:
            s = sentences(source, 230 if two else 170) if len(source) >= 40 else ''
            if s and (BANNED.search(s) or TITLED.search(s)): s = ''
        if i.get('lic') is not None and source: lics.add(i['lic'])
        r = dict(t=i['t'], s=s, ai=ai, src=i['src'], url=i['url'], d=i['when'].isoformat(), sc=dict(i['sc'], total=total(i)))
        if i.get('ev') and i['ev'][1] >= today: r['when'] = when_ko(*i['ev'])
        rows.append(r)
    more = [dict(t=i['t'], src=i['src'], url=i['url'], d=i['when'].isoformat(), sc=dict(i['sc'], total=total(i))) for i in chosen[6:12]]
    # what is ahead: dates the week's titles and openings name, soonest first
    dates = []
    for i in pool:
        if BANNED.search(i['t']) or has(i['t'], DULL): continue
        ev = i.get('ev') or event_dates(i['t'], today)
        if not ev or ev[1] < today or (ev[0] - today).days > 21 or (ev[1] - ev[0]).days > 120: continue
        if any(alike(i['t'], d['t']) for d in dates): continue
        dates.append(dict(when=when_ko(*ev), a=ev[0].isoformat(), t=re.sub(r'\s*\((?:20\d\d|[\'’]\d\d)[^)]*\)\s*$', '', i['t']), src=i['src'], url=i['url']))
    dates.sort(key=lambda d: d['a']); dates = dates[:6]
    # a figure from one of the week's titles
    num = None; size = lambda f: 3 if '조' in f else 2 if '억' in f else 1 if '만' in f else 0
    for i in chosen:                        # the largest in kind (조, 억, 만), the higher release first among equals
        for m in re.finditer(FIGURE, i['t']):
            f = re.sub(r'\s+', ' ', m.group(0)).strip()
            if re.search(r'\d{2,}|만|억|조', f) and (num is None or size(f) > size(num['n'])): num = dict(n=f, t=i['t'], src=i['src'], url=i['url'])

    art = None
    if not FIX and (old.get('art') or {}).get('img') and os.path.exists(os.path.join(OUT, old['art']['img'])) and not os.environ.get('LETTER_NEW_ART'):
        art = dict(old['art'], date=year_ko(old['art'].get('date', ''))); log('kept the picture this week already has')      # (a second run in a week keeps it)
    else:
        try: art = gather_art(day, week)
        except Exception as e: log('picture failed:', repr(e)[:160])
    picks = gather_picks(week)
    news2, topics, papers = [], 0, 0
    try: news2, topics, papers = press_news(today, model)
    except Exception as e: log('papers failed:', repr(e)[:200])
    if not news2 and old.get('press'): news2 = old['press']; log('kept the news the letter already had')
    book = week_book(today) or old.get('book')
    if sum(map(bool, (art, rows or news2, picks))) < sum(map(bool, (old.get('art'), old.get('news') or old.get('press'), old.get('picks') or old.get('pick')))):
        log('kept the earlier letter for this week (this run had less: news', len(rows), ', picture', bool(art), ')')
        open(os.path.join(OUT, 'last-run.txt'), 'w', encoding='utf-8').write('\n'.join(LOG) + '\n'); return 0
    parts = (['그림 1점'] if art else []) + ([f'뉴스 {len(news2)}건'] if news2 else []) + ([f'공공 소식 {len(rows) + len(more)}건'] if rows else []) + ([f'일정 {len(dates)}건'] if dates else []) + (['책 1권'] if book else []) + ([f'리테라 글 {len(picks)}편'] if picks else [])
    if not parts: log('nothing to send'); return 1
    srcs = sorted({r['src'] for r in rows + more + dates})
    fine = []
    if news2:
        fine.append(f'뉴스는 한 주 동안 신문·통신 {papers}곳의 문화·과학 면에서 두 곳 이상이 함께 다룬 일' + (f' {topics}건' if topics else '') + ' 가운데, 다룬 곳의 수·이어진 날수·주제·독자·시의로 100점 만점의 점수를 매겨 골랐습니다. '
                    '기사 내용은 싣지 않고, 각 신문의 기사로 가는 링크만 둡니다.')
        if any(x.get('ai') for x in news2): fine.append(f'뉴스 항목의 한 줄은 공개 AI 모델({model})이 기사 제목들에 함께 나온 낱말로 썼습니다.')
    if rows:
        fine.append('공공 소식은 ' + ', '.join(srcs) + '의 보도자료와 공지에서 골랐습니다(' + ('공공누리 ' + '·'.join(f'{x}유형' for x in sorted(lics)) + ', ' if lics and not FIX else '') + '출처 표시).')
        fine.append('공공 소식은 한 주 동안 나온 ' + str(len(cands)) + '건에 주제·독자·시의·규모·관심도·구체성 여섯 기준으로 100점 만점의 점수를 매겨 높은 순으로 실었습니다.')
    if by_ai: fine.append(f'공공 소식의 요약 {by_ai}건은 공개 AI 모델({model})이 보도자료 첫머리를 바탕으로 썼습니다. 정확한 내용은 원문에서 확인해 주십시오.')
    if any(r['s'] and not r['ai'] for r in rows): fine.append(('그 밖의 설명은' if by_ai else '소식 아래의 설명은') + ' 보도자료의 첫 문장입니다.')
    if art: fine.append('그림은 미술관이 공개 이용을 허락한(CC0) 소장품입니다.')
    it = dict(d=day.isoformat(), title=week_title(day), hello=', '.join(parts) + '.', art=art, press=news2, book=book, news=rows, more=more, dates=dates, num=num, picks=picks,
              pick=picks[0] if picks else None, fine=' '.join(fine), made=now.isoformat(timespec='seconds'), model=model if (by_ai or any(x.get('ai') for x in news2)) else None, pool=len(cands))
    json.dump(it, open(lp, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    ip = os.path.join(OUT, 'index.json')
    index = json.load(open(ip, encoding='utf-8')) if os.path.exists(ip) else []
    index = [dict(d=it['d'], t=it['title'])] + [x for x in index if x.get('d') != it['d']]
    index.sort(key=lambda x: x['d'], reverse=True)
    json.dump(index, open(ip, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    esc = lambda s: html.escape(s or '', quote=True)
    ents = []
    for x in index[:20]:
        try: e = json.load(open(os.path.join(OUT, x['d'] + '.json'), encoding='utf-8'))
        except Exception: continue
        body = e.get('hello', '') + ''.join(f"\n· {n['line']}" for n in e.get('press') or []) + ''.join(f"\n· {n['t']}" for n in e.get('news') or []) + ''.join(f"\n· {p['t']}" for p in (e.get('picks') or ([e['pick']] if e.get('pick') else [])))
        ents.append(f"<entry><title>{esc(e['title'])}</title><link href=\"{BASE}letter/?d={e['d']}\"/><id>{BASE}letter/?d={e['d']}</id>"
                    f"<updated>{esc(e.get('made') or e['d'] + 'T07:00:00+09:00')}</updated><summary>{esc(body)}</summary></entry>")
    open(os.path.join(OUT, 'feed.xml'), 'w', encoding='utf-8').write(
        '<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><title>리테라 뉴스레터</title>'
        f'<link href="{BASE}letter/"/><link rel="self" href="{BASE}letter/data/feed.xml"/><id>{BASE}letter/</id>'
        f'<updated>{now.isoformat(timespec="seconds")}</updated><author><name>LITERA</name></author>\n' + '\n'.join(ents) + '\n</feed>\n')
    open(os.path.join(OUT, 'last-run.txt'), 'w', encoding='utf-8').write(
        '\n'.join(LOG + [f'papers news {len(news2)}, book {bool(book)}, news {len(rows)} (by the model {by_ai}), more {len(more)}, dates {len(dates)}, figure {bool(num)}, picture {bool(art)}, pieces {len(picks)}']) + '\n')
    log('wrote', it['d'], '|', it['title'], '| news', len(rows), 'by model', by_ai, '| more', len(more), '| dates', len(dates), '| picture', bool(art), '| pieces', len(picks))
    return 0

if __name__ == '__main__': sys.exit(main())
