// ============================================================================
// AMBASSADORS SYNC: Live Data sheet -> data/ambassadors.json -> live.taboost.me/ambassadors.html
// ============================================================================
// Add as its own file in the Apps Script project of the Live Data sheet. It shares nothing with the other
// files there except the script property GITHUB_TOKEN. Run syncAmbassadors once by hand, then
// startAmbassadorsHourly once so it keeps itself up to date.
//
// PRIVATE: the Ambassadors tab holds PayPal emails, phone numbers and pay, and this repo is PUBLIC.
// Only the short name and each ambassador's creators (id + @) may leave the sheet. Never export the whole tab.
// ============================================================================

function syncAmbassadors() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const read = function (name) {
    const sheet = ss.getSheetByName(name);
    if (!sheet) throw new Error('Tab "' + name + '" not found');
    return sheet.getDataRange().getDisplayValues(); // display values: creator ids are too long for numbers
  };
  const content = JSON.stringify(buildAmbassadors(read('Ambassadors'), read('Ambassadors-C')), null, 1) + '\n';
  return pushAmbassadors(content);
}

// Rows in, public data out: [{ name, creators: [{ cid, user }] }]
function buildAmbassadors(people, links) {
  const columns = function (rows, names) {
    const head = (rows[0] || []).map(function (h) { return String(h).trim().toLowerCase(); });
    return names.map(function (n) {
      const i = head.indexOf(n.toLowerCase());
      if (i < 0) throw new Error('Column "' + n + '" not found');
      return i;
    });
  };
  const text = function (v) { return String(v == null ? '' : v).trim(); };
  const P = columns(people, ['Name', 'Paypal Email', 'Short Name', 'Active']);
  const L = columns(links, ['Ambassador (Email)', 'CID', 'Creator']);
  const out = [], byEmail = {}, used = {};
  people.slice(1).forEach(function (r) {
    const full = text(r[P[0]]), email = text(r[P[1]]).toLowerCase();
    if (!full || /\(test\)/i.test(full) || text(r[P[3]]).toUpperCase() !== 'TRUE') return;
    const base = text(r[P[2]]) || full.split(/\s+/)[0];
    if (base.indexOf('@') >= 0) throw new Error('An ambassador short name looks like an email');
    let name = base, n = 2;
    while (used[name.toUpperCase()]) name = base + ' ' + n++;
    used[name.toUpperCase()] = true;
    const a = { name: name, creators: [] };
    out.push(a);
    if (email) byEmail[email] = a;
  });
  links.slice(1).forEach(function (r) {
    const a = byEmail[text(r[L[0]]).toLowerCase()];
    if (!a) return;
    const cid = text(r[L[1]]).replace(/^'/, ''), user = text(r[L[2]]).replace(/^@/, '').toLowerCase();
    const c = { cid: /^\d{15,}$/.test(cid) ? cid : '', user: /^[a-z0-9._]{2,24}$/.test(user) ? user : '' };
    if (c.cid || c.user) a.creators.push(c);
  });
  return out;
}

// GitHub answers 409 when another commit lands between our read and our write (the site's own update job does that
// right after a sheet sync). Read again and retry.
function pushAmbassadors(content) {
  for (let attempt = 1; ; attempt++) {
    const result = pushAmbassadorsOnce(content);
    if (result !== 'conflict') return result;
    if (attempt === 4) throw new Error('GitHub write failed: 409, four times');
    Utilities.sleep(attempt * 5000);
  }
}

function pushAmbassadorsOnce(content) {
  const props = PropertiesService.getScriptProperties(), token = props.getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('Script property GITHUB_TOKEN is missing');
  const url = 'https://api.github.com/repos/' + (props.getProperty('GITHUB_OWNER') || 'ceyre-boop') + '/' +
    (props.getProperty('GITHUB_REPO') || 'TABOOST_Platfrom') + '/contents/data/ambassadors.json';
  const headers = { Authorization: 'token ' + token, Accept: 'application/vnd.github.v3+json' };
  const body = { message: 'Auto-sync: Ambassadors @ ' + new Date().toISOString(), branch: 'main',
    content: Utilities.base64Encode(content, Utilities.Charset.UTF_8) };
  const old = UrlFetchApp.fetch(url + '?ref=main', { headers: headers, muteHttpExceptions: true });
  if (old.getResponseCode() === 200) {
    const file = JSON.parse(old.getContentText());
    const before = Utilities.newBlob(Utilities.base64Decode(file.content.replace(/\s/g, ''))).getDataAsString('UTF-8');
    if (before === content) return 'no change'; // no empty commits every hour
    body.sha = file.sha;
  } else if (old.getResponseCode() !== 404) throw new Error('GitHub read failed: ' + old.getResponseCode());
  const res = UrlFetchApp.fetch(url, { method: 'put', headers: headers, contentType: 'application/json',
    payload: JSON.stringify(body), muteHttpExceptions: true });
  if (res.getResponseCode() === 409) return 'conflict';
  if (res.getResponseCode() !== 200 && res.getResponseCode() !== 201) throw new Error('GitHub write failed: ' + res.getResponseCode());
  return 'pushed';
}

function startAmbassadorsHourly() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncAmbassadors') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncAmbassadors').timeBased().everyHours(1).create();
}
