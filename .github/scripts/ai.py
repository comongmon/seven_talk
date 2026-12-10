"""AI 캐릭터 메시지 · 편지 · 답글 · 기억 만들기 (GitHub Actions에서 실행)

  python ai.py chat   --out p.json                 # 내가 보낸 메시지에 답장
  python ai.py letter [--date D] [--force] --out p.json   # 오늘의 편지 (하루 한 통)
  python ai.py reply  --date D --out p.json        # 편지에 단 내 답장에 답글
  python ai.py memory --out p.json                 # 기억 지금 바로 다시 정리
  python ai.py nudge  [--force] --state s.json --out p.json   # 캐릭터가 먼저 말 걸기 (예약 실행. --force 면 조건·확률 무시)
  python ai.py followup --state s.json --out p.json            # 연달아 보내기 다음 메시지 (s.json 은 nudge 가 만듦)
  python ai.py peek                                # "기다릴 초 · 답 안 한 내 마지막 메시지 id" (답장 전에 기다리기용)
  python ai.py apply  p.json                       # 만든 결과를 최신 data/chat.json 에 덧붙임 (두 번 해도 같음)

필요한 Secret: GEMINI_API_KEY (서브 키 GEMINI_API_KEY_2 ~ _4 는 있으면 한도 찰 때 차례로), VAULT_KEY
공개 저장소의 Actions 기록은 누구나 볼 수 있으니 대화 내용은 절대 print 하지 않음.
"""
import argparse
import base64
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
STORE = 'data/chat.json'
CONFIG = 'data/config.json'
ARCHIVE = 'data/archive/'
KEEP_DAYS = 90
TXT = 'ENC1.'

# ---------------------------------------------------------------- 암호화 (core.js 와 같은 방식)
#   파일 내용 = "ENC1." + base64( iv 12바이트 + AES-256-GCM 암호문 )


def _aes():
    k = ''.join((os.environ.get('VAULT_KEY') or '').split())
    if not k:
        sys.exit('VAULT_KEY 가 없어요. 저장소 Settings → Secrets and variables → Actions 에 넣어 주세요.')
    raw = base64.b64decode(k + '=' * (-len(k) % 4))
    if len(raw) != 32:
        sys.exit('VAULT_KEY 모양이 틀려요 (설정 화면에서 만든 열쇠를 그대로 넣어 주세요).')
    return AESGCM(raw)


def seal(data: bytes) -> str:
    iv = os.urandom(12)
    return TXT + base64.b64encode(iv + _aes().encrypt(iv, data, None)).decode()


def unseal(text: str) -> bytes:
    text = text.strip()
    if not text.startswith(TXT):
        return text.encode()          # 아직 안 잠긴 파일 (처음 한 번)
    raw = base64.b64decode(text[len(TXT):])
    return _aes().decrypt(raw[:12], raw[12:], None)


def path(p):
    return os.path.join(ROOT, p)


def load(p, fallback):
    try:
        with open(path(p), encoding='utf-8') as f:
            return json.loads(unseal(f.read()).decode('utf-8'))
    except FileNotFoundError:
        return fallback


def write(p, data):
    os.makedirs(os.path.dirname(path(p)), exist_ok=True)
    with open(path(p), 'w', encoding='utf-8') as f:
        f.write(seal(json.dumps(data, ensure_ascii=False, indent=1).encode('utf-8')))


def write_plain(p, data):        # 패치 파일 (러너 임시 폴더, 저장소에 안 올라감)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)


# ---------------------------------------------------------------- 시간
TZ = ZoneInfo('Asia/Seoul')
WEEK = '월화수목금토일'


def now():
    return datetime.now(TZ)


def stamp(t=None):
    return (t or now()).isoformat(timespec='seconds')


def new_id(prefix):
    return prefix + format(int(time.time() * 1000), 'x') + os.urandom(2).hex()


def letter_day(t=None):
    """새벽 5시 전은 아직 '어제' 밤"""
    return ((t or now()) - timedelta(hours=5)).strftime('%Y-%m-%d')


def date_label(day):
    d = datetime.strptime(day, '%Y-%m-%d')
    return f'{d.year}년 {d.month}월 {d.day}일 {WEEK[d.weekday()]}요일'


def clip(s, n):
    s = (s or '').strip()
    return s if len(s) <= n else s[:n] + '…'


# ---------------------------------------------------------------- 설정 (data/config.json — 설정 화면에서 고침)
DEFAULTS = {
    'ai_name': 'AI', 'user_name': '나', 'timezone': 'Asia/Seoul',
    'prompt': {},
    'models': {'main': [], 'light': []},
    'think': {'chat': 'high', 'letter': 'high'},
    'temperature': 0.95,
    'max_bubbles': 4,
    'one_sentence': False,
    'max_chat_replies_per_day': 60,
    'max_letter_replies': 5,
    'memory_every': 40,
    'memory_chars': 600,
    'history': 30,
    'history_days': 3,
    'reply_wait': 3,        # 마지막 메시지 뒤 N분 동안 더 안 보내면 답장 (0 이면 바로)
}


def C(cfg, k):
    v = cfg.get(k)
    return DEFAULTS[k] if v in (None, '', []) else v


def P(cfg, k, d=''):
    return str((cfg.get('prompt') or {}).get(k) or d).strip()


def models(cfg, kind):
    m = (cfg.get('models') or {})
    # 'publishers/google/models/…' · 'google/…' · 'models/…' 처럼 앞에 경로를 붙여 넣어도 이름만 씀
    out = [x.strip().split('/')[-1] for x in (m.get(kind) or []) + (m.get('light') if kind == 'main' else m.get('main') or []) if x and x.strip()]
    out = list(dict.fromkeys(out))
    if not out:
        sys.exit('설정 → AI 에 모델 이름을 한 줄 이상 넣어 주세요.')
    return out


def think(cfg, kind):
    v = str((cfg.get('think') or {}).get(kind) or 'high').lower()
    return v if v in ('off', 'low', 'medium', 'high') else 'high'


OOC = []
OOC_RE = re.compile(r'\*\s*OOC\s*[:：]\s*([\s\S]*?)\s*\*', re.I)

PROMPT_PARTS = [('character', ''), ('user', '{user}에 대해'), ('examples', '말투 예시'), ('rules', '절대 규칙')]


JOSA = [('이(가)', '이', '가'), ('은(는)', '은', '는'), ('을(를)', '을', '를'), ('와(과)', '과', '와'), ('아(야)', '아', '야')]


def fix_josa(s):
    """하루이(가) → 하루가, 지민이(가) → 지민이 (받침 따라)"""
    for pat, yes, no in JOSA:
        s = re.sub(r'([가-힣])' + re.escape(pat),
                   lambda m: m.group(1) + (yes if (ord(m.group(1)) - 0xAC00) % 28 else no), s)
    return s


def names(cfg, s):
    return fix_josa(s.replace('{ai}', C(cfg, 'ai_name')).replace('{user}', C(cfg, 'user_name')))


def system_prompt(cfg):
    parts = []
    for k, title in PROMPT_PARTS:
        v = P(cfg, k)
        if v:
            parts.append((names(cfg, title) + '\n' if title else '') + names(cfg, v))
    parts.append(names(cfg, '형식 규칙\n- 지금은 {ai}이(가) {user}와(과) 휴대폰 메신저로 대화하는 상황이야.\n'
                       '- 행동 묘사(*…*, (웃음) 같은 괄호)는 쓰지 말고, 실제로 보낼 말만 써.\n'
                       '- 아래 [대화] 안의 [시각] 표시는 참고용이야. 답에는 시각을 붙이지 마.'))
    if OOC:
        parts.append(names(cfg, '{user}의 지시 (OOC · 대화 밖에서 남긴 지시. 여기에 대답하거나 언급하지 말고, 모든 답에 그대로 따를 것. 서로 겹치면 나중 것 우선)\n')
                     + '\n'.join(f'- {t}' for t in OOC))
    return '\n\n'.join(parts)


# ---------------------------------------------------------------- Gemini 호출 (모델 차례로 · 키 차례로)
# Vertex AI (구글 클라우드 크레딧) 가 기본. 저장소 Variables 에 AI_BACKEND=studio 면 Google AI Studio
#   GCP_PROJECT (저장소 Variables) 가 있으면 프로젝트 주소로 부름 — 서비스 계정에 묶인 키는 이 주소가 필요
#   GCP_LOCATION 은 비우면 global
_PROJECT = os.environ.get('GCP_PROJECT', '').strip()
_LOCATION = os.environ.get('GCP_LOCATION', '').strip() or 'global'
if os.environ.get('AI_BACKEND', '').strip().lower() == 'studio':
    API_URL = 'https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent'
elif _PROJECT:
    API_URL = ('https://' + ('' if _LOCATION == 'global' else _LOCATION + '-') + 'aiplatform.googleapis.com/v1/projects/'
               + _PROJECT + '/locations/' + _LOCATION + '/publishers/google/models/{}:generateContent')
else:
    API_URL = 'https://aiplatform.googleapis.com/v1/publishers/google/models/{}:generateContent'
KEY_NAMES = ['GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY_4']
SAFETY = [{'category': c, 'threshold': 'BLOCK_ONLY_HIGH'} for c in (
    'HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_SEXUALLY_EXPLICIT')]
SPENT = set()
NO_THINK = set()


def api_keys():
    out = []
    for n in KEY_NAMES:
        k = os.environ.get(n, '').strip()
        if k and k not in [x for _, x in out]:
            out.append((n, k))
    if not out:
        sys.exit('GEMINI_API_KEY 가 없어요. 저장소 Settings → Secrets and variables → Actions 에 넣어 주세요.')
    return out


def gemini(model_list, system, prompt, max_tokens=4096, temperature=0.95, think_level='high', images=None):
    """위 모델부터 써 봄. 한도(429)면 다음 키, 모델 이름이 틀렸거나(404) 막히면 다음 모델"""
    if os.environ.get('AI_MOCK'):       # 테스트용: 실제 호출 없이
        return os.environ['AI_MOCK'], 'mock'
    keys = api_keys()
    body = {
        'systemInstruction': {'parts': [{'text': system}]},
        'contents': [{'role': 'user', 'parts': [{'text': prompt}] + [{'inlineData': {'mimeType': m, 'data': d}} for m, d in images or []]}],
        'generationConfig': {'temperature': temperature, 'maxOutputTokens': max_tokens},
        'safetySettings': SAFETY,
    }
    errors = []
    for model in model_list:
        skip = False
        body['generationConfig'].pop('thinkingConfig', None)
        if think_level != 'off' and model not in NO_THINK:
            body['generationConfig']['thinkingConfig'] = {'thinkingLevel': think_level}
        for name, key in keys:
            if skip:
                break
            if (name, model) in SPENT:
                continue
            for attempt in range(3):
                req = urllib.request.Request(
                    API_URL.format(model),
                    data=json.dumps(body).encode(), method='POST',
                    headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
                try:
                    with urllib.request.urlopen(req, timeout=180) as r:
                        data = json.load(r)
                    cand = (data.get('candidates') or [{}])[0]
                    text = ''.join(p.get('text', '') for p in (cand.get('content') or {}).get('parts') or [] if not p.get('thought')).strip()
                    if text:
                        print(f'[모델] {model} · {name}')
                        return text, model
                    errors.append(f'{model} · {name}: 빈 응답 ({cand.get("finishReason") or data.get("promptFeedback")})')
                    skip = True
                    break
                except urllib.error.HTTPError as e:
                    msg = e.read().decode(errors='replace')[:300]
                    errors.append(f'{model} · {name}: HTTP {e.code} {msg}')
                    if e.code == 400 and 'thinkingConfig' in body['generationConfig'] and 'think' in msg.lower():
                        del body['generationConfig']['thinkingConfig']      # 이 모델은 thinkingLevel 을 모름 → 빼고 다시
                        NO_THINK.add(model)
                        continue
                    if e.code == 400 and 'api key' in msg.lower():
                        SPENT.add((name, model))
                        break
                    if e.code in (400, 404):
                        skip = True
                        break
                    if e.code == 429:
                        if attempt == 0 and 'per day' not in msg.lower() and 'PerDay' not in msg:
                            time.sleep(20)          # 분당 한도 → 잠깐 쉬고 한 번 더
                            continue
                        SPENT.add((name, model))
                        print(f'[한도] {name} · {model} → 다음 키')
                        break
                    if e.code in (500, 503) and attempt == 0:
                        time.sleep(8)
                        continue
                    if e.code in (500, 503):
                        skip = True
                        break
                    if e.code in (401, 403):
                        SPENT.add((name, model))
                    break
                except Exception as e:
                    errors.append(f'{model} · {name}: {type(e).__name__}')
                    break
    sys.exit('AI 호출 실패\n' + '\n'.join(errors))


# ---------------------------------------------------------------- 저장소 읽기
def load_store():
    s = load(STORE, {}) or {}
    s.setdefault('chat', [])
    s.setdefault('letters', {})
    s.setdefault('memory', {'summary': '', 'upto': ''})
    OOC[:] = [m.strip() for r in s['chat'] if r.get('from') == 'me'
              for m in OOC_RE.findall(str(r.get('text') or '')) if m.strip()]
    view = []                       # AI 에게 보여 줄 땐 OOC 를 뺀 대화 (지시만 있던 메시지는 없는 걸로)
    for r in s['chat']:
        t = re.sub(r'[ \t]{2,}', ' ', OOC_RE.sub(' ', str(r.get('text') or ''))).strip()
        if r.get('from') == 'me' and not t and not r.get('img'):
            continue
        view.append(dict(r, text=t))
    s['view'] = view
    return s


def who(cfg, r):
    return C(cfg, 'ai_name') if r['from'] == 'ai' else C(cfg, 'user_name')


def history(store, cfg, n=None, days=None):
    n = n or int(C(cfg, 'history'))
    days = days if days is not None else float(C(cfg, 'history_days'))
    cut = (now() - timedelta(days=days)).isoformat()
    rows = [r for r in store['view'] if r['at'] >= cut][-n:]
    if not rows:                    # 며칠 쉬었다 와도 마지막 몇 마디는 보이게
        rows = store['view'][-6:]

    def line(r):
        t = f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: "
        if r.get('react') and r['from'] == 'ai':     # 내가 이 말풍선에 단 공감 → 말 끝에 붙여서 보여 줌
            return _line(r, t) + fix_josa(f" ({C(cfg, 'user_name')}이(가) {r['react']} 공감)")
        return _line(r, t)

    def _line(r, t):
        if r.get('sticker'):
            return t + f"(이모티콘을 보냄{' — 아래 첨부' if r.get('_new') else ''})"
        if r.get('img'):
            return t + f"(사진을 보냄{' — 아래 첨부' if r.get('_new') else ''}) {r.get('text') or ''}".rstrip()
        return t + r['text']
    return '\n'.join(line(r) for r in rows)


def memory(store):
    return store['memory'].get('summary') or '(아직 없음)'


# ---------------------------------------------------------------- 답을 말풍선으로
PHOTO = re.compile(r'\(\s*사진\s*[:：]\s*([^()]+?)\s*\)')
PHOTO_RULE = ('- 아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. '
              '그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.')
SENT_END = re.compile(r'(?<=[.!?…~])\s+(?=\S)')


def clean(text):
    text = re.sub(r'\*[^*\n]+\*', '', text)
    lines = []
    for l in text.split('\n'):
        t = l.strip()
        if re.fullmatch(r'\([^()]*\)', t) and not PHOTO.fullmatch(t):
            continue
        t = re.sub(r'^\[[0-9: \-]+\]\s*', '', t)                      # [11-28 14:30] 같은 시각 표시
        lines.append(t)
    return '\n'.join(lines).strip()


def bubbles(cfg, text):
    limit = int(C(cfg, 'max_bubbles'))
    name = re.escape(C(cfg, 'ai_name'))
    text = PHOTO.sub(lambda m: f'\n(사진: {m.group(1).strip()})\n', clean(text))
    parts = []
    for p in re.split(r'\n+', text):
        p = re.sub(rf'^{name}\s*[:：]\s*', '', p.strip()).strip().strip('"“”').strip()
        if p:
            parts.append(p)
    if C(cfg, 'one_sentence'):      # 말풍선 하나에 한 문장
        out = []
        for p in parts:
            out += [p] if PHOTO.fullmatch(p) else [x.strip() for x in SENT_END.split(p) if x.strip()]
        parts = out
    while len(parts) > limit:       # 넘치면 뒤에서부터 옆 말풍선과 합침 (말이 잘리지 않게, 사진은 따로)
        i = next((i for i in range(len(parts) - 1, 0, -1)
                  if not PHOTO.fullmatch(parts[i]) and not PHOTO.fullmatch(parts[i - 1])), None)
        if i is None:
            parts = parts[:limit]
            break
        parts[i - 1:i + 1] = [parts[i - 1] + ' ' + parts[i]]
    return parts or ['…']


# ---------------------------------------------------------------- 내 메시지에 답장
def new_photos(store, pending):
    out = []
    for r in store['view']:
        if r.get('img') and r['id'] in pending:
            r['_new'] = True
            try:
                with open(path(r['img']), encoding='utf-8') as f:
                    raw = unseal(f.read())
            except OSError:
                print('[사진 못 읽음]')
                continue
            if raw[:6] in (b'GIF87a', b'GIF89a'):       # 움직이는 이모티콘은 AI 가 못 읽음 → 글로만 알림
                r['_new'] = False
                continue
            mime = 'image/png' if raw[:8] == b'\x89PNG\r\n\x1a\n' else 'image/webp' if raw[8:12] == b'WEBP' else 'image/jpeg'
            out.append((mime, base64.b64encode(raw).decode()))
    return out[-3:]


def make_chat(store, cfg):
    upto = store.get('answered_upto') or ''
    pending = [r for r in store['view'] if r['from'] == 'me' and r['at'] > upto]
    if not pending:
        print('답할 메시지가 없어요.')
        return None
    t = now()
    day = t.strftime('%Y-%m-%d')
    today = len({r['at'] for r in store['chat'] if r['from'] == 'ai' and r['at'][:10] == day})
    if today >= int(C(cfg, 'max_chat_replies_per_day')):
        print('오늘 답장 한도를 넘었어요.')
        return None
    imgs = new_photos(store, {r['id'] for r in pending})
    u = C(cfg, 'user_name')
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. {u}이(가) 메시지를 보냈어. 이어서 답장해.\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 최근 편지\n{clip((store['letters'].get(max(store['letters'] or [''])) or {}).get('body'), 400) or '(없음)'}\n\n"
              f"# 대화 (마지막이 방금 온 메시지)\n{history(store, cfg)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.\n"
              f"{names(cfg, P(cfg, 'photo', PHOTO_RULE))}")
    if imgs:
        prompt += fix_josa(f'\n- {u}이(가) 사진이나 이모티콘을 보냈어 (첨부). 직접 보고 그 내용과 표정에 맞게 반응해.')
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'), images=imgs)
    at = stamp()
    patch = {'chat': [{'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model} for b in bubbles(cfg, text)],
             'answered_upto': max(r['at'] for r in pending)}
    mem = make_memory(store, cfg, extra_chat=patch['chat'])
    if mem:
        patch['memory'] = mem
    return patch


# ---------------------------------------------------------------- 먼저 말 걸기 (예약 실행 · 30분마다)
NUDGE_DEF = {'on': False, 'gap_hours': 1, 'per_day': 3, 'quiet_from': 1, 'quiet_to': 8,     # app.js PDEF 와 같게
             'burst': False, 'burst_chance': 30, 'burst_min': 3, 'burst_max': 7, 'wait_min': 3, 'wait_max': 10}
NUDGE_CHANCE = 0.35        # 조건이 맞을 때 이번 확인에서 보낼 확률 → 보내는 때가 랜덤해짐
NUDGE_UNANSWERED = 2       # 답장 없이 연달아 먼저 보내는 최대 횟수 (연달아 보내기 묶음은 따로)
BURST_LIMIT_MIN = 75       # 연달아 보내기는 시작하고 이 시간(분)이 지나면 멈춤 (실행 시간 한도 90분)
BURST_DEF = '앞에서 먼저 보낸 메시지에 아직 답이 없어. 보고 싶은 마음, 서운함, 궁금함이 조금씩 드러나게, 짧은 말풍선 1~2개로.'


def nudge_cfg(cfg):
    return dict(NUDGE_DEF, **{k: v for k, v in (cfg.get('proactive') or {}).items() if v not in (None, '')})


def last_me(view):
    return next((r['id'] for r in reversed(view) if r['from'] == 'me'), '')


def burst_wait(pc):
    lo, hi = sorted((max(1.0, float(pc['wait_min'])), max(1.0, min(20.0, float(pc['wait_max'])))))
    return int(random.uniform(lo, hi) * 60)


def quiet(hour, start, end):
    if start == end:
        return False
    return start <= hour < end if start < end else hour >= start or hour < end


def make_nudge(store, cfg, force, state_path=None):
    pc = nudge_cfg(cfg)
    if not pc['on']:
        print('먼저 말 걸기가 꺼져 있어요.')
        return None
    t = now()
    if not force and quiet(t.hour, int(pc['quiet_from']), int(pc['quiet_to'])):
        print('조용한 시간이에요.')
        return None
    view = store['view']
    if not view:
        print('아직 대화가 없어요.')
        return None
    if view[-1]['from'] == 'me':
        print('답 안 한 메시지가 있어요 (답장 쪽에서 처리).')
        return None
    last = max(r['at'] for r in store['chat'])
    gap = (t - datetime.fromisoformat(last)).total_seconds() / 3600
    if not force and gap < float(pc['gap_hours']):
        print('아직 최소 간격이 안 지났어요.')
        return None
    day = t.strftime('%Y-%m-%d')
    if len({r['at'] for r in store['chat'] if r.get('nudge') and not r.get('followup') and r['at'][:10] == day}) >= int(pc['per_day']):
        print('오늘 먼저 보낼 수 있는 횟수를 다 썼어요.')
        return None
    if len({r['at'] for r in store['chat'] if r['from'] == 'ai' and r['at'][:10] == day}) >= int(C(cfg, 'max_chat_replies_per_day')):
        print('오늘 답장 한도를 넘었어요.')
        return None
    streak = set()                  # 내 마지막 메시지 뒤로 먼저 보낸 횟수
    for r in reversed(view):
        if r['from'] == 'me':
            break
        if r.get('nudge'):
            streak.add(r['at'])
    if len(streak) >= NUDGE_UNANSWERED:
        print('답장 없이 이미 여러 번 보냈어요.')
        return None
    if not force and random.random() > NUDGE_CHANCE:
        print('이번에는 건너뛰어요.')
        return None
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    hours = f'{int(gap)}시간' if gap >= 1 else f'{int(gap * 60)}분'
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. 마지막 대화 뒤로 {hours}쯤 지났어. "
                       f"{a}이(가) {u}에게 먼저 메시지를 보내려고 해.\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 최근 편지\n{clip((store['letters'].get(max(store['letters'] or [''])) or {}).get('body'), 400) or '(없음)'}\n\n"
              f"# 대화 (마지막이 가장 최근)\n{history(store, cfg)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'nudge', '한동안 대화가 없었어. 지금 시간과 최근 대화에 어울리게, 짧은 말풍선 1~2개로 먼저 말을 걸어.'))}\n"
              f"- 직전 대화를 그대로 되풀이하지 말고, 지금 시간대에 할 법한 말로.\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.\n"
              f"{names(cfg, P(cfg, 'photo', PHOTO_RULE))}")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'))
    at = stamp()
    # 보고싶을 때 연달아 보내기: 이번 선톡을 첫 번째로, 워크플로 '이어 보내기' 단계가 state 파일을 보고 이어서 보냄
    if pc['burst'] and state_path and (force or random.random() * 100 < float(pc['burst_chance'])):
        lo, hi = sorted(max(2, min(10, int(pc[k]))) for k in ('burst_min', 'burst_max'))
        total = random.randint(lo, hi)
        write_plain(state_path, {'start': at, 'n': 1, 'total': total, 'wait': burst_wait(pc), 'last_me': last_me(view)})
        print(f'[연달아 보내기] 이번엔 최대 {total}번')
    return {'chat': [{'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model, 'nudge': True}
                     for b in bubbles(cfg, text)]}


def make_followup(store, cfg, state_path):
    """연달아 보내기의 두 번째부터. 답장이 왔거나 · 꺼졌거나 · 조용한 시간이거나 · 너무 오래됐으면 멈춤"""
    try:
        with open(state_path, encoding='utf-8') as f:
            s = json.load(f)
    except (OSError, ValueError, TypeError):
        return None

    def stop(msg):
        print(msg)
        try:
            os.remove(state_path)
        except OSError:
            pass
        return None

    pc = nudge_cfg(cfg)
    if not pc['on'] or not pc['burst']:
        return stop('연달아 보내기가 꺼져 있어요.')
    # 시각 대신 '내 마지막 메시지가 바뀌었는지'로 봄 (폰 시계가 조금 틀려도 답장을 놓치지 않게)
    if last_me(store['view']) != s.get('last_me') or any(r['from'] == 'me' and r['at'] >= s['start'] for r in store['view']):
        return stop('답장이 와서 멈춰요.')
    t = now()
    if quiet(t.hour, int(pc['quiet_from']), int(pc['quiet_to'])):
        return stop('조용한 시간이라 멈춰요.')
    mins = (t - datetime.fromisoformat(s['start'])).total_seconds() / 60
    if mins > BURST_LIMIT_MIN:
        return stop('너무 오래돼서 멈춰요.')
    n, total = int(s['n']) + 1, int(s['total'])
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    day = t.strftime('%Y-%m-%d')
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. {a}이(가) {int(mins)}분 전에 {u}에게 먼저 메시지를 보냈는데 "
                       f"아직 답이 없어. 이번이 {n}번째로 보내는 메시지야.\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 대화 (마지막이 가장 최근)\n{history(store, cfg)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'burst', BURST_DEF))}\n"
              "- 앞에서 보낸 말을 되풀이하지 말고, 뒤로 갈수록 감정이 조금씩 더 드러나게.\n"
              + ("- 이번이 마지막 메시지야. 더는 보내지 않을 거라는 느낌으로.\n" if n >= total else '') +
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'))
    if n >= total:
        stop(f'{total}번 다 보냈어요.')
    else:
        write_plain(state_path, dict(s, n=n, wait=burst_wait(pc)))
    at = stamp()
    return {'chat': [{'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model, 'nudge': True, 'followup': True}
                     for b in bubbles(cfg, text)]}


# ---------------------------------------------------------------- 편지 · 답글
def make_letter(store, cfg, day, force):
    if day in store['letters'] and not force:
        print('오늘 편지는 이미 있어요.')
        return None
    u = C(cfg, 'user_name')
    prev = sorted(k for k in store['letters'] if k < day)[-1:]
    prompt = (f"오늘은 {date_label(day)}. 하루를 마무리하며 {u}에게 오늘의 편지를 써 줘.\n\n"
              f"# 기억\n{memory(store)}\n\n"
              f"# 지난 편지 (같은 말 되풀이하지 않기)\n{''.join(clip(store['letters'][k]['body'], 500) for k in prev) or '(없음)'}\n\n"
              f"# 오늘 주고받은 메시지\n{history(store, cfg, n=40, days=1) or '(없음)'}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'letter', '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.'))}\n- 편지 본문만 출력.")
    body, model = gemini(models(cfg, 'main'), system_prompt(cfg), prompt, max_tokens=8192,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    body = re.sub(r'\*[^*\n]+\*', '', body).strip()
    patch = {'letter': {'date': day, 'body': body, 'at': stamp(), 'model': model, 'replies': []}, 'force': force}
    mem = make_memory(store, cfg, letter=(day, body))
    if mem:
        patch['memory'] = mem
    return patch


def make_reply(store, cfg, day):
    lt = store['letters'].get(day)
    if not lt:
        sys.exit('그 날 편지가 없어요.')
    reps = lt.get('replies') or []
    if not reps or reps[-1]['from'] != 'me':
        print('답할 답장이 없어요.')
        return None
    if sum(1 for r in reps if r['from'] == 'ai') >= int(C(cfg, 'max_letter_replies')):
        print('이 편지에는 답글을 더 달지 않아요.')
        return None
    thread = '\n'.join(f"{who(cfg, r)}: {r['text']}" for r in reps)
    prompt = (fix_josa(f"{date_label(day)}에 네가 쓴 편지와, {C(cfg, 'user_name')}이(가) 거기에 단 답장이야. 마지막 답장에 답글을 써.\n\n") +
              f"# 네 편지\n{lt['body']}\n\n# 답장\n{thread}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'reply', '짧은 추신. 2~5문장.'))}\n- 본문만.")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    text = re.sub(r'\*[^*\n]+\*', '', text).strip()
    return {'reply': {'date': day, 'item': {'id': new_id('r'), 'from': 'ai', 'text': text, 'at': stamp(), 'model': model}}}


# ---------------------------------------------------------------- 기억 (메시지 N개마다 · 편지 쓸 때 · 버튼)
def make_memory(store, cfg, extra_chat=(), letter=None, force=False):
    m = store['memory']
    upto = m.get('upto') or ''
    rows = [r for r in store['view'] if r['at'] > upto] + list(extra_chat)
    if not force and len(rows) < int(C(cfg, 'memory_every')) and not letter:
        return None
    if not rows and not letter:
        return None
    convo = '\n'.join(f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: "
                      f"{'(이모티콘)' if r.get('sticker') else r.get('text') or '(사진)'}" for r in rows[-200:])
    lt = f"\n\n# 오늘 쓴 편지\n{letter[1]}" if letter else ''
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    prompt = (fix_josa(f"아래는 기존 기억과 그 뒤로 나눈 대화야. {a}이(가) {u}와(과) 대화할 때 참고할 기억을 ") +
              f"{C(cfg, 'memory_chars')}자 안쪽으로 다시 정리해 줘.\n"
              f"- {u}에 대해 새로 알게 된 사실, 요즘 상태, 약속·앞으로 있을 일(날짜 포함), 둘 사이에 있었던 중요한 일 위주.\n"
              "- 오래되고 덜 중요한 건 과감히 빼. 기존 기억에 사람이 직접 고친 내용은 존중해.\n"
              "- 짧은 문장 목록으로, 대화에 실제로 나온 것만. 지어내지 마.\n\n"
              f"# 기존 기억\n{m.get('summary') or '(없음)'}\n\n# 새 대화\n{convo or '(없음)'}{lt}")
    try:
        summary, _ = gemini(models(cfg, 'light'), '너는 대화 기록을 간결하게 정리하는 비서야.', prompt, temperature=0.3, think_level='low')
    except SystemExit:
        print('[기억 정리 건너뜀]')
        return None
    last = max([r['at'] for r in rows] or [upto])
    return {'summary': summary.strip(), 'upto': last, 'at': stamp()}


# ---------------------------------------------------------------- 결과 덧붙이기
def archive(chat):
    month = now().strftime('%Y-%m')
    by = {}
    for r in chat:
        if r['at'][:7] < month:
            by.setdefault(r['at'][:7], []).append(r)
    for mth, rows in by.items():
        f = f'{ARCHIVE}chat-{mth}.json'
        old = load(f, None) or {'month': mth, 'chat': []}
        have = {x.get('id'): x for x in old['chat']}
        changed = not os.path.exists(path(f))
        for r in rows:
            if have.get(r['id']) != r:
                have[r['id']] = r
                changed = True
        if changed:
            write(f, {'month': mth, 'chat': sorted(have.values(), key=lambda x: x.get('at', ''))})


def apply(store, patch):
    store.pop('view', None)
    ids = {r.get('id') for r in store['chat']}
    for r in patch.get('chat') or []:
        if r['id'] not in ids:
            store['chat'].append(r)
    if patch.get('answered_upto') and patch['answered_upto'] > (store.get('answered_upto') or ''):
        store['answered_upto'] = patch['answered_upto']
    lt = patch.get('letter')
    if lt and (lt['date'] not in store['letters'] or patch.get('force')):
        store['letters'][lt['date']] = lt
    rp = patch.get('reply')
    if rp and rp['date'] in store['letters']:
        reps = store['letters'][rp['date']].setdefault('replies', [])
        if rp['item']['id'] not in {x.get('id') for x in reps}:
            reps.append(rp['item'])
    if patch.get('memory'):
        old = store.get('memory') or {}
        if old.get('summary'):
            log = store.setdefault('memory_log', [])
            if not any(x.get('summary') == old['summary'] for x in log):
                log.append(old)
            store['memory_log'] = log[-40:]
        store['memory'] = patch['memory']
    archive(store['chat'])                       # 지난달까지 대화는 월별 기록으로 (지워지기 전에)
    cut = (now() - timedelta(days=KEEP_DAYS)).strftime('%Y-%m-%d')
    store['chat'] = sorted((r for r in store['chat'] if r['at'][:10] >= cut), key=lambda r: r['at'])
    store['updated_at'] = stamp()
    return store


def main():
    global TZ
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['chat', 'letter', 'reply', 'memory', 'nudge', 'followup', 'peek', 'apply'])
    ap.add_argument('--state')
    ap.add_argument('patch', nargs='?')
    ap.add_argument('--date', default='')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--out')
    a = ap.parse_args()
    cfg = load(CONFIG, None) or {}
    try:
        TZ = ZoneInfo(C(cfg, 'timezone'))
    except Exception:
        pass
    if a.mode == 'apply':
        try:
            with open(a.patch, encoding='utf-8') as f:
                patch = json.load(f)
        except (OSError, TypeError):
            print('덧붙일 결과가 없어요.')
            return
        write(STORE, apply(load_store(), patch))
        print('저장했어요.')
        return
    if a.mode == 'peek':            # 워크플로 '기다리기' 단계용: "기다릴 초 · 답 안 한 내 마지막 메시지 id(없으면 -)" 한 줄만
        store = load_store()
        up = store.get('answered_upto') or ''
        pend = [r for r in store['view'] if r['from'] == 'me' and r['at'] > up]
        print(max(0, int(float(C(cfg, 'reply_wait')) * 60)), pend[-1]['id'] if pend else '-')
        return
    if not cfg:
        sys.exit(f'{CONFIG} 를 읽지 못했어요. 사이트 설정에서 먼저 저장해 주세요.')
    store = load_store()
    if a.mode == 'chat':
        patch = make_chat(store, cfg)
    elif a.mode == 'letter':
        patch = make_letter(store, cfg, a.date or letter_day(), a.force)
    elif a.mode == 'reply':
        patch = make_reply(store, cfg, a.date or letter_day())
    elif a.mode == 'nudge':
        patch = make_nudge(store, cfg, a.force, a.state)
    elif a.mode == 'followup':
        patch = make_followup(store, cfg, a.state)
    else:
        mem = make_memory(store, cfg, force=True)
        patch = {'memory': mem} if mem else None
    if patch and a.out:
        write_plain(a.out, patch)
        print('만들었어요.')


if __name__ == '__main__':
    main()
