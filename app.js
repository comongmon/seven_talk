/* ==========================================================================
   app.js — 화면 동작 (채팅 · 편지 · 설정 · 설치 마법사 · 일반 알림)
   데이터는 항상 Core.readJSON / Core.modifyJSON 으로만 읽고 씀.
   콘솔에 대화 내용 · 토큰 · 열쇠를 찍지 않음.
   ========================================================================== */
(function () {
    'use strict';

    // ------------------------------------------------------------ 기본
    var CHAT = 'data/chat.json', CFG = 'data/config.json';
    var START_AI_NAME = '테오', START_USER_NAME = '마리나';   // 설정이 아직 없을 때 미리 채워 두는 이름
    var EMPTY = function () { return { chat: [], letters: {}, memory: { summary: '', upto: '' } }; };
    var DEF = {
        ai_name: 'AI', user_name: '나', timezone: 'Asia/Seoul', temperature: 0.95, max_bubbles: 4, one_sentence: false,
        max_chat_replies_per_day: 60, max_letter_replies: 5, memory_every: 40, memory_chars: 600, history: 30, history_days: 3, reply_wait: 3
    };
    var PROMPT_DEF = {
        chat: '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.',
        letter: '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.',
        reply: '짧은 추신. 2~5문장.',
        photo: '아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. 그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.',
        nudge: '한동안 대화가 없었어. 지금 시간과 최근 대화에 어울리게, 짧은 말풍선 1~2개로 먼저 말을 걸어.',
        burst: '앞에서 먼저 보낸 메시지에 아직 답이 없어. 보고 싶은 마음, 서운함, 궁금함이 조금씩 드러나게, 짧은 말풍선 1~2개로.'
    };
    var PDEF = {   // 먼저 말 걸기 기본값 (ai.py NUDGE_DEF 와 같게)
        on: false, gap_hours: 1, per_day: 3, quiet_from: 1, quiet_to: 8,
        burst: false, burst_chance: 30, burst_min: 3, burst_max: 7, wait_min: 3, wait_max: 10
    };
    var REACTIONS = ['❤️', '👍', '😆', '😮', '😢', '✅'];   // 꾹 눌러 공감 (카톡처럼)
    var FONT_SIZES = [[13, '작게'], [15, '보통'], [17, '크게'], [19, '아주 크게']];
    var EMOJI_FALLBACK = ('😀 😁 😂 🤣 😊 🥰 😍 😘 😉 😎 🤔 😳 🥺 😢 😭 😤 😡 😱 😴 🤗 🙄 😏 😅 😆 🙃 😇 🤭 🫠 🥲 😋 ' +
        '👍 👏 🙏 💪 👋 🤝 ✌️ 👌 🫶 ❤️ 🧡 💛 💚 💙 💜 🖤 💕 💔 ✨ 🔥 🎉 🌸 ☀️ 🌙 ⭐ ☕ 🍰 🍜 🐶 🐱').split(' ');
    var EMOJI_GROUPS = window.EMOJI_GROUPS || [{ icon: '😀', name: '이모지', list: EMOJI_FALLBACK }];
    function recentEmojis() { try { return JSON.parse(localStorage.getItem('emo_recent') || '[]'); } catch (e) { return []; } }
    function addRecent(e) {
        var r = recentEmojis().filter(function (x) { return x !== e; });
        r.unshift(e);
        try { localStorage.setItem('emo_recent', JSON.stringify(r.slice(0, 24))); } catch (er) {}
    }
    function emojiGroups() {   // 최근 쓴 것 + 갈래별
        var r = recentEmojis();
        return (r.length ? [{ icon: '🕘', name: '최근', list: r }] : []).concat(EMOJI_GROUPS);
    }
    function firstEmoji(text) {   // 키보드로 넣은 글에서 첫 이모지 하나 (국기 · 피부색 · 합친 이모지 포함)
        var parts = typeof Intl !== 'undefined' && Intl.Segmenter
            ? Array.from(new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(text), function (x) { return x.segment; })
            : Array.from(text);
        return parts.find(function (g) { return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g); }) || '';
    }
    var BIG_EMOJI_RE = /^(?:\p{Regional_Indicator}{2}\s*|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic})*️?\s*){1,3}$/u;

    var $ = function (s, r) { return (r || document).querySelector(s); };
    var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
    var isTouch = matchMedia('(pointer: coarse)').matches;

    var store = EMPTY(), cfg = {};
    var st = {
        tab: 'chat', shown: 200,
        running: false, again: false, failed: false, timer: null, lastSave: Promise.resolve(),
        unsaved: {},                      // 아직 저장 안 끝난 내 메시지 id → 메시지
        letter: null, letterBusy: '',     // 열어 둔 편지 날짜, 'get' | 'reply' | 'rewrite'
        memBusy: false, dirty: {}, loaded: false
    };

    // ------------------------------------------------------------ 시간 · id (ai.py 와 같은 모양)
    function stamp(d) {   // 2026-11-28T20:00:05+09:00
        d = d || new Date();
        var p = function (n) { return String(Math.abs(n)).padStart(2, '0'); }, o = -d.getTimezoneOffset();
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
            + (o >= 0 ? '+' : '-') + p(Math.trunc(o / 60)) + ':' + p(o % 60);
    }
    var uid = function (pre) { return pre + Date.now().toString(16) + Math.random().toString(16).slice(2, 6); };
    function ymd(d) { return stamp(d).slice(0, 10); }
    function letterDay() { return ymd(new Date(Date.now() - 5 * 3600 * 1000)); }   // 새벽 5시 전은 어제
    var WEEK = '일월화수목금토';
    function dateLabel(day) {
        var a = day.split('-').map(Number), d = new Date(a[0], a[1] - 1, a[2]);
        return a[0] + '년 ' + a[1] + '월 ' + a[2] + '일 ' + WEEK[d.getDay()] + '요일';
    }
    function timeLabel(at) {
        var h = +at.slice(11, 13), m = at.slice(14, 16);
        return (h < 12 ? '오전 ' : '오후 ') + (h % 12 || 12) + ':' + m;
    }
    function shortDate(at) { return at ? +at.slice(5, 7) + '월 ' + +at.slice(8, 10) + '일 ' + timeLabel(at) : ''; }

    // ------------------------------------------------------------ 글자
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function linkify(html) {
        return html.replace(/https?:\/\/[^\s<]+[^\s<.,!?)'"\]]/g, function (u) {
            return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>';
        });
    }
    var OOC_RE = /\*\s*OOC\s*[:：][\s\S]*?\*/gi;
    function noOOC(t) { return String(t || '').replace(OOC_RE, ' ').replace(/[ \t]{2,}/g, ' ').trim(); }
    var PHOTO_RE = /^\(\s*사진\s*[:：]\s*([^()]+?)\s*\)$/;
    function aiName() { return cfg.ai_name || START_AI_NAME; }

    // ------------------------------------------------------------ 토스트 · 작은 창
    var toastT;
    function toast(msg, ms) {
        var t = $('#toast');
        t.textContent = msg; t.classList.add('show');
        clearTimeout(toastT); toastT = setTimeout(function () { t.classList.remove('show'); }, ms || 2000);
    }
    function errMsg(e) {
        if (!e) return '문제가 생겼어요.';
        if (e.code === 'notoken') return 'GitHub 토큰을 먼저 넣어 주세요. (설정 → 이 기기)';
        if (e.code === 'nokey') return '이 기기에 열쇠가 없어요. (설정 → 이 기기)';
        if (e.code === 'badkey') return '열쇠가 맞지 않아요. (설정 → 이 기기에서 열쇠 확인)';
        if (e.status === 401 || e.status === 403 || e.status === 404) return '토큰 권한(Contents·Actions 읽기/쓰기)을 확인해 주세요.';
        if (e instanceof TypeError) return '인터넷 연결을 확인해 주세요.';
        return e.message || '문제가 생겼어요.';
    }
    function modal(opts) {   // { title, body(html|node), buttons:[{label, cls, value}] } → Promise(value)
        return new Promise(function (resolve) {
            var w = $('#modal'), b = $('#modal-body');
            b.innerHTML = '<div class="mh"></div><div class="mb"></div><div class="mf"></div>';
            $('.mh', b).textContent = opts.title || '';
            if (typeof opts.body === 'string') $('.mb', b).innerHTML = opts.body; else if (opts.body) $('.mb', b).appendChild(opts.body);
            (opts.buttons || [{ label: '닫기', value: null }]).forEach(function (bt) {
                var x = document.createElement('button');
                x.className = 'btn ' + (bt.cls || ''); x.textContent = bt.label;
                x.onclick = function () { close(typeof bt.value === 'function' ? bt.value() : bt.value); };
                $('.mf', b).appendChild(x);
            });
            function close(v) { w.hidden = true; w.onclick = null; resolve(v); }
            w.onclick = function (e) { if (e.target === w) close(null); };
            w.hidden = false;
            modal.close = close;
            if (opts.onOpen) opts.onOpen(b);
        });
    }
    function confirmBox(msg, ok, danger) {
        return modal({ title: msg, buttons: [{ label: '취소', value: false }, { label: ok || '확인', cls: danger ? 'danger' : 'primary', value: true }] });
    }
    function copy(text) {
        var done = function () { toast('복사했어요'); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
        function fallback() {
            var t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
            document.body.appendChild(t); t.select();
            try { document.execCommand('copy'); done(); } catch (e) { toast('복사하지 못했어요'); }
            t.remove();
        }
    }
    function autosize(t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, t.classList.contains('field') ? 2000 : 140) + 'px'; }

    // ------------------------------------------------------------ 일반 알림 (앱이 켜져 있거나 잠깐 내려가 있을 때만)
    //   안드로이드 크롬은 알림을 띄우려면 서비스 워커가 있어야 해서, 알림 띄우기만 하는 아주 작은 sw.js 를 씀 (캐시·푸시 없음)
    function notifyOn() { return localStorage.getItem('notify') === '1' && 'Notification' in window && Notification.permission === 'granted'; }
    var swReg = null;
    function registerSW() {
        if (!('serviceWorker' in navigator)) return Promise.resolve(null);
        return navigator.serviceWorker.register('sw.js').then(function (r) { swReg = r; return r; }, function () { return null; });
    }
    function notify(title, body, tag) {
        if (!notifyOn() || document.visibilityState === 'visible') return;
        var opt = { body: body, tag: tag || 'talk', icon: 'icon-192.png', badge: 'icon-192.png', renotify: true };
        (swReg ? Promise.resolve(swReg) : registerSW()).then(function (r) {
            if (r && r.showNotification) return r.showNotification(title, opt);
            try { new Notification(title, opt); } catch (e) {}
        }).catch(function () {});
    }


    // ------------------------------------------------------------ 테마 (config.theme = { name, deco_me, deco_ai })
    var THEMES = [
        ['kakao', '카톡 기본', '#bacee0', '#ffffff', '#fee500', '', ''],
        ['pink', '핑크', '#ffffff', '#ffffff', '#ffffff', '#f3ece2', '#fae5eb'],
        ['mint', '민트', '#ffffff', '#ffffff', '#ffffff', '#f3ece2', '#e0f3ea'],
        ['lavender', '라벤더', '#ffffff', '#ffffff', '#ffffff', '#f3ece2', '#ece6fb']
    ];
    function themeCfg() { return cfg.theme || {}; }
    function applyTheme(t) {
        t = t || themeCfg();
        var name = t.name && t.name !== 'kakao' ? t.name : '';
        var root = document.documentElement;
        if (name) root.setAttribute('data-theme', name); else root.removeAttribute('data-theme');
        try { localStorage.setItem('theme', name); } catch (e) {}
        var meta = document.querySelectorAll('meta[name=theme-color]');
        var th = THEMES.find(function (x) { return x[0] === (name || 'kakao'); });
        if (name && th) meta.forEach(function (m) { m.setAttribute('content', th[2]); });
        ['me', 'ai'].forEach(function (who) {
            var p = t['deco_' + who];
            if (!p) { root.classList.remove('deco-' + who); root.style.removeProperty('--deco-' + who); return; }
            Core.imageURL(p).then(function (u) {
                if (!u) return;
                root.style.setProperty('--deco-' + who, 'url("' + u + '")');
                root.classList.add('deco-' + who);
            }).catch(function () {});
        });
        if (!t.bg) { root.classList.remove('has-bg'); root.style.removeProperty('--chat-bg'); }
        else Core.imageURL(t.bg).then(function (u) {
            if (!u) return;
            root.style.setProperty('--chat-bg', 'url("' + u + '")');
            root.classList.add('has-bg');
        }).catch(function () {});
    }
    (function () { try { var n = localStorage.getItem('theme'); if (n) document.documentElement.setAttribute('data-theme', n); } catch (e) {} })();

    // 글씨 크기는 기기마다 따로 (폰 · PC 화면 크기가 달라서)
    function fontSize() { var v = 15; try { v = +localStorage.getItem('fs') || 15; } catch (e) {} return v; }
    function applyFS() { document.documentElement.style.setProperty('--chat-fs', fontSize() + 'px'); }
    applyFS();

    // 꾸미기 그림 · 이모티콘은 투명 배경을 살려야 해서 PNG 로 줄여서 올림 (움직이는 GIF 는 그대로). 암호화는 Core.seal 그대로
    async function uploadPNG(file, max, prefix) {
        var bytes;
        if (file.type === 'image/gif' && file.size < 1500000) bytes = new Uint8Array(await file.arrayBuffer());
        else {
            var bmp = await createImageBitmap(file);
            var s = Math.min(1, (max || 240) / Math.max(bmp.width, bmp.height));
            var c = document.createElement('canvas');
            c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
            c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
            var blob = await new Promise(function (r) { c.toBlob(r, 'image/png'); });
            bytes = new Uint8Array(await blob.arrayBuffer());
        }
        var p = 'data/images/' + (prefix || 'profile/deco_') + Date.now() + '_' + Math.random().toString(36).slice(2, 7) + '.enc';
        await Core.api('/contents/' + p, { method: 'PUT', body: { message: '꾸미기', content: btoa(await Core.seal(bytes)), branch: 'main' } });
        return p;
    }
    async function saveTheme(fn, msg) {
        cfg = await Core.modifyJSON(CFG, {}, function (d) { d.theme = d.theme || {}; fn(d.theme); }, msg || '설정: 테마');
        applyTheme(); renderChat(false);
    }

    // ------------------------------------------------------------ 시작
    function boot() {
        if (localStorage.getItem('notify') === '1') registerSW();
        if (!Core.token() || !Core.keyText()) return showSetup();
        showApp();
        loadAll(true);
    }
    function showApp() { $('#setup').hidden = true; $('#app').hidden = false; }

    async function loadAll(first) {
        try {
            var r = await Promise.all([Core.readJSON(CFG, null), Core.readJSON(CHAT, EMPTY())]);
            cfg = r[0].data || {};
            setStore(r[1].data);
            st.loaded = true;
            renderHeader(); applyTheme(); renderChat(true);
            if (st.tab === 'letters') renderLetters();
            if (st.tab === 'settings' && !Object.keys(st.dirty).length) renderSettings();
            if (first && !r[0].data) { switchTab('settings'); toast('먼저 이름 · 프롬프트 · 모델을 저장해 주세요', 3000); }
            else if (first) tzCheck();
        } catch (e) {
            if (e.code === 'nokey' || e.code === 'badkey' || e.code === 'notoken') {
                if (first) { toast(errMsg(e), 3000); return showSetup(e.code); }
            }
            toast(errMsg(e), 3000);
        }
    }
    function setStore(d) {
        store = d || EMPTY();
        store.chat = store.chat || []; store.letters = store.letters || {}; store.memory = store.memory || { summary: '', upto: '' };
        Object.keys(st.unsaved).forEach(function (id) {   // 저장 중인 내 메시지는 화면에 계속
            if (!store.chat.some(function (x) { return x.id === id; })) store.chat.push(st.unsaved[id]);
        });
    }
    function tzCheck() {
        var tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {}
        var want = cfg.timezone || DEF.timezone;
        if (tz && want && tz !== want) toast('이 기기 시간대(' + tz + ')와 설정 시간대(' + want + ')가 달라요', 3500);
    }

    // ------------------------------------------------------------ 설치 마법사
    async function showSetup(reason) {
        $('#app').hidden = true; $('#setup').hidden = false;
        $('#setup-key').hidden = true;
        if (Core.token() && reason !== 'notoken') { $('#in-token').value = ''; await afterToken(); }
    }
    $('#btn-token').onclick = async function () {
        var v = $('#in-token').value.trim(), err = $('#err-token');
        err.textContent = '';
        if (!v) { err.textContent = '토큰을 붙여 넣어 주세요.'; return; }
        var old = Core.token();
        Core.token(v);
        this.disabled = true;
        try {
            await Core.api('');
            $('#in-token').value = '';
            await afterToken();
        } catch (e) {
            Core.token(old || '');
            err.textContent = e.status === 404 || e.status === 401 || e.status === 403
                ? '저장소(' + Core.repo() + ')에 들어가지 못했어요. 토큰이 이 저장소를 고른 것인지, 권한이 맞는지 확인해 주세요.'
                : errMsg(e);
        }
        this.disabled = false;
    };
    async function afterToken() {
        $('#setup-token').querySelector('h2').innerHTML = '<span class="num">✓</span> GitHub 토큰';
        $('#setup-key').hidden = false;
        var exists = false;
        try { exists = (await Core.api('/contents/data/config.json?ref=main&t=' + Date.now(), { raw: true })).status === 200; } catch (e) {}
        $('#key-new').hidden = exists; $('#key-paste').hidden = !exists;
        if (Core.keyText() && !exists) { $('#key-made').hidden = false; $('#key-text').textContent = Core.keyText(); $('#btn-newkey').hidden = true; }
    }
    $('#btn-newkey').onclick = function () {
        var k = Core.newKey();
        Core.keyText(k);
        $('#key-text').textContent = k; $('#key-made').hidden = false; this.hidden = true;
    };
    $('#btn-copykey').onclick = function () { copy($('#key-text').textContent); };
    $('#chk-key').onchange = function () { $('#btn-keydone').disabled = !this.checked; };
    $('#btn-keydone').onclick = function () { showApp(); switchTab('settings'); loadAll(true); };
    $('#btn-pastekey').onclick = async function () {
        var v = $('#in-key').value.replace(/\s+/g, ''), err = $('#err-key');
        err.textContent = '';
        if (!v) { err.textContent = '열쇠를 붙여 넣어 주세요.'; return; }
        Core.keyText(v);
        this.disabled = true;
        try {
            await Core.readJSON(CFG, null);
            $('#in-key').value = '';
            showApp(); loadAll(true);
        } catch (e) {
            Core.keyText('');
            err.textContent = e.code === 'badkey' ? '열쇠가 맞지 않아요. 다시 확인해 주세요.' : errMsg(e);
        }
        this.disabled = false;
    };

    // ------------------------------------------------------------ 탭
    function switchTab(t) {
        if (st.tab === 'settings' && t !== 'settings' && Object.keys(st.dirty).length) toast('저장하지 않은 설정이 있어요');
        st.tab = t;
        $$('#tabbar button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === t); });
        ['chat', 'letters', 'settings'].forEach(function (x) { $('#tab-' + x).hidden = x !== t; });
        if (t === 'chat') { renderChat(true); }
        if (t === 'letters') renderLetters();
        if (t === 'settings' && !Object.keys(st.dirty).length) renderSettings();
    }
    $$('#tabbar button').forEach(function (b) { b.onclick = function () { switchTab(b.dataset.tab); }; });

    // ------------------------------------------------------------ 위 막대
    async function setAvatar(el, big) {
        var n = aiName();
        el.textContent = n.slice(0, 1);
        if (cfg.ai_photo) {
            try {
                var u = await Core.imageURL(cfg.ai_photo);
                if (u) el.innerHTML = '<img alt="" src="' + u + '">';
            } catch (e) {}
        }
    }
    function renderHeader() {
        $('#top-name').textContent = aiName();
        setAvatar($('#top-avatar'));
        document.title = aiName();
    }

    // ------------------------------------------------------------ 채팅 그리기
    var msgs = $('#msgs');
    function atBottom() { return msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80; }
    function scrollBottom() { msgs.scrollTop = msgs.scrollHeight; }

    function renderChat(toBottom) {
        if (st.tab !== 'chat') return;
        var keep = !toBottom && !atBottom(), prevTop = msgs.scrollTop;
        var rows = store.chat, start = Math.max(0, rows.length - st.shown), html = [];
        var typing = isTyping();   // 기다리는 시간이 지나 답장을 쓰기 시작한 때부터 "읽음" · "입력 중…"
        st.readUpto = typing ? stamp(new Date(st.typingFrom)) : (store.answered_upto || '');
        var status = $('#top-status');
        if (status) status.hidden = !typing;
        if (start > 0) html.push('<div class="more">위로 올리면 더 보여요</div>');
        if (!rows.length && st.loaded) html.push('<div class="empty">' + esc(aiName()) + '에게 첫 메시지를 보내 보세요.</div>');
        var lastMine = null;
        for (var j = rows.length - 1; j >= 0; j--) if (rows[j].from === 'me') { lastMine = rows[j].id; break; }
        for (var i = start; i < rows.length; i++) {
            var r = rows[i], prev = rows[i - 1], next = rows[i + 1];
            var day = (r.at || '').slice(0, 10);
            var newDay = !prev || (prev.at || '').slice(0, 10) !== day || i === start;
            if (newDay) html.push('<div class="day"><span>' + dateLabel(day) + '</span></div>');
            var first = newDay || !prev || prev.from !== r.from || (prev.at || '').slice(0, 16) !== (r.at || '').slice(0, 16);
            var showTime = !next || next.from !== r.from || (next.at || '').slice(0, 16) !== (r.at || '').slice(0, 16) || (next.at || '').slice(0, 10) !== day;
            html.push(rowHTML(r, first, showTime, st.failed && r.id === lastMine && !st.running));
        }
        if (typing) {
            var lastAi = rows.length && rows[rows.length - 1].from === 'ai';
            html.push('<div class="row ai' + (lastAi ? '' : ' first') + '">' + (lastAi ? '' : '<div class="avatar" data-avatar></div>') +
                '<div class="col">' + (lastAi ? '' : '<div class="name">' + esc(aiName()) + '</div>') +
                '<div class="line"><div class="bubble typing"><i></i><i></i><i></i></div></div></div></div>');
        }
        msgs.innerHTML = html.join('');
        $$('[data-avatar]', msgs).forEach(function (a) { setAvatar(a); });
        $$('img[data-src]', msgs).forEach(loadImg);
        if (toBottom) scrollBottom();
        else if (keep) msgs.scrollTop = prevTop;
        else scrollBottom();
    }
    function rowHTML(r, first, showTime, retry) {
        var me = r.from === 'me', text = me ? noOOC(r.text) : String(r.text || ''), body;
        var cls = 'row ' + (me ? 'me' : 'ai') + (first ? ' first' : '') + (st.unsaved[r.id] ? ' pending' : '');
        var unread = me && (text || r.img) && (r.at || '') > (st.readUpto || '');
        if (r.sticker) {
            body = '<div class="stk-msg" data-hold><img alt="이모티콘" data-src="' + esc(r.img) + '"></div>';
        } else if (r.img) {
            body = '<div class="photo' + (r.land ? ' land' : '') + '" data-hold data-view="' + esc(r.img) + '"><img alt="사진" data-src="' + esc(r.img) + '"></div>';
            if (text) body += '</div><div class="line"><div class="bubble" data-hold>' + linkify(esc(text)) + '</div>';
        } else if (me && !text) {
            body = '<div class="chip" data-hold data-ooc>OOC</div>';
        } else if (!me && PHOTO_RE.test(text.trim())) {
            body = '<div class="photo card" data-hold><div class="cam">📷</div><div>' + esc(PHOTO_RE.exec(text.trim())[1]) + '</div></div>';
        } else if (BIG_EMOJI_RE.test(text.trim())) {
            body = '<div class="big-emoji" data-hold>' + esc(text.trim()) + '</div>';
        } else {
            body = '<div class="bubble" data-hold>' + linkify(esc(text)) + '</div>';
        }
        var meta = (unread ? '<span class="unread">1</span>' : '') + (showTime && r.at ? '<span class="time">' + timeLabel(r.at) + '</span>' : '');
        var tail = (r.fav ? '<span class="fav-mark">♥</span>' : '') + (meta ? '<span class="meta">' + meta + '</span>' : '') +
            (retry ? '<button class="retry" data-retry aria-label="다시 요청"><svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg></button>' : '');
        var line = '<div class="line">' + body + tail + '</div>' +
            (r.react ? '<div class="react" data-react-id="' + esc(r.id) + '">' + esc(r.react) + '</div>' : '');
        if (me) return '<div class="' + cls + '" data-id="' + esc(r.id) + '"><div class="col">' + line + '</div></div>';
        return '<div class="' + cls + '" data-id="' + esc(r.id) + '">' + (first ? '<div class="avatar" data-avatar></div>' : '') +
            '<div class="col">' + (first ? '<div class="name">' + esc(aiName()) + '</div>' : '') + line + '</div></div>';
    }
    async function loadImg(img) {
        try { var u = await Core.imageURL(img.dataset.src); if (u) img.src = u; } catch (e) {}
    }

    msgs.addEventListener('scroll', function () {
        if (msgs.scrollTop < 40 && store.chat.length > st.shown) {
            var h = msgs.scrollHeight;
            st.shown += 200;
            var keepTop = msgs.scrollTop;
            renderChatKeep(h, keepTop);
        }
    });
    function renderChatKeep(h, top) {
        if (st.tab !== 'chat') return;
        renderChat(false);
        msgs.scrollTop = msgs.scrollHeight - h + top;
    }

    msgs.addEventListener('click', function (e) {
        var rc = e.target.closest('[data-react-id]');
        if (rc) { msgMenu(find(rc.dataset.reactId)); return; }
        if (e.target.closest('[data-retry]')) { st.failed = false; st.typingFrom = Date.now() + replyWaitMs(); requestAI(); return; }
        var v = e.target.closest('[data-view]');
        if (v && !holdFired) openViewer(v.dataset.view);
        var chip = e.target.closest('[data-ooc]');
        if (chip) {   // 두 번 누르면 원문 수정
            var now = Date.now();
            if (now - (chip._t || 0) < 400) { var row = chip.closest('.row'); editMsg(find(row.dataset.id)); chip._t = 0; }
            else chip._t = now;
        }
    });
    async function openViewer(p) {
        var u = await Core.imageURL(p).catch(function () { return ''; });
        if (!u) return;
        $('#viewer-img').src = u; $('#viewer').hidden = false;
    }
    $('#viewer').onclick = function () { this.hidden = true; $('#viewer-img').src = ''; };

    // ------------------------------------------------------------ 꾹 누르기 (500ms · PC는 오른쪽 클릭)
    var holdT = null, holdFired = false, holdXY = null;
    function bindHold(root, onHold) {
        root.addEventListener('pointerdown', function (e) {
            var t = e.target.closest('[data-hold]');
            holdFired = false;
            if (!t || e.button === 2) return;
            holdXY = [e.clientX, e.clientY];
            clearTimeout(holdT);
            holdT = setTimeout(function () { holdFired = true; if (navigator.vibrate) navigator.vibrate(15); onHold(t); }, 500);
        });
        var cancel = function () { clearTimeout(holdT); };
        root.addEventListener('pointerup', cancel);
        root.addEventListener('pointercancel', cancel);
        root.addEventListener('pointermove', function (e) {
            if (holdXY && Math.hypot(e.clientX - holdXY[0], e.clientY - holdXY[1]) > 10) cancel();
        });
        root.addEventListener('contextmenu', function (e) {
            var t = e.target.closest('[data-hold]');
            if (!t) return;
            e.preventDefault();
            if (!isTouch && !holdFired) onHold(t);
        });
    }
    bindHold(msgs, function (t) { var row = t.closest('.row'); if (row) msgMenu(find(row.dataset.id)); });

    function find(id) { return store.chat.find(function (x) { return x.id === id; }); }
    function sheet(preview, items, react) {   // react: { now: 지금 공감, pick: function(이모지) }
        var w = $('#sheet'), b = $('#sheet-body');
        b.innerHTML = preview ? '<div class="preview">' + esc(preview) + '</div>' : '';
        if (react) {
            var bar = document.createElement('div');
            bar.className = 'react-bar';
            var btn = function (e, parent) {
                var x = document.createElement('button');
                x.type = 'button'; x.textContent = e; x.className = react.now === e ? 'on' : '';
                x.setAttribute('aria-label', '공감 ' + e);
                x.onclick = function () { w.hidden = true; if (parent !== bar) addRecent(e); react.pick(e); };
                parent.appendChild(x);
            };
            var quick = REACTIONS.slice();
            if (react.now && quick.indexOf(react.now) < 0) quick[quick.length - 1] = react.now;   // 지금 단 공감은 늘 보이게
            quick.forEach(function (e) { btn(e, bar); });
            var more = document.createElement('button');   // ＋ → 이모지 전체
            more.type = 'button'; more.className = 'more'; more.textContent = '＋'; more.setAttribute('aria-label', '다른 이모지');
            more.onclick = function () {
                b.innerHTML = '<div class="preview">다른 이모지로 공감</div>';
                var kb = document.createElement('input');   // 삼성 · 아이폰 키보드의 이모지도 그대로
                kb.type = 'text'; kb.className = 'react-input'; kb.placeholder = '키보드로 이모지 입력'; kb.setAttribute('enterkeyhint', 'done');
                kb.oninput = function () { var e = firstEmoji(kb.value); if (e) { w.hidden = true; addRecent(e); react.pick(e); } };
                b.appendChild(kb);
                var grid = document.createElement('div');
                grid.className = 'react-grid';
                emojiGroups().forEach(function (g) {
                    var h = document.createElement('div');
                    h.className = 'emo-sec'; h.textContent = g.name;
                    grid.appendChild(h);
                    g.list.forEach(function (e) { btn(e, grid); });
                });
                b.appendChild(grid);
            };
            bar.appendChild(more);
            b.appendChild(bar);
        }
        items.forEach(function (it) {
            var x = document.createElement('button');
            x.className = it.cls || ''; x.textContent = it.label;
            x.onclick = function () { w.hidden = true; it.run(); };
            b.appendChild(x);
        });
        w.onclick = function (e) { if (e.target === w) w.hidden = true; };
        w.hidden = false;
    }
    function msgMenu(r) {
        if (!r) return;
        var shown = r.from === 'me' ? noOOC(r.text) : String(r.text || '');
        sheet(shown || (r.sticker ? '(이모티콘)' : r.img ? '(사진)' : '(OOC)'), [
            { label: r.fav ? '♡ 하트 취소' : '♥ 하트', run: function () { patchMsg(r.id, function (x) { if (x.fav) delete x.fav; else x.fav = true; }); } },
            { label: '수정', run: function () { editMsg(r); } },
            { label: '복사', run: function () { copy(shown || r.text || ''); } },
            { label: '삭제', cls: 'danger', run: async function () {
                if (!(await confirmBox('이 말풍선을 지울까요?', '삭제', true))) return;
                store.chat = store.chat.filter(function (x) { return x.id !== r.id; });
                renderChat(false);
                try {
                    var d = await Core.modifyJSON(CHAT, EMPTY(), function (d) { d.chat = d.chat.filter(function (x) { return x.id !== r.id; }); }, '삭제');
                    setStore(d); renderChat(false);
                } catch (e) { toast(errMsg(e)); loadAll(); }
            } }
        ], { now: r.react, pick: function (e) { patchMsg(r.id, function (x) { if (x.react === e) delete x.react; else x.react = e; }); } });
    }
    async function patchMsg(id, fn) {
        var local = find(id);
        if (local) { fn(local); renderChat(false); }
        try {
            var d = await Core.modifyJSON(CHAT, EMPTY(), function (d) {
                var x = d.chat.find(function (y) { return y.id === id; });
                if (x) fn(x);
            }, '고침');
            setStore(d); renderChat(false);
        } catch (e) { toast(errMsg(e)); loadAll(); }
    }
    function editMsg(r) {
        if (!r) return;
        var ta = document.createElement('textarea');
        ta.className = 'field'; ta.value = r.text || ''; ta.rows = 4;
        modal({
            title: '수정', body: ta,
            buttons: [{ label: '취소', value: null }, { label: '저장', cls: 'primary', value: function () { return ta.value; } }],
            onOpen: function () { autosize(ta); ta.oninput = function () { autosize(ta); }; ta.focus(); }
        }).then(function (v) {
            if (v == null || v === r.text) return;
            if (!v.trim() && !r.img) { toast('빈 말풍선은 삭제로 지워 주세요'); return; }
            patchMsg(r.id, function (x) { x.text = v; });
        });
    }

    // ------------------------------------------------------------ 보내기
    var input = $('#input');
    input.addEventListener('input', function () { autosize(input); });
    input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !isTouch && !e.isComposing) { e.preventDefault(); send(); }
    });
    input.addEventListener('focus', function () { if (isTouch) document.body.classList.add('typing-on'); setTimeout(scrollBottom, 250); });
    input.addEventListener('blur', function () { document.body.classList.remove('typing-on'); });
    $('#composer').addEventListener('submit', function (e) { e.preventDefault(); send(); if (isTouch) input.focus(); });

    function addMine(m) {
        st.unsaved[m.id] = m;
        store.chat.push(m);
        renderChat(true);
        var p = Core.modifyJSON(CHAT, EMPTY(), function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '메시지');
        st.lastSave = p.catch(function () {});
        return p.then(function () { delete st.unsaved[m.id]; renderChat(false); }, function (e) {
            delete st.unsaved[m.id];
            store.chat = store.chat.filter(function (x) { return x.id !== m.id; });
            renderChat(false);
            throw e;
        });
    }
    async function send() {
        var text = input.value.trim();
        if (!text) return;
        input.value = ''; autosize(input);
        var m = { id: uid('m'), from: 'me', text: text, at: stamp() };
        try { await addMine(m); }
        catch (e) { input.value = text + (input.value ? '\n' + input.value : ''); autosize(input); toast('저장하지 못했어요. ' + errMsg(e), 3000); return; }
        if (!noOOC(text)) { toast('다음 답부터 반영돼요'); return; }
        schedule();
    }
    // 답장 기다리는 시간 (설정 → AI). 실제로 기다리는 건 GitHub 쪽 (ai.yml '기다리기') — 앱을 닫아도 답장이 오게
    function replyWaitMs() { var m = cfg.reply_wait; if (m == null || m === '') m = DEF.reply_wait; return Math.max(0, +m || 0) * 60000; }
    function isTyping() { return st.running && Date.now() >= (st.typingFrom || 0); }
    function hasPending() {
        var up = store.answered_upto || '';
        return store.chat.some(function (r) { return r.from === 'me' && (noOOC(r.text) || r.img) && (r.at || '') > up; });
    }
    function schedule() {   // 마지막으로 보낸 뒤 4초 동안 더 안 보내면 한 번 요청 (답장은 그 뒤 '기다리는 시간'이 지나야 씀)
        clearTimeout(st.timer); clearTimeout(st.typingT);
        st.typingFrom = Date.now() + 4000 + replyWaitMs();
        st.typingT = setTimeout(function () { renderChat(false); }, 4000 + replyWaitMs() + 100);
        st.timer = setTimeout(async function () { await st.lastSave; requestAI(); }, 4000);
    }

    $('#btn-photo').onclick = function () { $('#file-photo').click(); };
    $('#file-photo').onchange = async function () {
        var f = this.files && this.files[0];
        this.value = '';
        if (!f) return;
        toast('사진 올리는 중…', 4000);
        try {
            var up = await Core.uploadImage(f, 'chat');
            var cap = input.value.trim();
            input.value = ''; autosize(input);
            await addMine({ id: uid('m'), from: 'me', text: cap, img: up.path, land: up.land, at: stamp() });
            toast('사진을 보냈어요');
            schedule();
        } catch (e) { toast('사진을 보내지 못했어요. ' + errMsg(e), 3000); }
    };

    // ------------------------------------------------------------ 이모티콘 창 (이모지 · 내가 올린 이모티콘)
    var emoPanel = $('#emo-panel'), emoGrid = $('#emo-grid');
    st.emoTab = 'emoji';
    function setEmo(open) {
        emoPanel.hidden = !open;
        $('#btn-emo').classList.toggle('on', open);
        if (open) { if (isTouch) input.blur(); renderEmo(); }
        setTimeout(scrollBottom, 50);
    }
    $('#btn-emo').onclick = function () { setEmo(emoPanel.hidden); };
    input.addEventListener('focus', function () { if (isTouch && !emoPanel.hidden) setEmo(false); });
    $$('[data-emo-tab]').forEach(function (b) {
        b.onclick = function () {
            st.emoTab = b.dataset.emoTab;
            $$('[data-emo-tab]').forEach(function (x) { x.classList.toggle('on', x === b); });
            renderEmo();
        };
    });
    function renderEmo() {
        if (st.emoTab === 'emoji') {
            var groups = emojiGroups();
            emoGrid.className = 'emo-grid emoji';
            emoGrid.innerHTML = '<div class="emo-cats">' + groups.map(function (g, k) {
                return '<button type="button" data-jump="' + k + '" aria-label="' + esc(g.name) + '">' + esc(g.icon) + '</button>';
            }).join('') + '</div>' + groups.map(function (g, k) {
                return '<div class="emo-sec" data-sec="' + k + '">' + esc(g.name) + '</div>' +
                    g.list.map(function (e) { return '<button type="button" data-emoji="' + esc(e) + '">' + esc(e) + '</button>'; }).join('');
            }).join('');
            return;
        }
        var list = cfg.stickers || [];
        emoGrid.className = 'emo-grid sticker';
        emoGrid.innerHTML = '<button type="button" class="add" data-sticker-add aria-label="이모티콘 추가"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg><span>추가</span></button>' +
            list.map(function (p) { return '<button type="button" data-hold data-sticker="' + esc(p) + '"><img alt="" data-src="' + esc(p) + '"></button>'; }).join('') +
            (list.length ? '' : '<p class="emo-hint">가지고 있는 이모티콘 그림을 올려 보세요.<br>투명 배경 PNG · 움직이는 GIF 모두 돼요. 꾹 누르면 지울 수 있어요.</p>');
        $$('img[data-src]', emoGrid).forEach(loadImg);
    }
    emoGrid.addEventListener('click', function (e) {
        if (holdFired) return;
        var jump = e.target.closest('[data-jump]');
        if (jump) {   // 갈래로 바로 가기
            var sec = emoGrid.querySelector('[data-sec="' + jump.dataset.jump + '"]'), bar = emoGrid.querySelector('.emo-cats');
            if (sec) emoGrid.scrollTop = sec.offsetTop - (bar ? bar.offsetHeight : 0) - 4;
            return;
        }
        var em = e.target.closest('[data-emoji]');
        if (em) {   // 커서 자리에 넣기
            var v = em.dataset.emoji, a = input.selectionStart == null ? input.value.length : input.selectionStart, b = input.selectionEnd == null ? a : input.selectionEnd;
            input.value = input.value.slice(0, a) + v + input.value.slice(b);
            input.selectionStart = input.selectionEnd = a + v.length;
            autosize(input);
            addRecent(v);
            return;
        }
        if (e.target.closest('[data-sticker-add]')) { $('#file-sticker').click(); return; }
        var stk = e.target.closest('[data-sticker]');
        if (stk) sendSticker(stk.dataset.sticker);
    });
    bindHold(emoGrid, function (t) {
        var p = t.dataset.sticker;
        if (!p) return;
        sheet('이모티콘', [{ label: '삭제', cls: 'danger', run: async function () {
            try {
                cfg = await Core.modifyJSON(CFG, {}, function (d) { d.stickers = (d.stickers || []).filter(function (x) { return x !== p; }); }, '이모티콘 삭제');
                renderEmo();
            } catch (e) { toast(errMsg(e)); }
        } }]);
    });
    $('#file-sticker').onchange = async function () {
        var files = Array.prototype.slice.call(this.files || []);
        this.value = '';
        if (!files.length) return;
        toast('이모티콘 올리는 중…', 4000);
        try {
            var paths = [];
            for (var i = 0; i < files.length; i++) paths.push(await uploadPNG(files[i], 360, 'sticker/'));
            cfg = await Core.modifyJSON(CFG, {}, function (d) { d.stickers = (d.stickers || []).concat(paths); }, '이모티콘 추가');
            toast('이모티콘을 추가했어요');
            renderEmo();
        } catch (e) { toast('올리지 못했어요. ' + errMsg(e), 3000); }
    };
    async function sendSticker(p) {
        try { await addMine({ id: uid('m'), from: 'me', text: '', img: p, sticker: true, at: stamp() }); }
        catch (e) { toast('보내지 못했어요. ' + errMsg(e), 3000); return; }
        schedule();
    }

    async function requestAI() {
        if (st.running) { st.again = true; return; }
        st.running = true; st.failed = false; st.runAt = stamp();
        var wasBottom = atBottom();
        renderChat(wasBottom);
        var before = store.updated_at, nBefore = store.chat.filter(function (x) { return x.from === 'ai'; }).length, res;
        try { res = await Core.runAI('chat'); } catch (e) { res = 'error'; toast(errMsg(e), 3000); }
        try {
            setStore(res === 'success' ? await Core.reloadUntilChanged(CHAT, EMPTY(), before) : (await Core.readJSON(CHAT, EMPTY())).data);
        } catch (e) {}
        st.running = false;
        if (res !== 'success') {
            st.failed = true;
            if (res !== 'error') toast('답장을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 3500);
        }
        var newAi = store.chat.filter(function (x) { return x.from === 'ai'; });
        if (newAi.length > nBefore) {
            var last = newAi[newAi.length - 1];
            notify(aiName(), PHOTO_RE.test(last.text) ? '사진을 보냈어요' : last.text, 'chat');
        }
        renderChat(true);
        if (st.again) { st.again = false; if (hasPending()) requestAI(); }   // 그사이 보낸 메시지가 아직 답을 못 받았을 때만
    }

    // ------------------------------------------------------------ 위 막대 버튼 · 검색 · 하트
    $('#btn-reload').onclick = function () { toast('새로 고치는 중…', 1000); loadAll(); };
    function snippet(t) { return t.length > 120 ? t.slice(0, 120) + '…' : t; }
    function resultBtn(r, q) {
        var t = r.sticker ? '(이모티콘)' : r.img ? '(사진) ' + noOOC(r.text) : (r.from === 'me' ? noOOC(r.text) : r.text) || '(OOC)';
        var h = esc(snippet(t));
        if (q) h = h.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[&<>"']/g, function (c) { return esc(c); }), 'gi'), function (m) { return '<mark>' + m + '</mark>'; });
        var b = document.createElement('button');
        b.className = 'result';
        b.innerHTML = '<div class="rd">' + esc((r.from === 'ai' ? aiName() : '나') + ' · ' + shortDate(r.at)) + '</div><div class="rt">' + h + '</div>';
        b.onclick = function () { modal.close(null); jumpTo(r.id); };
        return b;
    }
    $('#btn-search').onclick = function () {
        var box = document.createElement('div');
        box.innerHTML = '<input type="text" placeholder="찾을 글자" style="margin-bottom:8px"><div class="res"></div>';
        var inp = $('input', box), res = $('.res', box);
        var go = function () {
            var q = inp.value.trim(); res.innerHTML = '';
            if (!q) return;
            var low = q.toLowerCase();
            var hits = store.chat.filter(function (r) { return (r.from === 'me' ? noOOC(r.text) : String(r.text || '')).toLowerCase().indexOf(low) >= 0; }).reverse();
            if (!hits.length) { res.innerHTML = '<div class="muted">찾지 못했어요.</div>'; return; }
            hits.slice(0, 100).forEach(function (r) { res.appendChild(resultBtn(r, q)); });
        };
        inp.oninput = go;
        modal({ title: '검색', body: box, onOpen: function () { inp.focus(); } });
    };
    $('#btn-favs').onclick = function () {
        var box = document.createElement('div');
        var favs = store.chat.filter(function (r) { return r.fav; }).reverse();
        if (!favs.length) box.innerHTML = '<div class="muted">아직 하트가 없어요. 말풍선을 꾹 눌러 하트를 눌러 보세요.</div>';
        favs.forEach(function (r) { box.appendChild(resultBtn(r)); });
        modal({ title: '♥ 하트 모아 보기', body: box });
    };
    function jumpTo(id) {
        var idx = store.chat.findIndex(function (x) { return x.id === id; });
        if (idx < 0) return;
        st.shown = Math.max(st.shown, store.chat.length - idx + 5);
        renderChat(false);
        var el = msgs.querySelector('[data-id="' + CSS.escape(id) + '"]');
        if (!el) return;
        el.scrollIntoView({ block: 'center' });
        el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
    }

    // ------------------------------------------------------------ 편지
    var letters = $('#letters');
    function aiReplies(lt) { return (lt.replies || []).filter(function (r) { return r.from === 'ai'; }).length; }
    function renderLetters() {
        if (st.tab !== 'letters') return;
        $('#btn-letter-back').hidden = !st.letter;
        if (st.letter && store.letters[st.letter]) return renderLetter(st.letter);
        st.letter = null;
        $('#btn-letter-back').hidden = true;
        $('#letters-title').textContent = '편지';
        var days = Object.keys(store.letters).sort().reverse(), today = letterDay(), h = [];
        if (st.letterBusy === 'get') h.push('<div class="writing"><span class="typing"><i></i><i></i><i></i></span> ' + esc(aiName()) + '이(가) 편지 쓰는 중… (1~2분)</div>');
        else if (!store.letters[today]) h.push('<button class="btn primary letter-get" id="btn-get-letter">💌 오늘 편지 받기</button>');
        if (!days.length && st.letterBusy !== 'get') h.push('<div class="empty">아직 편지가 없어요.<br>하루를 마무리할 때 받아 보세요.</div>');
        days.forEach(function (d) {
            var lt = store.letters[d], n = (lt.replies || []).length;
            h.push('<button class="letter-item" data-day="' + esc(d) + '"><div class="d">' + dateLabel(d) + (n ? '<small>답장 ' + n + '</small>' : '') +
                '</div><div class="p">' + esc((lt.body || '').slice(0, 140)) + '</div></button>');
        });
        letters.innerHTML = fixJosa(h.join(''));
        var g = $('#btn-get-letter');
        if (g) g.onclick = function () { getLetter(today, false); };
        $$('.letter-item', letters).forEach(function (b) { b.onclick = function () { st.letter = b.dataset.day; renderLetters(); letters.scrollTop = 0; }; });
    }
    function fixJosa(s) {   // 테오 칼데론이(가) → 테오 칼데론이
        return s.replace(/([가-힣])이\(가\)/g, function (m, c) { return c + ((c.charCodeAt(0) - 0xAC00) % 28 ? '이' : '가'); });
    }
    function renderLetter(d) {
        var lt = store.letters[d], limit = +(cfg.max_letter_replies || DEF.max_letter_replies);
        $('#letters-title').textContent = dateLabel(d);
        var h = ['<div class="paper" data-hold><div class="date">' + dateLabel(d) + '</div>' + linkify(esc(lt.body || '')) + '</div><div class="thread">'];
        (lt.replies || []).forEach(function (r) {
            h.push('<div class="reply ' + (r.from === 'me' ? 'me' : 'ai') + '">' + linkify(esc(r.text)) + '<div class="t">' + esc((r.from === 'me' ? '나' : aiName()) + ' · ' + shortDate(r.at)) + '</div></div>');
        });
        h.push('</div>');
        if (st.letterBusy === 'reply:' + d) h.push('<div class="writing"><span class="typing"><i></i><i></i><i></i></span> 답글 쓰는 중…</div>');
        else if (st.letterBusy === 'rewrite:' + d) h.push('<div class="writing"><span class="typing"><i></i><i></i><i></i></span> 다시 쓰는 중…</div>');
        else if (aiReplies(lt) >= limit) h.push('<div class="notice">이 편지에는 답글을 더 받을 수 없어요.</div>');
        else {
            var reps = lt.replies || [], waiting = reps.length && reps[reps.length - 1].from === 'me';
            h.push('<div class="reply-box"><textarea class="field" id="reply-in" rows="2" placeholder="답장 쓰기"></textarea><button class="btn primary" id="btn-reply">보내기</button></div>');
            if (waiting) h.push('<div class="notice"><button class="btn" id="btn-reask">답글 다시 요청</button></div>');
        }
        letters.innerHTML = h.join('');
        var ta = $('#reply-in');
        if (ta) ta.oninput = function () { autosize(ta); };
        var b = $('#btn-reply');
        if (b) b.onclick = function () { sendReply(d); };
        var ra = $('#btn-reask');
        if (ra) ra.onclick = function () { runReply(d); };
    }
    $('#btn-letter-back').onclick = function () { st.letter = null; renderLetters(); };
    bindHold(letters, function (t) {
        if (!t.classList.contains('paper') || !st.letter) return;
        var d = st.letter, lt = store.letters[d];
        sheet(dateLabel(d) + ' 편지', [
            { label: '다시 쓰기', run: async function () {
                if (!(await confirmBox('이 편지를 다시 쓸까요? 지금 편지는 사라져요.', '다시 쓰기'))) return;
                getLetter(d, true);
            } },
            { label: '복사', run: function () { copy(lt.body || ''); } },
            { label: '삭제', cls: 'danger', run: async function () {
                if (!(await confirmBox('이 편지를 지울까요? 답장도 함께 지워져요.', '삭제', true))) return;
                try {
                    setStore(await Core.modifyJSON(CHAT, EMPTY(), function (x) { delete x.letters[d]; }, '편지 삭제'));
                    st.letter = null; renderLetters();
                } catch (e) { toast(errMsg(e)); }
            } }
        ]);
    });
    async function getLetter(day, force) {
        st.letterBusy = force ? 'rewrite:' + day : 'get';
        renderLetters();
        var before = store.updated_at, res;
        try { res = await Core.runAI('letter', force ? { date: day, force: 'true' } : { date: day }); } catch (e) { res = 'error'; toast(errMsg(e), 3000); }
        try { setStore(res === 'success' ? await Core.reloadUntilChanged(CHAT, EMPTY(), before) : (await Core.readJSON(CHAT, EMPTY())).data); } catch (e) {}
        st.letterBusy = '';
        if (res === 'success' && store.letters[day]) {
            st.letter = day; notify(aiName(), '편지가 왔어요 💌', 'letter');
        } else if (res !== 'error') toast('편지를 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 3500);
        renderLetters(); renderChat(false);
    }
    async function sendReply(d) {
        var ta = $('#reply-in'), text = ta.value.trim();
        if (!text) return;
        var item = { id: uid('r'), from: 'me', text: text, at: stamp() };
        $('#btn-reply').disabled = true;
        try {
            setStore(await Core.modifyJSON(CHAT, EMPTY(), function (x) {
                var lt = x.letters[d];
                if (!lt) throw new Error('편지가 없어요.');
                lt.replies = lt.replies || [];
                if (!lt.replies.some(function (r) { return r.id === item.id; })) lt.replies.push(item);
            }, '편지 답장'));
        } catch (e) { toast(errMsg(e)); renderLetters(); return; }
        runReply(d);
    }
    async function runReply(d) {
        st.letterBusy = 'reply:' + d;
        renderLetters();
        var before = store.updated_at, n = aiReplies(store.letters[d] || {}), res;
        try { res = await Core.runAI('reply', { date: d }); } catch (e) { res = 'error'; toast(errMsg(e), 3000); }
        try { setStore(res === 'success' ? await Core.reloadUntilChanged(CHAT, EMPTY(), before) : (await Core.readJSON(CHAT, EMPTY())).data); } catch (e) {}
        st.letterBusy = '';
        if (store.letters[d] && aiReplies(store.letters[d]) > n) notify(aiName(), '편지에 답글이 왔어요', 'letter');
        else if (res !== 'error') toast('답글을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 3500);
        renderLetters();
    }

    // ------------------------------------------------------------ 설정
    var settingsEl = $('#settings');
    function getPath(o, p) { return p.split('.').reduce(function (a, k) { return a == null ? undefined : a[k]; }, o); }
    function setPath(o, p, v) {
        var ks = p.split('.'), last = ks.pop();
        ks.forEach(function (k) { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; o = o[k]; });
        o[last] = v;
    }
    function startVal(p) {   // 화면에 처음 보여 줄 값
        var v = getPath(cfg, p);
        if (v !== undefined && v !== null) return v;
        if (p === 'ai_name') return START_AI_NAME;
        if (p === 'user_name') return START_USER_NAME;
        if (p.indexOf('models.') === 0) return [];
        if (p.indexOf('prompt.') === 0) return '';
        if (p.indexOf('think.') === 0) return 'high';
        if (p.indexOf('proactive.') === 0) return PDEF[p.slice(10)];
        return DEF[p] !== undefined ? DEF[p] : '';
    }
    var same = function (a, b) { return JSON.stringify(a) === JSON.stringify(b); };
    function markDirty(p, v) {
        var orig = getPath(cfg, p);
        if (orig === undefined || orig === null) orig = (p === 'ai_name' || p === 'user_name') ? undefined : startVal(p);
        if (same(v, orig)) delete st.dirty[p]; else st.dirty[p] = v;
        $('#savebar').hidden = !Object.keys(st.dirty).length;
    }

    var PROMPTS = [
        ['character', '캐릭터 프롬프트', '성격 · 관계 · 말투 · 배경 등 전부 통째로 붙여 넣으세요.', true],
        ['user', '나에 대해', '{ai}이(가) 알아야 할 내 정보 (선택)'],
        ['examples', '말투 예시', '이런 식으로 말해 줬으면 하는 예시 (선택)'],
        ['rules', '절대 규칙', '절대 하면 안 되는 것 (선택)'],
        ['chat', '메시지 쓰는 법', '답장 쓰는 방식', false, PROMPT_DEF.chat],
        ['letter', '편지 쓰는 법', '편지 쓰는 방식', false, PROMPT_DEF.letter],
        ['reply', '답글 쓰는 법', '편지 답글 쓰는 방식', false, PROMPT_DEF.reply],
        ['photo', '사진 규칙', "{ai}이(가) 사진 보내는 척하는 규칙. 사진을 아예 안 보내게 하려면 '사진은 보내지 마.'", false, PROMPT_DEF.photo],
        ['nudge', '먼저 말 거는 법', '{ai}이(가) 먼저 메시지를 보낼 때 쓰는 방식 (설정 → 먼저 말 걸기를 켜야 써요)', false, PROMPT_DEF.nudge],
        ['burst', '연달아 보내는 법', '답이 없을 때 이어서 보내는 메시지 방식 (설정 → 보고싶을 때 연달아 보내기를 켜야 써요)', false, PROMPT_DEF.burst]
    ];
    function field(p, label, desc, kind, extra) {
        extra = extra || {};
        var v = startVal(p), id = 'f-' + p.replace(/\./g, '-'), h = '<div class="field-wrap"><label for="' + id + '">' + esc(label) + '</label>' + (desc ? '<div class="desc">' + esc(desc) + '</div>' : '');
        if (kind === 'area' || kind === 'lines') {
            var val = kind === 'lines' ? (v || []).join('\n') : (v || '');
            h += '<textarea class="field' + (extra.big ? ' big' : '') + '" id="' + id + '" data-path="' + p + '" data-kind="' + kind + '"' +
                (extra.ph ? ' placeholder="' + esc(extra.ph) + '"' : '') + ' spellcheck="false">' + esc(val) + '</textarea>' +
                (kind === 'area' ? '<div class="count" data-count="' + id + '">' + val.length.toLocaleString() + '자</div>' : '');
        } else if (kind === 'think') {
            h += '<div class="seg" data-path="' + p + '" data-kind="seg">' + [['off', '끄기'], ['low', '낮음'], ['medium', '보통'], ['high', '높음']].map(function (o) {
                return '<button type="button" data-v="' + o[0] + '" class="' + (v === o[0] ? 'on' : '') + '">' + o[1] + '</button>';
            }).join('') + '</div>';
        } else {
            h += '<input id="' + id + '" type="' + (kind === 'num' ? 'number' : 'text') + '" data-path="' + p + '" data-kind="' + kind + '" value="' + esc(v) + '"' +
                (extra.min != null ? ' min="' + extra.min + '"' : '') + (extra.max != null ? ' max="' + extra.max + '"' : '') + (extra.step ? ' step="' + extra.step + '"' : '') +
                (kind === 'num' ? ' inputmode="decimal"' : '') + ' autocomplete="off">';
        }
        return h + '</div>';
    }
    function toggleField(p, label, desc) {
        return '<div class="toggle-row"><label>' + esc(label) + (desc ? '<div class="desc">' + esc(desc) + '</div>' : '') + '</label>' +
            '<label class="toggle"><input type="checkbox" data-path="' + p + '" data-kind="bool"' + (startVal(p) ? ' checked' : '') + '><span></span></label></div>';
    }
    function memLeft() {
        var upto = (store.memory && store.memory.upto) || '';
        var n = store.chat.filter(function (r) { return r.at > upto && (r.from === 'ai' || noOOC(r.text) || r.img); }).length;
        return Math.max(0, +(cfg.memory_every || DEF.memory_every) - n);
    }
    function renderSettings() {
        if (st.tab !== 'settings') return;
        var top = settingsEl.scrollTop, n = function (s) { return fixJosa(s.replace(/\{ai\}/g, aiName())); };
        var h = [];
        // 1. 프로필
        h.push('<div class="card"><h2>프로필</h2><div class="profile-row"><div class="avatar" id="set-avatar"></div>' +
            '<div><button class="btn" id="btn-avatar">프사 바꾸기</button>' + (cfg.ai_photo ? '<button class="btn danger" id="btn-avatar-del">지우기</button>' : '') +
            '<input type="file" id="file-avatar" accept="image/*" hidden></div></div>' +
            field('ai_name', 'AI 이름', '') + field('user_name', 'AI가 나를 부를 이름', '') +
            field('timezone', '시간대', '예: Asia/Seoul. 이 기기의 시간대와 같아야 해요.') + '</div>');
        // 테마
        var tc = themeCfg(), cur = tc.name || 'kakao';
        h.push('<div class="card"><h2>테마</h2><div class="themes">' + THEMES.map(function (t) {
            return '<button type="button" class="theme-btn' + (t[0] === cur ? ' on' : '') + '" data-theme-pick="' + t[0] + '"><span class="sw" style="background:' + t[2] +
                (t[0] !== 'kakao' ? ';border:1px solid #eee' : '') + '">' +
                '<i style="background:' + t[3] + (t[5] ? ';border:2px solid ' + t[5] : '') + '"></i><b style="background:' + t[4] + (t[6] ? ';border:2px solid ' + t[6] : '') + '"></b></span>' + t[1] + '</button>';
        }).join('') + '</div><p class="hint">핑크 · 민트 · 라벤더는 흰 배경이고, 폰이 다크 모드여도 밝게 보여요.</p>' +
            '<h3>채팅방 배경</h3><p class="hint">사진을 고르면 채팅방 뒤에 깔려요. 사진도 암호화돼서 올라가요.</p>' +
            '<div class="deco-row"><div class="deco-prev bg-prev" id="bg-prev"></div><span class="lbl">배경 사진</span>' +
            '<button class="btn" id="btn-bg">고르기</button>' + (tc.bg ? '<button class="btn danger" id="btn-bg-del">빼기</button>' : '') +
            '<input type="file" accept="image/*" hidden id="file-bg"></div>' +
            '<h3>글씨 크기</h3><p class="hint">채팅 · 편지 글씨 크기예요. 이 기기에만 적용돼요.</p>' +
            '<div class="seg" id="fs-seg">' + FONT_SIZES.map(function (f) {
                return '<button type="button" data-fs="' + f[0] + '" class="' + (fontSize() === f[0] ? 'on' : '') + '">' + f[1] + '</button>';
            }).join('') + '</div>' +
            '<h3>말풍선 꾸미기</h3><p class="hint">말풍선 위에 올릴 작은 그림(투명 배경 PNG 추천)을 직접 골라 주세요. 묶음의 첫 말풍선 위에 붙어요.</p>' +
            ['me', 'ai'].map(function (w) {
                return '<div class="deco-row"><div class="deco-prev" id="deco-prev-' + w + '"></div><span class="lbl">' + (w === 'me' ? '내 말풍선' : esc(aiName()) + ' 말풍선') + '</span>' +
                    '<button class="btn" data-deco-pick="' + w + '">고르기</button>' + (tc['deco_' + w] ? '<button class="btn danger" data-deco-del="' + w + '">빼기</button>' : '') +
                    '<input type="file" accept="image/*" hidden id="file-deco-' + w + '"></div>';
            }).join('') + '</div>');
        // 2. 프롬프트
        h.push('<div class="card"><h2>프롬프트</h2><p class="hint"><code>{ai}</code> <code>{user}</code>는 이름으로 바뀌어요. <code>{user}이(가)</code>처럼 쓰면 조사도 맞춰져요. 저장하면 암호화돼서 올라가요.</p>');
        PROMPTS.forEach(function (x) { h.push(field('prompt.' + x[0], x[1], n(x[2]), 'area', { big: x[3], ph: x[4] })); });
        h.push('</div>');
        // 3. AI
        h.push('<div class="card"><h2>AI</h2>' +
            field('models.main', '편지용 모델', '한 줄에 하나, 위에서부터 시도해요. 이름은 Google Cloud(Vertex AI) 모델 목록에서 복사해 넣으세요.', 'lines', { ph: '모델 이름' }) +
            field('models.light', '메시지용 모델', '메시지 · 편지 답글 · 기억 정리에 써요.', 'lines', { ph: '모델 이름' }) +
            '<p class="hint" style="margin-top:14px">생각 단계 — 높을수록 깊지만 느리고 한도를 빨리 써요.</p>' +
            field('think.chat', '생각 단계 · 메시지', '', 'think') + field('think.letter', '생각 단계 · 편지', '', 'think') +
            '<div class="two">' + field('temperature', '창의성', '0~2 (기본 0.95)', 'num', { min: 0, max: 2, step: 0.05 }) +
            field('max_bubbles', '말풍선 최대', '1~8개', 'num', { min: 1, max: 8, step: 1 }) + '</div>' +
            toggleField('one_sentence', '말풍선 하나에 한 문장씩', '') +
            field('reply_wait', '답장 기다리는 시간', '마지막 메시지 뒤 N분 동안 더 안 보내면 답장해요. 여러 개 이어서 보낼 때 다 보고 답해요. 0이면 바로 (10분까지)', 'num', { min: 0, max: 10, step: 0.5 }) +
            '<div class="two">' + field('max_chat_replies_per_day', '하루 답장 한도', '', 'num', { min: 1, step: 1 }) +
            field('max_letter_replies', '편지 답글 한도', '', 'num', { min: 0, step: 1 }) +
            field('memory_every', '기억 정리 주기', '메시지 N개마다', 'num', { min: 5, step: 1 }) +
            field('memory_chars', '기억 길이', 'N자 안쪽', 'num', { min: 100, step: 50 }) +
            field('history', '읽을 대화 · 개수', '최근 N개', 'num', { min: 4, step: 1 }) +
            field('history_days', '읽을 대화 · 날짜', '최근 N일', 'num', { min: 0.5, step: 0.5 }) + '</div></div>');
        // 먼저 말 걸기
        h.push('<div class="card"><h2>먼저 말 걸기</h2>' +
            toggleField('proactive.on', n('{ai}이(가) 먼저 메시지 보내기'), '마지막 대화 뒤 최소 간격이 지나면, 30분마다 확인해서 랜덤한 때에 먼저 말을 걸어요. 답장 안 한 채로는 두 번까지만 보내요.') +
            '<div class="two">' + field('proactive.gap_hours', '최소 간격', '마지막 대화 뒤 N시간', 'num', { min: 1, step: 0.5 }) +
            field('proactive.per_day', '하루 최대', 'N번', 'num', { min: 1, step: 1 }) +
            field('proactive.quiet_from', '조용한 시간 · 시작', 'N시부터 (0~23)', 'num', { min: 0, max: 23, step: 1 }) +
            field('proactive.quiet_to', '조용한 시간 · 끝', 'N시까지 (같으면 없음)', 'num', { min: 0, max: 23, step: 1 }) + '</div>' +
            '<h3>보고싶을 때 연달아 보내기</h3>' +
            toggleField('proactive.burst', '연달아 보내기', '먼저 말 걸 때 가끔, 답이 올 때까지 몇 분씩 간격을 두고 여러 번 보내요. 답장하면 바로 멈춰요.') +
            '<div class="two">' + field('proactive.burst_chance', '연달아 보낼 확률', '먼저 말 걸 때 N%', 'num', { min: 0, max: 100, step: 5 }) +
            '<div></div>' +
            field('proactive.burst_min', '횟수 · 최소', '첫 메시지 포함 N번', 'num', { min: 2, max: 10, step: 1 }) +
            field('proactive.burst_max', '횟수 · 최대', 'N번 (10번까지)', 'num', { min: 2, max: 10, step: 1 }) +
            field('proactive.wait_min', '간격 · 최소', 'N분', 'num', { min: 1, max: 20, step: 1 }) +
            field('proactive.wait_max', '간격 · 최대', 'N분 (20분까지)', 'num', { min: 1, max: 20, step: 1 }) + '</div>' +
            '<p class="hint">시작하고 75분이 지나거나 조용한 시간이 되면 남은 횟수가 있어도 멈춰요.</p>' +
            '<p class="hint">GitHub 예약 실행이라 몇 분~몇십 분 늦게 올 수 있어요. 앱이 켜져 있으면 1분 안에 화면에 나타나요.</p></div>');
        // 4. 기억
        var mem = store.memory || {}, log = (store.memory_log || []).slice().reverse();
        h.push('<div class="card"><h2>기억</h2><p class="hint">' + esc(n('{ai}이(가)')) + ' 대화할 때 참고하는 기억이에요. 직접 고쳐도 돼요.' +
            (mem.at ? '<br>마지막 정리: ' + esc(shortDate(mem.at)) : '') + '<br>다음 정리까지 메시지 ' + memLeft() + '개</p>' +
            '<textarea class="field big" id="mem-text" spellcheck="false" placeholder="(아직 없음)">' + esc(mem.summary || '') + '</textarea>' +
            '<button class="btn primary" id="btn-mem-save">기억 저장</button>' +
            '<button class="btn" id="btn-mem-run"' + (st.memBusy ? ' disabled' : '') + '>' + (st.memBusy ? '정리하는 중…' : '지금 다시 정리') + '</button>' +
            (log.length ? '<details><summary>지난 기억 (' + log.length + ')</summary>' + log.map(function (m) {
                return '<div class="log-item"><div class="when">' + esc(shortDate(m.at)) + '</div>' + esc(m.summary) + '</div>';
            }).join('') + '</details>' : '') + '</div>');
        // 5. 보관함
        h.push('<div class="card"><h2>보관함</h2><p class="hint">지난달까지의 대화가 달마다 보관돼요.</p><div id="arch-list"><button class="btn" id="btn-arch">목록 불러오기</button></div></div>');
        // 내보내기 · 백업
        h.push('<div class="card"><h2>내보내기 · 백업</h2>' +
            '<h3>대화 내보내기</h3><p class="hint">보관함까지 모든 대화와 편지를 읽기 좋은 글(.txt)로 저장해요.</p>' +
            '<button class="btn" id="btn-export">대화 내보내기</button>' +
            '<h3>백업</h3><p class="hint">설정 · 프롬프트 · 대화 · 편지 · 기억을 파일(.json) 하나로 받아요. 나중에 이 파일로 되돌릴 수 있어요.<br>' +
            '<b>백업 파일은 암호화되지 않아요.</b> 안전한 곳에 보관하세요. 사진은 저장소에 그대로 남아 있어서 파일에는 안 들어가요.</p>' +
            '<button class="btn" id="btn-backup">백업 파일 받기</button><button class="btn" id="btn-restore">백업에서 되돌리기</button>' +
            '<input type="file" id="file-restore" accept=".json,application/json" hidden></div>');
        // 6. 이 기기
        var nOn = localStorage.getItem('notify') === '1' && 'Notification' in window && Notification.permission === 'granted';
        h.push('<div class="card"><h2>이 기기</h2>' +
            '<div class="toggle-row"><label>알림<div class="desc">앱이 켜져 있거나 잠깐 내려가 있을 때 답장이 오면 알려 줘요. 앱을 완전히 닫으면 안 와요.</div></label>' +
            '<label class="toggle"><input type="checkbox" id="chk-notify"' + (nOn ? ' checked' : '') + '><span></span></label></div>' +
            '<h3>저장소</h3><p class="hint">' + esc(Core.repo()) + ' · <a href="https://github.com/' + esc(Core.repo()) + '/actions" target="_blank" rel="noopener">Actions 기록 열기</a></p>' +
            '<h3>GitHub 토큰</h3><input type="password" id="dev-token" placeholder="새 토큰 붙여넣기" autocomplete="off">' +
            '<button class="btn" id="btn-dev-token">토큰 바꾸기</button><button class="btn danger" id="btn-dev-token-del">이 기기에서 지우기</button>' +
            '<h3>열쇠</h3><div class="keybox" id="dev-key" data-hidden="1">••••••••••••••••••••••••</div>' +
            '<button class="btn" id="btn-key-show">보기</button><button class="btn" id="btn-key-copy">복사</button>' +
            '<input type="password" id="dev-key-new" placeholder="다른 열쇠 붙여넣기" autocomplete="off" style="margin-top:8px">' +
            '<button class="btn" id="btn-key-change">열쇠 바꾸기</button></div>');
        settingsEl.innerHTML = h.join('');
        settingsEl.scrollTop = top;
        bindSettings();
    }
    function bindSettings() {
        setAvatar($('#set-avatar'));
        // 글씨 크기 (이 기기만)
        $$('[data-fs]', settingsEl).forEach(function (b) {
            b.onclick = function () {
                try { localStorage.setItem('fs', b.dataset.fs); } catch (e) {}
                $$('[data-fs]', settingsEl).forEach(function (x) { x.classList.toggle('on', x === b); });
                applyFS();
            };
        });
        // 채팅방 배경
        var bgp = themeCfg().bg;
        if (bgp) Core.imageURL(bgp).then(function (u) { if (u) $('#bg-prev').style.backgroundImage = 'url("' + u + '")'; }).catch(function () {});
        $('#btn-bg').onclick = function () { $('#file-bg').click(); };
        $('#file-bg').onchange = async function () {
            var f = this.files && this.files[0]; this.value = '';
            if (!f) return;
            toast('올리는 중…', 4000);
            try {
                var up = await Core.uploadImage(f, 'profile');
                await saveTheme(function (t) { t.bg = up.path; }, '설정: 배경');
                toast('배경을 바꿨어요');
                if (!Object.keys(st.dirty).length) renderSettings();
            } catch (e) { toast(errMsg(e), 3000); }
        };
        var bgDel = $('#btn-bg-del');
        if (bgDel) bgDel.onclick = async function () {
            try { await saveTheme(function (t) { delete t.bg; }, '설정: 배경'); if (!Object.keys(st.dirty).length) renderSettings(); }
            catch (e) { toast(errMsg(e)); }
        };
        // 내보내기 · 백업
        $('#btn-export').onclick = function () { runBusy(this, exportText); };
        $('#btn-backup').onclick = function () { runBusy(this, backup); };
        $('#btn-restore').onclick = function () { $('#file-restore').click(); };
        $('#file-restore').onchange = function () {
            var f = this.files && this.files[0]; this.value = '';
            if (f) restore(f);
        };
        $$('[data-theme-pick]', settingsEl).forEach(function (b) {
            b.onclick = async function () {
                var n = b.dataset.themePick;
                $$('[data-theme-pick]', settingsEl).forEach(function (x) { x.classList.toggle('on', x === b); });
                applyTheme(Object.assign({}, themeCfg(), { name: n }));
                try { await saveTheme(function (t) { t.name = n; }); toast('테마를 바꿨어요'); } catch (e) { toast(errMsg(e)); applyTheme(); }
            };
        });
        ['me', 'ai'].forEach(function (w) {
            var p = themeCfg()['deco_' + w], prev = $('#deco-prev-' + w);
            if (p) Core.imageURL(p).then(function (u) { if (u) prev.style.backgroundImage = 'url("' + u + '")'; }).catch(function () {});
            $('[data-deco-pick="' + w + '"]', settingsEl).onclick = function () { $('#file-deco-' + w).click(); };
            $('#file-deco-' + w).onchange = async function () {
                var f = this.files && this.files[0]; this.value = '';
                if (!f) return;
                toast('올리는 중…', 4000);
                try {
                    var path = await uploadPNG(f);
                    await saveTheme(function (t) { t['deco_' + w] = path; }, '설정: 꾸미기');
                    toast('말풍선 꾸미기를 바꿨어요');
                    if (!Object.keys(st.dirty).length) renderSettings();
                } catch (e) { toast(errMsg(e), 3000); }
            };
            var del = $('[data-deco-del="' + w + '"]', settingsEl);
            if (del) del.onclick = async function () {
                try { await saveTheme(function (t) { delete t['deco_' + w]; }, '설정: 꾸미기'); if (!Object.keys(st.dirty).length) renderSettings(); }
                catch (e) { toast(errMsg(e)); }
            };
        });
        $$('[data-path]', settingsEl).forEach(function (el) {
            var p = el.dataset.path, k = el.dataset.kind;
            if (k === 'seg') {
                $$('button', el).forEach(function (b) {
                    b.onclick = function () { $$('button', el).forEach(function (x) { x.classList.toggle('on', x === b); }); markDirty(p, b.dataset.v); };
                });
                return;
            }
            if (el.tagName === 'TEXTAREA') autosize(el);
            el.addEventListener(k === 'bool' ? 'change' : 'input', function () {
                var v;
                if (k === 'bool') v = el.checked;
                else if (k === 'num') { if (el.value === '') return; v = +el.value; if (isNaN(v)) return; }
                else if (k === 'lines') v = el.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
                else v = el.value;
                if (el.tagName === 'TEXTAREA') autosize(el);
                var c = $('[data-count="' + el.id + '"]', settingsEl);
                if (c) c.textContent = el.value.length.toLocaleString() + '자';
                markDirty(p, v);
            });
        });
        $('#btn-avatar').onclick = function () { $('#file-avatar').click(); };
        $('#file-avatar').onchange = async function () {
            var f = this.files && this.files[0]; this.value = '';
            if (!f) return;
            toast('올리는 중…', 4000);
            try {
                var up = await Core.uploadImage(f, 'profile');
                cfg = await Core.modifyJSON(CFG, {}, function (d) { d.ai_photo = up.path; }, '설정: 프사');
                renderHeader(); setAvatar($('#set-avatar')); toast('프사를 바꿨어요');
                if (!Object.keys(st.dirty).length) renderSettings();
            } catch (e) { toast(errMsg(e), 3000); }
        };
        var del = $('#btn-avatar-del');
        if (del) del.onclick = async function () {
            if (!(await confirmBox('프사를 지울까요?', '지우기', true))) return;
            try { cfg = await Core.modifyJSON(CFG, {}, function (d) { delete d.ai_photo; }, '설정: 프사'); renderHeader(); if (!Object.keys(st.dirty).length) renderSettings(); }
            catch (e) { toast(errMsg(e)); }
        };
        var mt = $('#mem-text');
        mt.oninput = function () { autosize(mt); };
        $('#btn-mem-save').onclick = async function () {
            var v = mt.value;
            try {
                setStore(await Core.modifyJSON(CHAT, EMPTY(), function (d) {
                    d.memory = d.memory || { summary: '', upto: '' };
                    d.memory.summary = v; d.memory.edited = true;
                }, '기억 고침'));
                toast('기억을 저장했어요');
            } catch (e) { toast(errMsg(e)); }
        };
        $('#btn-mem-run').onclick = async function () {
            st.memBusy = true; this.disabled = true; this.textContent = '정리하는 중…';
            var before = store.updated_at, res;
            try { res = await Core.runAI('memory'); } catch (e) { res = 'error'; toast(errMsg(e)); }
            try { setStore(res === 'success' ? await Core.reloadUntilChanged(CHAT, EMPTY(), before) : (await Core.readJSON(CHAT, EMPTY())).data); } catch (e) {}
            st.memBusy = false;
            toast(res === 'success' ? '기억을 다시 정리했어요' : '정리하지 못했어요. Actions 기록을 확인해 주세요', 3000);
            if (!Object.keys(st.dirty).length) renderSettings(); else { this.disabled = false; this.textContent = '지금 다시 정리'; }
        };
        $('#btn-arch').onclick = loadArchiveList;
        $('#chk-notify').onchange = async function () {
            if (!this.checked) { localStorage.removeItem('notify'); toast('알림을 껐어요'); return; }
            if (!('Notification' in window)) { this.checked = false; toast('이 브라우저는 알림을 지원하지 않아요. 홈 화면에 추가해서 열어 보세요.', 3500); return; }
            var p = await Notification.requestPermission();
            if (p !== 'granted') { this.checked = false; toast('알림이 막혀 있어요. 브라우저 사이트 설정에서 알림을 허용해 주세요.', 3500); return; }
            localStorage.setItem('notify', '1');
            await registerSW();
            toast('알림을 켰어요');
        };
        $('#btn-dev-token').onclick = async function () {
            var v = $('#dev-token').value.trim();
            if (!v) return toast('새 토큰을 붙여 넣어 주세요');
            var old = Core.token(); Core.token(v);
            try { await Core.api(''); $('#dev-token').value = ''; toast('토큰을 바꿨어요'); }
            catch (e) { Core.token(old); toast('이 토큰으로는 저장소에 들어가지 못해요', 3000); }
        };
        $('#btn-dev-token-del').onclick = async function () {
            if (!(await confirmBox('이 기기에서 토큰을 지울까요? 다시 넣어야 쓸 수 있어요.', '지우기', true))) return;
            Core.token(''); showSetup('notoken');
        };
        $('#btn-key-show').onclick = function () {
            var k = $('#dev-key'), hid = k.dataset.hidden === '1';
            k.textContent = hid ? Core.keyText() : '••••••••••••••••••••••••'; k.dataset.hidden = hid ? '0' : '1';
            this.textContent = hid ? '가리기' : '보기';
        };
        $('#btn-key-copy').onclick = function () { copy(Core.keyText()); };
        $('#btn-key-change').onclick = async function () {
            var v = $('#dev-key-new').value.replace(/\s+/g, '');
            if (!v) return toast('열쇠를 붙여 넣어 주세요');
            if (!(await confirmBox('열쇠를 바꿀까요? 저장소 Secret의 VAULT_KEY와 같은 열쇠여야 해요.', '바꾸기'))) return;
            var old = Core.keyText(); Core.keyText(v);
            try { await Core.readJSON(CFG, null); $('#dev-key-new').value = ''; toast('열쇠를 바꿨어요'); loadAll(); }
            catch (e) { Core.keyText(old); toast(e.code === 'badkey' ? '열쇠가 맞지 않아요' : errMsg(e), 3000); }
        };
    }
    $('#btn-save').onclick = async function () {
        var changes = st.dirty;
        if (!Object.keys(changes).length) return;
        this.disabled = true;
        try {
            cfg = await Core.modifyJSON(CFG, {}, function (d) {
                Object.keys(changes).forEach(function (p) { setPath(d, p, changes[p]); });
                if (!d.ai_name) d.ai_name = START_AI_NAME;
                if (!d.user_name) d.user_name = START_USER_NAME;
            }, '설정');
            st.dirty = {}; $('#savebar').hidden = true;
            toast('저장했어요'); renderHeader(); renderSettings();
        } catch (e) { toast(errMsg(e), 3000); }
        this.disabled = false;
    };
    $('#btn-revert').onclick = function () { st.dirty = {}; $('#savebar').hidden = true; renderSettings(); };

    async function loadArchiveList() {
        var box = $('#arch-list');
        box.innerHTML = '<p class="hint">불러오는 중…</p>';
        try {
            var res = await Core.api('/contents/data/archive?ref=main&t=' + Date.now(), { raw: true });
            if (res.status === 404) { box.innerHTML = '<p class="hint">아직 보관된 달이 없어요.</p>'; return; }
            if (!res.ok) throw Object.assign(new Error('GitHub ' + res.status), { status: res.status });
            var files = (await res.json()).filter(function (f) { return /^chat-\d{4}-\d{2}\.json$/.test(f.name); }).map(function (f) { return f.name; }).sort().reverse();
            if (!files.length) { box.innerHTML = '<p class="hint">아직 보관된 달이 없어요.</p>'; return; }
            box.innerHTML = '';
            files.forEach(function (f) {
                var m = f.slice(5, 12), b = document.createElement('button');
                b.className = 'list-btn'; b.textContent = m.slice(0, 4) + '년 ' + +m.slice(5) + '월';
                b.onclick = function () { openArchive(f, b.textContent); };
                box.appendChild(b);
            });
        } catch (e) { box.innerHTML = '<p class="err">' + esc(errMsg(e)) + '</p>'; }
    }
    async function openArchive(f, label) {
        toast('불러오는 중…', 1500);
        try {
            var d = (await Core.readJSON('data/archive/' + f, { chat: [] })).data, box = document.createElement('div'), day = '';
            (d.chat || []).forEach(function (r) {
                var t = r.from === 'me' ? noOOC(r.text) : r.text;
                if (!t && !r.img) return;
                if (r.at.slice(0, 10) !== day) { day = r.at.slice(0, 10); box.insertAdjacentHTML('beforeend', '<div class="day"><span>' + dateLabel(day) + '</span></div>'); }
                box.insertAdjacentHTML('beforeend', '<div class="arch-row"><b>' + esc(r.from === 'ai' ? aiName() : '나') + '</b> <small>' + timeLabel(r.at) + '</small><br>' +
                    (r.sticker ? '(이모티콘)' : r.img ? '(사진) ' : '') + (r.sticker ? '' : linkify(esc(t || ''))) + '</div>');
            });
            modal({ title: label + ' 보관함', body: box });
        } catch (e) { toast(errMsg(e), 3000); }
    }

    // ------------------------------------------------------------ 내보내기 · 백업
    async function runBusy(btn, fn) {
        var label = btn.textContent;
        btn.disabled = true; btn.textContent = '준비하는 중…';
        try { await fn(); } catch (e) { toast(errMsg(e), 3000); }
        btn.disabled = false; btn.textContent = label;
    }
    async function readArchives() {   // { 'chat-2026-11.json': { month, chat } }
        var out = {}, res = await Core.api('/contents/data/archive?ref=main&t=' + Date.now(), { raw: true });
        if (res.status === 404) return out;
        if (!res.ok) throw Object.assign(new Error('GitHub ' + res.status), { status: res.status });
        var names = (await res.json()).map(function (f) { return f.name; }).filter(function (n) { return /^chat-\d{4}-\d{2}\.json$/.test(n); });
        for (var i = 0; i < names.length; i++) out[names[i]] = (await Core.readJSON('data/archive/' + names[i], { chat: [] })).data;
        return out;
    }
    async function saveFile(name, text, type) {
        var blob = new Blob([text], { type: type });
        if (isTouch && navigator.canShare && typeof File === 'function') {   // 아이폰 홈 화면 앱: 공유 창 → '파일에 저장'
            var file = new File([blob], name, { type: type });
            if (navigator.canShare({ files: [file] })) {
                try { await navigator.share({ files: [file] }); return; }
                catch (e) { if (e && e.name === 'AbortError') return; }
            }
        }
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    }
    async function exportText() {
        var d = (await Core.readJSON(CHAT, EMPTY())).data || EMPTY(), arch = await readArchives(), byId = {};
        Object.keys(arch).forEach(function (k) { (arch[k].chat || []).forEach(function (r) { byId[r.id] = r; }); });
        (d.chat || []).forEach(function (r) { byId[r.id] = r; });
        var rows = Object.keys(byId).map(function (k) { return byId[k]; }).sort(function (a, b) { return (a.at || '') < (b.at || '') ? -1 : 1; });
        var me = cfg.user_name || START_USER_NAME, out = [aiName() + ' 님과 나눈 대화', '저장한 날짜 : ' + dateLabel(ymd()) + ' ' + timeLabel(stamp()), ''], day = '';
        rows.forEach(function (r) {
            var t = r.from === 'me' ? noOOC(r.text) : String(r.text || '');
            if (r.sticker) t = '(이모티콘)';
            else if (r.img) t = '(사진)' + (t ? ' ' + t : '');
            if (!t || !r.at) return;
            if (r.at.slice(0, 10) !== day) { day = r.at.slice(0, 10); out.push('', '--------------- ' + dateLabel(day) + ' ---------------'); }
            out.push('[' + (r.from === 'ai' ? aiName() : me) + '] [' + timeLabel(r.at) + '] ' + t);
        });
        var days = Object.keys(d.letters || {}).sort();
        if (days.length) {
            out.push('', '', '=============== 편지 ===============');
            days.forEach(function (k) {
                var lt = d.letters[k];
                out.push('', '[' + dateLabel(k) + ']', lt.body || '');
                (lt.replies || []).forEach(function (r) { out.push('  └ ' + (r.from === 'me' ? me : aiName()) + ' (' + shortDate(r.at) + ') : ' + r.text); });
            });
        }
        await saveFile('talk_' + ymd() + '.txt', out.join('\n'), 'text/plain;charset=utf-8');
    }
    async function backup() {
        var data = {
            app: 'seven_talk', version: 1, saved_at: stamp(),
            config: (await Core.readJSON(CFG, {})).data,
            chat: (await Core.readJSON(CHAT, EMPTY())).data,
            archive: await readArchives()
        };
        await saveFile('talk_backup_' + ymd() + '.json', JSON.stringify(data, null, 1), 'application/json');
    }
    async function restore(file) {
        var b;
        try { b = JSON.parse(await file.text()); } catch (e) { toast('백업 파일을 읽지 못했어요', 3000); return; }
        if (!b || b.app !== 'seven_talk' || !b.config || !b.chat) { toast('이 앱의 백업 파일이 아니에요', 3000); return; }
        if (!(await confirmBox(shortDate(b.saved_at) + ' 백업으로 되돌릴까요? 지금 설정 · 대화 · 편지가 백업 내용으로 바뀌어요.', '되돌리기', true))) return;
        toast('되돌리는 중…', 5000);
        try {
            await Core.modifyJSON(CFG, {}, function () { return b.config; }, '백업에서 되돌림: 설정');
            await Core.modifyJSON(CHAT, EMPTY(), function () { b.chat.updated_at = stamp(); return b.chat; }, '백업에서 되돌림: 대화');
            var names = Object.keys(b.archive || {}).filter(function (n) { return /^chat-\d{4}-\d{2}\.json$/.test(n); });
            for (var i = 0; i < names.length; i++) await Core.modifyJSON('data/archive/' + names[i], {}, function () { return b.archive[names[i]]; }, '백업에서 되돌림: 보관함');
            st.dirty = {}; $('#savebar').hidden = true;
            await loadAll();
            toast('백업으로 되돌렸어요');
        } catch (e) { toast(errMsg(e), 3000); }
    }

    // ------------------------------------------------------------ 돌아올 때 다시 읽기
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && !$('#app').hidden && !st.running && !st.letterBusy) loadAll();
    });
    // 켜져 있는 동안 1분마다: 캐릭터가 먼저 보낸 메시지가 있으면 화면에 띄움 (AI가 저장할 때만 updated_at 이 바뀜)
    setInterval(async function () {
        if (document.visibilityState !== 'visible' || $('#app').hidden || !st.loaded || st.running || st.letterBusy) return;
        try {
            var d = (await Core.readJSON(CHAT, EMPTY())).data;
            if (!d || d.updated_at === store.updated_at || st.running) return;
            setStore(d);
            renderChat(false);
        } catch (e) {}
    }, 60000);

    boot();
})();
