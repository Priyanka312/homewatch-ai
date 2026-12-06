// Plain-code tools over the frame log. The agents call these; they never see raw video.
// A frame: { id, t (seconds into the clip), label ("0:40" or a clock time), summary, people: [], objects: [], tags: [], doors }

const words = (s) => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];

export function frameText(f) {
  return [f.summary, ...(f.people || []), ...(f.objects || []), ...(f.tags || []), f.doors ? `door ${f.doors}` : '']
    .filter(Boolean).join(' ').toLowerCase();
}

function stem(w) { return w.replace(/(ies|es|s)$/, (m) => (m === 'ies' ? 'y' : '')); }

// Keyword search: a frame matches if it contains any keyword (simple plural handling).
export function searchFrames(frames, { keywords = '', from = null, to = null, limit = 30 } = {}) {
  const keys = words(keywords).filter((w) => w.length > 1).map(stem);
  let out = [];
  for (const f of frames) {
    if (from != null && f.t < from) continue;
    if (to != null && f.t > to) continue;
    if (keys.length) {
      const text = words(frameText(f)).map(stem);
      if (!keys.some((k) => text.some((w) => w === k || w.startsWith(k)))) continue;
    }
    out.push(brief(f));
  }
  if (out.length > limit) out = [...out.slice(0, 3), { note: `${out.length - limit} more matches in between were left out; showing the first 3 and the most recent ${limit - 3}` }, ...out.slice(-(limit - 3))];
  return out;
}

// Whole story at a glance: consecutive frames that look the same (same people / package / doors)
// are merged into one range, so long quiet stretches don't hide the important moments.
export function overview(frames) {
  const sig = (f) => {
    const t = `${f.summary} ${(f.objects || []).join(' ')}`.toLowerCase();
    const people = (f.people || []).length;
    const pkg = /\b(box|package|parcel)/.test(t);
    return `${people}|${pkg}|${f.doors}`;
  };
  const out = [];
  for (const f of frames) {
    const last = out[out.length - 1];
    if (last && last.sig === sig(f) && !(f.people || []).length) { last.to = f.label; last.toT = f.t; last.frames++; continue; }
    out.push({ sig: sig(f), from: f.label, to: f.label, fromT: f.t, toT: f.t, frames: 1, id: f.id, summary: f.summary, people: f.people });
  }
  return out.map(({ sig, fromT, toT, ...r }) => ({ ...r, seconds: Math.round(toT - fromT) }));
}

export function recentFrames(frames, n = 6) {
  return frames.slice(-Math.max(1, Math.min(20, n))).map(brief);
}

export function brief(f) {
  return { id: f.id, time: f.label, t: f.t, summary: f.summary, people: f.people, objects: f.objects, doors: f.doors };
}

// "How long was X?" helper: first and last time a keyword appears in a continuous run.
export function spans(frames, keywords, gap = 30) {
  const hits = searchFrames(frames, { keywords, limit: 500 });
  const runs = [];
  for (const h of hits) {
    const last = runs[runs.length - 1];
    if (last && h.t - last.endT <= gap) { last.endT = h.t; last.end = h.time; last.frames++; }
    else runs.push({ start: h.time, end: h.time, startT: h.t, endT: h.t, frames: 1 });
  }
  return runs.map((r) => ({ start: r.start, end: r.end, seconds: r.endT - r.startT, frames: r.frames }));
}

export function fmt(t) {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}
