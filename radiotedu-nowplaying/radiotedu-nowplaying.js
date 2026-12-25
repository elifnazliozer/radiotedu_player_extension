/*!
 * RadioTEDU Now Playing
 * Opens the theme's bottom player bar into a full-screen view: cover and lyrics side by side,
 * with a line between them that can be dragged until either one fills the screen.
 * The bar itself stays at the bottom and keeps doing the playing; this file only reads it
 * (data-rt-* attributes), so the theme needs no changes. No dependencies.
 */
(() => {
    'use strict';

    if (window.__radioteduNowPlaying) return;
    window.__radioteduNowPlaying = true;

    const player = document.querySelector('[data-rt-player]');
    if (!player || !player.querySelector('[data-rt-player-toggle]')) return;

    // Nothing here is drawn on screen: the view shows icons only. These name them for screen readers and tooltips.
    const LABELS = {
        tr: {
            region: 'Şimdi çalıyor', open: 'Tam ekran aç', close: 'Küçült', lyrics: 'Sözler', divider: 'Kapak ve sözler arasındaki çizgi',
            fullscreen: 'Tarayıcıyı tam ekran yap', exitFullscreen: 'Tam ekrandan çık', sync: 'Sözleri senkronla', synced: 'Sözler senkronlandı', syncFailed: 'Senkronlanamadı',
            loading: 'Sözler aranıyor', none: 'Bu şarkının sözleri bulunamadı', noTrack: 'Sözler için bir istasyon çal',
            error: 'Sözler yüklenemedi', retry: 'Tekrar dene', toCover: 'Kapağı göster',
        },
        en: {
            region: 'Now playing', open: 'Open full screen', close: 'Minimise', lyrics: 'Lyrics', divider: 'Line between cover and lyrics',
            fullscreen: 'Make the browser full screen', exitFullscreen: 'Exit full screen', sync: 'Sync the lyrics', synced: 'Lyrics synced', syncFailed: 'Could not sync',
            loading: 'Looking for lyrics', none: 'No lyrics found for this song', noTrack: 'Play a station to see lyrics',
            error: 'Lyrics could not be loaded', retry: 'Try again', toCover: 'Show the cover',
        },
    };
    const L = () => LABELS[String(document.documentElement.lang || 'tr').slice(0, 2).toLowerCase()] || LABELS.en;

    const pick = (selector) => player.querySelector(selector);
    const audio = pick('[data-rt-player-audio]') || document.querySelector('audio');
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const stacked = matchMedia('(max-width: 820px) and (orientation: portrait)'); // same query as in the CSS

    // ---- What the bar is playing ----

    const readBar = () => {
        const art = pick('[data-rt-player-art]');
        return {
            kind: player.dataset.kind || '',
            stationId: pick('[data-rt-player-favorite]')?.dataset.id || '',
            title: (pick('[data-rt-player-title]')?.textContent || '').trim(),
            subtitle: (pick('[data-rt-player-subtitle]')?.textContent || '').trim(),
            artwork: art?.src || '',
        };
    };
    const isPlaying = () => (audio ? !audio.paused : player.classList.contains('is-playing'));

    // Like fetch + json, but gives up after a while: a server that never answers must not leave the view searching for ever.
    const getJson = async (url, signal, ms) => {
        const control = new AbortController();
        const stop = () => control.abort();
        if (signal.aborted) stop();
        signal.addEventListener('abort', stop);
        const limit = setTimeout(stop, ms);
        try {
            const response = await fetch(url, { signal: control.signal, headers: { Accept: 'application/json' } });
            const at = performance.now();
            return { ok: response.ok, status: response.status, date: Date.parse(response.headers.get('date')), at, body: response.ok ? await response.json() : null };
        } finally {
            clearTimeout(limit);
            signal.removeEventListener('abort', stop);
        }
    };

    // The Date header is cut to whole seconds, so each answer alone is up to a second off. Over many answers the largest
    // difference to our own clock comes ever closer to the truth.
    const skew = { most: -Infinity, count: 0 };
    const serverTime = (date, at) => {
        if (!date) return 0;
        if (Math.abs(date - at - skew.most) > 5000) { skew.most = -Infinity; skew.count = 0; } // woken from sleep, or the first answer
        skew.most = Math.max(skew.most, date - at);
        skew.count += 1;
        return at + skew.most + 1000 / (skew.count + 1);
    };

    // The song on air and how far the broadcast is into it: { track, artist, clock: { base: seconds, at: performance.now() } | null }.
    // checked_at is up to ten seconds old on arrival (the server looks up the song after stamping it, then keeps the answer for a while),
    // so the time of the response itself is what counts.
    const fetchLive = async (stationId, signal) => {
        const base = new URL(window.RadioTEDUConfig?.restBase || '/wp-json/radiotedu/v1/', location.href);
        if (base.origin !== location.origin) return { track: '', artist: '', clock: null }; // never ask another site
        const { ok, status, date, at, body } = await getJson(new URL(`stations/${encodeURIComponent(stationId)}/live?player=1`, base), signal, 15000);
        if (!ok) throw new Error(`HTTP ${status}`);
        const live = (body && 'data' in body ? body.data : body) || {};
        const now = Math.max(serverTime(date, at), Date.parse(live.checked_at) || 0);
        const seconds = now ? (now - Date.parse(live.track_started_at)) / 1000 : NaN;
        return {
            track: String(live.track || '').trim(),
            artist: String(live.artist || '').trim(),
            known: live.track_start_known, // from live-clock.php; undefined without it
            clock: seconds > -30 ? { base: Math.max(0, seconds), at } : null,
        };
    };

    // ---- How far the listener is behind the broadcast ----
    // On connecting, the stream server first sends 256 KB of recent sound in one go, and playing starts at its beginning.
    // At 320 kbit/s that is 6.5 seconds, on the data-saver stream half a minute. Every pause or stall adds to it.
    // (Measured against the live stream: right to a fifth of a second, which is what sound output adds.)
    // audio.buffered cannot tell: Chrome shows only the next two seconds of what it holds.
    const BURST_BITS = 262144 * 8;
    const bitrate = (path) => (/-low\/?$/.test(path) ? 64000 : /-flac\/?$/.test(path) ? 900000 : 320000);
    let heardFrom = null; // { at: performance.now(), time: audio.currentTime } when the current connection began to deliver
    const markConnected = () => { heardFrom = { at: performance.now(), time: audio.currentTime }; };
    if (audio) {
        audio.addEventListener('loadstart', () => { heardFrom = null; });
        audio.addEventListener('loadedmetadata', markConnected);
        if (audio.readyState > 0) markConnected();
    }
    const listenerLag = () => {
        if (!heardFrom) return null;
        let burst = 0;
        try {
            const { hostname, pathname } = new URL(audio.currentSrc || audio.src);
            if (hostname === 'stream.radiotedu.com') burst = BURST_BITS / bitrate(pathname);
        } catch { /* no address: count only the pauses */ }
        return Math.max(0, burst + 0.2 + (performance.now() - heardFrom.at) / 1000 - (audio.currentTime - heardFrom.time));
    };

    // ---- Lyrics (LRCLIB, the same source the theme uses, but keeping the timestamps) ----

    const normalize = (value) => String(value || '')
        .toLowerCase().replace(/ı/g, 'i').normalize('NFKD').replace(/[\u0300-\u036f'’‘`´]/g, '')
        .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
        .replace(/\b(feat|featuring|ft)\b\.?.*$/, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

    // 'remix', 'live'... when the part in brackets or after a dash says so, else ''
    const version = (title) => (String(title || '').toLowerCase().match(/[([][^)\]]*[)\]]|\s[-–—]\s.*$/g) || []).join(' ')
        .match(/\b(remix|mix|live|canlı|acoustic|akustik|unplugged|sped|slowed|extended|demo|cover)\b/)?.[1] || '';

    const matchScore = (item, track, artist) => {
        const wantTrack = normalize(track), wantArtist = normalize(artist);
        const gotTrack = normalize(item.trackName || item.name), gotArtist = normalize(item.artistName);
        if (!wantTrack || !gotTrack) return -1;
        // A remix or live take has other timings than the original: only a last resort, and then without timestamps (see findLyrics).
        let score = version(item.trackName || item.name) === version(track) ? 0 : -1;
        score += gotTrack === wantTrack ? 12 : (gotTrack.includes(wantTrack) || wantTrack.includes(gotTrack) ? 5 : -8);
        if (wantArtist) score += gotArtist === wantArtist ? 8 : (gotArtist && (gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist)) ? 3 : -5);
        return score;
    };

    const parseSynced = (source) => {
        const lines = [];
        String(source || '').split(/\r?\n/).forEach((row) => {
            const stamps = [...row.matchAll(/\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g)];
            const text = row.replace(/\[[^\]]*\]/g, '').trim();
            stamps.forEach((m) => lines.push({ time: Number(m[1]) * 60 + Number(m[2]), text }));
        });
        return lines.sort((a, b) => a.time - b.time).slice(0, 500);
    };
    const parsePlain = (source) => String(source || '').split(/\r?\n/).map((text) => ({ time: null, text: text.trim() })).filter((line) => line.text).slice(0, 500);

    // The archive often holds several versions of a song (single, album, video) under one name, with timestamps many seconds apart.
    // The length most entries agree on is the usual one, and among those the one whose first line comes neither early nor late.
    const usualVersion = (items) => {
        const near = (a, b) => Math.abs((Number(a.duration) || 0) - (Number(b.duration) || 0)) <= 2;
        const groups = items.map((item) => items.filter((other) => near(item, other)));
        const group = groups.reduce((most, next) => (next.length > most.length ? next : most), []);
        const first = (item) => parseSynced(item.syncedLyrics).find((line) => line.text)?.time ?? Infinity;
        return [...group].sort((a, b) => first(a) - first(b))[Math.floor((group.length - 1) / 2)];
    };

    const found = new Map(); // answers of this visit, so that reopening the view does not search again
    const findLyrics = async (track, artist, signal) => {
        const key = `${artist}\n${track}`;
        if (!found.has(key)) {
            const answer = await searchLyrics(track, artist, signal);
            if (found.size >= 40) found.delete(found.keys().next().value);
            found.set(key, answer);
        }
        return found.get(key);
    };
    const searchLyrics = async (track, artist, signal) => {
        if (!artist) {
            const parts = track.match(/^(.+?)\s+[-–—]\s+(.+)$/);
            if (parts) [, artist, track] = parts;
        }
        const clean = track.replace(/\s*[[(].*$/, '').trim() || track;
        const queries = [[track, artist], [clean, artist], [clean, '']]
            .filter(([t, a], i, all) => all.findIndex((q) => q[0] === t && q[1] === a) === i);
        let answered = false;
        for (const [t, a] of queries) {
            const query = new URLSearchParams({ track_name: t });
            if (a) query.set('artist_name', a);
            const { ok, body: results } = await getJson(`https://lrclib.net/api/search?${query}`, signal, 10000);
            if (!ok) continue;
            answered = true;
            const ranked = (Array.isArray(results) ? results : [])
                .filter((item) => !item.instrumental && (item.syncedLyrics || item.plainLyrics))
                .map((item) => ({ item, score: matchScore(item, track, artist) + (item.syncedLyrics ? 2 : 0) }))
                .filter((entry) => entry.score >= 9 || (entry.score >= 7 && !entry.item.syncedLyrics))
                .sort((x, y) => y.score - x.score);
            const best = usualVersion(ranked.filter((entry) => entry.score === ranked[0].score).map((entry) => entry.item));
            if (!best) continue;
            const sameVersion = version(best.trackName || best.name) === version(track);
            const timed = parseSynced(best.syncedLyrics);
            const synced = sameVersion && timed.length > 0;
            const lines = synced ? timed : parsePlain(best.plainLyrics || timed.map((line) => line.text).join('\n'));
            if (lines.length) return { lines, synced, duration: sameVersion ? Number(best.duration) || 0 : 0 };
        }
        if (!answered) throw new Error('LRCLIB unavailable');
        return null;
    };

    // ---- Colour: every station has its own set, built around the accent in its logo ----
    // Four "lightness chroma hue" values (oklch), one per wandering glow. Keep lightness at .56 or below: white text sits on top.
    // The fifth value is the accent for the selected tab, buttons, cover shadow and progress line.
    // A new station needs a line here; until then it gets the RadioTEDU reds.
    const STATION_COLORS = {
        'radiotedu-main': ['.48 .2 28', '.42 .15 12', '.38 .1 45', '.5 .21 28', '#ed1c24'],            // red
        'radiotedu-classic': ['.45 .165 330', '.38 .13 308', '.42 .13 352', '.48 .17 330', '#a63aa1'],  // purple
        'radiotedu-jazz': ['.53 .13 61', '.43 .11 42', '.45 .09 85', '.55 .135 61', '#cf7000'],         // amber
        'radiotedu-lofi': ['.47 .19 260', '.42 .1 225', '.38 .15 280', '.5 .2 260', '#1b72ee'],         // blue
        'radiotedu-rock': ['.37 .17 297', '.3 .13 278', '.36 .14 318', '.4 .18 297', '#7a3fd0'],        // deep violet
        'radiotedu-spark': ['.55 .13 118', '.45 .12 138', '.5 .105 100', '.56 .135 118', '#d3ec10'],    // Energize: lime
        'radiotedu-ai-en': ['.48 .2 28', '.38 .03 250', '.4 .15 10', '.42 .03 250', '#ed1c24'],         // AI red with graphite
        'radiotedu-ai-fr': ['.48 .2 27', '.4 .15 264', '.4 .15 10', '.42 .16 264', '#ed1c24'],          // AI red with blue
        'radiotedu-maincharacter': ['.54 .17 18', '.47 .16 355', '.53 .13 45', '.55 .175 20', '#f0505c'], // coral
    };

    // Stations that never have lyrics open with the cover alone. Podcasts do too.
    const NO_LYRICS = new Set(['radiotedu-lofi', 'radiotedu-classic', 'radiotedu-ai-en', 'radiotedu-ai-fr']);
    const canHaveLyrics = ({ kind, stationId }) => kind !== 'podcast' && !NO_LYRICS.has(stationId);

    // Apple serves the same cover at any size; the bar only asks for 300px.
    const largeArtwork = (src) => (/^https:\/\/[^/]+\.mzstatic\.com\//.test(src) ? src.replace(/\/\d+x\d+(bb)?(\.\w+)$/, '/800x800$1$2') : src);

    // ---- View ----

    const icon = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
    const ICONS = {
        cover: icon('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>'),
        lyrics: icon('<circle cx="16" cy="8" r="5"/><path d="m11 8.6-6.4 8.7a1.2 1.2 0 0 0 .1 1.6l.5.5a1.2 1.2 0 0 0 1.6.1L15.4 13"/>'),
        grip: icon('<path d="M9.5 7v10M14.5 7v10"/>'),
        up: icon('<path d="m6 15 6-6 6 6"/>'),
        down: icon('<path d="m6 9 6 6 6-6"/>'),
        full: icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
        noLyrics: icon('<circle cx="16" cy="8" r="5"/><path d="m11 8.6-6.4 8.7a1.2 1.2 0 0 0 .1 1.6l.5.5a1.2 1.2 0 0 0 1.6.1L15.4 13M3 3l18 18"/>'),
        offline: icon('<path d="M12 4 2.5 20h19zM12 10v4.5M12 17.2v.1"/>'),
        retry: icon('<path d="M20 11a8 8 0 1 0-2.3 6.7M20 4v7h-7"/>'),
        sync: icon('<path d="M20 11A8 8 0 0 0 5.6 7.2L4 9M4 4v5h5M4 13a8 8 0 0 0 14.4 3.8L20 15M20 20v-5h-5"/>'),
        done: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
    };

    const OPEN_MS = 560, CLOSE_MS = 440, BAR_MS = 440;
    const IDLE_MS = 2000; // the bar slides away after the mouse has been still for this long
    const CSS = `
        :host { --accent: #ed1c24; --on-accent: #fff; --ink: #111113; }
        *, *::before, *::after { box-sizing: border-box; }
        [hidden] { display: none !important; }
        button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; }
        h2, p { margin: 0; }
        svg { width: 22px; height: 22px; display: block; flex-shrink: 0; }
        :focus-visible { outline: 2px solid #fff; outline-offset: 3px; }

        /* Sits right behind the bar (z-index 950) and rises out of it. It reaches the bottom edge, so that nothing of the page
           shows when the bar slides away. Nothing is laid out again at that moment: the cover grows by a transform,
           and the lyrics already continue behind the bar. */
        .np { position: fixed; z-index: 949; inset: 0; display: flex; flex-direction: column; overflow: hidden;
              color: #fff; font-family: "Albert Sans", "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased;
              background-color: var(--ink); visibility: hidden; transform: translate3d(0, 100%, 0); will-change: transform; contain: layout paint style;
              transition: transform ${CLOSE_MS}ms cubic-bezier(.32, .72, 0, 1), visibility 0s ${CLOSE_MS}ms; }
        .np.is-open { visibility: visible; transform: translate3d(0, 0, 0); transition-delay: 0s; }
        .np.is-open:not(.is-settled) { transition-duration: ${OPEN_MS}ms, 0s; }

        /* Backdrop: the station's colours wander over the site's black. It moves only while the radio plays. */
        .bg { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
        .bg::after { content: ""; position: absolute; inset: 0; background: linear-gradient(to bottom, rgba(17, 17, 19, .1) 30%, rgba(17, 17, 19, .6)); }
        .glow { position: absolute; left: 50%; top: 50%; width: var(--size); height: var(--size); margin: calc(var(--size) / -2); will-change: transform;
                background-color: var(--color); transition: background-color 2.4s ease;
                -webkit-mask-image: radial-gradient(closest-side, #000, rgba(0, 0, 0, .74) 30%, rgba(0, 0, 0, .3) 62%, transparent);
                mask-image: radial-gradient(closest-side, #000, rgba(0, 0, 0, .74) 30%, rgba(0, 0, 0, .3) 62%, transparent);
                animation: var(--path) var(--time) ease-in-out infinite; }
        .g1 { --size: 120vmax; --color: oklch(var(--k1)); --path: roam-a; --time: 31s; }
        .g2 { --size: 100vmax; --color: oklch(var(--k2)); --path: roam-b; --time: 37s; }
        .g3 { --size: 90vmax; --color: oklch(var(--k3)); --path: roam-c; --time: 43s; }
        .g4 { --size: 62vmax; --color: oklch(var(--k4)); --path: roam-d; --time: 29s; }
        @keyframes roam-a { 0%, 100% { transform: translate(-38vw, -34vh); } 30% { transform: translate(6vw, -42vh) scale(1.12); } 62% { transform: translate(-14vw, 30vh) scale(.92); } }
        @keyframes roam-b { 0%, 100% { transform: translate(42vw, 26vh); } 34% { transform: translate(24vw, -36vh) scale(.9); } 68% { transform: translate(-30vw, 6vh) scale(1.14); } }
        @keyframes roam-c { 0%, 100% { transform: translate(2vw, 48vh); } 28% { transform: translate(-44vw, 18vh) scale(1.1); } 66% { transform: translate(40vw, -20vh) scale(.94); } }
        @keyframes roam-d { 0%, 100% { transform: translate(-46vw, 46vh); } 36% { transform: translate(10vw, 40vh) scale(1.2); } 70% { transform: translate(48vw, -30vh) scale(.9); } }

        .glow { animation-play-state: paused; }
        .is-settled.is-live .glow { animation-play-state: running; } /* nothing else moves while the view slides */

        .top { position: relative; z-index: 2; padding: 14px 24px; }
        .tools { display: flex; justify-content: flex-end; gap: 4px; }
        .tool { width: 44px; height: 44px; display: grid; place-items: center; color: rgba(255, 255, 255, .85); transition: background-color .2s, color .2s; }
        .tool:hover { background: rgba(255, 255, 255, .14); color: #fff; }

        /* --np-split is the cover's share of the space, 0 to 100. It is registered in the page style so it can animate. */
        .views { --at: calc(var(--np-split) * 1%); position: relative; z-index: 1; flex: 1; min-height: 0; overflow: hidden; transition: --np-split .45s cubic-bezier(.22, 1, .36, 1); }
        .is-dragging .views, .np:not(.is-settled) .views { transition: none; }
        .is-dragging { cursor: col-resize; user-select: none; -webkit-user-select: none; }
        .view { position: absolute; inset: 0; overflow: hidden; container-type: size; transition: visibility 0s; }
        .cover { right: auto; bottom: var(--bar, 92px); overflow: visible; overflow-x: clip; width: var(--at); display: grid; place-items: center; opacity: calc((var(--np-split) - 8) / 14); }
        .lyrics { left: var(--at); opacity: calc((92 - var(--np-split)) / 14); }
        [data-view="lyrics"] .cover, [data-view="cover"] .lyrics { visibility: hidden; transition-delay: .45s; }

        .divider { position: absolute; z-index: 2; top: 0; bottom: var(--bar, 92px); left: clamp(16px, var(--at), 100% - 16px); width: 32px; margin-left: -16px;
                   display: grid; place-items: center; cursor: col-resize; touch-action: none; outline-offset: -4px; }
        .divider::before { content: ""; position: absolute; top: 0; bottom: calc(var(--bar, 92px) * -1); left: 15px; width: 2px; background: rgba(255, 255, 255, .28); transition: opacity .2s, background-color .2s; }
        .divider:hover::before, .is-dragging .divider::before { background: rgba(255, 255, 255, .6); }
        [data-view="cover"] .divider::before, [data-view="lyrics"] .divider::before { opacity: 0; }
        .is-cover-only .divider { display: none; }
        .grip { position: relative; display: grid; place-items: center; width: 24px; height: 56px; background: var(--accent); color: var(--on-accent); }

        .sheet, .grip, .empty { transition: transform ${BAR_MS}ms cubic-bezier(.32, .72, 0, 1); }
        .is-bar-away .sheet { transform: translateY(var(--drop, 0px)) scale(var(--grow, 1)); }
        .is-bar-away :is(.grip, .empty) { transform: translateY(calc(var(--bar, 92px) / 2)); }

        .sheet { --art: min(100cqw - 80px, 100cqh - 164px, 640px); width: max(var(--art), 200px); padding-bottom: 12px; }
        .art { width: 100%; aspect-ratio: 1; background: var(--ink); box-shadow: 12px 12px 0 var(--accent); }
        .art img { width: 100%; height: 100%; display: block; object-fit: cover; }
        .title { margin-top: 32px; font-size: clamp(22px, 3.4cqh, 32px); line-height: 1.2; font-weight: 800; letter-spacing: -.02em; text-wrap: balance; overflow-wrap: anywhere;
                 display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
        .artist { margin-top: 4px; font-size: 17px; font-weight: 500; color: rgba(255, 255, 255, .82); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .time { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 10px; margin-top: 14px; font-size: 12px; font-weight: 600;
                font-variant-numeric: tabular-nums; color: rgba(255, 255, 255, .82); }
        .track { height: 4px; background: rgba(255, 255, 255, .28); overflow: hidden; }
        .fill { height: 100%; background: var(--accent); transform-origin: left; transform: scaleX(0); }

        .scroller { position: absolute; inset: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6cqh clamp(24px, 20cqw - 80px, 260px) 55cqh; outline-offset: -4px;
                    scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, .35) transparent;
                    -webkit-mask-image: linear-gradient(to bottom, transparent, #000 56px, #000 calc(100% - 72px - var(--np-fade)), transparent calc(100% - var(--np-fade)));
                    mask-image: linear-gradient(to bottom, transparent, #000 56px, #000 calc(100% - 72px - var(--np-fade)), transparent calc(100% - var(--np-fade)));
                    --np-fade: var(--bar, 92px); transition: --np-fade ${BAR_MS}ms cubic-bezier(.32, .72, 0, 1); }
        .is-bar-away .scroller { --np-fade: 0px; }
        .line { width: fit-content; max-width: 100%; padding: .26em 0; font-size: clamp(24px, 16px + 2.3cqw, 56px); line-height: 1.2; font-weight: 800; letter-spacing: -.02em;
                text-wrap: balance; overflow-wrap: anywhere; color: #fff; transition: color .3s ease; }
        .is-synced .line { cursor: pointer; color: rgba(255, 255, 255, .58); }
        .is-synced .line:hover, .is-synced .line.is-now { color: #fff; }
        .source { display: inline-block; margin-top: 40px; padding: 8px 0; font-size: 14px; font-weight: 600; color: rgba(255, 255, 255, .82); }
        .source:hover { color: #fff; }

        .empty { position: absolute; inset: 0 0 var(--bar, 92px); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 24px; text-align: center; }
        .state svg { width: 96px; height: 96px; stroke-width: 1.25; color: rgba(255, 255, 255, .7); }
        .empty[data-status="loading"] .state { animation: breathe 1.6s ease-in-out infinite; }
        @keyframes breathe { 50% { opacity: .35; } }
        .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
        .pill { display: grid; place-items: center; width: 56px; height: 48px; background: var(--accent); color: var(--on-accent);
                transition: transform .15s; }
        .pill:hover { transform: scale(1.04); }
        .empty .pill { margin-top: 14px; }
        /* Stays put when the bar slides away: a button must not move under the mouse. Quiet while the lyrics follow the song, in the station's accent once the listener has scrolled away. */
        .resync { position: absolute; right: 24px; bottom: calc(20px + var(--bar, 92px)); width: 48px; background: var(--ink); color: #fff; transition: background-color .2s, color .2s; }
        .resync:hover { transform: none; }
        .resync.is-away { background: var(--accent); color: var(--on-accent); }
        .resync[aria-busy="true"] svg { animation: turn .8s linear infinite; }
        @keyframes turn { to { rotate: 360deg; } }

        @media (max-width: 820px) {
            .top { padding: max(10px, env(safe-area-inset-top)) 14px 6px; }
            .full { display: none; }
        }
        @media (max-height: 520px) { .top { padding-block: 8px; } }
        /* Little height (half a phone screen, a phone on its side): song name beside the cover instead of below it. */
        @container (max-height: 380px) and (min-width: 320px) {
            .sheet { width: auto; max-width: calc(100cqw - 48px); display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; column-gap: 32px; padding: 0; }
            .art { width: min(100cqh - 48px, 44cqw); }
            .title { margin-top: 0; }
        }
        /* Upright phones and tablets: cover above, lyrics below, and the line moves up and down. */
        @media (max-width: 820px) and (orientation: portrait) {
            .sheet { --art: min(100cqw - 48px, 100cqh - 154px, 520px); }
            .views { --at: calc((100% - var(--bar, 92px)) * var(--np-split) / 100); }
            .cover { right: 0; bottom: auto; width: auto; height: var(--at); overflow: clip; }
            [data-view="cover"] .cover { overflow: visible; }
            .is-bar-away .grip { transform: none; }
            .lyrics { left: 0; top: var(--at); }
            .is-dragging { cursor: row-resize; }
            .divider { left: 0; right: 0; bottom: auto; top: clamp(16px, var(--at), 100% - var(--bar, 92px) - 16px); width: auto; height: 32px; margin: -16px 0 0; cursor: row-resize; }
            .divider::before { left: 0; right: 0; bottom: auto; top: 15px; width: auto; height: 2px; }
            .grip { width: 56px; height: 24px; }
            .grip svg { rotate: 90deg; }
        }
        @media (prefers-reduced-motion: reduce) {
            .np, .np.is-open { transform: none; transition: opacity .2s ease, visibility 0s .2s; }
            .np { opacity: 0; }
            .np.is-open { opacity: 1; transition-delay: 0s; }
            .sheet, .grip, .empty, .scroller { transition: none; }
            .views { transition: none; }
            .glow, .state, .resync svg { animation: none !important; }
            .g1 { transform: translate(-34vw, -30vh); } .g2 { transform: translate(38vw, 10vh); } .g3 { transform: translate(0, 46vh); } .g4 { transform: translate(-44vw, 44vh); }
        }
    `;

    const host = document.createElement('div');
    host.setAttribute('data-rt-nowplaying', '');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
        <style>${CSS}</style>
        <section class="np" role="dialog" data-view="split">
            <div class="bg" aria-hidden="true">
                <i class="glow g1"></i><i class="glow g2"></i><i class="glow g3"></i><i class="glow g4"></i>
            </div>
            <header class="top">
                <div class="tools">
                    <button type="button" class="tool full">${ICONS.full}</button>
                    <button type="button" class="tool close">${ICONS.down}</button>
                </div>
            </header>
            <div class="views">
                <div class="view cover">
                    <div class="sheet">
                        <div class="art"><img alt=""></div>
                        <div>
                            <h2 class="title"></h2>
                            <p class="artist"></p>
                            <div class="time" hidden><span class="now"></span><div class="track"><div class="fill"></div></div><span class="total"></span></div>
                        </div>
                    </div>
                </div>
                <div class="view lyrics">
                    <div class="scroller" tabindex="0" hidden></div>
                    <div class="empty"><div class="state"></div><p class="sr" role="status"></p><button type="button" class="pill action" hidden></button></div>
                    <button type="button" class="pill resync" hidden>${ICONS.sync}</button>
                    <p class="sr sync-text" role="status"></p>
                </div>
                <div class="divider" role="separator" tabindex="0" aria-valuemin="0" aria-valuemax="100"><span class="grip">${ICONS.grip}</span></div>
            </div>
        </section>`;

    const $ = (selector) => root.querySelector(selector);
    const el = {
        np: $('.np'), full: $('.full'), close: $('.close'),
        views: $('.views'), divider: $('.divider'), art: $('.art img'), title: $('.title'), artist: $('.artist'), time: $('.time'), now: $('.now'), total: $('.total'), fill: $('.fill'),
        lyricsView: $('.lyrics'), cover: $('.cover'), sheet: $('.sheet'), scroller: $('.scroller'), empty: $('.empty'), state: $('.state'), stateText: $('.sr'), action: $('.action'), resync: $('.resync'), syncText: $('.sync-text'),
    };

    // Page-level rules: only the few things outside the shadow root that must react to the open view.
    const pageStyle = document.createElement('style');
    pageStyle.textContent = `
        @property --np-split { syntax: '<number>'; inherits: true; initial-value: 50; }
        @property --np-fade { syntax: '<length>'; inherits: false; initial-value: 0px; }
        /* Hiding the page's scrollbar must not shift anything: its width is given back to the page and the bar. */
        html.rt-np-open { overflow: hidden; }
        .rt-np-open body { padding-right: var(--rt-np-gap, 0px); }
        .rt-np-open .rt-player { border-right: var(--rt-np-gap, 0px) solid transparent; }
        .rt-np-open .rt-player { transition: transform ${BAR_MS}ms cubic-bezier(.32, .72, 0, 1); }
        .rt-np-open.rt-np-bar-away .rt-player { transform: translateY(100%); }
        @media (prefers-reduced-motion: reduce) { .rt-np-open .rt-player { transition: none; } }
        .rt-np-open .rt-player__lyrics { display: none !important; }
        .rt-np-open :is([id^="rt-winter-"], [class^="rt-winter-"]) { visibility: hidden !important; }
        .rt-player__art { cursor: pointer; }
        .rt-np-launch svg { width: 20px; height: 20px; fill: none; }
        @media (max-width: 820px) { .rt-np-launch { display: none !important; } }
    `;

    // ---- State ----

    let isOpen = false;
    let split = 50;         // the cover's share of the space: 0 = lyrics only, 100 = cover only
    let view = 'split';     // 'cover' | 'split' | 'lyrics', follows from split
    let bar = readBar();
    let songKey = null;     // station + title + artist currently shown
    let retryTimer = null;
    let retries = 0;
    let songRequest = null; // AbortController for that song's requests
    let clock = null;       // { base: seconds into the song, at: performance.now() }
    let song = { status: 'idle', lines: [], synced: false, duration: 0 };
    let offsetFor = null;   // the song that correction belongs to
    let offset = 0;         // seconds, set when the listener taps the line being sung
    let lyricsAllowed = null; // whether the current station can have lyrics; null = decide afresh
    let following = true;
    let activeLine = -1;
    let ownClock = null;    // { key, clock }: set by tapping a line when the station's start time could not be used
    let timer = null;
    let returnFocus = null;
    let slideTimer = null;
    let settled = Promise.resolve(); // resolves when the opening slide has finished

    // Seconds into the song for what is coming out of the speakers right now. Below zero: the listener still hears the song before.
    // Stands still by itself while paused or stalled, as the lag then grows as fast as the clock.
    const position = () => {
        const lag = listenerLag();
        if (!clock || lag === null) return null;
        return clock.base + (performance.now() - clock.at) / 1000 - lag + offset;
    };

    // The server takes the moment it first saw a song for its start. If nobody was listening before us, that moment is
    // just when we tuned in, halfway through the song. Such a start is worth nothing: better no highlighted line than a wrong one.
    let tuned = { id: null, at: 0, titles: [] };
    const watchStation = () => {
        const now = readBar();
        if (now.stationId !== tuned.id) tuned = { id: now.stationId, at: performance.now(), titles: [] };
        if (now.title && tuned.titles.length < 3 && !tuned.titles.includes(now.title)) tuned.titles.push(now.title);
    };
    // titles[0] is the station's own name, shown until the first song is known
    const usableClock = (live) => {
        if (typeof live.known === 'boolean') return live.known ? live.clock : null; // the server can tell
        const first = tuned.titles.indexOf(live.track);
        const unsure = live.clock && first >= 0 && first <= 1 && live.clock.base <= (live.clock.at - tuned.at) / 1000 + 2;
        return unsure ? null : live.clock;
    };

    const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

    // ---- Rendering ----

    const setStationColors = (stationId) => {
        const colors = STATION_COLORS[stationId] || STATION_COLORS['radiotedu-main'];
        const accent = colors[4];
        colors.slice(0, 4).forEach((color, i) => host.style.setProperty(`--k${i + 1}`, color));
        host.style.setProperty('--accent', accent);
        // Icons on a bright accent (Energize lime) must be dark to stay visible.
        const [red, green, blue] = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
        host.style.setProperty('--on-accent', red * 0.299 + green * 0.587 + blue * 0.114 > 170 ? '#111113' : '#fff');
    };

    const renderBar = () => {
        setStationColors(bar.stationId);
        el.title.textContent = bar.title;
        el.artist.textContent = bar.subtitle;
        const src = bar.artwork;
        if (el.art.dataset.src === src) return;
        el.art.dataset.src = src;
        el.art.hidden = !src;
        if (!src) return;
        el.art.src = src;
        const large = largeArtwork(src);
        if (large !== src) {
            const preload = new Image();
            preload.onload = () => settled.then(() => { if (el.art.dataset.src === src) el.art.src = large; });
            preload.src = large;
        }
    };

    const renderLyrics = () => {
        const l = L();
        const ready = song.status === 'ready';
        el.scroller.hidden = !ready;
        el.empty.hidden = ready;
        el.resync.hidden = !(ready && song.synced);
        showSync('idle');
        el.action.hidden = true;
        activeLine = -1;
        following = true;
        if (!ready) {
            const { status } = song;
            const failed = status === 'error';
            el.empty.dataset.status = status;
            el.state.innerHTML = { none: ICONS.noLyrics, error: ICONS.offline }[status] || ICONS.lyrics;
            el.stateText.textContent = { loading: l.loading, none: l.none, error: l.error, idle: l.noTrack }[status];
            el.action.hidden = status === 'loading' || status === 'idle';
            el.action.innerHTML = failed ? ICONS.retry : ICONS.cover;
            el.action.title = failed ? l.retry : l.toCover;
            el.action.setAttribute('aria-label', el.action.title);
            return;
        }
        const lines = song.lines.map((line, index) => {
            const node = document.createElement('p');
            node.className = 'line';
            node.dataset.index = index;
            node.textContent = line.text || '♪';
            return node;
        });
        const source = document.createElement('a');
        source.className = 'source';
        source.href = 'https://lrclib.net';
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        source.textContent = 'LRCLIB';
        el.scroller.classList.toggle('is-synced', song.synced);
        el.scroller.replaceChildren(...lines, source);
        el.scroller.scrollTop = 0;
        tick();
    };

    const scrollToLine = (index, smooth) => {
        const node = el.scroller.querySelector(`[data-index="${index}"]`);
        if (!node) return;
        const top = node.offsetTop - (el.scroller.clientHeight - player.offsetHeight) * 0.36 + node.offsetHeight / 2;
        el.scroller.scrollTo({ top, behavior: smooth && !reducedMotion.matches ? 'smooth' : 'instant' });
    };

    function tick(jump = false) {
        el.np.classList.toggle('is-live', isPlaying());
        const pos = position();
        // Past the end by a margin means the clock belongs to something else (jingle, wrong start): stop pretending.
        const known = pos !== null && pos >= 0 && (!song.duration || pos < song.duration + 15);

        el.time.hidden = !(known && song.duration);
        if (!el.time.hidden) {
            const shown = Math.min(pos, song.duration);
            el.now.textContent = formatTime(shown);
            el.total.textContent = formatTime(song.duration);
            el.fill.style.transform = `scaleX(${shown / song.duration})`;
        }

        if (view === 'cover' || song.status !== 'ready' || !song.synced) return;
        let index = -1;
        if (known) while (index + 1 < song.lines.length && song.lines[index + 1].time <= pos + 0.2) index += 1;
        el.resync.classList.toggle('is-away', !following && index >= 0);
        if (index === activeLine && !jump) return;
        const smooth = activeLine >= 0 && !jump;
        activeLine = index;
        el.scroller.querySelector('.is-now')?.classList.remove('is-now');
        if (index < 0) return;
        el.scroller.querySelector(`[data-index="${index}"]`).classList.add('is-now');
        if (following) scrollToLine(index, smooth);
    }

    // ---- Song loading (only while the view is open) ----

    // ---- Watching for the next song ----
    // The server knows a song's start only as well as somebody was asking when it began (see live-clock.php). The theme asks every
    // five seconds, and not at all in a background tab. So close to the expected end we ask more often; the answer itself is not needed.
    // Only for listeners who have used the lyrics before, and never for stations without lyrics.
    const WATCH_MS = 2500;
    const usesLyrics = () => { try { return localStorage.getItem('rt_np_lyrics') === '1'; } catch { return isOpen; } };
    let endsAt = null;      // performance.now() at which the broadcast should reach the next song
    let titleSince = performance.now();
    let watchedTitle = '';
    let watchCount = 0;
    const noteTitle = (title) => {
        if (title === watchedTitle) return false;
        watchedTitle = title;
        titleSince = performance.now();
        endsAt = null;
        return true;
    };
    const expectEnd = (live, result) => { endsAt = live?.clock && result?.duration && usableClock(live) ? live.clock.at + (result.duration - live.clock.base) * 1000 : null; };
    const scout = async (now) => { // the view is closed: learn the length of the new song (and have its lyrics ready)
        try {
            const { signal } = new AbortController();
            const live = await fetchLive(now.stationId, signal);
            if (!live.track || live.track !== now.title) return;
            const result = await findLyrics(live.track, live.artist, signal);
            if (watchedTitle === now.title) expectEnd(live, result);
        } catch { /* the fixed times below do as well */ }
    };
    const watch = () => {
        const now = readBar();
        if (now.kind !== 'station' || !now.stationId || !canHaveLyrics(now) || !isPlaying() || !usesLyrics()) return;
        const time = performance.now();
        if (noteTitle(now.title) && !isOpen && now.title !== tuned.titles[0]) scout(now);
        watchCount += 1;
        const age = (time - titleSince) / 1000;
        const soon = endsAt ? time > endsAt - 12000 && time < endsAt + 30000 : age < 25 || (age > 150 && age < 420); // just after a change it may be a jingle, with the song still to come
        if (!soon && !(document.hidden && watchCount % 2 === 0)) return;
        const base = new URL(window.RadioTEDUConfig?.restBase || '/wp-json/radiotedu/v1/', location.href);
        if (base.origin === location.origin) getJson(new URL(`stations/${encodeURIComponent(now.stationId)}/live?clock=1`, base), new AbortController().signal, 8000).catch(() => {});
    };
    setInterval(watch, WATCH_MS);

    // Failed or not on air yet: try again by itself, less and less often.
    const retryLater = () => {
        clearTimeout(retryTimer);
        if (!isOpen || retries >= 6) return;
        retries += 1;
        retryTimer = setTimeout(loadSong, Math.min(30000, 3000 * 2 ** (retries - 1)));
    };

    const loadSong = async () => {
        clearTimeout(retryTimer);
        songRequest?.abort();
        const request = songRequest = new AbortController();
        const { kind, stationId, title, subtitle } = bar;
        const key = songKey;
        clock = null;
        song = { status: 'idle', lines: [], synced: false, duration: 0 };
        if (key !== offsetFor) { offset = 0; offsetFor = key; } // a tapped line corrects that song only: carried on, one stray tap would spoil every song after it

        if (kind !== 'station' || !stationId || !lyricsAllowed) { renderLyrics(); return; }
        song.status = 'loading';
        renderLyrics();
        let next, again = false;
        try {
            // Without the station's answer the bar still knows the song: its lyrics can be read, only not followed.
            const live = await fetchLive(stationId, request.signal).catch(() => null);
            if (request.signal.aborted) return;
            again = !live?.track;
            const track = live?.track || (title === tuned.titles[0] ? '' : title);
            if (!track || track !== title) {
                next = { status: live ? 'idle' : 'error' }; // the bar has not caught up, or there is no song
                again = true;
            } else {
                clock = live?.track ? usableClock(live) : null;
                if (!clock && ownClock?.key === key) clock = ownClock.clock;
                const result = await findLyrics(track, live?.track ? live.artist : subtitle, request.signal);
                if (live?.track) { noteTitle(title); expectEnd(live, result); }
                next = result ? { status: 'ready', ...result } : { status: 'none' };
            }
        } catch {
            next = { status: 'error' };
            again = true;
        }
        await settled; // new lines would make the slide stutter
        if (request.signal.aborted) return;
        song = { lines: [], synced: false, duration: 0, ...next };
        renderLyrics();
        tick(true);
        if (!again) return;
        if (song.status === 'ready') refreshClock(request); else retryLater();
    };

    // The lyrics are there but the station did not answer: fetch only the clock, without redrawing anything.
    const refreshClock = async (request) => {
        for (const wait of [3000, 6000, 12000, 24000]) {
            await new Promise((resolve) => { setTimeout(resolve, wait); });
            if (request.signal.aborted || clock) return;
            const live = await fetchLive(bar.stationId, request.signal).catch(() => null);
            if (request.signal.aborted || clock) return;
            if (live && live.track === bar.title) { clock = usableClock(live); tick(true); return; }
        }
    };

    // ---- Sync button ----

    let syncTimer = null;
    const showSync = (state) => {
        const l = L();
        clearTimeout(syncTimer);
        el.resync.setAttribute('aria-busy', String(state === 'busy'));
        el.resync.innerHTML = { done: ICONS.done, failed: ICONS.offline }[state] || ICONS.sync;
        el.syncText.textContent = { done: l.synced, failed: l.syncFailed }[state] || '';
        if (state === 'done' || state === 'failed') syncTimer = setTimeout(showSync, 1400, 'idle');
    };

    // Asks the station again where the song is and brings the sung line back into view.
    // After scrolling away the listener's own correction (a tapped line) is kept; pressed while already following,
    // the timing itself must be what is wrong, so that correction is dropped too.
    const syncLyrics = async () => {
        const request = songRequest;
        if (!request || el.resync.getAttribute('aria-busy') === 'true') return;
        const { stationId, title } = bar;
        const wasFollowing = following;
        following = true;
        tick(true);
        showSync('busy');
        let state = 'failed';
        try {
            let live = await fetchLive(stationId, request.signal);
            for (let i = 0; i < 2 && !live.track; i += 1) { // an empty answer now and then is normal
                await new Promise((resolve) => { setTimeout(resolve, 2500); });
                live = await fetchLive(stationId, request.signal);
            }
            const fresh = live.track === title ? usableClock(live) : null;
            if (fresh) {
                clock = fresh;
                if (wasFollowing) offset = 0;
            }
            if (fresh || (live.track === title && clock)) state = 'done'; // a line tapped by the listener stays the best clock there is
        } catch { /* the old clock keeps running */ }
        if (request.signal.aborted) return; // another song took over and has already reset the button
        showSync(state);
        tick(true);
    };

    // Now and then the station answers without a song for a moment and the bar falls back to the station's name.
    // The song that is playing stays up for that long instead of vanishing and coming back.
    const HOLD_MS = 30000;
    let blankSince = 0;
    const update = () => {
        const now = readBar();
        const blank = now.stationId === bar.stationId && now.title !== bar.title && now.title === tuned.titles[0] && song.status === 'ready';
        if (!blank) blankSince = 0;
        else if (!blankSince) { blankSince = performance.now(); setTimeout(() => { if (isOpen) update(); }, HOLD_MS + 100); return; }
        else if (performance.now() - blankSince < HOLD_MS) return;
        bar = now;
        renderBar();
        const allowed = canHaveLyrics(bar);
        if (allowed !== lyricsAllowed) {
            lyricsAllowed = allowed;
            el.np.classList.toggle('is-cover-only', !allowed);
            setView(allowed ? 'split' : 'cover');
        }
        const key = [bar.kind, bar.stationId, bar.title, bar.subtitle].join('\n');
        if (key === songKey) return;
        songKey = key;
        retries = 0;
        loadSong();
    };

    let queued = false;
    const observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        setTimeout(() => { queued = false; if (isOpen) update(); }, 60);
    });

    // ---- Open / close / switch ----

    const setSplit = (value) => {
        split = Math.min(100, Math.max(0, value));
        const before = view;
        view = split === 0 ? 'lyrics' : split === 100 ? 'cover' : 'split';
        el.np.dataset.view = view;
        el.views.style.setProperty('--np-split', split.toFixed(2));
        el.divider.setAttribute('aria-valuenow', String(Math.round(split)));
        el.divider.setAttribute('aria-orientation', stacked.matches ? 'horizontal' : 'vertical');
        if (before === 'cover' && view !== 'cover') { following = true; tick(true); }
    };
    const setView = (next) => setSplit({ cover: 100, split: 50, lyrics: 0 }[next]);

    // How far the cover moves and grows when the bar slides away, worked out beforehand.
    const fitCover = () => {
        const barHeight = player.offsetHeight;
        const { offsetWidth: width, offsetHeight: height } = el.sheet;
        const art = el.art.offsetWidth;
        if (!art) return;
        const fixed = stacked.matches && view !== 'cover'; // the line below the cover stays where it is
        const grow = fixed ? 1 : Math.max(1, Math.min((height + barHeight) / height, (el.cover.offsetWidth - 80) / width, 640 / art));
        el.sheet.style.setProperty('--grow', grow.toFixed(4));
        el.sheet.style.setProperty('--drop', `${fixed ? 0 : barHeight / 2}px`);
    };
    const measureBar = () => { host.style.setProperty('--bar', `${player.offsetHeight}px`); fitCover(); };
    const covered = () => document.querySelectorAll('.rt-header, .rt-nav, main, .rt-footer');

    const relabel = () => {
        const l = L();
        el.np.setAttribute('aria-label', l.region);
        el.divider.setAttribute('aria-label', l.divider);
        el.scroller.setAttribute('aria-label', l.lyrics);
        const name = (node, text) => { if (node) { node.setAttribute('aria-label', text); node.title = text; } };
        name(el.close, l.close);
        name(el.resync, l.sync);
        name(el.full, document.fullscreenElement ? l.exitFullscreen : l.fullscreen);
        name(launcher, isOpen ? l.close : l.open);
    };

    const lockPage = () => {
        const page = document.documentElement;
        if (page.classList.contains('rt-np-open')) return; // reopened while still closing
        page.style.setProperty('--rt-np-gap', `${innerWidth - page.clientWidth}px`);
        page.classList.add('rt-np-open');
        covered().forEach((node) => { node.inert = true; });
    };
    const unlockPage = () => {
        document.documentElement.classList.remove('rt-np-open');
        document.documentElement.style.removeProperty('--rt-np-gap');
        covered().forEach((node) => { node.inert = false; });
    };

    // ---- The bar slides away while the mouse rests ----

    const hasMouse = matchMedia('(hover: hover) and (pointer: fine)');
    let idleTimer = null;
    let mouseAt = '';
    const barInUse = () => drag || player.matches(':focus-within:has(:focus-visible)')
        || [...player.querySelectorAll('[aria-expanded="true"]')].some((node) => node !== launcher); // an open menu
    const hideBar = () => {
        if (!isOpen || !hasMouse.matches) return;
        if (barInUse()) { idleTimer = setTimeout(hideBar, IDLE_MS); return; }
        document.documentElement.classList.add('rt-np-bar-away');
        el.np.classList.add('is-bar-away');
    };
    const showBar = () => {
        clearTimeout(idleTimer);
        document.documentElement.classList.remove('rt-np-bar-away');
        if (!isOpen) return; // closing: the view keeps its size until it is gone
        el.np.classList.remove('is-bar-away');
        idleTimer = setTimeout(hideBar, IDLE_MS);
    };
    const wake = (event) => {
        if (!isOpen) return;
        if (event.type === 'pointermove') {
            // Browsers also report a "move" when something slides under a mouse that is standing still.
            const at = `${event.screenX},${event.screenY}`;
            if (at === mouseAt) return;
            mouseAt = at;
        }
        showBar();
    };
    ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focusin'].forEach((type) => addEventListener(type, wake, { capture: true, passive: true }));

    hasMouse.addEventListener('change', () => { if (isOpen) showBar(); }); // a tablet taken off its keyboard gets the bar back

    const afterSlide = (ms, done) => {
        clearTimeout(slideTimer);
        slideTimer = setTimeout(done, reducedMotion.matches ? 220 : ms + 30);
    };

    // On a phone the back button means "close this", not "leave the site" (which would stop the radio): the open view gets
    // a history entry of its own. The theme answers every step back by loading the page again, so it must not hear of these;
    // that takes a listener registered before the theme's, which the plugin prints in the page head. Without it: no entry.
    let ownStep = false;
    const canStep = () => !hasMouse.matches && window.__rtNpEarly === true;
    const addStep = () => { if (canStep() && !history.state?.rtNowPlaying) history.pushState({ ...history.state, rtNowPlaying: true }, ''); };
    const dropStep = () => { if (canStep() && history.state?.rtNowPlaying) { ownStep = true; history.back(); } };
    window.__rtNpBack = (event) => {
        if (!ownStep && !isOpen) return;
        event.stopImmediatePropagation();
        if (ownStep) ownStep = false; else close();
    };

    // Everything that costs layout happens before or after the slide, so that only the slide itself runs in between.
    // Both directions are CSS transitions: reversing halfway continues from where the view is.
    const open = () => {
        if (isOpen) return;
        // The theme's own expanded bar and this view are two answers to the same tap; only one may show.
        if (document.body.classList.contains('rt-player-expanded')) pick('[data-rt-player-expand]')?.click();
        isOpen = true;
        returnFocus = document.activeElement;
        measureBar();
        lockPage();
        observer.observe(player, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['src', 'data-kind', 'data-id'] });
        settled = new Promise((resolve) => {
            afterSlide(OPEN_MS, () => { el.np.classList.add('is-settled'); resolve(); });
        });
        if (canHaveLyrics(readBar())) { try { localStorage.setItem('rt_np_lyrics', '1'); } catch { /* storage may be off */ } }
        songKey = null; // the clock may have gone stale while closed
        song.status = 'idle';
        lyricsAllowed = null;
        update();
        launcher.setAttribute('aria-expanded', 'true');
        launcher.innerHTML = ICONS.down;
        relabel();
        void el.np.offsetHeight; // lay everything out now, not during the slide
        el.np.classList.add('is-open');
        timer = setInterval(tick, 200);
        el.close.focus({ preventScroll: true });
        showBar();
        addStep();
    };

    const close = () => {
        if (!isOpen) return;
        isOpen = false;
        clearInterval(timer);
        observer.disconnect();
        clearTimeout(retryTimer);
        songRequest?.abort();
        endDrag();
        showBar();
        dropStep();
        launcher.setAttribute('aria-expanded', 'false');
        launcher.innerHTML = ICONS.up;
        relabel();
        el.np.classList.remove('is-open', 'is-settled');
        afterSlide(CLOSE_MS, () => {
            unlockPage();
            el.np.classList.remove('is-bar-away');
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            returnFocus?.focus?.({ preventScroll: true });
        });
    };

    // ---- Events ----

    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'rt-icon-button rt-np-launch';
    launcher.setAttribute('aria-expanded', 'false');
    launcher.innerHTML = ICONS.up;
    launcher.addEventListener('click', () => (isOpen ? close() : open()));

    // Capture phase: on phones the theme opens its own expanded bar from these same taps.
    player.addEventListener('click', (event) => {
        const target = event.target;
        const phone = innerWidth <= 820;
        const onLyrics = target.closest('[data-rt-player-lyrics-toggle]');
        const onSong = target.closest('.rt-player__art') || (phone && target.closest('.rt-player__identity, [data-rt-player-expand]'));
        if (onLyrics && isOpen) { if (lyricsAllowed) setView(view === 'lyrics' ? 'split' : 'lyrics'); }
        else if (onSong) { if (isOpen) close(); else open(); }
        else return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    el.close.addEventListener('click', close);

    // Dragging the line. Near an edge the larger side takes the whole screen; the grip stays there to pull it back.
    const EDGE = 22;
    let drag = null;
    const along = (event) => (stacked.matches ? event.clientY : event.clientX);
    el.divider.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const box = el.views.getBoundingClientRect();
        const size = stacked.matches ? box.height - player.offsetHeight : box.width;
        drag = { from: split, start: along(event), size, moved: false };
        el.divider.setPointerCapture(event.pointerId);
    });
    // The browser's own text selection or drag-and-drop would cancel the pointer halfway.
    ['mousedown', 'dragstart'].forEach((type) => el.divider.addEventListener(type, (event) => event.preventDefault()));
    const moveDrag = (event) => {
        if (!drag) return;
        const distance = along(event) - drag.start;
        if (!drag.moved && Math.abs(distance) < 4) return;
        drag.moved = true;
        el.np.classList.add('is-dragging');
        // .1 and 99.9: both sides stay rendered until the line is let go
        setSplit(Math.min(99.9, Math.max(0.1, drag.from + (distance / drag.size) * 100)));
    };
    const endDrag = () => {
        if (!drag) return;
        const { from, moved } = drag;
        drag = null;
        el.np.classList.remove('is-dragging');
        if (!moved) { setSplit(50); return; } // a plain click brings the line back to the middle
        // Pulled out of an edge: open up even if the pull was short.
        if (from === 0 && split > 6 && split < EDGE) setSplit(EDGE + 8);
        else if (from === 100 && split < 94 && split > 100 - EDGE) setSplit(100 - EDGE - 8);
        else if (split < EDGE) setSplit(0);
        else if (split > 100 - EDGE) setSplit(100);
        else if (Math.abs(split - 50) < 3) setSplit(50);
    };
    el.divider.addEventListener('pointermove', moveDrag);
    el.divider.addEventListener('pointerup', (event) => { moveDrag(event); endDrag(); }); // a quick flick can end without a last move event
    el.divider.addEventListener('pointercancel', endDrag);
    el.divider.addEventListener('keydown', (event) => {
        const step = { ArrowLeft: -10, ArrowUp: -10, ArrowRight: 10, ArrowDown: 10 }[event.key];
        if (step) {
            const next = split + step;
            setSplit(next < EDGE ? (step < 0 ? 0 : 30) : next > 100 - EDGE ? (step > 0 ? 100 : 70) : next);
        } else if (event.key === 'Home') setSplit(0);
        else if (event.key === 'End') setSplit(100);
        else if (event.key === 'Enter') setSplit(50);
        else return;
        event.preventDefault();
    });
    stacked.addEventListener('change', () => setSplit(split));
    const coverObserver = new ResizeObserver(() => { if (isOpen) fitCover(); });
    coverObserver.observe(el.sheet);
    coverObserver.observe(el.cover);
    // Lines wrap differently as the space changes: keep the sung one in place.
    new ResizeObserver(() => { if (isOpen && following && activeLine >= 0) scrollToLine(activeLine, false); }).observe(el.scroller);

    el.action.addEventListener('click', () => { if (song.status === 'error') { retries = 0; loadSong(); } else setView('cover'); });
    addEventListener('online', () => { if (isOpen && (song.status === 'error' || song.status === 'loading')) { retries = 0; loadSong(); } });

    // A cover that cannot be loaded gives way to the station's picture, never to a broken-image mark.
    el.art.addEventListener('error', () => {
        const spare = window.RadioTEDUConfig?.defaultStation?.artwork;
        if (spare && el.art.src !== spare) el.art.src = spare; else el.art.hidden = true;
    });

    el.full.hidden = !document.fullscreenEnabled;
    el.full.addEventListener('click', () => {
        const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
        change.catch(() => {});
    });
    document.addEventListener('fullscreenchange', relabel);

    // Reading ahead stops the auto-scroll until the listener asks for it back.
    const stopFollowing = () => { if (song.synced && activeLine >= 0) { following = false; el.resync.classList.add('is-away'); } };
    el.scroller.addEventListener('wheel', stopFollowing, { passive: true });
    el.scroller.addEventListener('touchmove', stopFollowing, { passive: true });
    el.scroller.addEventListener('pointerdown', (event) => { if (event.target === el.scroller) stopFollowing(); }); // scrollbar drag
    el.scroller.addEventListener('keydown', (event) => { if (/^(Arrow|Page)(Up|Down)$|^(Home|End| )$/.test(event.key)) stopFollowing(); });
    el.resync.addEventListener('click', syncLyrics);
    el.scroller.addEventListener('click', (event) => {
        const line = event.target.closest('.line');
        if (!line || !song.synced || !isPlaying()) return;
        const { time } = song.lines[Number(line.dataset.index)];
        const pos = position();
        if (pos !== null) offset += time - pos;
        else {
            const lag = listenerLag();
            if (lag === null) return;
            clock = { base: time + lag - offset, at: performance.now() };
            ownClock = { key: songKey, clock };
        }
        following = true;
        tick(true);
    });

    // Swipe down on the header or cover closes the view.
    let touchStart = null;
    el.np.addEventListener('touchstart', (event) => {
        const touch = event.touches[0];
        touchStart = event.touches.length === 1 && !event.composedPath().some((node) => node === el.lyricsView || node === el.divider) ? { x: touch.clientX, y: touch.clientY } : null;
    }, { passive: true });
    el.np.addEventListener('touchend', (event) => {
        if (!touchStart) return;
        const touch = event.changedTouches[0];
        if (touch.clientY - touchStart.y > 90 && Math.abs(touch.clientX - touchStart.x) < 80) close();
        touchStart = null;
    }, { passive: true });

    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && isOpen && !event.defaultPrevented) close(); });
    document.addEventListener('radiotedu:routechange', close);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && isOpen) tick(true); });
    new ResizeObserver(() => { if (isOpen) measureBar(); }).observe(player);
    new MutationObserver(() => { relabel(); if (isOpen) { renderBar(); renderLyrics(); } }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });

    // Runs also while closed: tells whether a song's start time can be trusted (see usableClock).
    new MutationObserver(watchStation).observe(player, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-id'] });
    watchStation();

    document.head.append(pageStyle);
    player.before(host);
    pick('.rt-player__actions')?.append(launcher);
    setStationColors(bar.stationId);
    setView('split');
    relabel();
})();
