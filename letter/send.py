#!/usr/bin/env python3
"""LITERA newsletter by mail.
  python3 letter/send.py --confirm            a mail with a confirming link to each new address; subscriptions that were stopped are removed
  python3 letter/send.py --day sun|mon        this week's letter to the confirmed addresses that chose that day (once each)
  python3 letter/send.py --preview out.html   the mail as a file, to look at (no account needed)
Who gets it: documents subs/{account} in the site's Firestore (address, day, token; the rules are in the site's notes). The
job signs in as the sending account (LETTER_BOT_PW; it is listed in mailers/) and sends through an ordinary mailbox over
SMTP (MAIL_USER, MAIL_PASS; MAIL_HOST and MAIL_PORT when the mailbox is not Gmail, Naver, Daum or Kakao; MAIL_FROM when
the address shown differs from the login; MAIL_NAME for the name shown). Without these it does nothing and says so.
It writes letter/data/mail.json ({on, from}) so the site shows the form only while mail really works.
Only the standard library is used."""
import os, re, sys, json, ssl, html, time, smtplib, datetime, urllib.request, urllib.error
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.environ.get('LETTER_OUT', os.path.join(ROOT, 'letter', 'data'))
KST = datetime.timezone(datetime.timedelta(hours=9))
try: SITE = json.load(open(os.path.join(ROOT, 'letter', 'site.json'), encoding='utf-8'))
except Exception: SITE = {}
BASE = os.environ.get('LETTER_BASE') or SITE.get('base') or 'https://tyooni1.github.io/Litera/'
BOT = 'letter-bot@id.litera.invalid'
HOSTS = {'gmail.com': 'smtp.gmail.com', 'naver.com': 'smtp.naver.com', 'daum.net': 'smtp.daum.net', 'hanmail.net': 'smtp.daum.net', 'kakao.com': 'smtp.kakao.com'}
def log(*a): print(*a, flush=True)
esc = lambda s: html.escape(str(s or ''), quote=True)
dots = lambda d: '. '.join(str(int(x)) for x in d.split('-')) + '.' if d else ''

# ------------------------------------------------------------------ the mail itself (a fixed frame; the week's letter fills it)
INK, DIM, GREEN, HAIR, MINT = '#151715', '#5f635f', '#2c5b44', '#dfe3df', '#e7efe9'
SERIF = "'Noto Serif KR','Nanum Myeongjo','Apple SD Gothic Neo',Georgia,serif"
SANS = "-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',sans-serif"
def frame(title, pre, inner, foot):
    return f'''<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only">
<title>{esc(title)}</title></head>
<body style="margin:0;padding:0;background:#f3f5f3;color:{INK};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">{esc(pre)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f3;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;">
<tr><td style="background:#13211a;padding:22px 32px;font-family:Georgia,'Times New Roman',serif;font-size:24px;letter-spacing:.02em;color:#ffffff;">
<a href="{BASE}" style="color:#ffffff;text-decoration:none;">Litera</a></td></tr>
{inner}
<tr><td style="padding:22px 32px 30px;border-top:1px solid {HAIR};font-family:{SANS};font-size:12px;line-height:1.7;color:{DIM};">{foot}</td></tr>
</table></td></tr></table></body></html>'''
def h(text): return f'<tr><td style="padding:30px 32px 0;"><div style="border-top:1px solid {INK};padding-top:12px;font-family:{SANS};font-size:12px;font-weight:700;color:{GREEN};">{esc(text)}</div></td></tr>'
def letter_mail(it, off_url, account_url):
    P = []
    P.append(f'<tr><td style="padding:30px 32px 0;"><div style="font-family:{SANS};font-size:13px;color:{GREEN};">{esc(dots(it["d"]))}</div>'
             f'<h1 style="margin:6px 0 8px;font-family:{SERIF};font-weight:400;font-size:28px;line-height:1.3;color:{INK};">{esc(it["title"])}</h1>'
             f'<div style="font-family:{SANS};font-size:14px;line-height:1.7;color:{DIM};">{esc(it.get("hello"))}</div></td></tr>')
    a = it.get('art')
    if a and a.get('img'):
        cap = ', '.join(x for x in (a.get('artist'), a.get('title'), a.get('date')) if x) + '. ' + (a.get('facts') + '. ' if a.get('facts') else '') + (a.get('credit') or '')
        P.append(h('그림') + f'<tr><td style="padding:14px 32px 0;"><a href="{esc(a.get("url") or BASE + "letter/")}"><img src="{BASE}letter/data/{esc(a["img"])}" width="536" alt="{esc(a.get("title"))}" '
                 f'style="display:block;width:100%;max-width:536px;height:auto;border:0;"></a><div style="margin-top:8px;font-family:{SANS};font-size:12px;line-height:1.6;color:{DIM};">{esc(cap)}</div></td></tr>')
    if it.get('press'):
        rows = ''
        for x in it['press']:
            links = ' · '.join(f'<a href="{esc(l["u"])}" style="color:{DIM};">{esc(l["p"])}</a>' for l in x.get('links') or [])
            rows += (f'<div style="padding:14px 0;border-bottom:1px solid {HAIR};"><div style="font-family:{SERIF};font-size:18px;line-height:1.5;color:{INK};">{esc(x["line"])}</div>'
                     f'<div style="margin-top:5px;font-family:{SANS};font-size:12px;line-height:1.7;color:{DIM};">{x.get("n", 0)}곳 보도 · {links}' + (' · AI 정리' if x.get('ai') else '') + '</div></div>')
        P.append(h('뉴스') + f'<tr><td style="padding:0 32px;">{rows}</td></tr>')
    b = it.get('book')
    if b:
        P.append(h('책') + f'<tr><td style="padding:14px 32px 0;"><a href="{esc(b["url"])}" style="font-family:{SERIF};font-size:22px;line-height:1.4;color:{INK};text-decoration:none;">{esc(b["t"])}</a>'
                 f'<div style="margin-top:4px;font-family:{SANS};font-size:12px;color:{DIM};">{esc(b.get("w"))}</div>'
                 + (f'<div style="margin:12px 0;padding-left:14px;border-left:2px solid {GREEN};font-family:{SANS};font-size:14px;line-height:1.8;color:{INK};">{esc(b["q"])}</div>' if b.get('q') else '')
                 + f'<div style="font-family:{SANS};font-size:14px;line-height:1.8;color:#2a2d2a;">{esc(b.get("x"))}</div>'
                 f'<div style="margin-top:10px;"><a href="{esc(b["url"])}" style="font-family:{SANS};font-size:13px;font-weight:700;color:{GREEN};text-decoration:none;">계속 읽기</a></div></td></tr>')
    if it.get('news'):
        rows = ''
        for n, x in enumerate(it['news']):
            meta = ' · '.join(y for y in (x.get('src'), dots(x.get('d')), ('일정 ' + x['when']) if x.get('when') else '', 'AI 요약' if x.get('ai') else '') if y)
            rows += (f'<div style="padding:16px 0;border-bottom:1px solid {HAIR};"><a href="{esc(x["url"])}" style="font-family:{SERIF};font-size:{20 if n == 0 else 17}px;line-height:1.45;color:{INK};text-decoration:none;">{esc(x["t"])}</a>'
                     + (f'<div style="margin-top:6px;font-family:{SANS};font-size:14px;line-height:1.75;color:#2a2d2a;">{esc(x["s"])}</div>' if x.get('s') else '')
                     + f'<div style="margin-top:6px;font-family:{SANS};font-size:12px;color:{DIM};">{esc(meta)}</div></div>')
        P.append(h('공공 소식') + f'<tr><td style="padding:0 32px;">{rows}</td></tr>')
    if it.get('more'):
        rows = ''.join(f'<div style="padding:9px 0;border-bottom:1px solid {HAIR};font-family:{SANS};font-size:14px;line-height:1.6;"><a href="{esc(x["url"])}" style="color:{INK};text-decoration:none;">{esc(x["t"])}</a>'
                       f' <span style="font-size:12px;color:{DIM};">{esc(x.get("src"))}</span></div>' for x in it['more'])
        P.append(h('단신') + f'<tr><td style="padding:4px 32px 0;">{rows}</td></tr>')
    if it.get('dates'):
        rows = ''.join(f'<tr><td style="padding:9px 14px 9px 0;border-bottom:1px solid {HAIR};font-family:{SANS};font-size:13px;color:{GREEN};white-space:nowrap;vertical-align:top;">{esc(x["when"])}</td>'
                       f'<td style="padding:9px 0;border-bottom:1px solid {HAIR};font-family:{SANS};font-size:14px;line-height:1.6;"><a href="{esc(x["url"])}" style="color:{INK};text-decoration:none;">{esc(x["t"])}</a>'
                       f' <span style="font-size:12px;color:{DIM};">{esc(x.get("src"))}</span></td></tr>' for x in it['dates'])
        P.append(h('일정') + f'<tr><td style="padding:4px 32px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">{rows}</table></td></tr>')
    n = it.get('num')
    if n:
        P.append(h('숫자') + f'<tr><td style="padding:14px 32px 0;"><div style="background:{MINT};padding:18px 20px;"><div style="font-family:{SERIF};font-size:30px;line-height:1.2;color:{GREEN};">{esc(n["n"])}</div>'
                 f'<div style="margin-top:6px;font-family:{SANS};font-size:14px;line-height:1.6;"><a href="{esc(n["url"])}" style="color:{INK};text-decoration:none;">{esc(n["t"])}</a> <span style="font-size:12px;color:{DIM};">{esc(n.get("src"))}</span></div></div></td></tr>')
    picks = it.get('picks') or ([it['pick']] if it.get('pick') else [])
    if picks:
        rows = ''
        for p in picks:
            u = f'{BASE}a/{p["id"]}/'
            rows += (f'<div style="padding:16px 0;border-bottom:1px solid {HAIR};"><a href="{u}" style="font-family:{SERIF};font-size:19px;line-height:1.45;color:{INK};text-decoration:none;">{esc(p["t"])}</a>'
                     f'<div style="margin-top:6px;font-family:{SANS};font-size:14px;line-height:1.75;color:#2a2d2a;">{esc(p.get("x"))}</div>'
                     f'<div style="margin-top:10px;"><a href="{u}" style="font-family:{SANS};font-size:13px;font-weight:700;color:{GREEN};text-decoration:none;">읽기</a></div></div>')
        P.append(h('리테라 1호') + f'<tr><td style="padding:0 32px;">{rows}</td></tr>')
    P.append(f'<tr><td style="padding:18px 32px 26px;font-family:{SANS};font-size:12px;line-height:1.7;color:{DIM};">{esc(it.get("fine"))}'
             f' <a href="{BASE}letter/?d={esc(it["d"])}" style="color:{DIM};">웹에서 보기</a></td></tr>')
    foot = (f'리테라 뉴스레터 수신을 신청한 주소로 보냈습니다. <a href="{esc(account_url)}" style="color:{DIM};">수신 요일 변경</a> · '
            f'<a href="{esc(off_url)}" style="color:{DIM};">수신 거부</a><br>LITERA 리테라 · <a href="{BASE}" style="color:{DIM};">{esc(BASE.split("//")[1].rstrip("/"))}</a>')
    return frame(it['title'], it.get('hello') or '', '\n'.join(P), foot)
def letter_text(it, off_url):
    L = [f"리테라 {it['title']} ({dots(it['d'])})", it.get('hello') or '', '']
    a = it.get('art')
    if a: L += ['[그림] ' + ', '.join(x for x in (a.get('artist'), a.get('title'), a.get('date')) if x), a.get('url') or '', '']
    for x in it.get('press') or []: L += ['· ' + x['line'], *(l['p'] + ' ' + l['u'] for l in x.get('links') or []), '']
    if it.get('book'): L += ['[책] ' + it['book']['t'] + ' (' + (it['book'].get('w') or '') + ')', it['book']['url'], '']
    for x in it.get('news') or []: L += ['· ' + x['t'], *( [x['s']] if x.get('s') else []), x['url'], '']
    for x in it.get('more') or []: L += ['· ' + x['t'] + ' ' + x['url']]
    for x in it.get('dates') or []: L += [f"{x['when']} {x['t']} {x['url']}"]
    for p in it.get('picks') or []: L += ['', '[리테라 1호] ' + p['t'], f'{BASE}a/{p["id"]}/']
    L += ['', it.get('fine') or '', f'웹에서 보기: {BASE}letter/?d={it["d"]}', f'수신 거부: {off_url}']
    return '\n'.join(L)
def confirm_mail(ok_url, day):
    d = '일요일' if day == 'sun' else '월요일'
    inner = (f'<tr><td style="padding:32px 32px 8px;"><h1 style="margin:0 0 12px;font-family:{SERIF};font-weight:400;font-size:26px;line-height:1.35;color:{INK};">뉴스레터 수신 확인</h1>'
             f'<div style="font-family:{SANS};font-size:15px;line-height:1.8;color:#2a2d2a;">리테라 뉴스레터를 이 주소로 신청하셨다면 아래 단추를 눌러 주십시오. 확인한 뒤부터 매주 {d} 아침에 보냅니다.</div>'
             f'<div style="margin:22px 0 10px;"><a href="{esc(ok_url)}" style="display:inline-block;background:{GREEN};color:#ffffff;font-family:{SANS};font-size:15px;font-weight:700;text-decoration:none;padding:13px 26px;border-radius:2px;">수신 확인</a></div>'
             f'<div style="font-family:{SANS};font-size:12px;line-height:1.7;color:{DIM};word-break:break-all;">단추가 눌리지 않으면 이 주소를 여십시오: {esc(ok_url)}</div></td></tr>')
    foot = '신청한 적이 없다면 이 메일은 지우면 됩니다. 확인하지 않은 신청은 7일 뒤에 지워집니다.<br>LITERA 리테라 · ' + esc(BASE.split('//')[1].rstrip('/'))
    text = f'리테라 뉴스레터를 이 주소로 신청하셨다면 아래 주소를 열어 확인해 주십시오. 확인한 뒤부터 매주 {d} 아침에 보냅니다.\n{ok_url}\n\n신청한 적이 없다면 이 메일은 지우면 됩니다.'
    return frame('리테라 뉴스레터 수신 확인', '아래 단추를 누르면 수신이 확인됩니다.', inner, foot), text

# ------------------------------------------------------------------ the mailbox (SMTP)
class Box:
    def __init__(s):
        s.user, s.pw = os.environ.get('MAIL_USER', '').strip(), os.environ.get('MAIL_PASS', '').strip()
        if s.user.lower().endswith('@gmail.com'): s.pw = s.pw.replace(' ', '')      # (an app password is shown in four groups)
        dom = s.user.split('@')[-1].lower()
        s.host = os.environ.get('MAIL_HOST', '').strip() or HOSTS.get(dom, ''); s.port = int(os.environ.get('MAIL_PORT') or 465)
        s.addr = os.environ.get('MAIL_FROM', '').strip() or s.user; s.name = os.environ.get('MAIL_NAME', '').strip() or 'LITERA 리테라'
        s.c = None
    def ready(s): return bool(s.user and s.pw and s.host and '@' in s.addr)
    def open(s):
        ctx = ssl.create_default_context()
        if s.port == 465: s.c = smtplib.SMTP_SSL(s.host, s.port, context=ctx, timeout=40)
        else: s.c = smtplib.SMTP(s.host, s.port, timeout=40); s.c.starttls(context=ctx)
        s.c.login(s.user, s.pw)
    def send(s, to, subject, html_, text, unsub=None):
        m = EmailMessage(); m['From'] = formataddr((s.name, s.addr)); m['To'] = to; m['Subject'] = subject
        m['Date'] = formatdate(localtime=False); m['Message-ID'] = make_msgid(domain=s.addr.split('@')[-1])
        if unsub: m['List-Unsubscribe'] = f'<{unsub}>'
        m.set_content(text); m.add_alternative(html_, subtype='html')
        s.c.send_message(m)
    def close(s):
        try: s.c and s.c.quit()
        except Exception: pass

# ------------------------------------------------------------------ the subscribers (Firestore over REST, as the sending account)
class Store:
    def __init__(s):
        s.key, s.pid = SITE.get('apiKey'), SITE.get('projectId'); s.tok = None
        s.fs = f'https://firestore.googleapis.com/v1/projects/{s.pid}/databases/(default)/documents/'
    def call(s, url, data=None, method=None):
        hd = {'Content-Type': 'application/json'}
        if s.tok: hd['Authorization'] = 'Bearer ' + s.tok
        r = urllib.request.urlopen(urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None, headers=hd, method=method), timeout=40)
        return json.loads(r.read() or b'{}')
    def sign_in(s, pw):
        j = s.call(f'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={s.key}', dict(email=BOT, password=pw, returnSecureToken=True))
        s.tok = j['idToken']; return j['localId']
    def subs(s):
        out, tok = [], ''
        while True:
            j = s.call(s.fs + 'subs?pageSize=300' + (f'&pageToken={tok}' if tok else ''))
            for d in j.get('documents') or []:
                f = d.get('fields') or {}; o = dict(id=d['name'].split('/')[-1])
                for k, v in f.items(): o[k] = v.get('stringValue', v.get('booleanValue', v.get('timestampValue')))
                out.append(o)
            tok = j.get('nextPageToken') or ''
            if not tok: return out
    def note(s, uid, **f):                  # the job's own fields on a subscription: sent, sentFor, last
        q = '&'.join('updateMask.fieldPaths=' + k for k in f)
        s.call(f'{s.fs}subs/{uid}?{q}', dict(fields={k: dict(stringValue=str(v)) for k, v in f.items()}), 'PATCH')
    def drop(s, uid): s.call(f'{s.fs}subs/{uid}', method='DELETE')

MAILRE = re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]{2,}$')
def status(on, box=None, why=''):
    p = os.path.join(OUT, 'mail.json'); new = dict(on=bool(on), **({'from': box.addr, 'name': box.name} if on and box else {}))
    try: old = json.load(open(p, encoding='utf-8'))
    except Exception: old = None
    if old != new:
        os.makedirs(OUT, exist_ok=True); json.dump(new, open(p, 'w', encoding='utf-8'), ensure_ascii=False)
    log('mail', 'on' if on else 'off', why)
def week_day(today): return today + datetime.timedelta(days=1) if today.weekday() == 6 else today - datetime.timedelta(days=today.weekday())

def main():
    a = sys.argv[1:]
    if '--preview' in a:                    # the newest letter (or --date) as a mail, to a file
        idx = json.load(open(os.path.join(OUT, 'index.json'), encoding='utf-8')); d = a[a.index('--date') + 1] if '--date' in a else idx[0]['d']
        it = json.load(open(os.path.join(OUT, d + '.json'), encoding='utf-8')); out = a[a.index('--preview') + 1]
        open(out, 'w', encoding='utf-8').write(letter_mail(it, BASE + 'letter/off/?u=preview&t=preview', BASE + 'account/'))
        open(re.sub(r'\.html$', '', out) + '.confirm.html', 'w', encoding='utf-8').write(confirm_mail(BASE + 'letter/ok/?u=preview&t=preview', 'sun')[0])
        open(re.sub(r'\.html$', '', out) + '.txt', 'w', encoding='utf-8').write(letter_text(it, BASE + 'letter/off/?u=preview&t=preview')); log('wrote', out); return 0
    box, st = Box(), Store(); pw = os.environ.get('LETTER_BOT_PW', '').strip()
    if not box.ready() or not pw or not st.key: status(False, why='(no mailbox or sending account is set: MAIL_USER, MAIL_PASS, LETTER_BOT_PW)'); return 0
    try: st.sign_in(pw); subs = st.subs()
    except urllib.error.HTTPError as e: status(False, why=f'(the sending account could not read the subscribers: HTTP {e.code})'); return 0
    except Exception as e: status(False, why='(the subscribers could not be read: ' + repr(e)[:80] + ')'); return 0
    try: box.open()
    except Exception as e: status(False, why='(the mailbox refused the login: ' + repr(e)[:100] + ')'); return 0
    status(True, box); now = datetime.datetime.now(KST); sent = 0
    try:
        for u in subs:                      # stopped, or never confirmed within a week: removed
            old = u.get('at') and (now - datetime.datetime.fromisoformat(u['at'].replace('Z', '+00:00'))).days >= 7
            if u.get('off') is True or (u.get('ok') is not True and old):
                try: st.drop(u['id'])
                except Exception as e: log('  could not remove', u['id'][:6], repr(e)[:60])
        subs = [u for u in subs if u.get('off') is not True and MAILRE.match(u.get('email') or '') and u.get('t')]
        if '--confirm' in a:
            for u in subs:
                if u.get('ok') is True or u.get('sentFor') == u['email'] or sent >= 40: continue
                h_, t_ = confirm_mail(f"{BASE}letter/ok/?u={u['id']}&t={u['t']}", u.get('day'))
                try: box.send(u['email'], '리테라 뉴스레터 수신 확인', h_, t_); st.note(u['id'], sent=now.isoformat(timespec='seconds'), sentFor=u['email']); sent += 1; time.sleep(1.2)
                except Exception as e: log('  confirm failed', u['id'][:6], repr(e)[:80])
            log('confirmations sent', sent)
        elif '--day' in a:
            day = a[a.index('--day') + 1]; d = (a[a.index('--date') + 1] if '--date' in a else week_day(now.date()).isoformat())
            try: it = json.load(open(os.path.join(OUT, d + '.json'), encoding='utf-8'))
            except Exception: log('no letter for', d); return 0
            for u in subs:
                if u.get('ok') is not True or u.get('day') != day or u.get('last') == d or sent >= 450: continue
                off = f"{BASE}letter/off/?u={u['id']}&t={u['t']}"
                try: box.send(u['email'], f"리테라 {it['title']}", letter_mail(it, off, BASE + 'account/'), letter_text(it, off), unsub=off); st.note(u['id'], last=d); sent += 1; time.sleep(1.2)
                except Exception as e: log('  send failed', u['id'][:6], repr(e)[:80])
            log('letter', d, 'sent to', sent, f'({day})')
    finally: box.close()
    return 0

if __name__ == '__main__': sys.exit(main())
