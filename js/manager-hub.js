/* Manager Hub — roster + milestone watch for managers (Diego, Levi, …) and Marco.
 * Reads data/current.csv (same file the creator dashboard + agent page use).
 * Pure logic lives in window.ManagerHub.core so it can be unit-tested in node.
 * Auth/role gating is done by manager-dashboard.html, which calls ManagerHub.init().
 */
(function (root) {
  'use strict';

  var BIG_SCORES = [50, 70, 90];
  var ALL_SCORES = [30, 50, 70, 90];
  var SCORE_LABEL = {
    30: 'Score 30 · Rewards',
    50: 'Score 50',
    70: 'Score 70 · Cash Bonus',
    90: 'Score 90 · Rank Boost'
  };

  /* ───────────── CSV ───────────── */
  function parseCsv(text) {
    var rows = [], row = [], cur = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
    if (cur.length || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  function num(s) {
    var v = parseFloat(String(s == null ? '' : s).replace(/[^0-9.\-]/g, ''));
    return isFinite(v) ? v : 0;
  }
  function col(headers) {
    var names = Array.prototype.slice.call(arguments, 1);
    for (var n = 0; n < names.length; n++) {
      var i = headers.findIndex(function (h) { return (h || '').trim() === names[n]; });
      if (i >= 0) return i;
    }
    return -1;
  }

  /* ───────────── Creators ───────────── */
  // First row per username wins (the sheet lists the current month first).
  function parseCreators(csvText) {
    var rows = parseCsv(csvText);
    if (!rows.length) return { creators: [], stamp: '' };
    var h = rows[0];
    var iAgentMgr = h.map(function (x) { return (x || '').trim(); }).lastIndexOf('Agent');
    var iAgentRec = col(h, 'Agent');
    var I = {
      cid: 1, user: 2,
      level: col(h, 'Level'), days: col(h, 'Days'), daysGoal: col(h, 'Days Goal'),
      hours: col(h, 'Hours'), hrsGoal: col(h, 'Hrs Goal'), hoursLeft: col(h, 'Hours Left'),
      dia: col(h, '💎', '?'), tier: col(h, 'Tier'), tierGoal: col(h, 'Tier Goal'),
      tierLeft: col(h, 'Tier Left'), tierStatus: col(h, 'Tier Status'),
      score: col(h, 'Score'), active: col(h, 'Active'), link: col(h, 'Link')
    };
    var seen = {}, out = [];
    for (var r = 1; r < rows.length; r++) {
      var x = rows[r];
      var user = (x[I.user] || '').trim();
      if (!user || seen[user.toLowerCase()]) continue;
      seen[user.toLowerCase()] = 1;
      // Co-managed creators read "DYLAN + BRYTON" — split so each manager sees them.
      var managers = (x[iAgentMgr] || '').toUpperCase().split('+').map(function (n) { return n.trim(); })
        .filter(function (n) { return n && n !== 'N/A' && n !== '#N/A'; });
      var rec = (x[iAgentRec] || '').trim().toUpperCase();
      out.push({
        cid: x[I.cid], user: user,
        managers: managers, manager: managers.join(' + '),
        recruiter: rec,
        active: (x[I.active] || '').trim().toUpperCase() === 'Y',
        level: num(x[I.level]),
        score: num(x[I.score]),
        days: num(x[I.days]), daysGoal: num(x[I.daysGoal]),
        hours: num(x[I.hours]), hrsGoal: num(x[I.hrsGoal]), hoursLeft: num(x[I.hoursLeft]),
        diamonds: num(x[I.dia]),
        tier: num(x[I.tier]), tierGoal: num(x[I.tierGoal]), tierLeft: num(x[I.tierLeft]),
        tierStatus: (x[I.tierStatus] || '').trim(),
        link: (x[I.link] || '').trim()
      });
    }
    return { creators: out, stamp: (h[2] || '').trim() };
  }

  /* ───────────── Milestones ───────────── */
  // 200K monthly diamonds: shown on the Ambassadors page only (ambassadors.html), never in the Manager Hub.
  // "Close" = 85% of the way there (170K+), the same closeness rule the tier goal uses.
  var DIA_BONUS = 200000;
  function k(n) { return n >= 1000 ? Math.round(n / 1000) + 'K' : String(Math.round(n)); }

  // Which score thresholds a creator is near / has crossed. `prev` = last-seen snapshot (or null).
  function milestonesFor(c, prev, withDia) {
    var items = [];
    var s = c.score;

    ALL_SCORES.forEach(function (T) {
      var big = BIG_SCORES.indexOf(T) >= 0;
      if (s < T) {
        var gap = T - s, win = big ? 5 : 3;
        if (gap <= win) items.push({ kind: 'score', state: 'about', big: big, target: T, gap: gap,
          title: gap + ' pt' + (gap === 1 ? '' : 's') + ' from ' + SCORE_LABEL[T], pri: (big ? 0 : 40) + gap });
      } else {
        var fresh = prev ? (prev.score < T) : (s - T <= 2 && big);
        if (fresh) items.push({ kind: 'score', state: 'hit', big: big, target: T, gap: 0,
          title: 'Hit ' + SCORE_LABEL[T] + ' (now ' + s + ')', pri: (big ? -10 : 30) });
      }
    });

    if (c.daysGoal > 0) {
      var dl = c.daysGoal - c.days;
      if (dl > 0 && dl <= 1) items.push({ kind: 'days', state: 'about', big: false, gap: dl,
        title: dl + ' live day from the ' + c.daysGoal + '-day goal', pri: 60 + dl });
      else if (dl <= 0 && prev && !prev.daysHit) items.push({ kind: 'days', state: 'hit', big: false, gap: 0,
        title: 'Hit the ' + c.daysGoal + '-day goal', pri: 55 });
    }
    if (c.hrsGoal > 0) {
      var hl = c.hrsGoal - c.hours;
      if (hl > 0 && hl <= 3) items.push({ kind: 'hours', state: 'about', big: false, gap: hl,
        title: hl + ' hr' + (hl === 1 ? '' : 's') + ' from the ' + c.hrsGoal + '-hour goal', pri: 62 + hl });
      else if (hl <= 0 && prev && !prev.hoursHit) items.push({ kind: 'hours', state: 'hit', big: false, gap: 0,
        title: 'Hit the ' + c.hrsGoal + '-hour goal', pri: 56 });
    }
    if (c.tierGoal > 0) {
      var pct = c.diamonds / c.tierGoal;
      if (pct >= 0.85 && pct < 1) items.push({ kind: 'tier', state: 'about', big: false, gap: c.tierGoal - c.diamonds,
        title: Math.round(pct * 100) + '% of the way to the next tier', pri: 64 + (1 - pct) * 10 });
      else if (pct >= 1 && prev && !prev.tierHit) items.push({ kind: 'tier', state: 'hit', big: false, gap: 0,
        title: 'Reached the tier diamond goal', pri: 54 });
    }
    if (withDia && c.diamonds >= DIA_BONUS * 0.85 && c.diamonds < DIA_BONUS) {
      var dg = DIA_BONUS - c.diamonds;
      items.push({ kind: 'dia', state: 'about', big: false, gap: dg,
        title: k(dg) + ' diamonds from 200K this month', pri: 63 + (dg / DIA_BONUS) * 10 });
    }
    items.forEach(function (m) { m.user = c.user; });
    return items.sort(function (a, b) { return a.pri - b.pri; });
  }

  function snapshotOf(creators) {
    var o = {};
    creators.forEach(function (c) {
      o[c.user.toLowerCase()] = {
        score: c.score,
        daysHit: c.daysGoal > 0 && c.days >= c.daysGoal,
        hoursHit: c.hrsGoal > 0 && c.hours >= c.hrsGoal,
        tierHit: c.tierGoal > 0 && c.diamonds >= c.tierGoal
      };
    });
    return o;
  }
  function signature(creators, stamp) {
    var h = 0, str = stamp + '|';
    creators.forEach(function (c) { str += c.user + c.score + ':' + c.days + ':' + c.hours + ':' + c.diamonds + ';'; });
    for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return String(h);
  }

  function managerNames(creators) {
    var m = {};
    creators.forEach(function (c) { c.managers.forEach(function (n) { m[n] = (m[n] || 0) + 1; }); });
    return m;
  }

  // "@Some.Name", " some.name ", "https://www.tiktok.com/@some.name?lang=en" -> "some.name"; '' if not a valid handle.
  function normalizeHandle(raw) {
    var h = String(raw == null ? '' : raw).trim();
    var m = h.match(/tiktok\.com\/@([^/?#\s]+)/i);
    if (m) h = m[1];
    h = h.replace(/^@+/, '').trim().toLowerCase();
    return /^[a-z0-9._]{2,24}$/.test(h) ? h : '';
  }

  /* ───────────── Team (switcher tabs) ───────────── */
  // Live team shown in the switcher (key -> label + sheet-name aliases). OTHER = everyone not on this team.
  // Dylan's creators were handed to Diego (Dec 2026): any row still saying DYLAN shows under Diego.
  var TEAM = [
    { key: 'MARCO', label: 'Marco', alias: ['MARCO'] }, { key: 'SKYLER', label: 'Skyler', alias: ['SKYLER'] },
    { key: 'LEVI', label: 'Levi', alias: ['LEVI'] }, { key: 'DIEGO', label: 'Diego', alias: ['DIEGO', 'DYLAN'] },
    { key: 'OTHER', label: 'Other', alias: [] }
  ];
  // Ambassadors page tabs. They come from the sheet's Ambassadors tab (useAmbassadorSheet below); this list is only
  // the fallback until that tab has a real ambassador in it.
  var AMBASSADORS = [
    { key: 'VICTORIA', label: 'Victoria', alias: ['VICTORIA'] }
  ];
  function aliasesOf(list) { return [].concat.apply([], list.map(function (t) { return t.alias; })); }
  function teamOf(key, list) { return (list || TEAM).filter(function (t) { return t.key === key; })[0]; }
  function isTeam(c, aliases) { return c.managers.some(function (m) { return aliases.indexOf(m) >= 0; }) || aliases.indexOf(c.recruiter) >= 0; }

  // Automatic creator -> ambassador link. The sheet's Agents-C tab lists each creator under the Backstage login that
  // recruited them; the Agents tab says whose login it is. Matched on creator id, so a changed @ keeps its ambassador.
  // Only ambassadors are linked here, and a name typed in the sheet's Agent column still counts.
  function linkAmbassadors(creators, agentsText, linksText) {
    var names = aliasesOf(AMBASSADORS), byLogin = {}, byCid = {};
    parseCsv(agentsText || '').slice(1).forEach(function (x) {
      var login = (x[0] || '').trim().toLowerCase(), name = (x[1] || '').trim().toUpperCase();
      if (login && names.indexOf(name) >= 0) byLogin[login] = name;
    });
    parseCsv(linksText || '').slice(1).forEach(function (x) {
      var name = byLogin[(x[0] || '').trim().toLowerCase()], cid = (x[2] || '').trim();
      if (name && cid) byCid[cid] = name;
    });
    creators.forEach(function (c) {
      var name = byCid[(c.cid || '').trim()];
      if (!name || c.managers.indexOf(name) >= 0) return;
      c.managers.push(name);
      c.manager = c.managers.join(' + ');
    });
    return creators;
  }

  // The sheet's Ambassadors + Ambassadors-C tabs, exported without emails by scripts/ambassadors-sync.gs:
  // [{ name, creators: [{ cid, user }] }]. Once it names anyone it is the only source: tabs and links come from it,
  // and manager names are dropped, so an ambassador called Marco does not pick up manager Marco's creators.
  function useAmbassadorSheet(creators, list) {
    if (!Array.isArray(list)) return false;
    list = list.filter(function (a) { return a && a.name; });
    if (!list.length) return false;
    var byCid = {}, byUser = {};
    var add = function (map, id, key) { if (id) { map[id] = map[id] || []; if (map[id].indexOf(key) < 0) map[id].push(key); } };
    AMBASSADORS.splice(0, AMBASSADORS.length);
    list.forEach(function (a) {
      var key = String(a.name).trim().toUpperCase();
      AMBASSADORS.push({ key: key, label: String(a.name).trim(), alias: [key] });
      (a.creators || []).forEach(function (c) {
        if (c.cid) add(byCid, String(c.cid), key); else add(byUser, String(c.user || '').toLowerCase(), key);
      });
    });
    creators.forEach(function (c) {
      c.managers = (byCid[(c.cid || '').trim()] || []).slice();
      (byUser[c.user.toLowerCase()] || []).forEach(function (k) { if (c.managers.indexOf(k) < 0) c.managers.push(k); });
      c.manager = c.managers.join(' + ');
      c.recruiter = '';
    });
    return true;
  }

  // Creators on one tab. `amb` = Ambassadors page, where '*' means every ambassador's creators, not the whole agency.
  function rosterOf(all, name, amb) {
    var list = amb ? AMBASSADORS : TEAM, t = teamOf(name, list);
    return all.filter(function (c) {
      if (amb && name === '*') return isTeam(c, aliasesOf(AMBASSADORS));
      if (t && name === 'OTHER') return !isTeam(c, aliasesOf(TEAM));
      if (t) return isTeam(c, t.alias);
      return name === '*' ? true : (c.managers.indexOf(name) >= 0 || c.recruiter === name);
    });
  }
  // The 200K lists: closest first, and who is already there this month.
  function dia200(creators) {
    var by = function (a, b) { return b.diamonds - a.diamonds; };
    return {
      about: creators.filter(function (c) { return c.diamonds >= DIA_BONUS * 0.85 && c.diamonds < DIA_BONUS; }).sort(by),
      reached: creators.filter(function (c) { return c.diamonds >= DIA_BONUS; }).sort(by)
    };
  }

  var core = {
    parseCsv: parseCsv, normalizeHandle: normalizeHandle, parseCreators: parseCreators, milestonesFor: milestonesFor,
    snapshotOf: snapshotOf, signature: signature, managerNames: managerNames,
    TEAM: TEAM, AMBASSADORS: AMBASSADORS, rosterOf: rosterOf, dia200: dia200, teamOf: teamOf, isTeam: isTeam, linkAmbassadors: linkAmbassadors, useAmbassadorSheet: useAmbassadorSheet,
    BIG_SCORES: BIG_SCORES, ALL_SCORES: ALL_SCORES, DIA_BONUS: DIA_BONUS
  };
  root.ManagerHub = { core: core };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ManagerHub;
  if (typeof document === 'undefined') return;

  /* ───────────── UI ───────────── */
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }
  function title(s) { return s ? s.charAt(0) + s.slice(1).toLowerCase() : ''; }
  function titleList(s) { return String(s || '').split(' + ').map(title).join(' + '); }
  function fmt(n) { return Math.round(n).toLocaleString('en-US'); }
  function short(n) { return n >= 1e6 ? (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(Math.round(n)); }
  function safeGet(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }

  var S = { all: [], stamp: '', viewing: '', canSwitch: false, amb: false, prevSnap: null, filters: { q: '', agent: '', activeOnly: true, kind: 'all', sort: 'close' }, byUser: {} };

  function team() { return S.amb ? AMBASSADORS : TEAM; }
  function rosterFor(name) { return rosterOf(S.all, name, S.amb); }
  function viewLabel(k) { var t = teamOf(k, team()); return t ? t.label : (k === '*' ? 'All' : title(k)); }
  function pickerTab() { return S.viewing === 'OTHER' || S.viewing === '*'; }
  function showsManager() { return pickerTab() && !S.filters.agent; }

  function bestMilestone(items) { return items.length ? items[0] : null; }

  function computeAll(roster) {
    return roster.map(function (c) {
      var prev = S.prevSnap ? S.prevSnap[c.user.toLowerCase()] : null;
      if (S.prevSnap && !prev) prev = null;
      return { c: c, ms: milestonesFor(c, S.prevSnap ? (prev || { score: c.score, daysHit: true, hoursHit: true, tierHit: true }) : null, S.amb) };
    });
  }

  var TAB_KEY = 'amb_tab_v1'; // Ambassadors page: last tab used on this device
  function init(opts) {
    // opts: { csvUrl, manager: 'DIEGO' | '*', canSwitch, label, program: 'ambassador' (Ambassadors page) }
    S.amb = opts.program === 'ambassador';
    return fetch((opts.csvUrl || 'data/current.csv') + '?v=' + Date.now()).then(function (r) {
      if (!r.ok) throw new Error('current.csv ' + r.status);
      return r.text();
    }).then(function (text) {
      var parsed = parseCreators(text);
      S.all = parsed.creators; S.stamp = parsed.stamp;
      if (!S.amb) return;
      return fetch('data/ambassadors.json?v=' + Date.now()).then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    }).then(function (list) {
      if (!S.amb || useAmbassadorSheet(S.all, list)) return;
      // A missing file only means no automatic links; the page still opens.
      return Promise.all(['data/agents.csv', 'data/agents-dash-c.csv'].map(function (u) {
        return fetch(u + '?v=' + Date.now()).then(function (r) { return r.ok ? r.text() : ''; }).catch(function () { return ''; });
      })).then(function (t) { linkAmbassadors(S.all, t[0], t[1]); });
    }).then(function () {
      return fetch('data/score_history.json?v=' + Date.now()).then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; }).then(function (h) { S.hist = h; });
    }).then(function () {
      S.canSwitch = !!opts.canSwitch;
      S.viewing = opts.manager;
      if (S.amb && teamOf(safeGet(TAB_KEY), AMBASSADORS)) S.viewing = safeGet(TAB_KEY);
      var names = managerNames(S.all);
      if (opts.manager !== '*' && !teamOf(opts.manager, team()) && !names[opts.manager]) {
        $('hubBody').innerHTML = '<div class="empty"><h3>No creators linked to ' + esc(title(opts.manager)) + ' yet</h3><p>Ask Marco to confirm which manager name your account maps to.</p></div>';
        return;
      }
      loadSnapshot(S.viewing === '*' ? 'ALL' : S.viewing);
      renderSwitcher(names);
      bind();
      render();
      showToasts();
    });
  }

  function loadSnapshot(key) {
    var base = historyBaseline();
    if (base) { S.prevSnap = base.snap; S.baselineDate = base.date; S.snapKey = null; return; }
    S.baselineDate = '';
    var storeKey = 'mh_snap_v1_' + key;
    var stored = safeGet(storeKey);
    var sig = signature(S.all, S.stamp);
    var cur = snapshotOf(S.all);
    if (stored && stored.sig === sig) S.prevSnap = stored.prev;          // same data: keep the baseline
    else { S.prevSnap = stored ? stored.cur : null; safeSet(storeKey, { sig: sig, prev: S.prevSnap, cur: cur }); }
    S.snapKey = storeKey;
  }

  // Baseline = the most recent daily snapshot from a PREVIOUS Pacific-time day (written by the sync workflow).
  function historyBaseline() {
    if (!S.hist || !S.hist.days) return null;
    var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
    var days = Object.keys(S.hist.days).filter(function (d) { return d < today; }).sort();
    if (!days.length) return null;
    var date = days[days.length - 1], src = S.hist.days[date], snap = {};
    Object.keys(src).forEach(function (u) {
      var v = src[u];
      snap[u] = { score: v[0], daysHit: !!(v[1] & 1), hoursHit: !!(v[1] & 2), tierHit: !!(v[1] & 4) };
    });
    return { date: date, snap: snap };
  }
  // "2026-12-16" -> "Dec 16"
  function niceDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); if (!m) return iso || '';
    return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + (+m[3]);
  }

  function renderSwitcher(names) {
    var el = $('switcher');
    if (!S.canSwitch) { el.innerHTML = ''; el.style.display = 'none'; return; }
    var keys = team().map(function (t) { return t.key; });
    var chips = S.amb ? ['*'].concat(keys) : keys.concat('*'); // Manager Hub: All = every creator on the sheet
    el.innerHTML = chips.map(function (n) {
      return '<button class="chip' + (S.viewing === n ? ' on' : '') + '" data-mgr="' + esc(n) + '"' + (S.viewing === n ? ' aria-current="true"' : '') + '>' +
        esc(viewLabel(n)) + ' <b>' + rosterFor(n).length + '</b></button>';
    }).join('');
    var on = el.querySelector('.chip.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'center' });
    el.onclick = function (e) {
      var b = e.target.closest('[data-mgr]'); if (!b) return;
      S.viewing = b.getAttribute('data-mgr');
      S.filters.agent = '';
      if (S.amb) safeSet(TAB_KEY, S.viewing);
      loadSnapshot(S.viewing === '*' ? 'ALL' : S.viewing);
      renderSwitcher(names); render();
    };
  }

  // Other and All tabs: pick one agent (ambassador) to see only their creators.
  function renderAgentSelect() {
    var sel = $('agentSel');
    if (S.amb || !pickerTab()) { sel.hidden = true; return; }
    var counts = {};
    rosterFor(S.viewing).forEach(function (c) { c.managers.forEach(function (m) { counts[m] = (counts[m] || 0) + 1; }); });
    var names = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); });
    sel.innerHTML = '<option value="">All agents</option>' + names.map(function (n) {
      return '<option value="' + esc(n) + '"' + (S.filters.agent === n ? ' selected' : '') + '>' + esc(title(n)) + ' (' + counts[n] + ')</option>';
    }).join('');
    sel.hidden = !names.length;
  }

  function bind() {
    if (S.bound) return; S.bound = true;
    $('q').addEventListener('input', function (e) { S.filters.q = e.target.value.toLowerCase().trim(); renderRoster(); });
    $('fActive').addEventListener('change', function (e) { S.filters.activeOnly = e.target.checked; render(); });
    $('sortBy').addEventListener('change', function (e) { S.filters.sort = e.target.value; renderRoster(); });
    $('agentSel').addEventListener('change', function (e) { S.filters.agent = e.target.value; render(); });
    $('kinds').addEventListener('click', function (e) {
      var b = e.target.closest('[data-kind]'); if (!b) return;
      S.filters.kind = b.getAttribute('data-kind');
      Array.prototype.forEach.call($('kinds').children, function (x) { x.classList.toggle('on', x === b); });
      renderWatch();
    });
    document.addEventListener('click', function (e) {
      var o = e.target.closest('[data-open]'); if (o) { openModal(o.getAttribute('data-open')); return; }
      if (e.target.closest('[data-recruit]')) { openRecruit(); return; }
      if (e.target.closest('[data-close]') || e.target.id === 'modalBg') closeModal();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
    $('bell').addEventListener('click', function () { $('watch').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    $('recruitBtn').addEventListener('click', openRecruit);
  }

  function currentRows() {
    var roster = rosterFor(S.viewing);
    if (pickerTab() && S.filters.agent) roster = roster.filter(function (c) { return c.managers.indexOf(S.filters.agent) >= 0; });
    if (S.filters.activeOnly) roster = roster.filter(function (c) { return c.active; });
    var rows = computeAll(roster);
    rows.forEach(function (r) { S.byUser[r.c.user.toLowerCase()] = r; });
    return rows;
  }

  function render() {
    renderAgentSelect();
    var rows = currentRows();
    S.rows = rows;
    var name = viewLabel(S.viewing);
    $('who').textContent = pickerTab() && S.filters.agent ? title(S.filters.agent) + "'s creators" : S.viewing === '*' ? (S.amb ? 'All ambassadors\u2019 creators' : 'All creators') : S.viewing === 'OTHER' ? 'Other agents\u2019 creators' : name + "'s creators";
    $('stamp').textContent = 'Sheet ' + (S.stamp || '?') + (S.baselineDate ? ' · changes since ' + niceDate(S.baselineDate) : '');
    renderStats(rows);
    if (S.amb) render200();
    renderWatch();
    renderRoster();
    var n = rows.reduce(function (a, r) { return a + r.ms.length; }, 0);
    $('bellN').textContent = n; $('bellN').style.display = n ? '' : 'none';
  }

  function renderStats(rows) {
    var cs = rows.map(function (r) { return r.c; });
    var avg = cs.length ? cs.reduce(function (a, c) { return a + c.score; }, 0) / cs.length : 0;
    var at = function (t) { return cs.filter(function (c) { return c.score >= t; }).length; };
    var near = rows.filter(function (r) { return r.ms.some(function (m) { return m.big && m.state === 'about'; }); }).length;
    var tiles = [
      ['Creators', cs.length, ''], ['Avg score', avg.toFixed(0), ''],
      ['Score 50+', at(50), ''], ['Score 70+', at(70), ''], ['Score 90+', at(90), ''],
      ['200K diamonds', cs.filter(function (c) { return c.diamonds >= DIA_BONUS; }).length, 'dia'],
      ['Near 50, 70 or 90', near, 'near']
    ];
    if (!S.amb) tiles = tiles.filter(function (t) { return t[2] !== 'dia'; });
    $('stats').className = S.amb ? '' : 'six';
    $('stats').innerHTML = tiles.map(function (t) {
      return '<div class="stat ' + t[2] + '"><div class="v">' + esc(t[1]) + '</div><div class="l">' + esc(t[0]) + '</div></div>';
    }).join('');
  }

  // Ambassadors page: its own 200K lists. Uses the whole tab, so the "Active only" box can't hide someone close.
  function render200() {
    var all = rosterFor(S.viewing), d = dia200(all);
    computeAll(all).forEach(function (r) { S.byUser[r.c.user.toLowerCase()] = r; });
    var row = function (c, note, cls) {
      return '<button class="mrow big ' + cls + '" data-open="' + esc(c.user) + '"><span class="mt"><b>' + esc(c.user) + '</b><small>' + esc(note) + '</small></span>' +
        '<em>' + (S.viewing === '*' ? '<i>' + esc(titleList(c.manager)) + '</i>' : '') + fmt(c.diamonds) + '</em></button>';
    };
    var col = function (head, cls, rows, empty) {
      return '<div class="wcol ' + cls + '"><h3>' + head + ' <span>' + rows.length + '</span></h3><div class="wlist">' + (rows.join('') || '<p class="none">' + empty + '</p>') + '</div></div>';
    };
    $('diaBody').innerHTML =
      col('About to hit', 'aboutcol', d.about.map(function (c) { return row(c, fmt(DIA_BONUS - c.diamonds) + ' diamonds to go', 'about'); }), 'Nobody is past 170K yet.') +
      col('Reached this month', 'hitcol', d.reached.map(function (c) { return row(c, 'Past 200K', 'hit'); }), 'Nobody yet this month.');
  }

  var KIND_LABEL = { score: 'Score', days: 'Days', hours: 'Hours', tier: 'Tier', dia: '200K' };

  function renderWatch() {
    var items = [];
    (S.rows || []).forEach(function (r) { r.ms.forEach(function (m) { if (m.kind !== 'dia') items.push({ m: m, c: r.c }); }); });
    if (S.filters.kind !== 'all') items = items.filter(function (i) { return i.m.kind === S.filters.kind; });
    items.sort(function (a, b) { return a.m.pri - b.m.pri; });
    var hit = items.filter(function (i) { return i.m.state === 'hit'; });
    var about = items.filter(function (i) { return i.m.state === 'about'; });
    var row = function (i) {
      return '<button class="mrow ' + i.m.state + (i.m.big ? ' big' : '') + '" data-open="' + esc(i.c.user) + '">' +
        '<span class="mt"><b>' + esc(i.c.user) + '</b><small>' + esc(i.m.title) + '</small></span>' +
        '<em>' + (showsManager() && i.c.manager ? '<i>' + esc(titleList(i.c.manager)) + '</i>' : '') + KIND_LABEL[i.m.kind] + '</em></button>';
    };
    var col = function (head, cls, list, empty) {
      return '<div class="wcol ' + cls + '"><h3>' + head + ' <span>' + list.length + '</span></h3><div class="wlist">' +
        (list.length ? list.slice(0, 60).map(row).join('') : '<p class="none">' + empty + '</p>') + '</div></div>';
    };
    $('watchBody').innerHTML =
      col('Just hit', 'hitcol', hit, 'Nothing new since the last data update.') +
      col('About to hit', 'aboutcol', about, 'Nobody is close right now.');
  }

  // The bar shows progress to the NEXT milestone only (e.g. 52 -> 70 = 18 pts left): it fills from the
  // last tier passed to the next one, and heats up (grey > amber > hot pink) as the creator gets close.
  var TIER_NAME = { 30: 'Rewards', 50: 'Score 50', 70: 'Cash Bonus', 90: 'Rank Boost' };
  function scoreBar(score) {
    var next = ALL_SCORES.filter(function (t) { return t > score; })[0];
    if (!next) return '<div class="sbar"><div class="sfill top" style="width:100%"></div></div><div class="sbl">Top tier reached</div>';
    var prev = ALL_SCORES.filter(function (t) { return t <= score; }).pop() || 0;
    var pct = Math.max(0, Math.min(100, ((score - prev) / (next - prev)) * 100)), left = next - score;
    var heat = left <= 3 || pct >= 80 ? 'hot' : pct >= 50 ? 'warm' : 'cold';
    return '<div class="sbar" title="Score ' + score + ' · ' + left + ' to ' + next + '"><div class="sfill ' + heat + '" style="width:' + pct.toFixed(0) + '%"></div></div>' +
      '<div class="sbl">' + left + ' pt' + (left === 1 ? '' : 's') + ' to ' + next + ' · ' + TIER_NAME[next] + '</div>';
  }
  function miniBar(v, goal) {
    var p = goal > 0 ? Math.min(100, (v / goal) * 100) : 0;
    return '<span class="mbar"><i style="width:' + p.toFixed(0) + '%"></i></span>';
  }

  function renderRoster() {
    var f = S.filters;
    var rows = (S.rows || []).filter(function (r) { return !f.q || r.c.user.toLowerCase().indexOf(f.q) >= 0; });
    var nextGap = function (r) { var m = r.ms.filter(function (x) { return x.kind === 'score' && x.state === 'about'; })[0]; return m ? m.gap : 999; };
    var sorters = {
      close: function (a, b) { return nextGap(a) - nextGap(b) || b.c.score - a.c.score; },
      score: function (a, b) { return b.c.score - a.c.score; },
      dia: function (a, b) { return b.c.diamonds - a.c.diamonds; },
      name: function (a, b) { return a.c.user.localeCompare(b.c.user); }
    };
    rows.sort(sorters[f.sort] || sorters.close);
    $('rosterCount').textContent = rows.length;
    $('roster').innerHTML = rows.length ? rows.map(function (r) {
      var c = r.c, top = bestMilestone(r.ms);
      var tags = (S.amb && c.diamonds >= DIA_BONUS ? '<span class="tag dia">200K this month</span>' : '') +
        (top && top.kind !== 'score' ? '<span class="tag ' + top.state + '">' + esc(top.title) + '</span>' : '') +
        (c.active ? '' : '<span class="tag">Inactive</span>');
      return '<button class="ccard' + (c.active ? '' : ' off') + '" data-open="' + esc(c.user) + '">' +
        '<div class="top"><span class="nm"><b>' + esc(c.user) + '</b><small>' + (showsManager() || c.managers.length > 1 ? esc(titleList(c.manager)) + ' · ' : '') + 'Level ' + c.level + ' · Tier ' + c.tier + '</small></span>' +
        '<span class="sc">' + c.score + '</span></div>' + scoreBar(c.score) +
        '<div class="mini"><span><i>Days</i>' + c.days + ' / ' + c.daysGoal + miniBar(c.days, c.daysGoal) + '</span>' +
        '<span><i>Hours</i>' + c.hours + ' / ' + c.hrsGoal + miniBar(c.hours, c.hrsGoal) + '</span>' +
        '<span><i>Diamonds</i>' + short(c.diamonds) + miniBar(c.diamonds, c.tierGoal) + '</span></div>' +
        (tags ? '<div class="tags">' + tags + '</div>' : '') + '</button>';
    }).join('') : '<div class="empty"><p>' + (rosterFor(S.viewing).length ? 'No creators match.' : 'No creators linked yet.') + '</p></div>';
  }

  /* ───────────── Modal ───────────── */
  var X_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  function openModal(user) {
    var r = S.byUser[user.toLowerCase()]; if (!r) return;
    var c = r.c;
    var lines = r.ms.length ? r.ms.map(function (m) {
      return '<li class="' + m.state + '"><em>' + KIND_LABEL[m.kind] + '</em>' + esc(m.title) + '</li>';
    }).join('') : '<li class="none">No milestones close right now.</li>';
        $('modal').innerHTML =
      '<button class="x" data-close aria-label="Close">' + X_ICON + '</button>' +
      '<h2>' + esc(c.user) + '</h2><p class="sub">' + esc(titleList(c.manager) || 'Unassigned') + ' · Level ' + c.level +
      (c.active ? '' : ' · inactive') + '</p>' +
      '<div class="big-score"><span>' + c.score + '</span><small>Score</small></div>' +
      scoreBar(c.score) +
      '<ul class="mlist">' + lines + '</ul>' +
      '<div class="grid2"><div><small>Live days</small><b>' + c.days + ' / ' + c.daysGoal + '</b></div>' +
      '<div><small>Hours</small><b>' + c.hours + ' / ' + c.hrsGoal + '</b></div>' +
      '<div><small>Diamonds this month</small><b>' + fmt(c.diamonds) + '</b></div>' +
      (S.amb ? '<div><small>To 200K</small><b>' + (c.diamonds >= DIA_BONUS ? 'Reached' : fmt(DIA_BONUS - c.diamonds)) + '</b></div>' : '') +
      '<div><small>Tier</small><b>' + c.tier + (c.tierStatus && c.tierStatus !== '-' ? ' · ' + esc(c.tierStatus) : '') + '</b></div>' +
      '<div><small>To tier goal</small><b>' + (c.tierLeft > 0 ? fmt(c.tierLeft) : 'Reached') + '</b></div></div>' +
      (c.link && /^https:\/\/www\.tiktok\.com\//.test(c.link) ? '<a class="go" target="_blank" rel="noopener" href="' + esc(c.link) + '">Open TikTok</a>' : '') +
      (S.amb ? '' : '<div class="addrw"><button type="button" class="go ghost" id="rwOpen">Add Reward</button>' +
      '<form id="rwForm" hidden><input id="rwText" maxlength="120" placeholder="Reward (e.g. $50 bonus, free sample box)" required>' +
      '<textarea id="rwNote" maxlength="400" rows="2" placeholder="Note (optional)"></textarea>' +
      '<button type="submit" class="go" id="rwSend">Send to Info + Levi</button><p id="rwMsg" class="msg"></p></form></div>');
    $('modalBg').classList.add('open');
    if (S.amb) return; // Add Reward is a manager tool
    $('rwOpen').onclick = function () { this.hidden = true; $('rwForm').hidden = false; $('rwText').focus(); };
    $('rwForm').onsubmit = function (e) { e.preventDefault(); sendReward(c); };
  }
  var REWARD_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbwBvwG6c9gomANeR3UhdqYA7u-USn3JD5mxksNSbeJ73sTBSQ7wcBWNwd0WIBIQm7Na2w/exec';
  var REWARD_WEBHOOK_SECRET = 'acc3b343-ea30-459e-9123-da3d3f600ca5'; // public client secret, notify-only email
  function sendReward(c) {
    var btn = $('rwSend'), msg = $('rwMsg');
    btn.disabled = true; msg.textContent = 'Sending…';
    fetch(REWARD_WEBHOOK_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type: 'reward', secret: REWARD_WEBHOOK_SECRET, creatorName: c.user,
        reward: $('rwText').value.trim(), note: $('rwNote').value.trim(), addedBy: viewLabel(S.viewing) })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error(j.error || 'failed');
      msg.textContent = 'Sent.'; $('rwText').value = ''; $('rwNote').value = ''; btn.disabled = false;
    }).catch(function (err) { msg.textContent = 'Could not send (' + err.message + '). Try again.'; btn.disabled = false; });
  }

  /* ───────────── Add Recruit (emails Levi via the same Apps Script webhook) ─────────────
   * "Your name" goes in the email's "Added by" line so Levi knows which ambassador sent the creator.
   * It is remembered on this device. */
  var NAME_KEY = 'mh_name_v1';
  function openRecruit() {
    var saved = safeGet(NAME_KEY) || '';
    $('modal').innerHTML =
      '<button class="x" data-close aria-label="Close">' + X_ICON + '</button>' +
      '<h2>Add Recruit</h2><p class="sub">Goes straight to Levi.</p>' +
      '<div class="addrw"><form id="rcForm" novalidate>' +
      '<label class="fl" for="rcHandle">TikTok @ <b>*</b></label>' +
      '<input id="rcHandle" maxlength="80" placeholder="@username" autocomplete="off" autocapitalize="off" spellcheck="false" required>' +
      '<label class="fl" for="rcCode">Invite code <small>(optional)</small></label>' +
      '<input id="rcCode" maxlength="40" placeholder="Invite code" autocomplete="off" autocapitalize="characters" spellcheck="false">' +
      '<label class="fl" for="rcBy">Your name <b>*</b></label>' +
      '<input id="rcBy" maxlength="60" placeholder="So Levi knows who sent it" autocomplete="name" required>' +
      '<button type="submit" class="go" id="rcSend">Send to Levi</button><p id="rcMsg" class="msg"></p></form></div>';
    $('rcBy').value = saved;
    $('modalBg').classList.add('open');
    $('rcHandle').focus();
    $('rcForm').onsubmit = function (e) { e.preventDefault(); sendRecruit(); };
  }
  function sendRecruit() {
    var btn = $('rcSend'), msg = $('rcMsg');
    var handle = normalizeHandle($('rcHandle').value), code = $('rcCode').value.trim(), by = $('rcBy').value.trim();
    if (!handle) { msg.textContent = 'Enter a valid TikTok @ (letters, numbers, . or _).'; $('rcHandle').focus(); return; }
    if (!by) { msg.textContent = 'Add your name so Levi knows who sent it.'; $('rcBy').focus(); return; }
    safeSet(NAME_KEY, by);
    btn.disabled = true; msg.textContent = 'Sending…';
    fetch(REWARD_WEBHOOK_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type: 'recruit', secret: REWARD_WEBHOOK_SECRET, handle: handle,
        inviteCode: code, addedBy: by })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error(j.error || 'failed');
      msg.textContent = 'Sent @' + handle + ' to Levi.'; $('rcHandle').value = ''; $('rcCode').value = ''; btn.disabled = false;
    }).catch(function (err) { msg.textContent = 'Could not send (' + err.message + '). Try again.'; btn.disabled = false; });
  }
  function closeModal() { $('modalBg').classList.remove('open'); }

  /* ───────────── Popups (toasts) ───────────── */
  function showToasts() {
    var picks = [];
    (S.rows || []).forEach(function (r) {
      r.ms.forEach(function (m) { if (m.big) picks.push({ m: m, c: r.c }); });
    });
    picks.sort(function (a, b) { return (a.m.state === 'hit' ? 0 : 1) - (b.m.state === 'hit' ? 0 : 1) || a.m.pri - b.m.pri; });
    var shown = picks.slice(0, 3);
    shown.forEach(function (p, i) { setTimeout(function () { toast(p); }, 600 + i * 900); });
    if (picks.length > shown.length) {
      setTimeout(function () { toast({ more: picks.length - shown.length }); }, 600 + shown.length * 900);
    }
  }
  function toast(p) {
    var host = $('toasts'), t = document.createElement('div');
    if (p.more) {
      t.className = 'toast about';
      t.innerHTML = '<div class="tb"><b>' + p.more + ' more big milestones</b><small>See Milestones below</small></div><button class="tx" aria-label="Dismiss">' + X_ICON + '</button>';
    } else {
      t.className = 'toast ' + p.m.state;
      t.innerHTML = '<div class="tb"><b>' + esc(p.c.user) + '</b><small>' + esc(p.m.title) + '</small></div>' +
        '<button class="tv" data-open="' + esc(p.c.user) + '">View</button><button class="tx" aria-label="Dismiss">' + X_ICON + '</button>';
    }
    var kill = function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 200); };
    t.querySelector('.tx').onclick = kill;
    var timer = setTimeout(kill, 11000);
    t.addEventListener('mouseenter', function () { clearTimeout(timer); });
    host.appendChild(t);
  }

  root.ManagerHub.init = init;
})(typeof window !== 'undefined' ? window : globalThis);
