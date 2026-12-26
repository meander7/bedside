const { useState, useEffect, useMemo, useRef } = React;

// ---------- storage ----------
const BOOKS_KEY = "bedside:books-v1";
const SETTINGS_KEY = "bedside:settings-v1";
const load = (k, fallback) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const uid = () => "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (s) => { if (!s) return ""; const [y, m, d] = s.split("-"); return `${MONTHS[+m - 1]} ${+d}, ${y}`; };
const coverUrl = (id, size = "M") => (id ? `https://covers.openlibrary.org/b/id/${id}-${size}.jpg` : null);

const SHELVES = {
  reading: "Reading",
  tbr: "Up Next",
  finished: "Finished",
  dnf: "Did Not Finish",
};

const C = {
  bg: "#16182A", card: "#22253B", card2: "#2C3050", text: "#F3EEE4", dim: "#A5A3B8",
  accent: "#F2B66D", accent2: "#E58E73", good: "#8FC9A8", line: "#34385A",
};

const newBook = (fields) => ({
  id: uid(), title: "", author: "", cover: null, pages: null, year: null, isbn: "",
  shelf: "tbr", addedAt: today(), startedAt: null, finishedAt: null,
  rating: 0, review: "", progress: 0, order: Date.now(), format: "print", source: "", extId: null, ...fields,
});

// ---------- Open Library ----------
async function searchBooks(q) {
  const isIsbn = /^[\d-]{10,17}x?$/i.test(q.trim());
  const params = isIsbn ? `isbn=${encodeURIComponent(q.replace(/-/g, ""))}` : `q=${encodeURIComponent(q)}`;
  const res = await fetch(`https://openlibrary.org/search.json?${params}&limit=15&fields=key,title,author_name,cover_i,number_of_pages_median,first_publish_year,isbn`);
  if (!res.ok) throw new Error("Search failed");
  const data = await res.json();
  return (data.docs || []).map((d) => ({
    key: d.key,
    title: d.title,
    author: (d.author_name || []).join(", "),
    cover: d.cover_i ? coverUrl(d.cover_i) : null,
    pages: d.number_of_pages_median || null,
    year: d.first_publish_year || null,
    isbn: isIsbn ? q.replace(/-/g, "") : (d.isbn || [])[0] || "",
  }));
}

// ---------- formats & sources ----------
const FORMATS = { print: "Print", ebook: "Ebook", audiobook: "Audiobook" };
const FORMAT_ICON = { print: "📕", ebook: "📱", audiobook: "🎧" };
const SOURCE_SUGGESTIONS = ["Libby", "Hoopla", "Audible", "Kindle", "Library", "Bought", "Borrowed", "Gift"];
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const dayOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const guessFormat = (s) => /audio/i.test(s || "") ? "audiobook" : /kindle|ebook|e-book|epub|digital/i.test(s || "") ? "ebook" : null;

// ---------- library imports ----------
// Both importers produce "candidates" for the review sheet:
// { extId, title, author, isbn, cover, format, source, startedAt, finishedAt, active, suggested, note }
const LOAN_DAYS = 21;

// Libby: Shelf → Timeline → Actions → Export Timeline → Data (JSON). One entry per activity.
function parseLibby(text) {
  let data;
  try { data = JSON.parse(text.trim()); } catch (e) { throw new Error("That isn't a Libby data export. In Libby choose Export Timeline → Data, not Spreadsheet or Web page."); }
  const items = Array.isArray(data) ? data : data.timeline;
  if (!Array.isArray(items)) throw new Error("That file doesn't look like a Libby timeline export.");
  const groups = {};
  items.forEach((it) => {
    const title = typeof it.title === "string" ? it.title : it.title && it.title.text;
    if (!title) return;
    const author = it.author || "";
    const key = (it.title && it.title.titleId) || norm(title) + "|" + norm(author);
    const fmt = (it.cover && it.cover.format) || it.format || "";
    const g = groups[key] || (groups[key] = {
      extId: "libby:" + key, title, author, isbn: it.isbn || "", cover: (it.cover && it.cover.url) || null,
      format: guessFormat(fmt) || (/magazine/i.test(fmt) ? "ebook" : "ebook"), source: "Libby", events: [],
    });
    const ts = typeof it.timestamp === "number" ? it.timestamp : Date.parse(it.timestamp);
    const m = String(it.details || "").match(/(\d+)\s*day/i);
    if (!isNaN(ts)) g.events.push({ activity: String(it.activity || "").toLowerCase(), ts, days: m ? +m[1] : null });
  });
  return Object.values(groups).map(({ events, ...g }) => {
    const borrows = events.filter((e) => e.activity.includes("borrow")).sort((a, b) => a.ts - b.ts);
    const returns = events.filter((e) => e.activity.includes("return")).sort((a, b) => a.ts - b.ts);
    if (!borrows.length) return { ...g, startedAt: null, finishedAt: null, active: false, suggested: "tbr", note: "On hold / wish list" };
    const first = borrows[0], last = borrows[borrows.length - 1];
    const ret = returns.length && returns[returns.length - 1].ts >= last.ts ? returns[returns.length - 1].ts : null;
    const loanEnd = ret || last.ts + (last.days || LOAN_DAYS) * 864e5;
    const active = !ret && loanEnd > Date.now();
    return {
      ...g, startedAt: dayOf(first.ts), finishedAt: active ? null : dayOf(Math.min(loanEnd, Date.now())), active,
      suggested: active ? "reading" : "finished",
      note: `${active ? "Borrowed now" : ret ? "Returned" : "Loan ended"}${borrows.length > 1 ? ` · borrowed ${borrows.length}×` : ""}`,
    };
  });
}

// Hoopla: unofficial — the same connection hoopladigital.com uses. Needs the relay (RELAY.md).
const HOOPLA_ART = (key) => (key ? `https://cover.hoopladigital.com/${key}_270.jpeg` : null);
const HOOPLA_BOOK_KINDS = { EBOOK: "ebook", AUDIOBOOK: "audiobook", COMIC: "ebook" };

// What Hoopla answered at each step, with secrets removed — for "Copy troubleshooting details".
const HOOPLA_LOG = [];
const redact = (v) => {
  if (Array.isArray(v)) return v.slice(0, 2).map(redact).concat(v.length > 2 ? [`…${v.length - 2} more`] : []);
  if (v && typeof v === "object") { const o = {}; Object.keys(v).forEach((k) => { o[k] = /token|password|secret|auth|email|name|patron|card|barcode/i.test(k) && typeof v[k] !== "object" ? "[removed]" : redact(v[k]); }); return o; }
  if (typeof v === "string") {
    const t = v.replace(/[^\s@"']+@[^\s@"']+\.[^\s@"']+/g, "[email removed]").replace(/[A-Za-z0-9_\-]{24,}(\.[A-Za-z0-9_\-]+)*/g, "[removed]");
    return t.length > 120 ? t.slice(0, 60) + "…" : t;
  }
  return v;
};
const hooplaLog = (entry) => { HOOPLA_LOG.push({ at: new Date().toISOString().slice(11, 19), ...entry }); if (HOOPLA_LOG.length > 30) HOOPLA_LOG.shift(); };

async function hooplaCall(relay, path, { token, json, form } = {}) {
  if (!relay) { const e = new Error("Hoopla needs the relay. Add its address below."); e.blocked = true; throw e; }
  let res, text;
  try {
    res = await fetch(`${relay.replace(/\/+$/, "")}/hoopla${path}`, {
      method: "POST",
      headers: {
        "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json",
        ...(token ? { Authorization: `Bearer ${token.replace(/^Bearer\s+/i, "")}` } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : JSON.stringify(json),
    });
    text = await res.text();
  } catch (e) {
    hooplaLog({ path, error: "network: " + e.message });
    const err = new Error("Couldn't reach the relay. Check its address, and that it has the latest code from RELAY.md."); err.blocked = true; throw err;
  }
  let body = null;
  try { body = JSON.parse(text); } catch (e) {}
  hooplaLog({ path, op: json && json.operationName, status: res.status, body: body ? redact(body) : redact(text.slice(0, 200)) });
  if (res.status === 404 && text.trim() === "Not found") { const e = new Error("The relay doesn't know about Hoopla yet — update its code (see RELAY.md)."); e.blocked = true; throw e; }
  if (res.status === 401 || res.status === 403) { const e = new Error("Hoopla rejected the sign-in."); e.auth = true; throw e; }
  if (!res.ok) throw new Error(`Hoopla answered with an error (${res.status}${res.status === 404 ? ", it doesn't recognise this request" : ""}).`);
  if (!body) throw new Error("Hoopla sent back something unexpected.");
  return body;
}

async function hooplaLogin(relay, username, password) {
  const r = await hooplaCall(relay, "/core/tokens", { form: { username, password } });
  if (!r.token || (r.tokenStatus && r.tokenStatus !== "SUCCESS")) { const e = new Error("Hoopla didn't accept that email and password."); e.auth = true; throw e; }
  return r.token;
}

const historyQuery = (bang) => `query GetPatronHistoryQuery($page: ConstrainNumberMIN1${bang}, $pageSize: ConstrainNumberMIN1${bang}) {
  history(criteria: {pagination: {page: $page, pageSize: $pageSize}}) {
    id borrowedDate
    title { id artKey title titleId kind { name } primaryArtist { name } playbackPosition { percentComplete } }
  }
}`;

async function hooplaHistory(relay, token) {
  const rows = [];
  let bang = "";
  for (let page = 1; page <= 40; page++) {
    let r = await hooplaCall(relay, "/graphql", { token, json: { operationName: "GetPatronHistoryQuery", variables: { page, pageSize: 25 }, query: historyQuery(bang) } });
    if (r.errors && !bang && /type|nullable|non-null/i.test(JSON.stringify(r.errors))) {
      bang = "!";
      r = await hooplaCall(relay, "/graphql", { token, json: { operationName: "GetPatronHistoryQuery", variables: { page, pageSize: 25 }, query: historyQuery(bang) } });
    }
    if (r.errors && !(r.data && r.data.history)) {
      const msg = JSON.stringify(r.errors);
      if (/auth|token|unauthor|login/i.test(msg)) { const e = new Error("Hoopla signed you out."); e.auth = true; throw e; }
      throw new Error("Hoopla changed something and the history couldn't be read.");
    }
    const items = (r.data && r.data.history) || [];
    rows.push(...items);
    if (items.length < 25) break;
  }
  return rows;
}

function hooplaCandidates(rows) {
  const groups = {};
  rows.forEach((h) => {
    const t = h.title || {};
    const format = HOOPLA_BOOK_KINDS[t.kind && t.kind.name];
    if (!format || !t.title) return; // skip movies, music, TV
    const key = t.titleId || t.id || norm(t.title);
    const ts = typeof h.borrowedDate === "number" ? h.borrowedDate : Date.parse(h.borrowedDate);
    const g = groups[key] || (groups[key] = {
      extId: "hoopla:" + key, title: t.title, author: (t.primaryArtist && t.primaryArtist.name) || "", isbn: "",
      cover: HOOPLA_ART(t.artKey), format, source: "Hoopla", borrows: [], pct: null,
    });
    if (!isNaN(ts)) g.borrows.push(ts);
    const p = t.playbackPosition && t.playbackPosition.percentComplete;
    if (p != null) g.pct = p > 1 ? p / 100 : p;
  });
  return Object.values(groups).map(({ borrows, pct, ...g }) => {
    borrows.sort((a, b) => a - b);
    const first = borrows[0], last = borrows[borrows.length - 1];
    const active = last ? last + LOAN_DAYS * 864e5 > Date.now() : false;
    const end = last ? dayOf(Math.min(last + LOAN_DAYS * 864e5, Date.now())) : null;
    const suggested = active && !(pct >= 0.95) ? "reading" : pct != null && pct < 0.5 ? "dnf" : "finished";
    return {
      ...g, startedAt: first ? dayOf(first) : null, finishedAt: suggested === "reading" ? null : end, active,
      suggested, note: [active ? "Borrowed now" : "Loan ended", pct != null && `${Math.round(pct * 100)}% through`, borrows.length > 1 && `borrowed ${borrows.length}×`].filter(Boolean).join(" · "),
    };
  });
}

// ---------- CSV ----------
function parseCSV(text) {
  const rows = []; let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

const EXPORT_COLS = ["Title", "Author", "ISBN", "Pages", "Year", "Shelf", "Date Added", "Date Started", "Date Finished", "Rating", "Review", "Cover", "Format", "Source"];
function toCSV(books) {
  const lines = [EXPORT_COLS.join(",")];
  books.forEach((b) => lines.push([b.title, b.author, b.isbn, b.pages, b.year, b.shelf, b.addedAt, b.startedAt, b.finishedAt, b.rating || "", b.review, b.cover, b.format || "print", b.source || ""].map(csvCell).join(",")));
  return lines.join("\n");
}

// Accepts this app's export or a Goodreads / StoryGraph export.
function fromCSV(text) {
  const rows = parseCSV(text.replace(/^﻿/, ""));
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const iT = col("title"), iA = col("author", "authors"), iI = col("isbn13", "isbn", "isbn/uid"), iP = col("pages", "number of pages"),
    iY = col("year", "original publication year", "year published"), iS = col("shelf", "exclusive shelf", "read status"),
    iAd = col("date added"), iSt = col("date started"), iF = col("date finished", "date read", "last date read"),
    iR = col("rating", "my rating", "star rating"), iRv = col("review", "my review"), iC = col("cover"),
    iFm = col("format", "binding"), iSrc = col("source");
  if (iT < 0) throw new Error("No Title column found");
  const normDate = (s) => { if (!s) return null; const m = s.trim().match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/); return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : null; };
  const normShelf = (s) => {
    s = (s || "").toLowerCase().trim();
    if (["read", "finished"].includes(s)) return "finished";
    if (["currently-reading", "currently reading", "reading"].includes(s)) return "reading";
    if (["dnf", "did-not-finish", "did not finish", "abandoned"].includes(s)) return "dnf";
    return "tbr";
  };
  const get = (r, i) => (i >= 0 && r[i] != null ? r[i].trim() : "");
  return rows.slice(1).map((r, idx) => {
    const title = get(r, iT); if (!title) return null;
    const shelf = normShelf(get(r, iS));
    const fin = normDate(get(r, iF));
    return newBook({
      id: uid() + idx,
      title, author: get(r, iA),
      isbn: get(r, iI).replace(/[="]/g, ""),
      pages: parseInt(get(r, iP), 10) || null,
      year: parseInt(get(r, iY), 10) || null,
      shelf,
      addedAt: normDate(get(r, iAd)) || today(),
      startedAt: normDate(get(r, iSt)),
      finishedAt: fin || (shelf === "finished" ? normDate(get(r, iAd)) : null),
      rating: parseFloat(get(r, iR)) || 0,
      review: get(r, iRv),
      cover: get(r, iC) || null,
      format: guessFormat(get(r, iFm)) || "print",
      source: get(r, iSrc),
      order: Date.now() + idx,
    });
  }).filter(Boolean);
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- small components ----------
function Cover({ book, w = 56 }) {
  const [err, setErr] = useState(false);
  const h = Math.round(w * 1.5);
  const style = { width: w, height: h, borderRadius: 6, flexShrink: 0, objectFit: "cover", background: C.card2, boxShadow: "0 2px 8px rgba(0,0,0,.35)" };
  if (book.cover && !err) return <img src={book.cover} alt="" style={style} onError={() => setErr(true)} loading="lazy" />;
  const hue = [...book.title].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return (
    <div style={{ ...style, background: `linear-gradient(160deg, hsl(${hue},35%,38%), hsl(${(hue + 40) % 360},40%,22%))`, display: "flex", alignItems: "center", justifyContent: "center", padding: 4, textAlign: "center", fontSize: Math.max(8, w / 7), color: "#fff", fontFamily: "Georgia, serif", overflow: "hidden" }}>
      {book.title}
    </div>
  );
}

function Stars({ value, onChange, size = 22 }) {
  // tap once = full star, tap the same full star again = half star
  return (
    <div style={{ display: "flex", gap: 2 }}>
      {[1, 2, 3, 4, 5].map((n) => {
        const fill = value >= n ? 1 : value >= n - 0.5 ? 0.5 : 0;
        return (
          <span key={n}
            onClick={onChange ? () => onChange(value === n ? n - 0.5 : value === n - 0.5 ? 0 : n) : undefined}
            style={{ position: "relative", fontSize: size, lineHeight: 1, cursor: onChange ? "pointer" : "default", color: C.line }}>
            ★
            <span style={{ position: "absolute", left: 0, top: 0, width: `${fill * 100}%`, overflow: "hidden", color: C.accent }}>★</span>
          </span>
        );
      })}
    </div>
  );
}

const fmtTag = (b) => (b.format && b.format !== "print" ? ` · ${FORMAT_ICON[b.format]}` : "");
const btn = (bg = C.accent, fg = "#1a1a1a") => ({ background: bg, color: fg, padding: "10px 16px", borderRadius: 12, fontWeight: 600, fontSize: 15 });
const ghost = { background: "transparent", color: C.dim, padding: "8px 10px", borderRadius: 10, fontSize: 14 };
const input = { width: "100%", background: C.card2, color: C.text, padding: "12px 14px", borderRadius: 12, fontSize: 16, outline: "none" };
const label = { fontSize: 12, color: C.dim, textTransform: "uppercase", letterSpacing: 1, margin: "14px 0 6px", display: "block" };

function Sheet({ onClose, children, title }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(5,6,15,.65)", zIndex: 50, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: C.bg, width: "100%", maxWidth: 560, maxHeight: "92vh", overflowY: "auto", borderRadius: "20px 20px 0 0", padding: "16px 18px calc(24px + env(safe-area-inset-bottom))", borderTop: `1px solid ${C.line}` }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <h2 style={{ margin: 0, fontFamily: "Georgia, serif", fontWeight: 400, fontSize: 22 }}>{title}</h2>
          <button onClick={onClose} style={{ ...ghost, fontSize: 22 }} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Empty({ icon, text, sub }) {
  return (
    <div style={{ textAlign: "center", padding: "60px 20px", color: C.dim }}>
      <div style={{ fontSize: 44, marginBottom: 10 }}>{icon}</div>
      <div style={{ fontSize: 17, color: C.text, fontFamily: "Georgia, serif" }}>{text}</div>
      {sub && <div style={{ fontSize: 14, marginTop: 6 }}>{sub}</div>}
    </div>
  );
}

// ---------- views ----------
function ReadingView({ books, update, open, finish }) {
  if (!books.length) return <Empty icon="📖" text="Nothing on the nightstand" sub="Start something from Up Next, or tap + to add a book." />;
  return books.map((b) => {
    const pct = b.pages ? Math.min(100, Math.round((b.progress / b.pages) * 100)) : null;
    return (
      <div key={b.id} style={{ background: C.card, borderRadius: 16, padding: 14, marginBottom: 12, display: "flex", gap: 14 }}>
        <div onClick={() => open(b)}><Cover book={b} w={70} /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div onClick={() => open(b)} style={{ fontFamily: "Georgia, serif", fontSize: 18, lineHeight: 1.2 }}>{b.title}</div>
          <div style={{ color: C.dim, fontSize: 14, marginTop: 2 }}>{b.author}{fmtTag(b)}{b.source ? ` · ${b.source}` : ""}</div>
          {b.startedAt && <div style={{ color: C.dim, fontSize: 12, marginTop: 4 }}>Started {fmtDate(b.startedAt)}</div>}
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
            <span style={{ fontSize: 13, color: C.dim }}>Page</span>
            <input type="number" inputMode="numeric" value={b.progress || ""} placeholder="0"
              onChange={(e) => update(b.id, { progress: Math.max(0, parseInt(e.target.value, 10) || 0) })}
              style={{ ...input, width: 76, padding: "6px 8px", fontSize: 15 }} />
            {b.pages && <span style={{ fontSize: 13, color: C.dim }}>of {b.pages}</span>}
          </div>
          {pct !== null && (
            <div style={{ height: 6, background: C.card2, borderRadius: 3, marginTop: 10, overflow: "hidden" }}>
              <div style={{ width: `${pct}%`, height: "100%", background: C.accent, transition: "width .3s" }} />
            </div>
          )}
          <button onClick={() => finish(b)} style={{ ...btn(), marginTop: 12, padding: "8px 14px", fontSize: 14 }}>Finished it ✓</button>
        </div>
      </div>
    );
  });
}

function TbrView({ books, open, update, reorder }) {
  const [q, setQ] = useState("");
  if (!books.length) return <Empty icon="📚" text="Your to-be-read pile is empty" sub="Tap + to add the next one." />;
  const shown = q ? books.filter((b) => (b.title + " " + b.author).toLowerCase().includes(q.toLowerCase())) : books;
  return (
    <>
      {books.length > 5 && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${books.length} books…`} style={{ ...input, marginBottom: 12 }} />}
      {shown.map((b, i) => (
        <div key={b.id} style={{ background: C.card, borderRadius: 14, padding: 10, marginBottom: 8, display: "flex", gap: 12, alignItems: "center" }}>
          {!q && <div style={{ width: 22, color: C.dim, fontSize: 13, textAlign: "center" }}>{i + 1}</div>}
          <div onClick={() => open(b)}><Cover book={b} w={42} /></div>
          <div onClick={() => open(b)} style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontFamily: "Georgia, serif", fontSize: 16, lineHeight: 1.2, overflow: "hidden", textOverflow: "ellipsis" }}>{b.title}</div>
            <div style={{ color: C.dim, fontSize: 13 }}>{b.author}{b.pages && b.format !== "audiobook" ? ` · ${b.pages}p` : ""}{fmtTag(b)}</div>
          </div>
          {!q && (
            <div style={{ display: "flex", flexDirection: "column" }}>
              <button disabled={i === 0} onClick={() => reorder(b.id, -1)} style={{ ...ghost, padding: "2px 8px", opacity: i === 0 ? 0.3 : 1 }} aria-label="Move up">▲</button>
              <button disabled={i === shown.length - 1} onClick={() => reorder(b.id, 1)} style={{ ...ghost, padding: "2px 8px", opacity: i === shown.length - 1 ? 0.3 : 1 }} aria-label="Move down">▼</button>
            </div>
          )}
          <button onClick={() => update(b.id, { shelf: "reading", startedAt: today() })} style={{ ...btn(C.card2, C.accent), padding: "8px 10px", fontSize: 13 }}>Start</button>
        </div>
      ))}
    </>
  );
}

function FinishedView({ books: allBooks, open }) {
  const [view, setView] = useState("list");
  const [fmt, setFmt] = useState("all");
  if (!allBooks.length) return <Empty icon="🌙" text="No finished books yet" sub="They'll collect here as you read." />;
  const fmtsPresent = Object.keys(FORMATS).filter((f) => allBooks.some((b) => (b.format || "print") === f));
  const books = fmt === "all" ? allBooks : allBooks.filter((b) => (b.format || "print") === fmt);
  const byYear = {};
  books.forEach((b) => { const y = (b.finishedAt || "Undated").slice(0, 4); (byYear[y] = byYear[y] || []).push(b); });
  const years = Object.keys(byYear).sort((a, b) => b.localeCompare(a));
  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 4, marginBottom: 6, alignItems: "center" }}>
        {fmtsPresent.length > 1 && <div style={{ display: "flex", gap: 4, marginRight: "auto", overflowX: "auto" }}>
          {["all", ...fmtsPresent].map((f) => (
            <button key={f} onClick={() => setFmt(f)} style={{ ...ghost, padding: "6px 8px", color: fmt === f ? C.accent : C.dim }}>{f === "all" ? "All" : FORMAT_ICON[f]}</button>
          ))}
        </div>}
        {["list", "grid"].map((v) => (
          <button key={v} onClick={() => setView(v)} style={{ ...ghost, color: view === v ? C.accent : C.dim }}>{v === "list" ? "☰ List" : "▦ Covers"}</button>
        ))}
      </div>
      {years.map((y) => (
        <div key={y} style={{ marginBottom: 18 }}>
          <div style={{ fontFamily: "Georgia, serif", fontSize: 20, margin: "4px 0 10px", display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            {y}<span style={{ fontSize: 13, color: C.dim, fontFamily: "system-ui" }}>{byYear[y].length} book{byYear[y].length === 1 ? "" : "s"}</span>
          </div>
          {view === "grid" ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(72px, 1fr))", gap: 10 }}>
              {byYear[y].map((b) => <div key={b.id} onClick={() => open(b)}><Cover book={b} w={72} /></div>)}
            </div>
          ) : byYear[y].map((b) => (
            <div key={b.id} onClick={() => open(b)} style={{ background: C.card, borderRadius: 14, padding: 10, marginBottom: 8, display: "flex", gap: 12, alignItems: "center" }}>
              <Cover book={b} w={42} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: "Georgia, serif", fontSize: 16, lineHeight: 1.2 }}>{b.title}</div>
                <div style={{ color: C.dim, fontSize: 13 }}>{b.author}{fmtTag(b)}</div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
                  {b.rating > 0 && <Stars value={b.rating} size={14} />}
                  {b.finishedAt && <span style={{ fontSize: 12, color: C.dim }}>{fmtDate(b.finishedAt)}</span>}
                  {b.shelf === "dnf" && <span style={{ fontSize: 11, color: C.accent2, border: `1px solid ${C.accent2}`, borderRadius: 6, padding: "0 5px" }}>DNF</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

function StatsView({ books, settings, setSettings, onImport, onReplaceAll, onLibby, onHoopla }) {
  const year = new Date().getFullYear();
  const [y, setY] = useState(year);
  const fileRef = useRef(null);
  const finished = books.filter((b) => b.shelf === "finished" && b.finishedAt);
  const years = [...new Set([year, ...finished.map((b) => +b.finishedAt.slice(0, 4))])].sort((a, b) => b - a);
  const inYear = finished.filter((b) => b.finishedAt.startsWith(String(y)));
  const months = Array(12).fill(0); inYear.forEach((b) => months[+b.finishedAt.slice(5, 7) - 1]++);
  const maxM = Math.max(1, ...months);
  const pages = inYear.reduce((a, b) => a + (b.pages || 0), 0);
  const rated = inYear.filter((b) => b.rating > 0);
  const avg = rated.length ? (rated.reduce((a, b) => a + b.rating, 0) / rated.length).toFixed(1) : "–";
  const goal = settings.goals?.[y] || 0;
  const top = [...rated].sort((a, b) => b.rating - a.rating).slice(0, 3);
  const authors = {}; inYear.forEach((b) => b.author && (authors[b.author] = (authors[b.author] || 0) + 1));
  const topAuthor = Object.entries(authors).sort((a, b) => b[1] - a[1])[0];

  const tile = (n, l) => (
    <div style={{ background: C.card, borderRadius: 14, padding: "12px 10px", textAlign: "center", flex: 1 }}>
      <div style={{ fontSize: 24, fontFamily: "Georgia, serif", color: C.accent }}>{n}</div>
      <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>{l}</div>
    </div>
  );

  const handleFile = async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    const text = await f.text();
    try {
      if (f.name.endsWith(".json")) {
        const data = JSON.parse(text);
        if (!Array.isArray(data.books)) throw new Error("Not a Bedside backup");
        if (confirm(`Replace your library with ${data.books.length} books from this backup?`)) onReplaceAll(data);
      } else {
        const imported = fromCSV(text);
        if (!imported.length) return alert("No books found in that file.");
        onImport(imported);
      }
    } catch (err) { alert("Couldn't import: " + err.message); }
  };

  return (
    <>
      <div style={{ display: "flex", gap: 6, overflowX: "auto", marginBottom: 14 }}>
        {years.map((yy) => (
          <button key={yy} onClick={() => setY(yy)} style={{ ...btn(yy === y ? C.accent : C.card, yy === y ? "#1a1a1a" : C.dim), padding: "6px 14px", fontSize: 14 }}>{yy}</button>
        ))}
      </div>

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontFamily: "Georgia, serif", fontSize: 18 }}>{y} reading goal</div>
          <input type="number" inputMode="numeric" value={goal || ""} placeholder="Set"
            onChange={(e) => setSettings({ ...settings, goals: { ...(settings.goals || {}), [y]: parseInt(e.target.value, 10) || 0 } })}
            style={{ ...input, width: 70, padding: "6px 8px", textAlign: "center" }} />
        </div>
        {goal > 0 && (
          <>
            <div style={{ height: 10, background: C.card2, borderRadius: 5, marginTop: 12, overflow: "hidden" }}>
              <div style={{ width: `${Math.min(100, (inYear.length / goal) * 100)}%`, height: "100%", background: `linear-gradient(90deg, ${C.accent2}, ${C.accent})` }} />
            </div>
            <div style={{ fontSize: 13, color: C.dim, marginTop: 6 }}>
              {inYear.length} of {goal} books{inYear.length >= goal ? " — goal met! 🎉" : ""}
              {y === year && inYear.length < goal && (() => {
                const doy = Math.floor((new Date() - new Date(year, 0, 0)) / 864e5);
                const expected = Math.round((goal * doy) / 365);
                const diff = inYear.length - expected;
                return diff >= 0 ? ` · ${diff} ahead of pace` : ` · ${-diff} behind pace`;
              })()}
            </div>
          </>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        {tile(inYear.length, "books")}
        {tile(pages.toLocaleString(), "pages")}
        {tile(avg, "avg rating")}
      </div>

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Books per month</div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 110 }}>
          {months.map((n, i) => (
            <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
              {n > 0 && <div style={{ fontSize: 11, color: C.text, marginBottom: 2 }}>{n}</div>}
              <div style={{ width: "100%", height: `${(n / maxM) * 80}%`, minHeight: n ? 4 : 1, background: n ? C.accent : C.line, borderRadius: 3 }} />
              <div style={{ fontSize: 10, color: C.dim, marginTop: 4 }}>{MONTHS[i][0]}</div>
            </div>
          ))}
        </div>
      </div>

      {(top.length > 0 || (topAuthor && topAuthor[1] > 1)) && (
        <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
          {top.length > 0 && <>
            <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Favorites</div>
            <div style={{ display: "flex", gap: 12 }}>
              {top.map((b) => (
                <div key={b.id} style={{ width: 72 }}>
                  <Cover book={b} w={72} />
                  <div style={{ marginTop: 4 }}><Stars value={b.rating} size={12} /></div>
                </div>
              ))}
            </div>
          </>}
          {topAuthor && topAuthor[1] > 1 && <div style={{ fontSize: 14, marginTop: 12 }}>Most read author: <b>{topAuthor[0]}</b> ({topAuthor[1]})</div>}
        </div>
      )}

      {inYear.length > 0 && (() => {
        const byFmt = {}, bySrc = {};
        inYear.forEach((b) => { const f = b.format || "print"; byFmt[f] = (byFmt[f] || 0) + 1; if (b.source) bySrc[b.source] = (bySrc[b.source] || 0) + 1; });
        const srcs = Object.entries(bySrc).sort((a, b) => b[1] - a[1]);
        if (Object.keys(byFmt).length < 2 && !srcs.length) return null;
        return (
          <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
            <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>How you read</div>
            <div style={{ display: "flex", height: 12, borderRadius: 6, overflow: "hidden", marginBottom: 8 }}>
              {Object.keys(FORMATS).filter((f) => byFmt[f]).map((f, i) => <div key={f} style={{ flex: byFmt[f], background: [C.accent, C.accent2, C.good][i] }} />)}
            </div>
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 14 }}>
              {Object.keys(FORMATS).filter((f) => byFmt[f]).map((f) => <span key={f}>{FORMAT_ICON[f]} {byFmt[f]} {FORMATS[f].toLowerCase()}{byFmt[f] === 1 || f === "print" ? "" : "s"}</span>)}
            </div>
            {srcs.length > 0 && <div style={{ fontSize: 13, color: C.dim, marginTop: 10 }}>{srcs.map(([k, n]) => `${k} ${n}`).join(" · ")}</div>}
          </div>
        );
      })()}

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Bring in from your library apps</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button style={btn(C.card2, C.text)} onClick={onLibby}>Libby</button>
          <button style={btn(C.card2, C.text)} onClick={onHoopla}>Hoopla{settings.hoopla?.token ? " ✓" : ""}</button>
        </div>
      </div>

      <div style={{ background: C.card, borderRadius: 16, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 13, color: C.dim, marginBottom: 10 }}>Your data (stored only on this phone)</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button style={btn(C.card2, C.text)} onClick={() => download(`bedside-${today()}.csv`, toCSV(books), "text/csv")}>Export CSV</button>
          <button style={btn(C.card2, C.text)} onClick={() => download(`bedside-backup-${today()}.json`, JSON.stringify({ books, settings }, null, 1), "application/json")}>Backup</button>
          <button style={btn(C.card2, C.text)} onClick={() => fileRef.current.click()}>Import…</button>
        </div>
        <div style={{ fontSize: 12, color: C.dim, marginTop: 10, lineHeight: 1.4 }}>
          Import takes a Goodreads or StoryGraph CSV export, a CSV from this app, or a Backup file.
        </div>
        <input ref={fileRef} type="file" accept=".csv,.json,text/csv,application/json" onChange={handleFile} style={{ display: "none" }} />
      </div>
    </>
  );
}

// ---------- sheets ----------
function Scanner({ onCode, onClose }) {
  const videoRef = useRef(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let stream, stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        videoRef.current.srcObject = stream; await videoRef.current.play();
        const det = new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a"] });
        const tick = async () => {
          if (stop) return;
          try {
            const codes = await det.detect(videoRef.current);
            const isbn = codes.map((c) => c.rawValue).find((v) => /^97[89]\d{10}$/.test(v)) || codes[0]?.rawValue;
            if (isbn) { stop = true; navigator.vibrate?.(60); onCode(isbn); return; }
          } catch (e) {}
          setTimeout(tick, 250);
        };
        tick();
      } catch (e) { setErr("Couldn't open the camera. " + e.message); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return (
    <div style={{ marginTop: 8 }}>
      {err ? <div style={{ color: C.accent2 }}>{err}</div> : (
        <div style={{ position: "relative", borderRadius: 14, overflow: "hidden", background: "#000" }}>
          <video ref={videoRef} playsInline muted style={{ width: "100%", display: "block" }} />
          <div style={{ position: "absolute", left: "10%", right: "10%", top: "45%", height: 2, background: C.accent2, boxShadow: `0 0 12px ${C.accent2}` }} />
        </div>
      )}
      <div style={{ fontSize: 13, color: C.dim, marginTop: 8 }}>Point at the barcode on the back cover.</div>
      <button onClick={onClose} style={{ ...ghost, marginTop: 4 }}>Cancel scan</button>
    </div>
  );
}

function AddSheet({ onClose, onAdd, existing, defaultShelf }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [shelf, setShelf] = useState(defaultShelf === "finished" ? "finished" : defaultShelf === "reading" ? "reading" : "tbr");
  const [manual, setManual] = useState(false);
  const [scan, setScan] = useState(false);
  const [format, setFormat] = useState(() => load("bedside:last-format", "print"));
  useEffect(() => save("bedside:last-format", format), [format]);
  const [m, setM] = useState({ title: "", author: "", pages: "" });
  const [added, setAdded] = useState({});
  const canScan = "BarcodeDetector" in window;

  const run = async (query) => {
    if (!query.trim()) return;
    setLoading(true); setError(null);
    try { setResults(await searchBooks(query)); } catch (e) { setError("Search didn't work — check your connection, or add it manually."); }
    setLoading(false);
  };
  useEffect(() => { if (q.trim().length < 3) return; const t = setTimeout(() => run(q), 450); return () => clearTimeout(t); }, [q]);

  const shelfFields = (s) => s === "reading" ? { startedAt: today() } : s === "finished" ? { finishedAt: today() } : {};
  const add = (r) => {
    onAdd(newBook({ title: r.title, author: r.author, cover: r.cover, pages: r.pages, year: r.year, isbn: r.isbn, shelf, format, ...shelfFields(shelf) }));
    setAdded({ ...added, [r.key]: true });
  };
  const owned = (r) => added[r.key] || existing.some((b) => b.title.toLowerCase() === r.title.toLowerCase() && (b.author || "").toLowerCase() === (r.author || "").toLowerCase());

  return (
    <Sheet onClose={onClose} title="Add a book">
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
        {["tbr", "reading", "finished"].map((s) => (
          <button key={s} onClick={() => setShelf(s)} style={{ ...btn(shelf === s ? C.accent : C.card, shelf === s ? "#1a1a1a" : C.dim), padding: "6px 12px", fontSize: 13 }}>{SHELVES[s]}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 4, marginBottom: 12 }}>
        {Object.keys(FORMATS).map((f) => (
          <button key={f} onClick={() => setFormat(f)} style={{ ...ghost, padding: "4px 10px", fontSize: 13, color: format === f ? C.accent : C.dim, border: `1px solid ${format === f ? C.accent : C.line}` }}>{FORMAT_ICON[f]} {FORMATS[f]}</button>
        ))}
      </div>
      {manual ? (
        <>
          <span style={label}>Title</span><input style={input} value={m.title} onChange={(e) => setM({ ...m, title: e.target.value })} autoFocus />
          <span style={label}>Author</span><input style={input} value={m.author} onChange={(e) => setM({ ...m, author: e.target.value })} />
          <span style={label}>Pages</span><input style={input} type="number" inputMode="numeric" value={m.pages} onChange={(e) => setM({ ...m, pages: e.target.value })} />
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button disabled={!m.title.trim()} style={{ ...btn(), opacity: m.title.trim() ? 1 : 0.4 }}
              onClick={() => { onAdd(newBook({ title: m.title.trim(), author: m.author.trim(), pages: parseInt(m.pages, 10) || null, shelf, format, ...shelfFields(shelf) })); onClose(); }}>Add</button>
            <button style={ghost} onClick={() => setManual(false)}>Back to search</button>
          </div>
        </>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run(q)} placeholder="Title, author, or ISBN" autoFocus />
            {canScan && <button onClick={() => setScan(!scan)} style={{ ...btn(C.card2, C.text), padding: "0 14px", fontSize: 20 }} aria-label="Scan barcode">⌷</button>}
          </div>
          {scan && <Scanner onClose={() => setScan(false)} onCode={(code) => { setScan(false); setQ(code); run(code); }} />}
          {loading && <div style={{ color: C.dim, padding: 16 }}>Searching…</div>}
          {error && <div style={{ color: C.accent2, padding: "12px 0" }}>{error}</div>}
          <div style={{ marginTop: 12 }}>
            {results.map((r) => (
              <div key={r.key} style={{ display: "flex", gap: 12, alignItems: "center", padding: "8px 0", borderBottom: `1px solid ${C.line}` }}>
                <Cover book={r} w={40} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontFamily: "Georgia, serif", fontSize: 15, lineHeight: 1.2 }}>{r.title}</div>
                  <div style={{ color: C.dim, fontSize: 13 }}>{r.author}{r.year ? ` · ${r.year}` : ""}{r.pages ? ` · ${r.pages}p` : ""}</div>
                </div>
                {owned(r)
                  ? <span style={{ color: C.good, fontSize: 14, padding: "0 6px" }}>✓ Added</span>
                  : <button onClick={() => add(r)} style={{ ...btn(), padding: "6px 12px", fontSize: 14 }}>Add</button>}
              </div>
            ))}
          </div>
          <button style={{ ...ghost, marginTop: 10 }} onClick={() => setManual(true)}>Can't find it? Add manually →</button>
        </>
      )}
    </Sheet>
  );
}

function BookSheet({ book, onClose, onSave, onDelete, finishing }) {
  const [b, setB] = useState(() => finishing ? { ...book, shelf: "finished", finishedAt: book.finishedAt || today(), progress: book.pages || book.progress } : { ...book });
  const set = (f) => setB({ ...b, ...f });
  const moveTo = (s) => set({
    shelf: s,
    startedAt: s === "reading" && !b.startedAt ? today() : b.startedAt,
    finishedAt: (s === "finished" || s === "dnf") && !b.finishedAt ? today() : b.finishedAt,
  });
  return (
    <Sheet onClose={onClose} title={finishing ? "You finished it! 🌙" : "Book details"}>
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
        <Cover book={b} w={80} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <input style={{ ...input, fontFamily: "Georgia, serif", fontSize: 18, padding: "8px 10px" }} value={b.title} onChange={(e) => set({ title: e.target.value })} />
          <input style={{ ...input, fontSize: 14, padding: "8px 10px", marginTop: 6 }} value={b.author} placeholder="Author" onChange={(e) => set({ author: e.target.value })} />
        </div>
      </div>

      {!finishing && <>
        <span style={label}>Shelf</span>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {Object.keys(SHELVES).map((s) => (
            <button key={s} onClick={() => moveTo(s)} style={{ ...btn(b.shelf === s ? C.accent : C.card, b.shelf === s ? "#1a1a1a" : C.dim), padding: "6px 12px", fontSize: 13 }}>{SHELVES[s]}</button>
          ))}
        </div>
      </>}

      <span style={label}>Format</span>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {Object.keys(FORMATS).map((f) => (
          <button key={f} onClick={() => set({ format: f })} style={{ ...btn((b.format || "print") === f ? C.accent : C.card, (b.format || "print") === f ? "#1a1a1a" : C.dim), padding: "6px 12px", fontSize: 13 }}>{FORMAT_ICON[f]} {FORMATS[f]}</button>
        ))}
      </div>
      <span style={label}>From</span>
      <input style={input} list="bedside-sources" value={b.source || ""} placeholder="Libby, Hoopla, Audible, bought…" onChange={(e) => set({ source: e.target.value })} />
      <datalist id="bedside-sources">{SOURCE_SUGGESTIONS.map((x) => <option key={x} value={x} />)}</datalist>

      {(b.shelf === "finished" || b.shelf === "dnf") && <>
        <span style={label}>Rating</span>
        <Stars value={b.rating} onChange={(r) => set({ rating: r })} size={32} />
        <div style={{ fontSize: 11, color: C.dim, marginTop: 4 }}>Tap a star again for a half star.</div>
        <span style={label}>Review / notes</span>
        <textarea style={{ ...input, minHeight: 90, resize: "vertical" }} value={b.review} placeholder="What did you think?" onChange={(e) => set({ review: e.target.value })} />
      </>}
      {b.shelf !== "finished" && b.shelf !== "dnf" && <>
        <span style={label}>Notes</span>
        <textarea style={{ ...input, minHeight: 60, resize: "vertical" }} value={b.review} placeholder="Why it's on the list, who recommended it…" onChange={(e) => set({ review: e.target.value })} />
      </>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 10px" }}>
        <div><span style={label}>Pages</span><input style={input} type="number" inputMode="numeric" value={b.pages || ""} onChange={(e) => set({ pages: parseInt(e.target.value, 10) || null })} /></div>
        <div><span style={label}>Added</span><input style={input} type="date" value={b.addedAt || ""} onChange={(e) => set({ addedAt: e.target.value })} /></div>
        {b.shelf !== "tbr" && <div><span style={label}>Started</span><input style={input} type="date" value={b.startedAt || ""} onChange={(e) => set({ startedAt: e.target.value || null })} /></div>}
        {(b.shelf === "finished" || b.shelf === "dnf") && <div><span style={label}>{b.shelf === "dnf" ? "Stopped" : "Finished"}</span><input style={input} type="date" value={b.finishedAt || ""} onChange={(e) => set({ finishedAt: e.target.value || null })} /></div>}
      </div>

      <div style={{ display: "flex", gap: 8, marginTop: 20, alignItems: "center" }}>
        <button style={btn()} onClick={() => { onSave(b); onClose(); }}>{finishing ? "Save to Finished" : "Save"}</button>
        <button style={ghost} onClick={onClose}>Cancel</button>
        <div style={{ flex: 1 }} />
        {!finishing && <button style={{ ...ghost, color: C.accent2 }} onClick={() => { if (confirm(`Remove "${b.title}"?`)) { onDelete(b.id); onClose(); } }}>Delete</button>}
      </div>
    </Sheet>
  );
}

// ---------- library import sheets ----------
const RELAY_HELP = "https://github.com/meander7/bedside/blob/main/RELAY.md";

function LibbySheet({ onClose, onParsed }) {
  const fileRef = useRef(null);
  const [text, setText] = useState("");
  const [err, setErr] = useState(null);
  const go = (t) => { try { const c = parseLibby(t); if (!c.length) throw new Error("No books found in that export."); onParsed(c); } catch (e) { setErr(e.message); } };
  return (
    <Sheet onClose={onClose} title="Import from Libby">
      <ol style={{ fontSize: 14, color: C.dim, lineHeight: 1.6, paddingLeft: 20, margin: "4px 0 14px" }}>
        <li>In Libby, tap <b style={{ color: C.text }}>Shelf</b> → <b style={{ color: C.text }}>Timeline</b>.</li>
        <li>Tap <b style={{ color: C.text }}>Actions</b> → <b style={{ color: C.text }}>Export Timeline</b> → <b style={{ color: C.text }}>Data</b>.</li>
        <li>It opens a page full of text. Save it with ⋮ → Download, then choose the file below. Or select all the text, copy it, and paste it in the box.</li>
      </ol>
      <button style={btn()} onClick={() => fileRef.current.click()}>Choose file…</button>
      <input ref={fileRef} type="file" accept=".json,application/json,text/plain" style={{ display: "none" }}
        onChange={async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) go(await f.text()); }} />
      <span style={label}>Or paste it here</span>
      <textarea style={{ ...input, minHeight: 90, fontSize: 13, fontFamily: "monospace" }} value={text} onChange={(e) => setText(e.target.value)} placeholder='{"version":1,"timeline":[…' />
      <button style={{ ...btn(C.card2, C.text), marginTop: 10, opacity: text.trim() ? 1 : 0.4 }} disabled={!text.trim()} onClick={() => go(text)}>Import pasted text</button>
      {err && <div style={{ color: C.accent2, marginTop: 12, fontSize: 14 }}>{err}</div>}
      <div style={{ fontSize: 12, color: C.dim, marginTop: 16, lineHeight: 1.45 }}>
        Libby only records when you borrowed and returned things, not whether you finished. You'll get to choose where each book goes before anything is added. Running it again later only brings in what's new.
      </div>
    </Sheet>
  );
}

function HooplaSheet({ onClose, settings, setSettings, onParsed }) {
  const h = settings.hoopla || {};
  const [email, setEmail] = useState(h.email || "");
  const [password, setPassword] = useState("");
  const [relay, setRelay] = useState(settings.relay || "");
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const [tokenMode, setTokenMode] = useState(false);
  const [token, setToken] = useState("");

  const saveRelay = () => setSettings((s) => ({ ...s, relay: relay.trim() }));
  const fetchHistory = async (tok) => {
    setBusy("Reading your Hoopla history…");
    const rows = await hooplaHistory(relay.trim(), tok);
    const kinds = {}; rows.forEach((r) => { const k = (r.title && r.title.kind && r.title.kind.name) || "?"; kinds[k] = (kinds[k] || 0) + 1; });
    hooplaLog({ summary: `${rows.length} history items`, kinds, sampleFields: rows[0] ? Object.keys(rows[0]).concat(Object.keys(rows[0].title || {}).map((k) => "title." + k)) : [] });
    const c = hooplaCandidates(rows);
    if (!c.length) throw new Error("No ebooks or audiobooks found in your Hoopla history.");
    onParsed(c);
  };
  const run = async (mode) => {
    setErr(null); saveRelay();
    try {
      let tok = h.token;
      if (mode === "login") { setBusy("Signing in…"); tok = await hooplaLogin(relay.trim(), email.trim(), password); }
      if (mode === "token") tok = token.trim().replace(/^Bearer\s+/i, "");
      setSettings((s) => ({ ...s, relay: relay.trim(), hoopla: { email: email.trim() || h.email, token: tok } }));
      setPassword("");
      await fetchHistory(tok);
    } catch (e) {
      if (e.auth && mode === "saved") setSettings((s) => ({ ...s, hoopla: { email: h.email } }));
      setErr(e.auth && mode === "login" ? "Hoopla didn't accept that sign-in. If you're sure it's right, Hoopla may not allow password sign-in this way — try the sign-in code option below." : e.message);
    }
    setBusy(null);
  };

  return (
    <Sheet onClose={onClose} title="Import from Hoopla">
      {h.token ? (
        <>
          <div style={{ fontSize: 15 }}>Connected{h.email ? <> as <b>{h.email}</b></> : ""}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button style={btn()} disabled={!!busy} onClick={() => run("saved")}>{busy || "Check for new books"}</button>
            <button style={{ ...ghost, color: C.accent2 }} onClick={() => setSettings((s) => ({ ...s, hoopla: { email: h.email } }))}>Disconnect</button>
          </div>
        </>
      ) : !tokenMode ? (
        <>
          <div style={{ fontSize: 14, color: C.dim, lineHeight: 1.45 }}>Sign in with your Hoopla email and password. The password goes to Hoopla once; only the sign-in token is kept on this phone.</div>
          <span style={label}>Hoopla email</span>
          <input style={input} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <span style={label}>Password</span>
          <input style={input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button style={{ ...btn(), marginTop: 14, opacity: email && password && relay && !busy ? 1 : 0.5 }} disabled={!email || !password || !relay || !!busy} onClick={() => run("login")}>{busy || "Connect"}</button>
          <div><button style={{ ...ghost, padding: "10px 0 0" }} onClick={() => setTokenMode(true)}>Use a sign-in code instead →</button></div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 14, color: C.dim, lineHeight: 1.5 }}>
            Needs a computer, once. Sign in at hoopladigital.com in Chrome, press <b style={{ color: C.text }}>F12</b>, open the <b style={{ color: C.text }}>Network</b> tab and reload the page. Click any request named <b style={{ color: C.text }}>graphql</b>, find <b style={{ color: C.text }}>Authorization</b> under Request Headers, and copy the long code after "Bearer". Send it to your phone and paste it here.
          </div>
          <span style={label}>Sign-in code</span>
          <textarea style={{ ...input, minHeight: 70, fontSize: 13, fontFamily: "monospace" }} value={token} onChange={(e) => setToken(e.target.value)} />
          <button style={{ ...btn(), marginTop: 12, opacity: token.trim() && relay && !busy ? 1 : 0.5 }} disabled={!token.trim() || !relay || !!busy} onClick={() => run("token")}>{busy || "Connect"}</button>
          <div><button style={{ ...ghost, padding: "10px 0 0" }} onClick={() => setTokenMode(false)}>← Back to email and password</button></div>
        </>
      )}

      {err && (
        <div style={{ background: "rgba(229,142,115,.12)", color: C.accent2, borderRadius: 12, padding: 12, marginTop: 14, fontSize: 14, lineHeight: 1.45 }}>
          {err} {/relay/i.test(err) && <a href={RELAY_HELP} target="_blank" rel="noopener" style={{ color: C.accent }}>Relay instructions</a>}
          {HOOPLA_LOG.length > 0 && <div style={{ marginTop: 10 }}><CopyDetails /></div>}
        </div>
      )}

      {!err && HOOPLA_LOG.length > 0 && <div style={{ marginTop: 14 }}><CopyDetails /></div>}

      <span style={label}>Relay address</span>
      <input style={input} placeholder="https://earshot-relay.yourname.workers.dev" value={relay} onChange={(e) => setRelay(e.target.value)} onBlur={saveRelay} />
      <div style={{ fontSize: 12, color: C.dim, marginTop: 6, lineHeight: 1.45 }}>
        The same relay Earshot uses, with its code updated so it knows about Hoopla. <a href={RELAY_HELP} target="_blank" rel="noopener" style={{ color: C.accent }}>How to update or set it up</a>
      </div>
      <div style={{ fontSize: 12, color: C.dim, marginTop: 14, lineHeight: 1.45 }}>
        This uses Hoopla's unofficial website connection, so it can stop working if they change it. Books already imported stay either way. Only ebooks, audiobooks and comics come in — not movies, music or TV.
      </div>
    </Sheet>
  );
}

function CopyDetails() {
  const [done, setDone] = useState(false);
  const report = () => JSON.stringify({ app: "Bedside", when: new Date().toISOString(), browser: navigator.userAgent.replace(/\(.*?\)/, "").trim(), steps: HOOPLA_LOG }, null, 1);
  const copy = async () => {
    const t = report();
    try { await navigator.clipboard.writeText(t); setDone(true); }
    catch (e) { const ta = document.createElement("textarea"); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); setDone(true); }
    setTimeout(() => setDone(false), 2500);
  };
  return <button onClick={copy} style={{ ...btn(C.card2, C.text), padding: "7px 12px", fontSize: 13 }}>{done ? "Copied ✓ — paste it to Claude" : "Copy troubleshooting details"}</button>;
}

const REVIEW_SHELVES = { finished: "Finished", reading: "Reading", dnf: "Didn't finish", tbr: "Up Next", skip: "Skip" };

function ReviewSheet({ candidates, books, onClose, onImport }) {
  // Match against what's already in Bedside: by import id first, then title + author.
  const prepared = useMemo(() => candidates.map((c) => {
    const ex = books.find((b) => b.extId === c.extId) || books.find((b) => norm(b.title) === norm(c.title) && (!c.author || !b.author || norm(b.author) === norm(c.author)));
    if (!ex) return { ...c, existingId: null, choice: c.suggested };
    // Already here. Only worth showing if a loan that was "Reading" has since ended.
    if (ex.shelf === "reading" && !c.active) return { ...c, existingId: ex.id, choice: c.suggested === "reading" ? "finished" : c.suggested, update: true };
    return null;
  }).filter(Boolean).sort((a, b) => (b.startedAt || "").localeCompare(a.startedAt || "")), []);
  const [rows, setRows] = useState(prepared);
  const set = (i, choice) => setRows(rows.map((r, j) => (j === i ? { ...r, choice } : r)));
  const setOlder = (choice) => setRows(rows.map((r) => (!r.active && r.choice !== "tbr" ? { ...r, choice } : r)));
  const count = rows.filter((r) => r.choice !== "skip").length;
  const skipped = candidates.length - prepared.length;

  return (
    <Sheet onClose={onClose} title={`Review ${rows.length} book${rows.length === 1 ? "" : "s"}`}>
      {!rows.length ? (
        <Empty icon="✓" text="Nothing new" sub={`All ${candidates.length} books from this import are already in Bedside.`} />
      ) : <>
        <div style={{ fontSize: 13, color: C.dim, lineHeight: 1.45, marginBottom: 10 }}>
          Choose where each one goes. Finished dates are when the loan ended, so adjust any you remember better.
          {skipped > 0 && ` ${skipped} already in Bedside were left out.`}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12, alignItems: "center" }}>
          <span style={{ fontSize: 13, color: C.dim }}>Set all past loans to:</span>
          {["finished", "dnf", "skip"].map((k) => <button key={k} onClick={() => setOlder(k)} style={{ ...btn(C.card, C.dim), padding: "5px 10px", fontSize: 12 }}>{REVIEW_SHELVES[k]}</button>)}
        </div>
        {rows.map((r, i) => (
          <div key={r.extId} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: `1px solid ${C.line}`, opacity: r.choice === "skip" ? 0.45 : 1 }}>
            <Cover book={r} w={38} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontFamily: "Georgia, serif", fontSize: 15, lineHeight: 1.2 }}>{r.title}</div>
              <div style={{ color: C.dim, fontSize: 12 }}>{FORMAT_ICON[r.format]} {r.author}</div>
              <div style={{ color: C.dim, fontSize: 11, marginTop: 2 }}>{r.update ? "Already in Reading · " : ""}{r.note}{r.startedAt ? ` · ${fmtDate(r.startedAt)}` : ""}</div>
            </div>
            <select value={r.choice} onChange={(e) => set(i, e.target.value)}
              style={{ background: C.card2, color: r.choice === "skip" ? C.dim : C.text, borderRadius: 10, padding: "8px 6px", fontSize: 13, maxWidth: 118 }}>
              {Object.keys(REVIEW_SHELVES).map((k) => <option key={k} value={k}>{REVIEW_SHELVES[k]}</option>)}
            </select>
          </div>
        ))}
        <div style={{ position: "sticky", bottom: -24, background: C.bg, padding: "14px 0 4px", display: "flex", gap: 8 }}>
          <button style={btn()} disabled={!count} onClick={() => { onImport(rows.filter((r) => r.choice !== "skip")); onClose(); }}>Add {count} book{count === 1 ? "" : "s"}</button>
          <button style={ghost} onClick={onClose}>Cancel</button>
        </div>
      </>}
    </Sheet>
  );
}

// ---------- app ----------
const TABS = [
  { id: "reading", label: "Reading", icon: "📖" },
  { id: "tbr", label: "Up Next", icon: "📚" },
  { id: "finished", label: "Finished", icon: "🌙" },
  { id: "stats", label: "Year", icon: "✦" },
];

function App() {
  const [books, setBooks] = useState(() => load(BOOKS_KEY, []));
  const [settings, setSettings] = useState(() => load(SETTINGS_KEY, { goals: {} }));
  const [tab, setTab] = useState(() => (load(BOOKS_KEY, []).some((b) => b.shelf === "reading") ? "reading" : "tbr"));
  const [adding, setAdding] = useState(false);
  const [openBook, setOpenBook] = useState(null);
  const [finishing, setFinishing] = useState(null);
  const [toast, setToast] = useState(null);
  const [libSheet, setLibSheet] = useState(null); // "libby" | "hoopla"
  const [review, setReview] = useState(null);

  useEffect(() => save(BOOKS_KEY, books), [books]);
  useEffect(() => save(SETTINGS_KEY, settings), [settings]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { navigator.storage?.persist?.(); }, []);

  const update = (id, f) => setBooks((bs) => bs.map((b) => (b.id === id ? { ...b, ...f } : b)));
  const replace = (nb) => setBooks((bs) => bs.map((b) => (b.id === nb.id ? nb : b)));

  const lists = useMemo(() => ({
    reading: books.filter((b) => b.shelf === "reading").sort((a, b) => (b.startedAt || "").localeCompare(a.startedAt || "")),
    tbr: books.filter((b) => b.shelf === "tbr").sort((a, b) => a.order - b.order),
    finished: books.filter((b) => b.shelf === "finished" || b.shelf === "dnf").sort((a, b) => (b.finishedAt || "").localeCompare(a.finishedAt || "")),
  }), [books]);

  const reorder = (id, dir) => {
    const list = lists.tbr; const i = list.findIndex((b) => b.id === id); const j = i + dir;
    if (j < 0 || j >= list.length) return;
    const a = list[i], b = list[j];
    setBooks((bs) => bs.map((x) => x.id === a.id ? { ...x, order: b.order } : x.id === b.id ? { ...x, order: a.order } : x));
  };

  const onImport = (imported) => {
    const key = (b) => (b.title + "|" + (b.author || "")).toLowerCase();
    const have = new Set(books.map(key));
    const fresh = imported.filter((b) => !have.has(key(b)));
    setBooks((bs) => [...bs, ...fresh]);
    setToast(`Imported ${fresh.length} book${fresh.length === 1 ? "" : "s"}${imported.length - fresh.length ? ` (${imported.length - fresh.length} already here)` : ""}`);
  };

  const importCandidates = (rows) => {
    const created = [];
    const updates = {};
    rows.forEach((r, i) => {
      const shelf = r.choice;
      const dates = {
        startedAt: shelf === "tbr" ? null : r.startedAt,
        finishedAt: shelf === "finished" || shelf === "dnf" ? r.finishedAt || today() : null,
      };
      if (r.existingId) updates[r.existingId] = { shelf, ...dates, extId: r.extId, source: r.source };
      else created.push(newBook({ id: uid() + i, title: r.title, author: r.author, isbn: r.isbn || "", cover: r.cover, format: r.format, source: r.source, extId: r.extId, shelf, addedAt: r.startedAt || today(), ...dates, order: Date.now() + i }));
    });
    setBooks((bs) => [...bs.map((b) => (updates[b.id] ? { ...b, ...updates[b.id] } : b)), ...created]);
    setToast(`Added ${created.length} book${created.length === 1 ? "" : "s"}${Object.keys(updates).length ? `, updated ${Object.keys(updates).length}` : ""}`);
  };

  const yearCount = books.filter((b) => b.shelf === "finished" && (b.finishedAt || "").startsWith(String(new Date().getFullYear()))).length;

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: "system-ui, -apple-system, Roboto, sans-serif" }}>
      <header style={{ padding: "calc(18px + env(safe-area-inset-top)) 20px 10px", maxWidth: 560, margin: "0 auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h1 style={{ margin: 0, fontFamily: "Georgia, serif", fontWeight: 400, fontSize: 30 }}>{tab === "stats" ? "Your year" : SHELVES[tab]}</h1>
          <span style={{ color: C.dim, fontSize: 13 }}>{yearCount} read in {new Date().getFullYear()}</span>
        </div>
      </header>

      <main style={{ padding: "6px 16px calc(110px + env(safe-area-inset-bottom))", maxWidth: 560, margin: "0 auto" }}>
        {tab === "reading" && <ReadingView books={lists.reading} update={update} open={setOpenBook} finish={setFinishing} />}
        {tab === "tbr" && <TbrView books={lists.tbr} update={(id, f) => { update(id, f); setToast("Moved to Reading 📖"); }} open={setOpenBook} reorder={reorder} />}
        {tab === "finished" && <FinishedView books={lists.finished} open={setOpenBook} />}
        {tab === "stats" && <StatsView books={books} settings={settings} setSettings={setSettings} onImport={onImport}
          onReplaceAll={(d) => { setBooks(d.books); if (d.settings) setSettings(d.settings); setToast("Backup restored"); }}
          onLibby={() => setLibSheet("libby")} onHoopla={() => setLibSheet("hoopla")} />}
      </main>

      {tab !== "stats" && (
        <button onClick={() => setAdding(true)} aria-label="Add book"
          style={{ position: "fixed", right: 20, bottom: "calc(84px + env(safe-area-inset-bottom))", width: 58, height: 58, borderRadius: 29, background: C.accent, color: "#1a1a1a", fontSize: 30, boxShadow: "0 6px 20px rgba(0,0,0,.4)", zIndex: 10 }}>+</button>
      )}

      <nav style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(22,24,42,.96)", backdropFilter: "blur(10px)", borderTop: `1px solid ${C.line}`, paddingBottom: "env(safe-area-inset-bottom)", zIndex: 20 }}>
        <div style={{ display: "flex", maxWidth: 560, margin: "0 auto" }}>
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)}
              style={{ flex: 1, background: "transparent", color: tab === t.id ? C.accent : C.dim, padding: "10px 0 12px", display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
              <span style={{ fontSize: 20, filter: tab === t.id ? "none" : "grayscale(1) opacity(.7)" }}>{t.icon}</span>
              <span style={{ fontSize: 11 }}>{t.label}{t.id !== "stats" && lists[t.id].length ? ` · ${lists[t.id].length}` : ""}</span>
            </button>
          ))}
        </div>
      </nav>

      {adding && <AddSheet onClose={() => setAdding(false)} existing={books} defaultShelf={tab}
        onAdd={(b) => { setBooks((bs) => [...bs, b]); setToast(`Added to ${SHELVES[b.shelf]}`); }} />}
      {openBook && <BookSheet book={openBook} onClose={() => setOpenBook(null)} onSave={replace} onDelete={(id) => setBooks((bs) => bs.filter((b) => b.id !== id))} />}
      {finishing && <BookSheet book={finishing} finishing onClose={() => setFinishing(null)} onSave={(b) => { replace(b); setToast("Added to Finished 🌙"); }} />}

      {libSheet === "libby" && <LibbySheet onClose={() => setLibSheet(null)} onParsed={(c) => { setLibSheet(null); setReview(c); }} />}
      {libSheet === "hoopla" && <HooplaSheet onClose={() => setLibSheet(null)} settings={settings} setSettings={setSettings} onParsed={(c) => { setLibSheet(null); setReview(c); }} />}
      {review && <ReviewSheet candidates={review} books={books} onClose={() => setReview(null)} onImport={importCandidates} />}

      {toast && (
        <div style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: "calc(150px + env(safe-area-inset-bottom))", background: C.card2, color: C.text, padding: "10px 18px", borderRadius: 20, fontSize: 14, zIndex: 60, boxShadow: "0 4px 16px rgba(0,0,0,.4)" }}>{toast}</div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
