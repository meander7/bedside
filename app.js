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
  rating: 0, review: "", progress: 0, order: Date.now(), ...fields,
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

const EXPORT_COLS = ["Title", "Author", "ISBN", "Pages", "Year", "Shelf", "Date Added", "Date Started", "Date Finished", "Rating", "Review", "Cover"];
function toCSV(books) {
  const lines = [EXPORT_COLS.join(",")];
  books.forEach((b) => lines.push([b.title, b.author, b.isbn, b.pages, b.year, b.shelf, b.addedAt, b.startedAt, b.finishedAt, b.rating || "", b.review, b.cover].map(csvCell).join(",")));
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
    iR = col("rating", "my rating", "star rating"), iRv = col("review", "my review"), iC = col("cover");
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
          <div style={{ color: C.dim, fontSize: 14, marginTop: 2 }}>{b.author}</div>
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
            <div style={{ color: C.dim, fontSize: 13 }}>{b.author}{b.pages ? ` · ${b.pages}p` : ""}</div>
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

function FinishedView({ books, open }) {
  const [view, setView] = useState("list");
  if (!books.length) return <Empty icon="🌙" text="No finished books yet" sub="They'll collect here as you read." />;
  const byYear = {};
  books.forEach((b) => { const y = (b.finishedAt || "Undated").slice(0, 4); (byYear[y] = byYear[y] || []).push(b); });
  const years = Object.keys(byYear).sort((a, b) => b.localeCompare(a));
  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 4, marginBottom: 6 }}>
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
                <div style={{ color: C.dim, fontSize: 13 }}>{b.author}</div>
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

function StatsView({ books, settings, setSettings, onImport, onReplaceAll }) {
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

      {(top.length > 0 || topAuthor) && (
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
    onAdd(newBook({ title: r.title, author: r.author, cover: r.cover, pages: r.pages, year: r.year, isbn: r.isbn, shelf, ...shelfFields(shelf) }));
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
      {manual ? (
        <>
          <span style={label}>Title</span><input style={input} value={m.title} onChange={(e) => setM({ ...m, title: e.target.value })} autoFocus />
          <span style={label}>Author</span><input style={input} value={m.author} onChange={(e) => setM({ ...m, author: e.target.value })} />
          <span style={label}>Pages</span><input style={input} type="number" inputMode="numeric" value={m.pages} onChange={(e) => setM({ ...m, pages: e.target.value })} />
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button disabled={!m.title.trim()} style={{ ...btn(), opacity: m.title.trim() ? 1 : 0.4 }}
              onClick={() => { onAdd(newBook({ title: m.title.trim(), author: m.author.trim(), pages: parseInt(m.pages, 10) || null, shelf, ...shelfFields(shelf) })); onClose(); }}>Add</button>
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
          onReplaceAll={(d) => { setBooks(d.books); if (d.settings) setSettings(d.settings); setToast("Backup restored"); }} />}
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

      {toast && (
        <div style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: "calc(150px + env(safe-area-inset-bottom))", background: C.card2, color: C.text, padding: "10px 18px", borderRadius: 20, fontSize: 14, zIndex: 60, boxShadow: "0 4px 16px rgba(0,0,0,.4)" }}>{toast}</div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
