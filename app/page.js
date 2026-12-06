'use client';
import { useEffect, useRef, useState } from 'react';
import { fmt } from '../lib/timeline.js';

const DEMO_RTSP = 'rtsp://demo.homewatch.ai/front-porch';
const SUGGESTIONS = ['Was a package delivered?', 'Did anyone take the package?', 'How long was the package on the porch?', 'Who came to the door?'];
const textOnly = (f) => ({ id: f.id, t: f.t, label: f.label, summary: f.summary, people: f.people, objects: f.objects, tags: f.tags, doors: f.doors });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Request failed'); e.status = r.status; e.retryAfter = j.retryAfter; throw e; }
  return j;
}
// Retry politely when the free AI tier says "busy".
async function postRetry(url, body, tries = 4) {
  for (let i = 0; ; i++) {
    try { return await post(url, body); } catch (e) {
      if (e.status !== 429 || i >= tries - 1) throw e;
      await sleep(Math.max(4000, (e.retryAfter || 0) * 1000) + i * 2000);
    }
  }
}

function grab(video, width) {
  const c = document.createElement('canvas');
  const scale = width / (video.videoWidth || width);
  c.width = Math.round((video.videoWidth || width) * scale); c.height = Math.round((video.videoHeight || width * 0.5625) * scale);
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', width > 300 ? 0.7 : 0.6);
}
function seek(video, t) {
  return new Promise((resolve, reject) => {
    const done = () => { video.removeEventListener('seeked', done); clearTimeout(to); resolve(); };
    const to = setTimeout(() => { video.removeEventListener('seeked', done); reject(new Error('seek timeout')); }, 8000);
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}
// One consistent, female English voice for the whole session.
let chosenVoice = null;
function pickVoice() {
  if (chosenVoice) return chosenVoice;
  const v = window.speechSynthesis?.getVoices() || [];
  if (!v.length) return null;
  const prefer = ['Microsoft Aria', 'Microsoft Jenny', 'Microsoft Zira', 'Samantha', 'Google US English', 'Karen', 'Moira', 'Tessa'];
  chosenVoice = prefer.map((n) => v.find((x) => x.name.includes(n))).find(Boolean)
    || v.find((x) => x.lang?.startsWith('en') && /female|woman/i.test(x.name)) || v.find((x) => x.lang === 'en-US') || v.find((x) => x.lang?.startsWith('en')) || null;
  return chosenVoice;
}

// Has anything that matters for alerts changed since the last frame?
function signature(f) {
  const text = `${f.summary} ${(f.objects || []).join(' ')} ${(f.tags || []).join(' ')}`.toLowerCase();
  const person = (f.people || []).length > 0 || (f.tags || []).some((t) => /^(person|people)$/i.test(t));
  const pkg = /\b(box|package|parcel|delivery)\b/.test(text);
  return { person, key: `${person}|${pkg}|${f.doors}` };
}

const MIC = <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><path d="M12 17v5" /></svg>;

export default function HomeWatch() {
  const [samples, setSamples] = useState([]);
  const [source, setSource] = useState(null); // {name, url}
  const [interval, setIntervalSec] = useState(5);
  const [frames, setFrames] = useState([]);
  const [progress, setProgress] = useState({ running: false, done: 0, total: 0 });
  const [error, setError] = useState('');
  const [rules, setRules] = useState([{ id: 'r1', text: 'a package is delivered to the porch' }, { id: 'r2', text: 'someone takes a package from the porch' }]);
  const [ruleText, setRuleText] = useState('');
  const [events, setEvents] = useState([]);
  const [toast, setToast] = useState(null);
  const [msgs, setMsgs] = useState([{ role: 'assistant', content: "Hi! Connect a camera (or open a recording) and I'll start watching. Talk to me any time about what I've seen." }]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [canListen, setCanListen] = useState(false);
  const [rtsp, setRtsp] = useState('');
  const [rtspNote, setRtspNote] = useState('');
  const [watching, setWatching] = useState(false); // live camera mode
  const liveRef = useRef({ next: 0, busy: false, started: 0, n: 0 });
  const savedRef = useRef(null); // { step, frames: { "<second>": description } } for demo clips

  const videoRef = useRef(null);
  const stopRef = useRef(false);
  const framesRef = useRef([]); const rulesRef = useRef(rules); const eventsRef = useRef([]);
  const recRef = useRef(null); const endRef = useRef(null);
  useEffect(() => { rulesRef.current = rules; }, [rules]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [msgs, busy]);
  useEffect(() => {
    setCanListen(Boolean(window.SpeechRecognition || window.webkitSpeechRecognition));
    window.speechSynthesis?.getVoices();
    if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = () => pickVoice();
    fetch('/samples/samples.json').then((r) => (r.ok ? r.json() : [])).then((list) => Array.isArray(list) && setSamples(list)).catch(() => {});
    return () => { stopRef.current = true; recRef.current?.abort(); window.speechSynthesis?.cancel(); };
  }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 7000); return () => clearTimeout(t); }, [toast]);

  function choose(src) {
    stopRef.current = true;
    if (source?.url?.startsWith('blob:') && source.url !== src.url) URL.revokeObjectURL(source.url);
    setSource(src); setFrames([]); framesRef.current = []; setEvents([]); eventsRef.current = []; setError('');
    setProgress({ running: false, done: 0, total: 0 });
    setWatching(false); liveRef.current = { next: 0, busy: false, started: 0, n: 0 };
    savedRef.current = null;
    if (src.saved) fetch(src.saved).then((r) => (r.ok ? r.json() : null)).then((j) => { savedRef.current = j; }).catch(() => {});
    if (src.live) setTimeout(() => startWatching(), 300);
  }

  // ---- Live camera: watch the feed as it plays, logging a frame every `interval` seconds ----
  function startWatching() {
    const v = videoRef.current; if (!v) return;
    stopRef.current = false; setError('');
    liveRef.current = { next: v.currentTime, busy: false, started: liveRef.current.started || Date.now(), n: liveRef.current.n, lastKey: null };
    setWatching(true);
    v.loop = true; v.play().catch(() => {});
  }
  function stopWatching() { setWatching(false); videoRef.current?.pause(); }
  // Alert checks run one at a time in the background, so they never hold up logging.
  const alertQueue = useRef(Promise.resolve());
  function queueAlert(frame) { alertQueue.current = alertQueue.current.then(() => checkAlerts(frame, true)).catch(() => {}); }

  function logFrame(d, v, image, thumb, secondsAgo = 0) {
    const L = liveRef.current; L.n += 1;
    const now = new Date(Date.now() - secondsAgo * 1000);
    const frame = { id: `f${L.n}`, t: (now - L.started) / 1000, label: now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }), ...d, image, thumb };
    framesRef.current = [...framesRef.current, frame].slice(-400);
    setFrames(framesRef.current); setError('');
    queueAlert(frame);
  }

  async function onTimeUpdate() {
    const v = videoRef.current, L = liveRef.current;
    if (!watching || !v || L.busy) return;
    const saved = savedRef.current;
    if (saved?.frames) {
      // Demo camera: walk through every saved moment in order, catching up if playback ran ahead.
      const step = saved.step, cur = Math.floor(v.currentTime / step) * step;
      if (L.lastKey == null || cur < L.lastKey) L.lastKey = cur - step; // started, looped or jumped back
      const keys = [];
      for (let k = L.lastKey + step; k <= cur && keys.length < 6; k += step) keys.push(k);
      if (!keys.length) return;
      L.lastKey = keys[keys.length - 1];
      const image = grab(v, 384), thumb = grab(v, 192);
      for (const k of keys) { const d = saved.frames[String(k)]; if (d) logFrame(d, v, image, thumb, Math.max(0, v.currentTime - k)); }
      return;
    }
    if (v.currentTime + 0.5 < L.next - interval) L.next = v.currentTime; // the feed looped back to the start
    if (v.currentTime < L.next) return;
    L.busy = true; L.next = v.currentTime + interval;
    try {
      const image = grab(v, 384), thumb = grab(v, 192);
      const d = await postRetry('/api/describe', { image });
      logFrame(d, v, image, thumb);
    } catch (e) {
      if (e.status === 429) { setError('The free AI is catching its breath. Watching continues, a few moments may be skipped.'); }
      else { setError(e.message || 'Something went wrong while watching.'); if (e.status === 503) stopWatching(); }
    } finally { L.busy = false; }
  }
  function onUpload(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.type.startsWith('video/')) { setError('Please choose a video file (MP4 or WebM work best).'); return; }
    choose({ name: f.name.replace(/\.[^.]+$/, '').slice(0, 40), url: URL.createObjectURL(f) });
    e.target.value = '';
  }

  // Walk through the clip, one frame every `interval` seconds: describe it, log it, check alerts.
  async function analyze() {
    if (!source) return;
    stopRef.current = false; setError('');
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.crossOrigin = 'anonymous'; v.src = source.url;
    try {
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('This video could not be opened. Try an MP4 file.')); });
    } catch (e) { setError(e.message); return; }
    const times = [];
    for (let t = 0; t < v.duration; t += interval) times.push(t);
    const startIndex = framesRef.current.length;
    setProgress({ running: true, done: startIndex, total: times.length });
    for (let i = startIndex; i < times.length; i++) {
      if (stopRef.current) break;
      try {
        await seek(v, times[i]);
        const image = grab(v, 384), thumb = grab(v, 192);
        const d = await postRetry('/api/describe', { image });
        const frame = { id: `f${i + 1}`, t: times[i], label: fmt(times[i]), ...d, image, thumb };
        framesRef.current = [...framesRef.current, frame];
        setFrames(framesRef.current);
        await checkAlerts(frame);
      } catch (e) {
        setError(e.message || 'Something went wrong while analyzing.');
        if (e.status === 503) break;
      }
      setProgress({ running: true, done: i + 1, total: times.length });
    }
    setProgress((p) => ({ ...p, running: false }));
  }

  async function checkAlerts(frame, live = false) {
    const active = rulesRef.current;
    if (!active.length) return;
    const idx = framesRef.current.findIndex((f) => f.id === frame.id);
    const prev = idx > 0 ? framesRef.current[idx - 1] : null;
    const now = signature(frame);
    if (prev && !now.person && signature(prev).key === now.key) return; // quiet and unchanged: no need to ask the AI
    try {
      const upTo = framesRef.current.slice(0, idx >= 0 ? idx + 1 : undefined);
      const { fire = [] } = await postRetry('/api/alerts', { frame: textOnly(frame), frames: upTo.map(textOnly), rules: active, events: eventsRef.current.map(({ thumb, ...e }) => e) });
      for (const f of fire) {
        const rule = active.find((r) => r.id === f.rule_id);
        const v = await post('/api/validate', { claim: f.reason, images: [{ label: frame.label, dataUrl: frame.image }] }).catch(() => ({ supported: true, checked: false }));
        if (v.checked && !v.supported) continue; // the checker looked and disagreed: suppress
        const ev = { id: `e${Date.now()}${Math.random().toString(36).slice(2, 5)}`, rule_id: f.rule_id, rule: rule?.text, time: frame.label, reason: f.reason, frame_id: frame.id, thumb: frame.thumb, checked: v.checked };
        eventsRef.current = [...eventsRef.current, ev];
        setEvents(eventsRef.current);
        setToast(ev);
        if (live) speak(`Alert. ${f.reason}`);
      }
    } catch { /* alerts are best effort; analysis continues */ }
  }

  function clearLog() {
    framesRef.current = []; setFrames([]); eventsRef.current = []; setEvents([]); setError('');
    liveRef.current = { ...liveRef.current, n: 0, started: Date.now() };
    setProgress({ running: false, done: 0, total: 0 });
  }

  function addRule(e) {
    e?.preventDefault();
    const t = ruleText.trim().replace(/^(tell|alert|notify) me (if|when)\s+/i, '');
    if (!t) return;
    setRules((r) => [...r, { id: `r${Date.now()}`, text: t.slice(0, 200) }]); setRuleText('');
  }

  function speak(t) {
    const s = window.speechSynthesis; if (!s) return;
    s.cancel(); const u = new SpeechSynthesisUtterance(t); const v = pickVoice(); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-US'; s.speak(u);
  }

  async function ask(q, spoken = false) {
    const question = (q ?? text).trim();
    if (!question || busy) return;
    window.speechSynthesis?.cancel();
    const history = msgs.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: m.content }));
    setMsgs((m) => [...m, { role: 'user', content: question }]); setText('');
    if (!framesRef.current.length) {
      const a = 'I have not seen anything yet. Connect the demo camera or open a recording first.';
      setMsgs((m) => [...m, { role: 'assistant', content: a }]); if (spoken) speak(a); return;
    }
    setBusy(true);
    const body = { question, history, frames: framesRef.current.map(textOnly), events: eventsRef.current.map(({ thumb, ...e }) => e), rules: rulesRef.current, source: source?.name || 'this camera' };
    try {
      let r = await postRetry('/api/chat', body);
      let check = await validate(r);
      if (check.checked && !check.supported) { // one corrective retry with the checker's objection
        r = await postRetry('/api/chat', { ...body, correction: check.objection });
        check = await validate(r);
      }
      for (const a of r.actions || []) if (a.type === 'add_rule') setRules((rs) => [...rs, { id: `r${Date.now()}`, text: a.rule }]);
      const shown = (r.frame_ids || []).map((id) => framesRef.current.find((f) => f.id === id)).filter(Boolean);
      setMsgs((m) => [...m, { role: 'assistant', content: r.answer, frames: shown.map((f) => ({ label: f.label, thumb: f.thumb })), check }]);
      if (spoken) speak(r.answer);
    } catch (e) {
      setMsgs((m) => [...m, { role: 'assistant', content: e.message || 'Something went wrong. Please try again.' }]);
    } finally { setBusy(false); }
  }
  async function validate(r) {
    const imgs = (r.frame_ids || []).map((id) => framesRef.current.find((f) => f.id === id)).filter(Boolean).map((f) => ({ label: f.label, dataUrl: f.image }));
    if (!imgs.length) return { checked: false, supported: true };
    return post('/api/validate', { claim: r.answer, images: imgs }).catch(() => ({ checked: false, supported: true }));
  }

  function listen() {
    if (listening) { recRef.current?.stop(); return; }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return;
    window.speechSynthesis?.cancel();
    const r = new SR(); r.lang = 'en-US'; r.interimResults = true;
    let final = '';
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) final += t; else interim += t; }
      setText((final + interim).trim());
    };
    r.onerror = () => setListening(false);
    r.onend = () => { setListening(false); if (final.trim()) ask(final, true); };
    recRef.current = r; setListening(true); r.start();
  }

  function connectRtsp(e) {
    e.preventDefault();
    const url = rtsp.trim();
    if (url.toLowerCase() === DEMO_RTSP) {
      const demo = samples[0];
      if (demo) { setRtspNote('Connected to the demo camera stream.'); choose({ name: `CAM 01 · ${demo.name}`, url: `/samples/${demo.file}`, live: true, saved: demo.saved ? `/samples/${demo.saved}` : null }); }
      return;
    }
    setRtspNote(/^rtsp:\/\//i.test(url)
      ? `Home cameras live on your own Wi-Fi, so a website cannot reach them directly. Real cameras will connect through the HomeWatch Bridge on a computer at home. To try live mode now, use the demo stream: ${DEMO_RTSP}`
      : 'Enter an address that starts with rtsp://');
  }

  const latest = frames[frames.length - 1];
  const complete = !progress.running && progress.total > 0 && progress.done >= progress.total;
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <>
      <header className="top"><div className="in">
        <div className="brand">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#2DD4BF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" /><circle cx="12" cy="11" r="2" /></svg>
          <b>HomeWatch AI</b><span className="pill">Talk to your camera footage</span>
        </div>
        <span className="note">Footage stays in your browser. Only sampled frames are sent to the AI to be described.</span>
      </div></header>

      <main className="wrap">
        <section className="sources" aria-label="Video source">
          <span className="note">Cameras</span>
          {samples.map((s) => (
            <button key={`cam-${s.file}`} className={`src ${source?.live && source.url === `/samples/${s.file}` ? 'on' : ''}`} onClick={() => choose({ name: `CAM 01 · ${s.name}`, url: `/samples/${s.file}`, live: true, saved: s.saved ? `/samples/${s.saved}` : null })}>
              <span className="dot" aria-hidden="true" />CAM 01 · {s.name} (demo camera)
            </button>
          ))}
          <span className="note" style={{ marginLeft: 6 }}>Recordings</span>
          {samples.map((s) => (
            <button key={`rec-${s.file}`} className={`src ${!source?.live && source?.url === `/samples/${s.file}` ? 'on' : ''}`} onClick={() => choose({ name: s.name, url: `/samples/${s.file}` })}>{s.name} recording</button>
          ))}
          <label className="src dash" style={{ display: 'inline-flex', alignItems: 'center' }}>
            Upload video<input type="file" accept="video/*" onChange={onUpload} className="sr" />
          </label>
          <form className="rtsp" onSubmit={connectRtsp}>
            <label htmlFor="rtsp" className="sr">Camera stream address</label>
            <input id="rtsp" className="field" value={rtsp} onChange={(e) => setRtsp(e.target.value)} placeholder={`rtsp://… (try ${DEMO_RTSP})`} />
            <button className="btn">Connect camera</button>
          </form>
          {rtspNote && <p className="note" style={{ flexBasis: '100%', margin: 0 }}>{rtspNote}</p>}
        </section>

        <div className="row">
          <section className="main" aria-label="Camera view">
            <div className="video">
              {source ? <video ref={videoRef} src={source.url} controls={!source.live} muted playsInline loop={Boolean(source.live)} onTimeUpdate={onTimeUpdate} /> : <span>Connect a camera or open a recording</span>}
              {source?.live && <span className="tag" style={{ bottom: 12, right: 12 }}><span className={`dot ${watching ? 'on' : ''}`} aria-hidden="true" />{watching ? `LIVE · ${source.name}` : `Paused · ${source.name}`}</span>}
            </div>
            {latest && <div className="seen"><b>Seen at {latest.label}:</b> {latest.summary}</div>}
            <div className="controls">
              {source?.live
                ? (watching ? <button className="btn ghost" onClick={stopWatching}>Stop watching</button> : <button className="btn" onClick={startWatching}>Start watching</button>)
                : <button className="btn" onClick={analyze} disabled={!source || progress.running || complete}>{progress.running ? 'Analyzing…' : complete ? 'Analysis complete' : frames.length ? 'Continue analysis' : 'Analyze recording'}</button>}
              {progress.running && <button className="btn ghost" onClick={() => { stopRef.current = true; }}>Stop</button>}
              <label className="chip">Every <select value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))} disabled={progress.running || (!source?.live && frames.length > 0)} style={{ background: 'transparent', color: 'inherit', border: 0 }}>
                {[5, 10, 20, 30].map((s) => <option key={s} value={s} style={{ color: '#000' }}>{s} s</option>)}
              </select></label>
              <span className="chip"><b>{frames.length}</b> moments logged</span>
              {frames.length > 0 && <button className="btn ghost" onClick={clearLog} disabled={progress.running}>Clear</button>}
              {source?.live && watching && <span className="chip"><b>Watching live</b> · alerts fire as it happens</span>}
              {!source?.live && progress.total > 0 && <span className="bar" aria-label={`${pct}% analyzed`}><i style={{ width: `${pct}%` }} /></span>}
            </div>
            {error && <p className="err" role="alert">{error}</p>}
          </section>

          <section className="side panel assistant" aria-label="Assistant">
            <div className="ph">
              <div><b>HomeWatch assistant</b><small>Talk to it about anything your camera saw</small></div>
              <span className={`listen ${listening ? 'on' : ''}`}><i />{listening ? 'Listening' : busy ? 'Thinking' : 'Ready'}</span>
            </div>
            <div className="msgs" aria-live="polite">
              {msgs.map((m, i) => (
                <div key={i} className={m.role === 'user' ? 'me' : 'bot'}>
                  {m.content}
                  {m.frames?.length > 0 && <div className="thumbs">{m.frames.map((f) => <figure key={f.label}><img src={f.thumb} alt={`Frame at ${f.label}`} /><figcaption>{f.label}</figcaption></figure>)}</div>}
                  {m.check && (m.check.checked
                    ? <div className={`check ${m.check.supported ? '' : 'warn'}`}>{m.check.supported ? 'Checked against the frames' : 'The checker was not fully sure about this one'}</div>
                    : m.frames?.length > 0 && <div className="check" style={{ color: 'var(--muted)' }}>Not double-checked</div>)}
                </div>
              ))}
              {busy && <div className="bot">Looking through the footage…</div>}
              {!busy && msgs.length <= 2 && <div className="suggest">{SUGGESTIONS.map((s) => <button key={s} onClick={() => ask(s)}>{s}</button>)}</div>}
              <div ref={endRef} />
            </div>
            <div className="talk">
              {canListen && <>
                <button className={`mic ${listening ? 'live' : ''}`} onClick={listen} aria-label={listening ? 'Stop listening' : 'Tap to talk'} aria-pressed={listening}>{MIC}</button>
                <span className="note">{listening ? 'Listening… tap to stop' : 'Tap to talk · it answers out loud'}</span>
              </>}
              <form className="type" onSubmit={(e) => { e.preventDefault(); ask(); }}>
                <label htmlFor="q" className="sr">Type a question</label>
                <input id="q" className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder={canListen ? 'Or type…' : 'Ask about this footage…'} maxLength={500} />
                <button className="btn ghost" disabled={busy || !text.trim()}>Send</button>
              </form>
            </div>
          </section>
        </div>

        <div className="row">
          <section className="main panel timeline" aria-label="Timeline">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}><b className="head" style={{ fontSize: 17 }}>Timeline</b><span className="note">What the AI saw, frame by frame</span></div>
            {frames.length === 0 ? <p className="note">Nothing logged yet.</p> : (
              <div className="frames">
                {[...frames].reverse().map((f) => (
                  <button key={f.id} className="frame" onClick={() => { if (videoRef.current) { videoRef.current.currentTime = f.t; videoRef.current.pause(); } }} title="Jump to this moment">
                    <img src={f.thumb} alt="" /><span className="t">{f.label}</span><span className="d">{f.summary}</span>
                    {f.tags?.length > 0 && <span className="ftag">{f.tags.slice(0, 2).join(' · ')}</span>}
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="side panel alerts" aria-label="Alerts">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}><b className="head" style={{ fontSize: 17 }}>Alerts</b><span className="note">Rules in plain English</span></div>
            <form style={{ display: 'flex', gap: 8 }} onSubmit={addRule}>
              <label htmlFor="rule" className="sr">New alert rule</label>
              <input id="rule" className="field" value={ruleText} onChange={(e) => setRuleText(e.target.value)} placeholder="Tell me if…" maxLength={200} />
              <button className="btn">Add</button>
            </form>
            {rules.map((r) => (
              <div key={r.id} className="rule"><span>Tell me if {r.text}</span><button aria-label={`Remove rule: ${r.text}`} onClick={() => setRules((rs) => rs.filter((x) => x.id !== r.id))}>×</button></div>
            ))}
            <span className="note">Recent alerts</span>
            {events.length === 0 ? <p className="note" style={{ margin: 0 }}>No alerts yet.</p> : [...events].reverse().map((e) => (
              <div key={e.id} className="event">{e.thumb && <img src={e.thumb} alt="" />}<div><b>{e.time}</b> · {e.reason}<small>Rule: {e.rule}{e.checked ? ' · checked against the frame' : ''}</small></div></div>
            ))}
          </section>
        </div>
      </main>
      {toast && <div className="toast" role="status"><b>Alert · {toast.time}</b><br />{toast.reason}</div>}
    </>
  );
}
