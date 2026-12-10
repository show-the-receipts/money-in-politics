/* Money in Politics dashboard. Reads the CSV files in data/ (built by scripts/build_site_data.py). */
(async function () {
  const PARTY = { Democrat: '#3A86FF', Republican: '#E5175F', Independent: '#8AC926' };
  const BAND_COLOR = { grace: '#FFC300', late: '#F57C00', year: '#E5175F' };
  const BAND_LABEL = { ok: 'On time', grace: 'Late (grace period)', late: '31–365 days late', year: 'Over a year late', amend: 'Amendment', unknown: 'Unknown' };
  const TAG_COLORS = ['#7B2CBF', '#C2185B', '#F57C00', '#00A6A6', '#3A86FF', '#8AC926'];
  const TX_LABEL = { P: 'Purchase', S: 'Sale', PS: 'Partial sale', E: 'Exchange', '': '—' };
  const OWNER = { SELF: 'Member', SP: 'Spouse', JT: 'Joint', DC: 'Child' };
  const $ = (s) => document.querySelector(s);
  const fmtN = d3.format(',');
  const money = (v) => v >= 1e9 ? '$' + (v / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B'
    : v >= 1e6 ? '$' + (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
    : v >= 1e3 ? '$' + Math.round(v / 1e3) + 'K' : '$' + v;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const [trades, members, filings, hits, lists, summary] = await Promise.all([
    d3.csv('data/trades.csv'), d3.csv('data/members.csv'), d3.csv('data/filings.csv'),
    d3.csv('data/tag_hits.csv'), d3.csv('data/tag_lists.csv'), d3.json('data/summary.json')
  ]);
  const M = new Map(members.map((m) => [m.m, m]));
  const F = new Map(filings.map((f) => [f.f, f]));
  const T = new Map();
  const today = new Date().toISOString().slice(0, 10);
  trades.forEach((t) => {
    t.lo = +t.lo; t.hi = +t.hi; t.late = t.late === '' ? null : +t.late;
    t.year = t.date >= '2012' && t.date <= today ? t.date.slice(0, 4) : '';
    t.mem = M.get(t.m) || { name: t.m, party: '' };
    t.search = (t.mem.name + ' ' + t.ticker + ' ' + t.asset).toLowerCase();
    T.set(t.id, t);
  });
  const memberLabel = (m) => {
    const d = m.district === '' || m.district === '0' ? (m.district === '0' ? '-AL' : '') : '-' + m.district;
    return `Rep. ${m.name} (${(m.party || '?')[0]}-${m.state}${d})`;
  };

  // ---- headline numbers ----
  const setK = (k, html) => { const el = document.querySelector(`[data-k="${k}"]`); el.innerHTML = html; el.classList.remove('dash-skeleton'); };
  setK('trades', fmtN(summary.trades));
  document.querySelector('[data-k="trades-sub"]').textContent =
    `trades reported by ${summary.members} House members, ${fmtN(summary.scanned_trades)} of them from paper filings`;
  setK('value', `${money(summary.value_low)}–${money(summary.value_high)}`);
  setK('late', fmtN(summary.late_past_grace));
  document.querySelector('[data-k="late-sub"]').textContent =
    `trades reported more than 30 days past the deadline (${fmtN(summary.late_any)} late in all)`;
  setK('tagged', fmtN(summary.tagged_trades));
  setK('healthcare', fmtN(summary.healthcare_trades || 0));
  $('#built').textContent = `Data built ${summary.built}; trades dated ${summary.first_trade} to ${summary.last_trade}.`;

  // ---- shared bar renderer ----
  function bars(el, rows, { max, label, segs, value, click }) {
    if (!rows.length) { el.innerHTML = '<p class="mp-empty">No trades match.</p>'; return; }
    max = max || d3.max(rows, (r) => d3.sum(segs(r), (s) => s.v)) || 1;
    el.innerHTML = rows.map((r, i) => {
      const s = segs(r);
      const total = d3.sum(s, (x) => x.v);
      const inner = s.map((x) => `<i style="width:${(x.v / total) * 100}%;background:${x.c}" title="${esc(x.t || '')}"></i>`).join('');
      const name = click ? `<button class="mp-name" data-i="${i}">${esc(label(r))}</button>` : `<span class="mp-name" title="${esc(label(r))}">${esc(label(r))}</span>`;
      return `<div class="mp-row">${name}<div class="mp-track"><div class="mp-bar" style="width:${Math.max(0.4, (total / max) * 78)}%">${inner}</div><span class="mp-val">${value(r)}</span></div></div>`;
    }).join('');
    if (click) el.querySelectorAll('button.mp-name').forEach((b) => b.addEventListener('click', () => click(rows[+b.dataset.i])));
  }
  const years = [...new Set(trades.map((t) => t.year).filter(Boolean))].sort().reverse();
  for (const sel of ['#t-year', '#l-year']) $(sel).innerHTML = '<option value="">All years</option>' + years.map((y) => `<option>${y}</option>`).join('');
  const goSearch = (q) => { $('#s-q').value = q; runSearch(); $('#search').scrollIntoView({ behavior: 'smooth' }); };

  // ---- who trades most ----
  function drawTrades() {
    const y = $('#t-year').value, p = $('#t-party').value, by = $('#t-sort').value;
    const g = d3.rollups(trades.filter((t) => (!y || t.year === y) && (!p || t.mem.party === p)),
      (v) => ({ n: v.length, lo: d3.sum(v, (t) => t.lo), hi: d3.sum(v, (t) => t.hi), mem: v[0].mem }), (t) => t.m)
      .map(([, v]) => v).sort((a, b) => b[by] - a[by]).slice(0, 25);
    const c = (r) => PARTY[r.mem.party] || '#999';
    $('#t-shade').hidden = by === 'n';
    if (by === 'n') {
      bars($('#t-bars'), g, { label: (r) => memberLabel(r.mem), segs: (r) => [{ v: r.n, c: c(r) }],
        value: (r) => `${fmtN(r.n)} trades · ${money(r.lo)}–${money(r.hi)}`, click: (r) => goSearch(r.mem.name) });
    } else {
      bars($('#t-bars'), g, { label: (r) => memberLabel(r.mem),
        segs: (r) => [{ v: r.lo, c: c(r), t: 'low end ' + money(r.lo) }, { v: r.hi - r.lo, c: c(r) + '55', t: 'up to ' + money(r.hi) }],
        max: d3.max(g, (r) => r.hi), value: (r) => `${money(r.lo)}–${money(r.hi)} · ${fmtN(r.n)} trades`, click: (r) => goSearch(r.mem.name) });
    }
  }
  ['#t-year', '#t-party', '#t-sort'].forEach((s) => $(s).addEventListener('change', drawTrades));
  drawTrades();

  // ---- late filers ----
  function drawLate() {
    const y = $('#l-year').value, mode = $('#l-mode').value;
    const g = d3.rollups(trades.filter((t) => (!y || t.year === y) && !['amend', 'unknown'].includes(t.band)), (v) => {
      const c = d3.rollup(v, (x) => x.length, (t) => t.band);
      const late = (c.get('grace') || 0) + (c.get('late') || 0) + (c.get('year') || 0);
      return { mem: v[0].mem, n: v.length, grace: c.get('grace') || 0, late: c.get('late') || 0, year: c.get('year') || 0, total: late, share: late / v.length, max: d3.max(v, (t) => t.late || 0) };
    }, (t) => t.m).map(([, v]) => v).filter((r) => r.total > 0 && (mode === 'n' || r.n >= 10))
      .sort((a, b) => mode === 'n' ? b.total - a.total : b.share - a.share || b.total - a.total).slice(0, 25);
    const segs = (r) => ['grace', 'late', 'year'].filter((k) => r[k]).map((k) => ({ v: r[k], c: BAND_COLOR[k], t: `${BAND_LABEL[k]}: ${r[k]}` }));
    bars($('#l-bars'), g, {
      label: (r) => memberLabel(r.mem),
      segs: mode === 'n' ? segs : (r) => segs(r).map((s) => ({ ...s, v: s.v / r.n })),
      max: mode === 'n' ? undefined : 1,
      value: (r) => `${fmtN(r.total)} of ${fmtN(r.n)} late (${Math.round(r.share * 100)}%) · up to ${fmtN(Math.round(r.max))} day${Math.round(r.max) === 1 ? '' : 's'}`,
      click: (r) => { $('#s-late').checked = true; goSearch(r.mem.name); }
    });
  }
  ['#l-year', '#l-mode'].forEach((s) => $(s).addEventListener('change', drawLate));
  drawLate();

  const ISSUE = { missing_trade_date: 'No trade date', missing_notification_date: 'No notification date', missing_amount: 'No amount', invalid_amount: 'Invalid amount', missing_tx_type: 'No purchase/sale marked', notification_after_receipt_or_before_trade: 'Impossible notification date', impossible_trade_date: 'Impossible trade date' };
  const iss = d3.rollups(trades.filter((t) => t.issues), (v) => {
    const c = {}; v.forEach((t) => t.issues.split(/[;,|]/).filter(Boolean).forEach((k) => { c[k] = (c[k] || 0) + 1; }));
    return { mem: v[0].mem, n: v.length, c };
  }, (t) => t.m).map(([, v]) => v).sort((a, b) => b.n - a.n);
  $('#l-issues').innerHTML = '<thead><tr><th>Member</th><th class="num">Trades with a problem</th><th>What was wrong</th></tr></thead><tbody>' +
    iss.map((r) => `<tr><td>${esc(memberLabel(r.mem))}</td><td class="num">${fmtN(r.n)}</td><td>${Object.entries(r.c).map(([k, v]) => `${esc(ISSUE[k] || k)}: ${v}`).join('; ')}</td></tr>`).join('') + '</tbody>';

  // ---- watch lists ----
  const tagColor = new Map(lists.map((l, i) => [l.tag_id, TAG_COLORS[i % TAG_COLORS.length]]));
  const tagsByTrade = d3.group(hits, (h) => h.id);
  let tagSel = lists[0] ? lists[0].tag_id : '';
  $('#g-chips').innerHTML = lists.map((l) => {
    const n = new Set(hits.filter((h) => h.tag === l.tag_id).map((h) => h.id)).size;
    return `<button class="mp-chip" style="--c:${tagColor.get(l.tag_id)}" data-tag="${esc(l.tag_id)}">${esc(l.display_name)} · ${fmtN(n)}</button>`;
  }).join('');
  $('#g-chips').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { tagSel = b.dataset.tag; drawTags(); }));
  function drawTags() {
    $('#g-chips').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tag === tagSel));
    const l = lists.find((x) => x.tag_id === tagSel) || {};
    $('#g-desc').innerHTML = `${esc(l.description)}. Source: <a href="${esc(l.source_url)}">${esc(l.source_name)}</a>${l.source_license ? ' (' + esc(l.source_license) + ')' : ''}, retrieved ${esc(l.retrieved)}.`;
    const h = hits.filter((x) => x.tag === tagSel).map((x) => ({ ...x, t: T.get(x.id) })).filter((x) => x.t);
    const col = tagColor.get(tagSel);
    const comp = d3.rollups(h, (v) => ({ name: v[0].company, n: v.length, parent: v.filter((x) => x.match === 'parent').length, ticker: [...new Set(v.map((x) => x.t.ticker))].sort().join(', ') }), (x) => x.company)
      .map(([, v]) => v).sort((a, b) => b.n - a.n).slice(0, 15);
    bars($('#g-companies'), comp, { label: (r) => `${r.name} (${r.ticker})`, segs: (r) => [{ v: r.n - r.parent, c: col, t: 'direct' }, { v: r.parent, c: col + '66', t: 'parent company' }].filter((s) => s.v),
      value: (r) => fmtN(r.n) + (r.parent ? ' (parent)' : ''), click: (r) => goSearch(r.ticker.split(', ')[0]) });
    const mem = d3.rollups(h, (v) => ({ mem: v[0].t.mem, n: v.length }), (x) => x.t.m).map(([, v]) => v).sort((a, b) => b.n - a.n).slice(0, 15);
    bars($('#g-members'), mem, { label: (r) => memberLabel(r.mem), segs: (r) => [{ v: r.n, c: PARTY[r.mem.party] || '#999' }], value: (r) => fmtN(r.n), click: (r) => goSearch(r.mem.name) });
  }
  drawTags();

  // ---- search ----
  let timer;
  function runSearch() {
    const q = $('#s-q').value.trim().toLowerCase(), tx = $('#s-tx').value, late = $('#s-late').checked;
    let rows = trades;
    if (q) {
      const up = q.toUpperCase();
      rows = rows.filter((t) => t.ticker === up || t.search.includes(q));
    }
    if (tx) rows = rows.filter((t) => tx === 'S' ? t.tx === 'S' || t.tx === 'PS' : t.tx === tx);
    if (late) rows = rows.filter((t) => ['grace', 'late', 'year'].includes(t.band));
    const shown = rows.slice(0, 400);
    $('#s-count').textContent = `${fmtN(rows.length)} trades${rows.length > shown.length ? ` · showing the latest ${shown.length}` : ''}`;
    $('#s-table').innerHTML = '<thead><tr><th>Trade date</th><th>Member</th><th>Owner</th><th>Asset</th><th>Type</th><th class="num">Amount</th><th>Reported</th><th>Filing</th></tr></thead><tbody>' +
      (shown.length ? shown.map((t) => {
        const f = F.get(t.f) || {};
        const tags = (tagsByTrade.get(t.id) || []).map((h) => {
          const l = lists.find((x) => x.tag_id === h.tag);
          return ` <span class="mp-pill" style="--c:${tagColor.get(h.tag)}" title="${esc(h.company)}${h.match === 'parent' ? ' (parent company)' : ''}">${esc(l ? l.display_name : h.tag)}</span>`;
        }).join('');
        const band = BAND_COLOR[t.band] ? `<span class="mp-pill" style="--c:${BAND_COLOR[t.band]}">${t.late != null ? fmtN(t.late) + ' days late' : BAND_LABEL[t.band]}</span>` : esc(BAND_LABEL[t.band]);
        return `<tr><td>${esc(t.date || '—')}</td><td>${esc(memberLabel(t.mem))}</td><td>${esc(OWNER[t.owner] || t.owner)}</td><td>${t.ticker ? '<b>' + esc(t.ticker) + '</b> ' : ''}${esc(t.asset)}${tags}</td><td>${TX_LABEL[t.tx] || esc(t.tx)}</td><td class="num">${!t.hi ? '—' : t.hi === t.lo ? 'Over ' + money(t.lo - 1) : money(t.lo) + '–' + money(t.hi)}</td><td>${band}</td><td>${f.url ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(t.f)}</a>` : esc(t.f)}${t.src === 's' ? ' (paper)' : ''}</td></tr>`;
      }).join('') : '<tr><td colspan="8" class="mp-empty">No trades match.</td></tr>') + '</tbody>';
  }
  $('#s-q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(runSearch, 200); });
  ['#s-tx', '#s-late'].forEach((s) => $(s).addEventListener('change', runSearch));
  runSearch();
})();
