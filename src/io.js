// Import / export parsing. Understands CSV exports from Chrome, Edge, Brave,
// Firefox, Bitwarden, 1Password, LastPass, Proton Pass and generic files,
// Bitwarden JSON, and Nocturne's own JSON.

// Excel in Turkish (and most European) locales saves CSV with ';', some tools use tabs.
function guessDelimiter(text) {
  const first = text.slice(0, text.search(/\r?\n|$/));
  const n = (c) => first.split(c).length - 1;
  const best = [',', ';', '\t'].sort((a, b) => n(b) - n(a))[0];
  return n(best) ? best : ',';
}

export function parseCSV(text, delim = guessDelimiter(text)) {
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export const toCSV = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

const COLS = {
  title: ['name', 'title', 'service', 'site', 'account', 'item name', 'site adı', 'hesap', 'servis', 'uygulama', 'platform', 'başlık'],
  url: ['url', 'login_uri', 'website', 'web site', 'uri', 'urls', 'link', 'login url', 'hostname', 'adres', 'web sitesi', 'site adresi'],
  login: ['username', 'login_username', 'login', 'user', 'user name', 'login name', 'kullanıcı', 'kullanıcı adı', 'kullanici', 'kullanici adi'],
  email: ['email', 'e-mail', 'mail', 'email address', 'e-posta', 'eposta', 'mail adresi'],
  phone: ['phone', 'phone number', 'mobile', 'tel', 'telefon'],
  password: ['password', 'login_password', 'pass', 'pwd', 'şifre', 'sifre', 'parola'],
  totp: ['totp', 'login_totp', 'otpauth', 'otp', 'one-time password', '2fa', 'otp secret'],
  notes: ['notes', 'note', 'extra', 'comments', 'comment', 'not', 'notlar', 'açıklama'],
  tags: ['folder', 'grouping', 'category', 'tags', 'group', 'vault', 'klasör', 'kategori', 'grup'],
  fav: ['favorite', 'fav', 'favourite', 'favori'],
};
const SKIP = new Set(['type', 'httprealm','formactionorigin', 'guid', 'timecreated', 'timelastused', 'timepasswordchanged', 'reprompt', 'fields', 'createtime', 'modifytime']);

export function hostOf(url) {
  if (!url) return '';
  try { return new URL(/^[a-z]+:\/\//i.test(url) ? url : 'https://' + url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

export function titleFromUrl(url) {
  // Android app logins look like android://<hash>@com.discord/ -> "Discord".
  const app = /^android:\/\/(?:[^@/]*@)?([^/]+)/i.exec(url || '');
  if (app) {
    const w = app[1].split('.').filter((p) => !['com', 'org', 'net', 'android', 'app', 'apps', 'mobile', 'www'].includes(p.toLowerCase()));
    return w[0] ? w[0][0].toUpperCase() + w[0].slice(1) : '';
  }
  const h = hostOf(url);
  if (!h) return '';
  const parts = h.split('.');
  const core = parts.length > 2 && parts.at(-2).length <= 3 ? parts.at(-3) : parts.at(-2) || parts[0];
  return core ? core[0].toUpperCase() + core.slice(1) : h;
}

export function detectLoginType(v) {
  const s = (v || '').trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return 'email';
  if (/^\+?[\d\s().-]{7,}$/.test(s) && (s.match(/\d/g) || []).length >= 7) return 'phone';
  return 'username';
}

function fromCSV(text) {
  const rows = parseCSV(text);
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const idx = {};
  for (const [k, names] of Object.entries(COLS)) idx[k] = head.findIndex((h) => names.some((n) => fold(n) === fold(h)));
  if (idx.password < 0 && idx.login < 0 && idx.url < 0) throw new Error('Could not find password, username or URL columns in this CSV.');
  const used = new Set(Object.values(idx).filter((i) => i >= 0));
  const out = [];
  for (const [ri, r] of rows.slice(1).entries()) {
    const g = (k) => (idx[k] >= 0 ? (r[idx[k]] || '').trim() : '');
    // Brave/Chrome put the bare domain in "name" ("accounts.google.com"); turn it into a readable title.
    let title = g('title'), url = g('url');
    if (title && !/\s/.test(title) && isUrl(title)) { if (!url) url = title; title = titleFromUrl(title) || title; }
    const e = { url, password: r[idx.password] ?? '', totp: g('totp'), notes: g('notes'), title, _where: `entry ${ri + 1}` };
    const login = g('login');
    if (login) e[detectLoginType(login)] = login;
    if (g('email') && !e.email) e.email = g('email');
    if (g('phone') && !e.phone) e.phone = g('phone');
    const tag = g('tags');
    if (tag && !['login', '1', 'note'].includes(tag.toLowerCase())) e.tags = [tag];
    if (['1', 'true', 'yes'].includes(g('fav').toLowerCase())) e.fav = true;
    e.fields = [];
    head.forEach((h, i) => {
      if (used.has(i) || SKIP.has(h.replace(/\s/g, '')) || !r[i] || !r[i].trim()) return;
      e.fields.push({ label: rows[0][i].trim(), value: r[i].trim(), secret: /pin|secret|answer|key|code/i.test(h) });
    });
    if (!e.title) e.title = titleFromUrl(e.url) || e.username || e.email || 'Imported';
    if (!e.password && !e.username && !e.email && !e.url) continue;
    out.push(e);
  }
  return out;
}

function fromBitwardenJSON(j) {
  return (j.items || []).filter((it) => it.login || it.type === 1).map((it) => {
    const l = it.login || {};
    const e = { title: it.name || '', url: (l.uris && l.uris[0] && l.uris[0].uri) || '', password: l.password || '', totp: l.totp || '', notes: it.notes || '', fav: !!it.favorite };
    if (l.username) e[detectLoginType(l.username)] = l.username;
    e.fields = (it.fields || []).filter((f) => f.value).map((f) => ({ label: f.name || 'Field', value: String(f.value), secret: f.type === 1 }));
    if (!e.title) e.title = titleFromUrl(e.url) || 'Imported';
    return e;
  });
}

// ---------------------------------------------------------------- free text (.txt notes)
// A notes file has no fixed format, so this reads the shapes people actually use:
//   labelled lines      "şifre: abc", "Mail = x@y.com", "instagram şifresi: abc"
//   one-line records    "instagram - osman - abc123", "x@y.com:abc123", "Steam | osman | abc"
//   bare blocks         "Instagram" / "osman" / "abc123" under each other
// Whatever had to be guessed is listed in _guess, and lines it could not place come
// back as leftover, so the review screen can ask instead of silently getting it wrong.

const fold = (s) => String(s).toLocaleLowerCase('tr').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i').replace(/[^a-z0-9]+/g, ' ').trim();

const LABEL_DEFS = [
  ['codes', 'yedek kodlar|yedek kodlari|yedek kod|yedek kodu|kurtarma kodlari|kurtarma kodu|kurtarma kodlar|backup codes|backup code|recovery codes|recovery code|scratch codes'],
  ['field', 'kurtarma maili|kurtarma mail|kurtarma e posta|kurtarma epostasi|yedek mail|yedek e posta|recovery email|recovery mail|backup email|kurtarma telefonu|kurtarma numarasi|kurtarma tel|yedek telefon|yedek numara|recovery phone|guvenlik sorusu|gizli soru|security question|cevap|cevabi|answer|guvenlik cevabi|pin|pin kodu|pin kod|tc|tc no|tc kimlik|tc kimlik no|kimlik no|kimlik numarasi|id number|musteri no|musteri numarasi|customer number|uye no|uyelik no|member id|hesap no|hesap numarasi|account number|user id|kullanici id|oyuncu id|player id|discord id|steam id|riot id|iban|lisans|lisans anahtari|license key|product key|urun anahtari|api key|api anahtari|dogum tarihi|birthday|date of birth|server|sunucu|port|cuzdan|wallet|wallet address|seed|seed phrase|kurtarma ifadesi|ad|isim|ad soyad|adi soyadi|name|full name'],
  ['totp', '2fa|2fa kodu|2fa anahtari|2fa key|totp|otp|otp secret|authenticator|authenticator key|dogrulama anahtari|iki adimli|2 adimli|google authenticator|secret key|gizli anahtar|setup key'],
  ['password', 'sifre|sifresi|sifrem|sif|parola|parolasi|password|pass|passwd|pwd|pw|giris sifresi|hesap sifresi|sifre yeni|yeni sifre'],
  ['email', 'mail|maili|mailim|e mail|email|e posta|eposta|posta|mail adresi|e posta adresi|email address|gmail|hotmail|outlook'],
  ['phone', 'tel|telefon|telefon no|telefon numarasi|tel no|numara|cep|cep no|cep tel|gsm|phone|phone number|mobile'],
  ['username', 'kullanici adi|kullanici|kullanici adim|kullaniciadi|kadi|k adi|username|user name|user|login|giris|giris adi|nick|nickname|takma ad|id|hesap adi|account name|handle|oyun adi|ingame|ign'],
  ['url', 'site|web|web sitesi|website|link|url|adres|site adresi|domain|giris linki|login url'],
  ['title', 'hesap|uygulama|app|platform|servis|service|account|baslik|title|oyun|game|site adi'],
  ['notes', 'not|notlar|note|notes|aciklama|comment|yorum|ekstra|extra|bilgi'],
];
const LABELS = new Map();
for (const [kind, list] of LABEL_DEFS) for (const p of list.split('|')) if (!LABELS.has(p)) LABELS.set(p, kind);

const TLD = 'com|net|org|io|dev|gov|edu|tr|me|co|app|gg|tv|so|ai|uk|de|ru|info|xyz|us|eu|live|ly|to|fm|cc|gl|be|sh|link|store|shop|site|online|tech|biz|nl|fr|it|es|pl|ca|au|jp|kr|in|br|ch|at|se|no|fi|dk|ws|im|is|games|cloud|email|pro|one';
const DOMAIN = new RegExp(`^[a-z0-9-]+(\\.[a-z0-9-]+)*\\.(${TLD})(\\.[a-z]{2})?(:\\d+)?(\\/\\S*)?$`, 'i');
const looksLikeDomain = (s) => DOMAIN.test(s);
const isEmail = (s) => /^[^\s@:]+@[^\s@:]+\.[^\s@:]{2,}$/.test(s);
const isUrl = (s) => /^(https?:\/\/|www\.)\S+$/i.test(s) || (!isEmail(s) && looksLikeDomain(s));
const isPhone = (s) => /^\+?[\d\s().-]{9,20}$/.test(s) && /^[+0(5]/.test(s) && (s.match(/\d/g) || []).length >= 10;
const isOtpauth = (s) => /^otpauth:\/\//i.test(s);
const isCodes = (s) => { const t = s.split(/[\s,;|]+/).filter(Boolean); return t.length >= 3 && t.every((x) => /^[a-z0-9]{4,12}(-[a-z0-9]{2,8})?$/i.test(x) && /\d/.test(x)); };
const isRule = (s) => /^[-=_*#~.+]{3,}$/.test(s);
const nameLike = (s) => s.length <= 40 && /\p{L}/u.test(s) && /^[\p{L}\p{N} .&'+_-]+$/u.test(s) && s.split(/\s+/).length <= 4;
// Does it read like a password rather than a word? Digits mixed with letters, a symbol, or long and mixed-case.
const pwLike = (s) => !/\s/.test(s) && ((/\d/.test(s) && /\p{L}/u.test(s)) || /[^\p{L}\p{N}]/u.test(s) || (s.length >= 10 && /\p{Lu}/u.test(s) && /\p{Ll}/u.test(s)));

function knownOf(s, known) {
  const f = fold(s);
  if (!f) return null;
  return known.find((k) => fold(k.n) === f || fold(k.d) === f || fold(k.d.split('.')[0]) === f) || null;
}

/** "şifre", "Instagram şifresi", "kurtarma maili" -> { kind, hint }. Null when it is not a label we know. */
function labelOf(raw) {
  const f = fold(raw);
  if (!f) return null;
  if (LABELS.has(f)) return { kind: LABELS.get(f), hint: '' };
  const w = f.split(' ');
  if (w.length > 5) return null;
  for (let n = Math.min(3, w.length - 1); n >= 1; n--) {
    const tail = w.slice(-n).join(' '), head = w.slice(0, -n).join(' ');
    if (LABELS.has(tail) && LABELS.get(tail) !== 'title') return { kind: LABELS.get(tail), hint: raw.trim().split(/\s+/).slice(0, w.length - n).join(' ') || head };
  }
  return null;
}

/** Split "label: value", "label = value", "label -> value", "şifre - abc", "şifre abc". */
function splitLabel(line) {
  let m = line.match(/^([^:=→]{1,40}?)\s*(:|=>|->|=|→)\s*(.*)$/);
  if (m && !(m[2] === ':' && m[3].startsWith('//'))) {
    const lab = labelOf(m[1]);
    if (lab) return { ...lab, label: m[1].trim(), value: m[3].trim() };
    if (m[2] === ':' && nameLike(m[1].trim()) && !/\d{3}/.test(m[1])) return { kind: 'unknown', label: m[1].trim(), value: m[3].trim() };
  }
  m = line.match(/^(.{1,30}?)\s+[-–—]\s+(\S.*)$/);
  if (m) { const lab = labelOf(m[1]); if (lab) return { ...lab, label: m[1].trim(), value: m[2].trim() }; }
  m = line.match(/^(\S+(?:\s\S+){0,3})\s+(\S+)$/);
  if (m) { const lab = labelOf(m[1]); if (lab && lab.kind !== 'title') return { ...lab, label: m[1].trim(), value: m[2] }; }
  return null;
}

// Tokens of a one-line record, or null when the line is a single value.
function tokensOf(s, knownFirst = false) {
  const p = splitCombo(s);
  if (p) return p;
  const ws = s.split(/\s+/);
  return ws.length >= 2 && ws.length <= 4 && (knownFirst || ws.some(pwLike) || ws.some(isEmail)) ? ws : null;
}

function splitCombo(s) {
  const seps = [/\t+/, /\s*\|\s*/, /\s+[-–—]+\s+/, /\s+\/\s+/, /\s+:\s+/, /\s*;\s*/, /\s*,\s+/];
  for (const sep of seps) {
    const p = s.split(sep).map((t) => t.trim()).filter(Boolean);
    if (p.length >= 2 && p.length <= 6) return p;
  }
  if ((s.match(/,/g) || []).length >= 2 && !/\s/.test(s)) return s.split(',').filter(Boolean);
  if (!/:\/\//.test(s) && /^[^\s:]+:\S+$/.test(s)) { const i = s.indexOf(':'); return [s.slice(0, i), s.slice(i + 1)]; }
  return null;
}

function fromText(text, known) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const recs = [], leftover = [];
  let cur = null, pendingHeader = null, headerLine = 0, group = null;

  const newRec = (no, title) => {
    cur = { e: { title: title || '', url: '', username: '', email: '', phone: '', password: '', totp: '', notes: '', fields: [], codes: [], tags: group ? [group] : [] }, guess: new Set(), loose: [], lines: [], inCodes: false };
    if (pendingHeader && title === pendingHeader) cur.lines.push(headerLine);
    recs.push(cur);
    return cur;
  };
  const hasData = (r) => !!(r.e.password || r.e.username || r.e.email || r.e.phone || r.e.url || r.e.totp || r.e.codes.length || r.loose.length || r.e.fields.length);
  const login = (r) => r.e.username || r.e.email || r.e.phone;
  const ensure = (no) => {
    if (!cur) newRec(no, pendingHeader || '');
    pendingHeader = null;
    return cur;
  };
  const putLogin = (r, v, guessed) => {
    // Stricter than detectLoginType: an 11-digit ID number is a username, not a phone.
    const t = isEmail(v) ? 'email' : isPhone(v) ? 'phone' : 'username';
    if (!r.e[t]) { r.e[t] = v; if (guessed) r.guess.add(t); return true; }
    return false;
  };

  const applyLabel = (no, L) => {
    let { kind, value, label, hint } = L;
    if (!value) {
      if (kind === 'unknown' || kind === 'title') { const r = cur && hasData(cur) ? newRec(no) : ensure(no); r.e.title = label; return; }
      if (kind === 'codes') { ensure(no).inCodes = true; return; }
      return;
    }
    // Values that obviously belong somewhere else win over the label.
    if ((kind === 'username' || kind === 'title') && isEmail(value)) kind = 'email';
    if (kind === 'email' && !isEmail(value)) kind = isPhone(value) ? 'phone' : hint || ['gmail', 'hotmail', 'outlook'].includes(fold(label)) ? 'unknown' : 'username';
    if (kind === 'phone' && !isPhone(value) && !/\d{6,}/.test(value.replace(/\D/g, ''))) kind = 'field';
    if (kind === 'unknown') {
      const parts = tokensOf(value);
      // "osman: Abc123" right under a service name is a login and its password.
      if (cur && cur.e.title && !hasData(cur) && !/\s/.test(label) && !parts && pwLike(value)) {
        cur.lines.push(no); putLogin(cur, label, true); cur.e.password = value; cur.guess.add('password'); return;
      }
      // "Instagram: osman / abc123" -> the label is the service. "Birth place: Ankara" is an extra field
      // (or, outside any account, a line the review screen shows as unplaced).
      const strong = (t) => pwLike(t) || isEmail(t) || isPhone(t) || isUrl(t);
      const strongVal = parts ? parts.some(strong) : strong(value);
      const svc = !!knownOf(label, known) || (strongVal && (!cur || (!hasData(cur) && !cur.e.title) || !!cur.e.password));
      if (!svc) { ensure(no).lines.push(no); cur.e.fields.push({ label, value, secret: false }); return; }
      const r = !cur || hasData(cur) || cur.e.title ? newRec(no, label) : ensure(no);
      if (!r.e.title) r.e.title = label;
      r.lines.push(no);
      if (parts) fillTokens(r, parts);
      else if (isEmail(value) || isPhone(value)) putLogin(r, value);
      else if (isUrl(value)) r.e.url = value;
      else { r.e.password = value; r.guess.add('password'); }
      return;
    }
    let r = cur;
    const single = ['password', 'username', 'email', 'phone', 'url', 'totp', 'title'];
    if (!r) r = ensure(no);
    else if (kind === 'title' && hasData(r)) r = newRec(no);
    else if (single.includes(kind) && r.e[kind] && (r.e.password || kind === 'password')) r = newRec(no, hint && kind !== 'title' ? hint : '');
    // "steam kullanıcı adı: x" under the Gmail account belongs to Steam.
    else if (hint && r.e.title && hasData(r) && fold(hint) !== fold(r.e.title)) r = newRec(no, hint);
    pendingHeader = null;
    r.lines.push(no);
    if (hint && !r.e.title) r.e.title = hint;
    r.inCodes = false;
    switch (kind) {
      case 'password': r.e.password = value; break;
      case 'username': case 'email': case 'phone':
        if (!r.e[kind]) r.e[kind] = value; else r.e.fields.push({ label, value, secret: false });
        break;
      case 'url': if (!r.e.url) r.e.url = value; else r.e.fields.push({ label, value, secret: false }); break;
      case 'title': r.e.title = value; break;
      case 'totp': r.e.totp = value.replace(/\s+/g, ''); break;
      case 'codes': r.e.codes.push(...value.split(/[\s,;|]+/).filter(Boolean).map((c) => ({ c, used: false }))); r.inCodes = true; break;
      case 'notes': r.e.notes = r.e.notes ? r.e.notes + '\n' + value : value; break;
      default: r.e.fields.push({ label, value, secret: /pin|cevap|answer|seed|kurtarma ifadesi|key|anahtar|iban|cuzdan|wallet/i.test(fold(label)) });
    }
  };

  // Tokens from a one-line record: place the ones whose shape is clear, then go by position.
  function fillTokens(r, toks) {
    const rest = [];
    for (const t of toks) {
      const L = splitLabel(t);
      if (L && L.kind !== 'unknown' && L.value) { applyLabel(0, L); continue; }
      if (!r.e.email && isEmail(t)) r.e.email = t;
      else if (!r.e.phone && isPhone(t)) r.e.phone = t;
      else if (!r.e.url && isUrl(t)) r.e.url = t;
      else if (!r.e.totp && isOtpauth(t)) r.e.totp = t;
      else rest.push(t);
    }
    const hasLogin = () => !!login(r);
    if (!r.e.title && rest.length && (rest.length >= 3 || knownOf(rest[0], known) || (rest.length === 2 && hasLogin() && !pwLike(rest[0])))) { r.e.title = rest.shift(); r.guess.add('title'); }
    if (rest.length >= 2) {
      if (!r.e.password) { r.e.password = rest.pop(); r.guess.add('password'); }
      if (!hasLogin()) putLogin(r, rest.shift(), true);
      for (const x of rest) r.e.fields.push({ label: 'Extra', value: x, secret: pwLike(x) });
    } else if (rest.length === 1) {
      if (!r.e.password) { r.e.password = rest[0]; r.guess.add('password'); }
      else if (!hasLogin()) putLogin(r, rest[0], true);
      else r.e.fields.push({ label: 'Extra', value: rest[0], secret: false });
    }
  }

  lines.forEach((rawLine, i) => {
    const no = i + 1;
    const line = rawLine.replace(/^\s*(?:[-*•·>]+|\d{1,3}[.)])\s+/, '').trim();
    if (!line || isRule(line) || !/[\p{L}\p{N}]/u.test(line)) {
      if (cur && !hasData(cur) && cur.e.title && !pendingHeader) { pendingHeader = cur.e.title; headerLine = cur.lines[0] || 0; recs.pop(); }
      cur = null;
      return;
    }
    if (cur && cur.inCodes && isCodes(line)) { cur.e.codes.push(...line.split(/[\s,;|]+/).filter(Boolean).map((c) => ({ c, used: false }))); cur.lines.push(no); return; }

    const L = splitLabel(line);
    if (L) {
      if (pendingHeader && L.kind === 'unknown' && !L.value) { group = pendingHeader; pendingHeader = null; }
      applyLabel(no, L);
      if (cur && !cur.lines.includes(no)) cur.lines.push(no);
      return;
    }

    const ws = line.split(/\s+/);
    const known1 = !!knownOf(line, known);
    const plain = known1 || (nameLike(line) && !ws.some(pwLike) && !isEmail(line) && !isUrl(line));
    // A service name on its own line starts the next account.
    if (plain) {
      if (pendingHeader && !cur && (known1 || /:$/.test(pendingHeader) || pendingHeader === pendingHeader.toLocaleUpperCase('tr'))) {
        group = pendingHeader; pendingHeader = null; newRec(no, line).lines.push(no); return;
      }
      const startNew = (!cur && !pendingHeader)
        || (cur && cur.e.password && (known1 || !cur.loose.length))
        || (cur && known1 && (cur.loose.length || login(cur)))
        // Usernames and passwords have no spaces; "school site" under an account is the next heading.
        || (cur && ws.length >= 2 && hasData(cur));
      if (startNew) { newRec(no, line).lines.push(no); return; }
    }

    const r0 = cur;
    // "osman@x.com:abc", "steam | osman | abc", and plain "Steam osman Abc123".
    const combo = tokensOf(line, !!knownOf(ws[0], known))
      || (ws.length === 2 && r0 && r0.e.title && !hasData(r0) ? ws : null);
    if (combo) {
      const r = r0 && !hasData(r0) ? r0 : newRec(no, pendingHeader || '');
      pendingHeader = null;
      r.lines.push(no);
      fillTokens(r, combo);
      return;
    }

    const r = ensure(no);
    r.lines.push(no);
    if (isEmail(line) && !r.e.email) r.e.email = line;
    else if (isPhone(line) && !r.e.phone) r.e.phone = line;
    else if (isUrl(line) && !r.e.url) r.e.url = line;
    else if (isOtpauth(line) && !r.e.totp) r.e.totp = line;
    else if (isCodes(line) && r.e.password) r.e.codes.push(...line.split(/[\s,;|]+/).filter(Boolean).map((c) => ({ c, used: false })));
    else r.loose.push(line);
  });

  if (pendingHeader && headerLine) leftover.push({ line: headerLine, text: lines[headerLine - 1].trim() });

  // Bare lines left in a block: the password is the one that reads like one, the login is the other.
  const out = [];
  for (const r of recs) {
    const L = r.loose;
    if (L.length === 2 && !r.e.password && !login(r)) {
      const [a, b] = pwLike(L[0]) && !pwLike(L[1]) ? [L[1], L[0]] : [L[0], L[1]];
      putLogin(r, a, true); r.e.password = b; r.guess.add('password'); L.length = 0;
    }
    if (L.length && !r.e.password) { r.e.password = L.pop(); r.guess.add('password'); }
    if (L.length && !login(r)) putLogin(r, L.shift(), true);
    if (L.length && !r.e.title && knownOf(L[0], known)) { r.e.title = L.shift(); r.guess.add('title'); }
    if (L.length) { r.e.notes = [r.e.notes, ...L].filter(Boolean).join('\n'); r.guess.add('notes'); }

    const e = r.e;
    const raw = r.lines.filter(Boolean).sort((a, b) => a - b);
    if (!e.password && !login(r) && !e.totp && !e.codes.length) { for (const n of raw) leftover.push({ line: n, text: lines[n - 1].trim() }); continue; }
    if (!e.title && e.url) e.title = titleFromUrl(e.url);
    e._guess = [...r.guess];
    e._where = raw.length ? (raw.length > 1 && raw.at(-1) !== raw[0] ? `lines ${raw[0]}–${raw.at(-1)}` : `line ${raw[0]}`) : '';
    e._source = raw.length ? lines.slice(raw[0] - 1, raw.at(-1)).join('\n') : '';
    out.push(e);
  }
  return { entries: out, leftover: leftover.sort((a, b) => a.line - b.line) };
}

/** Put known services under their usual name and address: "instagram" -> "Instagram", instagram.com. */
function canonical(list, known) {
  for (const e of list) {
    const k = (e.title && knownOf(e.title, known)) || (!e.title && e.url && knownOf(titleFromUrl(e.url), known));
    if (!k) continue;
    e.title = k.n;
    if (!e.url) e.url = 'https://' + k.d;
  }
  return list;
}

/**
 * Returns { entries, leftover, kind }. Entries are partial; review fields start with "_".
 * Throws with a readable message when the file cannot be used at all.
 */
export function parseImport(name, text, known = []) {
  const t = text.replace(/^﻿/, '').trim();
  if (!t) throw new Error('That file is empty.');
  if (/\u0000/.test(t)) throw new Error('That is not a text file.');
  if ((t.startsWith('{') || t.startsWith('[')) && !/\.txt$/i.test(name)) {
    let j;
    try { j = JSON.parse(t); } catch { throw new Error('This JSON file is not valid.'); }
    if (j && j.nocturne && Array.isArray(j.entries)) return { entries: j.entries, leftover: [], kind: 'json' };
    if (j && Array.isArray(j.entries) && j.v) return { entries: j.entries, leftover: [], kind: 'json' };
    if (j && Array.isArray(j.items)) return { entries: fromBitwardenJSON(j), leftover: [], kind: 'json' };
    if (j && j.encrypted) throw new Error('This is an encrypted export from another app. Export it unencrypted (CSV or JSON) and try again.');
    throw new Error('Unknown JSON format.');
  }
  // A spreadsheet export has a header row we recognise; anything else is read as free text.
  try {
    const list = fromCSV(t);
    if (list.length) return { entries: canonical(list, known), leftover: [], kind: 'csv' };
  } catch { /* not a CSV we know */ }
  const r = fromText(t, known);
  return { entries: canonical(r.entries, known), leftover: r.leftover, kind: 'text' };
}

export function exportCSV(entries) {
  const rows = [['name', 'url', 'username', 'email', 'phone', 'password', 'totp', 'note', 'tags', 'extra_fields', 'backup_codes']];
  for (const e of entries) {
    rows.push([
      e.title, e.url, e.username, e.email, e.phone, e.password, e.totp, e.notes,
      (e.tags || []).join('; '),
      (e.fields || []).map((f) => `${f.label}: ${f.value}`).join(' | '),
      (e.codes || []).filter((c) => !c.used).map((c) => c.c).join(' '),
    ]);
  }
  return toCSV(rows);
}
