/**
 * WONDERIA SQUAD GAME
 * Google Apps Script backend — two-file MVP
 *
 * Setup:
 * 1. Create a Google Spreadsheet for the game database.
 * 2. Open Extensions > Apps Script from that spreadsheet.
 * 3. Replace Code.gs with this file and add Index.html.
 * 4. Run setupDatabase() once and authorize.
 * 5. Deploy > New deployment > Web app; Execute as: Me; access as needed.
 *
 * Notes:
 * - One shared device per clan; one team answer per question.
 * - Admin chooses 1–26 clans from the official clan master.
 * - Three Gates, up to five questions per Gate.
 * - This MVP uses timed polling (not WebSockets). Test with 26 devices before a live event.
 */

const APP = {
  NAME: 'Wonderia Squad Game',
  VERSION: '1.0.0',
  MAX_CLANS: 26,
  MAX_GATES: 3,
  MAX_QUESTIONS_PER_GATE: 5,
  DEFAULT_TIME_LIMIT: 20,
  SHEETS: {
    SETTINGS: 'Settings',
    CLANS: 'ClanMaster',
    SESSIONS: 'Sessions',
    SQUADS: 'Squads',
    QUESTIONS: 'Questions',
    ANSWERS: 'Answers',
    SCORES: 'Scores',
    LOGS: 'GameLogs'
  },
  CLANS: [
    ['C01','AURON','Matahari, Kegigihan dan Kebeningan'],
    ['C02','VAELIS','Kebijaksanaan dan Pengetahuan'],
    ['C03','DRAKON','Kekuatan dan Keberanian'],
    ['C04','ELYRA','Keanggunan dan Harmoni'],
    ['C05','ZARETH','Keteguhan dan Ketahanan'],
    ['C06','THALOS','Penjaga Peradaban dan Keadilan'],
    ['C07','KRYON','Ketahanan dan Kebersamaan'],
    ['C08','AZKARA','Kebajikan dan Pantang Menyerah'],
    ['C09','SOLVYR','Cahaya dan Harapan'],
    ['C10','NYTHERA','Misteri dan Kebijaksanaan'],
    ['C11','ORVIAN','Keberanian dan Kesetiaan'],
    ['C12','KAELUS','Ambisi dan Keberanian'],
    ['C13','MYRATH','Kekuatan Batin dan Keseimbangan'],
    ['C14','ZEPHRA','Kecepatan dan Ketangkasan'],
    ['C15','VEYRON','Strategi dan Kecerdikan'],
    ['C16','ARKHON','Kekuasaan dan Kepemimpinan'],
    ['C17','LUMORA','Cahaya dan Kedamaian'],
    ['C18','DRAZIEL','Keberanian dan Semangat'],
    ['C19','ORYNDOR','Kebijaksanaan dan Strategi'],
    ['C20','XAVIRA','Ketangkasan dan Kecerdasan'],
    ['C21','THERION','Jiwa Petarung dan Keanggunan'],
    ['C22','VALTHERA','Kesetiaan dan Persahabatan'],
    ['C23','FRYNDRA','Persatuan dan Kebersamaan'],
    ['C24','MORVANE','Ketangguhan dan Ketabahan'],
    ['C25','CALYSTRON','Keagungan dan Kemuliaan'],
    ['C26','AETHERION','Keabadian dan Masa Depan']
  ]
};

/** Pengaturan default per sesi (bisa diubah admin). Durasi dalam detik. */
const DEFAULT_SETTINGS = {
  gateTime: {1:30, 2:60, 3:300},  // Numerix 30 dtk, Logic 1 mnt, Memory 5 mnt
  auto: false,                    // mode pertanyaan berlanjut otomatis
  countdownSec: 10,               // hitung mundur (sambil klasemen Gate tampil) sebelum pertanyaan berikutnya; 0 = langsung lanjut
  introSec: 10                    // lama instruksi Gate sebelum pertanyaan pertama (mode otomatis)
};
const AUTO_CLOSE_GRACE_MS = 600;    // jeda singkat setelah waktu habis (toleransi jaringan) sebelum jawaban dikunci
const AUTO_REVEAL_DELAY_MS = 1500;  // jeda setelah dikunci sebelum hasil ditampilkan
const ANSWER_TOLERANCE_MS = 500;    // toleransi jaringan saat mengirim jawaban

const HEADERS = {
  Settings: ['Key','Value'],
  ClanMaster: ['ClanID','ClanName','ClanCode','Description','IsActive','DisplayOrder'],
  Sessions: ['SessionID','SessionName','Status','SelectedClanCount','GateNumber','QuestionNumber','Phase','CurrentQuestionID','QuestionStartedAt','TimeLimit','CreatedAt','UpdatedAt','HostToken'],
  Squads: ['SquadID','SessionID','ClanID','SquadNameSnapshot','JoinToken','CaptainName','MemberCount','Status','JoinedAt'],
  Questions: ['QuestionID','GateNumber','QuestionNumber','Type','Prompt','OptionA','OptionB','OptionC','OptionD','CorrectAnswer','TimeLimit','MemoryStimulus','IsActive'],
  Answers: ['AnswerID','SessionID','SquadID','QuestionID','Answer','SubmittedAt','ResponseMs','IsCorrect','Accepted'],
  Scores: ['ScoreID','SessionID','SquadID','QuestionID','GateNumber','Points','IsCorrect','ResponseMs','SpeedBonus'],
  GameLogs: ['LogID','SessionID','Actor','Action','Detail','CreatedAt']
};

/**
 * MODE PWA (GitHub Pages): klien memanggil fungsi server lewat POST JSON (lihat gas-bridge.js).
 * HANYA fungsi di daftar putih ini yang boleh dipanggil dari luar. Fungsi admin editor
 * (setAdminPin, showLinks, setupDatabase, useSpreadsheet, dll.) sengaja TIDAK ada di sini.
 */
const API_WHITELIST_ = [
  'getBootstrap','adminLogin','listSessions','createSession','getLinks',
  'getSessionView','getJoinOptions','joinSquad','resumeSquad','leaveSquad','releaseSquad',
  'startGate','startQuestion','closeQuestion','revealQuestionResult','advanceAfterQuestion',
  'finishGate','saveSessionSettings','submitAnswer'
];

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    if (API_WHITELIST_.indexOf(req.fn) === -1) throw new Error('Fungsi tidak diizinkan: ' + req.fn);
    const fn = this[req.fn];
    if (typeof fn !== 'function') throw new Error('Fungsi tidak ditemukan');
    // Siapkan database & PIN admin sekali saja (ditandai di cache supaya tiap request tidak membuka Spreadsheet).
    const cache = CacheService.getScriptCache();
    if (!cache.get('wsg_ready')) {
      ensureSetup_(); ensureAdminPin_();
      cache.put('wsg_ready', '1', 600);
    }
    const result = fn.apply(null, req.args || []);
    return ContentService.createTextOutput(JSON.stringify({ ok: true, result: (result === undefined ? null : result) }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err && err.message || err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet(e) {
  try { ensureSetup_(); ensureAdminPin_(); } catch (err) { Logger.log('Auto-setup gagal: ' + err); }
  const p = (e && e.parameter) || {};
  // Tanpa template/scriptlet: Index.html disajikan apa adanya, lalu mode & kode sesi disisipkan sebagai data.
  const mode = p.mode === 'admin' ? 'admin' : 'player';   // admin tetap wajib PIN di server
  const join = String(p.join || '').toUpperCase().replace(/[^A-Z0-9-]/g,'').slice(0,16);
  const boot = '<script>window.__BOOT=' + JSON.stringify({mode:mode, join:join}) + ';' +
    // Penampil error: jika ada kesalahan skrip, pesan & nomor barisnya tampil di halaman (bukan hanya di Console).
    "window.addEventListener('error',function(ev){var d=document.createElement('pre');" +
    "d.style.cssText='position:fixed;left:8px;right:8px;bottom:8px;z-index:99;background:#400;color:#fff;padding:10px;font:12px monospace;white-space:pre-wrap;max-height:40vh;overflow:auto';" +
    "d.textContent='ERROR: '+ev.message+' (baris '+ev.lineno+':'+ev.colno+')';(document.body||document.documentElement).appendChild(d)});</script>";
  let tpl = null;
  try { tpl = HtmlService.createHtmlOutputFromFile('Index').getContent(); } catch (errNoHtml) { tpl = null; }
  if (tpl === null) {  // mode PWA: antarmuka ada di GitHub Pages, bukan di Apps Script
    return ContentService.createTextOutput(JSON.stringify({ ok: true, app: APP.NAME, version: APP.VERSION, mode: 'api' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  const page = tpl
    .replace('<head>', function(){ return '<head>' + boot; });
  return HtmlService.createHtmlOutput(page)
    .setTitle(APP.NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------- Admin PIN & link ---------- */
function ensureAdminPin_() {
  const props = PropertiesService.getScriptProperties();
  let pin = props.getProperty('ADMIN_PIN');
  if (pin) return pin;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    pin = props.getProperty('ADMIN_PIN');
    if (!pin) {
      const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid());
      pin = String((((b[0]&255)<<16)|((b[1]&255)<<8)|(b[2]&255)) % 900000 + 100000);
      props.setProperty('ADMIN_PIN', pin);
      Logger.log('PIN ADMIN (otomatis): ' + pin);
    }
    return pin;
  } finally { lock.releaseLock(); }
}

/** Jalankan dari editor untuk mengganti PIN admin. Contoh: setAdminPin('482913') */
function setAdminPin(pin) {
  pin = String(pin || '').trim();
  if (pin.length < 4) throw new Error('PIN minimal 4 karakter.');
  PropertiesService.getScriptProperties().setProperty('ADMIN_PIN', pin);
  return {ok:true};
}

/** Jalankan dari editor: menampilkan link admin, link peserta, PIN dan database di Execution log. */
function showLinks() {
  ensureSetup_();
  const url = ScriptApp.getService().getUrl();
  Logger.log('Link ADMIN   : ' + url + '?mode=admin');
  Logger.log('Link PESERTA : ' + url);
  Logger.log('PIN ADMIN    : ' + ensureAdminPin_());
  Logger.log('Database     : ' + getSS_().getUrl());
}

function checkAdmin_(pin) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('ADMIN_FAILS') || 0);
  if (fails >= 5) throw new Error('Terlalu banyak percobaan PIN. Coba lagi dalam 1 menit.');
  if (String(pin || '') !== ensureAdminPin_()) {
    cache.put('ADMIN_FAILS', String(fails + 1), 60);
    throw new Error('PIN admin salah.');
  }
  cache.remove('ADMIN_FAILS');
  return true;
}

function adminLogin(pin) { checkAdmin_(pin); return {ok:true}; }

function getLinks() { return {playerUrl: ScriptApp.getService().getUrl()}; }

/** Daftar sesi terbaru (beserta hostToken) agar admin bisa membuka kembali sesi setelah refresh. */
function listSessions(pin) {
  checkAdmin_(pin);
  return getRows_(APP.SHEETS.SESSIONS)
    .map(r => ({sessionId:r.SessionID,name:r.SessionName,status:r.Status,phase:r.Phase,
      clanCount:Number(r.SelectedClanCount)||0,hostToken:r.HostToken,
      createdAt:r.CreatedAt?new Date(r.CreatedAt).getTime():0}))
    .sort((a,b)=>b.createdAt-a.createdAt).slice(0,15);
}

function getSS_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const props = PropertiesService.getScriptProperties();
  const open_ = () => {
    const id = props.getProperty('SPREADSHEET_ID');
    if (!id) return null;
    try {
      const f = DriveApp.getFileById(id);
      if (f.isTrashed()) return null;
      return SpreadsheetApp.openById(id);
    } catch (e) { return null; }
  };
  let ss = open_();
  if (ss) return ss;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ss = open_(); // mungkin sudah dibuat oleh request lain
    if (ss) return ss;
    ss = SpreadsheetApp.create('Wonderia Squad Game DB');
    props.setProperty('SPREADSHEET_ID', ss.getId());
    Logger.log('Database dibuat otomatis: ' + ss.getUrl());
    return ss;
  } finally {
    lock.releaseLock();
  }
}

/** Opsional: pakai spreadsheet yang sudah ada alih-alih membuat baru. */
function useSpreadsheet(spreadsheetId) {
  const ss = SpreadsheetApp.openById(spreadsheetId);
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', spreadsheetId);
  return {ok:true, url: ss.getUrl()};
}

/** Opsional: melihat link database. */
function getDatabaseUrl() {
  const url = getSS_().getUrl();
  Logger.log(url);
  return url;
}

function setupDatabase() {
  const ss = getSS_();
  Object.keys(HEADERS).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1,1,1,HEADERS[name].length).setValues([HEADERS[name]]);
      sh.setFrozenRows(1);
    }
  });
  const clanSheet = ss.getSheetByName(APP.SHEETS.CLANS);
  if (clanSheet.getLastRow() < 2) {
    const rows = APP.CLANS.map((c,i) => [c[0],c[1],c[1].slice(0,3),c[2],true,i+1]);
    clanSheet.getRange(2,1,rows.length,rows[0].length).setValues(rows);
  }
  const settings = ss.getSheetByName(APP.SHEETS.SETTINGS);
  if (settings.getLastRow() < 2) {
    settings.getRange(2,1,3,2).setValues([
      ['AppName',APP.NAME],['Version',APP.VERSION],['MaxClans',APP.MAX_CLANS]
    ]);
  }
  ss.getSheets().forEach(sh => {
    if (!HEADERS[sh.getName()] && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
  return {ok:true, message:'Database siap. 26 klan master telah dimuat.'};
}

/** Public bootstrap data. */
function getBootstrap() {
  ensureSetup_();
  return {
    appName: APP.NAME,
    clans: getRows_(APP.SHEETS.CLANS).filter(r => String(r.IsActive).toLowerCase() !== 'false')
      .sort((a,b) => Number(a.DisplayOrder)-Number(b.DisplayOrder))
      .map(r => ({id:r.ClanID,name:r.ClanName,description:r.Description})),
    gates: [
      {number:1,name:'NUMERIX',subtitle:'Tantangan angka dan ketelitian',instruction:'Pecahkan tantangan angka bersama tim. Pilih satu jawaban sebelum waktu habis. Jawaban benar mendapat poin, dan jawaban lebih cepat memperoleh bonus kecepatan.'},
      {number:2,name:'LOGIC',subtitle:'Tantangan pola dan penalaran',instruction:'Amati pola, bentuk, urutan, atau petunjuk. Diskusikan alasan bersama klan, lalu pilih jawaban paling tepat sebelum waktu habis.'},
      {number:3,name:'MEMORY',subtitle:'Tantangan ingatan dan konsentrasi',instruction:'Perhatikan angka, warna, simbol, atau urutan yang ditampilkan. Hafalkan baik-baik. Setelah tampilan menghilang, jawab berdasarkan ingatan tim.'}
    ]
  };
}

/** Create a session (khusus admin, wajib PIN). */
function createSession(payload, pin) {
  checkAdmin_(pin);
  ensureSetup_();
  payload = payload || {};
  const name = String(payload.name || 'Wonderia Squad Game').trim().slice(0,80);
  const settings = normSettings_(payload.settings);
  const ids = Array.isArray(payload.clanIds) ? payload.clanIds.map(String) : [];
  const count = Number(payload.count);
  if (!Number.isInteger(count) || count < 1 || count > APP.MAX_CLANS) throw new Error('Jumlah klan harus 1 sampai 26.');
  if (ids.length !== count) throw new Error('Jumlah klan terpilih harus sama dengan jumlah klan yang ditentukan.');
  if (new Set(ids).size !== ids.length) throw new Error('Ada klan yang dipilih lebih dari satu kali.');
  const master = getRows_(APP.SHEETS.CLANS);
  const byId = {};
  master.forEach(c => { if (String(c.IsActive).toLowerCase() !== 'false') byId[String(c.ClanID)] = c; });
  ids.forEach(id => { if (!byId[id]) throw new Error('Pilihan klan tidak valid: '+id); });

  const sessionId = newSessionCode_();
  const hostToken = Utilities.getUuid();
  const now = new Date();
  const ss = getSS_();
  ss.getSheetByName(APP.SHEETS.SESSIONS).appendRow([
    sessionId,name,'REGISTRATION',count,0,0,'LOBBY','', '',APP.DEFAULT_TIME_LIMIT,now,now,hostToken
  ]);
  // Kolom JoinToken dipakai sebagai kunci perangkat; kosong sampai klan diklaim.
  const squadRows = ids.map(id => ['SQ-'+Utilities.getUuid().slice(0,8),sessionId,id,byId[id].ClanName,'','','','WAITING','']);
  const sq = ss.getSheetByName(APP.SHEETS.SQUADS);
  if (squadRows.length) sq.getRange(sq.getLastRow()+1,1,squadRows.length,squadRows[0].length).setValues(squadRows);
  saveSettings_(sessionId, settings);
  log_(sessionId,'ADMIN','CREATE_SESSION',name+'; clans='+ids.join(','));
  return {ok:true,sessionId,hostToken,name};
}

/** Kode sesi pendek (5 karakter, tanpa huruf/angka yang mirip) agar mudah diketik. */
function newSessionCode_() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const used = {};
  getRows_(APP.SHEETS.SESSIONS).forEach(r => used[String(r.SessionID)] = true);
  for (let n=0;n<50;n++) {
    // Karakter pertama harus huruf (bukan E) agar Sheets tidak mengubah kode jadi angka/notasi ilmiah.
    const letters = 'ABCDFGHJKMNPQRSTUVWXYZ';
    let c = letters.charAt(Math.floor(Math.random()*letters.length));
    for (let i=0;i<4;i++) c += chars.charAt(Math.floor(Math.random()*chars.length));
    if (!used[c]) return c;
  }
  throw new Error('Gagal membuat kode sesi. Coba lagi.');
}

function getSessionView(sessionId, token, role, squadId) {
  ensureSetup_();
  let session = findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
  if (!session) throw new Error('Sesi tidak ditemukan.');
  if (role === 'host' && session.HostToken !== token) throw new Error('Token admin tidak valid.');
  let settings = getSessionSettings_(sessionId);
  // Mode otomatis digerakkan oleh polling siapa pun (host/pemain), jadi tetap jalan walau tab host tidur.
  if (settings.auto && session.Status === 'PLAYING' && autoTick_(sessionId, session)) {
    session = findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
    settings = getSessionSettings_(sessionId);
  }
  const squads = getRows_(APP.SHEETS.SQUADS).filter(s => s.SessionID === sessionId);
  let currentQuestion = null;
  if (session.CurrentQuestionID) {
    const q = findOne_(APP.SHEETS.QUESTIONS,'QuestionID',session.CurrentQuestionID);
    if (q) currentQuestion = publicQuestion_(q, session.Phase, Number(session.TimeLimit));
  }
  const scores = getRows_(APP.SHEETS.SCORES).filter(s => s.SessionID === sessionId);
  const leaderboard = buildLeaderboard_(squads,scores);
  const gateNo = Number(session.GateNumber)||0;
  const gateLeaderboard = gateNo ? buildLeaderboard_(squads, scores.filter(x => Number(x.GateNumber)===gateNo)) : [];
  const answers = getRows_(APP.SHEETS.ANSWERS).filter(a => a.SessionID === sessionId);
  const squad = squadId ? squads.find(s => s.SquadID === squadId) : null;
  // Hasil per klan untuk pertanyaan yang baru dihitung (pemain baru melihatnya saat fase RESULT).
  let questionResults = null;
  if (session.CurrentQuestionID && (session.Phase==='QUESTION_RESULT' || (role==='host' && session.Phase==='QUESTION_CLOSED'))) {
    const qid = session.CurrentQuestionID, byS = {};
    answers.filter(a => a.QuestionID===qid && a.Accepted===true).forEach(a => byS[a.SquadID]=a);
    questionResults = scores.filter(x => x.QuestionID===qid).map(x => {
      const sq = squads.find(z => z.SquadID===x.SquadID), a = byS[x.SquadID];
      return {squadId:x.SquadID,name:sq?sq.SquadNameSnapshot:'',answer:a?String(a.Answer):'-',
        correct:x.IsCorrect===true||String(x.IsCorrect)==='true',points:Number(x.Points)||0,bonus:Number(x.SpeedBonus)||0};
    }).sort((a,b)=>b.points-a.points);
  }
  const answered = !!(squad && session.CurrentQuestionID && answers.some(a =>
    a.SquadID === squad.SquadID && a.QuestionID === session.CurrentQuestionID && a.Accepted === true));
  return {
    serverNow: Date.now(),
    answered,
    autoOn: !!settings.auto,
    autoCfg: {countdownSec:settings.countdownSec, introSec:settings.introSec},
    gateLeaderboard,
    questionResults,
    settings: role === 'host' ? settings : null,
    session: sanitizeSession_(session),
    squads: squads.map(s => ({id:s.SquadID,name:s.SquadNameSnapshot,status:s.Status,captain:s.CaptainName})),
    squad: squad ? {id:squad.SquadID,name:squad.SquadNameSnapshot,status:squad.Status} : null,
    question: currentQuestion,
    leaderboard,
    answerCount: answers.filter(a => a.QuestionID === session.CurrentQuestionID && a.Accepted === true).length,
    totalSquads: squads.length
  };
}

/** Publik: daftar klan pada sesi + apakah sudah dipakai perangkat lain. */
function getJoinOptions(code) {
  const id = String(code || '').trim().toUpperCase();
  const session = findOne_(APP.SHEETS.SESSIONS,'SessionID',id);
  if (!session) throw new Error('Kode sesi tidak ditemukan.');
  if (session.Status === 'COMPLETED') throw new Error('Sesi ini sudah selesai.');
  const squads = getRows_(APP.SHEETS.SQUADS).filter(x => x.SessionID === id);
  return {
    sessionId:id, name:session.SessionName, status:session.Status,
    clans:squads.map(x => ({squadId:x.SquadID,name:x.SquadNameSnapshot,taken:x.Status==='READY'}))
  };
}

/**
 * Klaim klan: cukup kode sesi + pilih klan. Server mengeluarkan "kunci perangkat" (disimpan di kolom JoinToken)
 * yang dibutuhkan untuk mengirim jawaban, sehingga perangkat lain tidak bisa menjawab atas nama klan ini.
 */
function joinSquad(sessionId, squadId, captainName, memberCount, key) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const session = findOne_(APP.SHEETS.SESSIONS,'SessionID',String(sessionId||'').toUpperCase());
    if (!session) throw new Error('Kode sesi tidak ditemukan.');
    if (session.Status === 'COMPLETED') throw new Error('Sesi ini sudah selesai.');
    const squad = findOne_(APP.SHEETS.SQUADS,'SquadID',squadId);
    if (!squad || squad.SessionID !== session.SessionID) throw new Error('Klan tidak ada di sesi ini.');
    if (squad.Status === 'READY') {
      if (key && String(key) === String(squad.JoinToken)) {
        return {ok:true,squadId:squad.SquadID,clanName:squad.SquadNameSnapshot,key:String(squad.JoinToken)};
      }
      throw new Error('Klan ini sudah dipakai perangkat lain. Pilih klan lain atau minta admin melepasnya.');
    }
    const newKey = Utilities.getUuid();
    updateRow_(APP.SHEETS.SQUADS,'SquadID',squad.SquadID,{
      JoinToken:newKey,
      CaptainName:String(captainName||'').trim().slice(0,60) || ('Tim '+squad.SquadNameSnapshot),
      MemberCount:Math.max(1,Math.min(100,Number(memberCount)||1)),
      Status:'READY',
      JoinedAt:new Date()
    });
    log_(session.SessionID,squad.SquadNameSnapshot,'JOIN','Klan bergabung');
    return {ok:true,squadId:squad.SquadID,clanName:squad.SquadNameSnapshot,key:newKey};
  } finally { lock.releaseLock(); }
}

/** Dipakai saat halaman peserta dibuka ulang: memastikan kunci perangkat masih sah. */
function resumeSquad(sessionId, squadId, key) {
  const squad = findOne_(APP.SHEETS.SQUADS,'SquadID',squadId);
  if (!squad || squad.SessionID !== sessionId || squad.Status !== 'READY' || String(squad.JoinToken) !== String(key||'')) {
    throw new Error('Sesi tersimpan tidak berlaku lagi.');
  }
  const session = findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
  if (!session || session.Status === 'COMPLETED') throw new Error('Sesi sudah selesai.');
  return {ok:true,clanName:squad.SquadNameSnapshot};
}

/** Peserta keluar / ganti klan sendiri. */
function leaveSquad(sessionId, squadId, key) {
  const squad = findOne_(APP.SHEETS.SQUADS,'SquadID',squadId);
  if (!squad || squad.SessionID !== sessionId || String(squad.JoinToken) !== String(key||'')) throw new Error('Tidak diizinkan.');
  updateRow_(APP.SHEETS.SQUADS,'SquadID',squadId,{JoinToken:'',CaptainName:'',MemberCount:'',Status:'WAITING',JoinedAt:''});
  log_(sessionId,squad.SquadNameSnapshot,'LEAVE','Klan keluar');
  return {ok:true};
}

/** Admin melepas klan yang terklaim (mis. perangkat rusak atau salah pilih). */
function releaseSquad(sessionId, hostToken, squadId) {
  requireHost_(sessionId,hostToken);
  const squad = findOne_(APP.SHEETS.SQUADS,'SquadID',squadId);
  if (!squad || squad.SessionID !== sessionId) throw new Error('Klan tidak ditemukan.');
  updateRow_(APP.SHEETS.SQUADS,'SquadID',squadId,{JoinToken:'',CaptainName:'',MemberCount:'',Status:'WAITING',JoinedAt:''});
  log_(sessionId,'HOST','RELEASE_SQUAD',squad.SquadNameSnapshot);
  return {ok:true};
}

function startGate(sessionId, hostToken, gateNumber) {
  const s = requireHost_(sessionId,hostToken);
  const gate = Number(gateNumber);
  if (!Number.isInteger(gate) || gate < 1 || gate > 3) throw new Error('Gate tidak valid.');
  updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{
    Status:'PLAYING',GateNumber:gate,QuestionNumber:0,Phase:'GATE_INSTRUCTION',
    CurrentQuestionID:'',QuestionStartedAt:'',UpdatedAt:new Date()
  });
  log_(sessionId,'HOST','START_GATE','Gate '+gate);
  return {ok:true};
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function startQuestion(sessionId, hostToken, questionNumber) {
  requireHost_(sessionId,hostToken);
  return withLock_(() => startQuestion_(sessionId, questionNumber, false));
}

function startQuestion_(sessionId, questionNumber, skipPhaseCheck) {
  const s = findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
  if (!s) throw new Error('Sesi tidak ditemukan.');
  if (s.Status !== 'PLAYING') throw new Error('Buka Gate terlebih dahulu.');
  if (!skipPhaseCheck && s.Phase !== 'GATE_INSTRUCTION') throw new Error('Buka Gate terlebih dahulu (atau tekan LANJUT) sebelum memulai pertanyaan.');
  const qn = Number(questionNumber || Number(s.QuestionNumber)+1);
  if (qn < 1 || qn > APP.MAX_QUESTIONS_PER_GATE) throw new Error('Setiap Gate maksimal 5 pertanyaan.');
  let q = findOne_(APP.SHEETS.QUESTIONS,'GateNumber',s.GateNumber,'QuestionNumber',qn);
  if (!q) {
    seedDemoQuestions_();
    q = findOne_(APP.SHEETS.QUESTIONS,'GateNumber',s.GateNumber,'QuestionNumber',qn);
  }
  if (!q) throw new Error('Pertanyaan belum tersedia untuk Gate ini.');
  // Durasi menjawab ditentukan admin per Gate (mengalahkan TimeLimit di sheet Questions).
  const limit = Number(getSessionSettings_(sessionId).gateTime[Number(s.GateNumber)]) || Number(q.TimeLimit) || APP.DEFAULT_TIME_LIMIT;
  const now = new Date();
  updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{
    QuestionNumber:qn,CurrentQuestionID:q.QuestionID,Phase:'QUESTION_ACTIVE',
    QuestionStartedAt:now,TimeLimit:limit,UpdatedAt:now
  });
  log_(sessionId,'HOST','START_QUESTION','Gate '+s.GateNumber+' question '+qn+'; limit='+limit+'s');
  return {ok:true,startedAt:now.getTime(),timeLimit:limit};
}

function closeQuestion(sessionId, hostToken) {
  requireHost_(sessionId,hostToken);
  return withLock_(() => closeQuestion_(sessionId));
}

function closeQuestion_(sessionId) {
  const s = findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
  if (s.Phase !== 'QUESTION_ACTIVE') throw new Error('Tidak ada pertanyaan aktif.');
  const q = findOne_(APP.SHEETS.QUESTIONS,'QuestionID',s.CurrentQuestionID);
  if (!q) throw new Error('Pertanyaan aktif tidak ditemukan.');
  const ss = getSS_();
  const answers = getRows_(APP.SHEETS.ANSWERS).filter(a => a.SessionID===sessionId && a.QuestionID===q.QuestionID && a.Accepted===true);
  const squads = getRows_(APP.SHEETS.SQUADS).filter(x => x.SessionID===sessionId);
  const timeLimitMs = (Number(s.TimeLimit)||APP.DEFAULT_TIME_LIMIT)*1000;
  const existing = {};
  getRows_(APP.SHEETS.SCORES).forEach(x => { if (x.SessionID===sessionId && x.QuestionID===q.QuestionID) existing[x.SquadID]=true; });

  const scoreRows = [];
  const correctByAnswer = {};
  const answered = {};
  answers.forEach(a => {
    answered[a.SquadID] = true;
    const correct = String(a.Answer).toUpperCase() === String(q.CorrectAnswer).toUpperCase();
    const response = Number(a.ResponseMs)||timeLimitMs;
    const bonus = correct ? Math.max(0,Math.round(50*(timeLimitMs-response)/timeLimitMs)) : 0;
    const points = correct ? 100+bonus : 0;
    correctByAnswer[a.AnswerID] = correct;
    if (!existing[a.SquadID]) {
      existing[a.SquadID] = true;
      scoreRows.push(['SC-'+Utilities.getUuid().slice(0,10),sessionId,a.SquadID,q.QuestionID,s.GateNumber,points,correct,response,bonus]);
    }
  });
  // Klan yang sudah bergabung tetapi tidak menjawab: tercatat 0 poin.
  squads.forEach(sq => {
    if (sq.Status==='READY' && !answered[sq.SquadID] && !existing[sq.SquadID]) {
      existing[sq.SquadID] = true;
      scoreRows.push(['SC-'+Utilities.getUuid().slice(0,10),sessionId,sq.SquadID,q.QuestionID,s.GateNumber,0,false,timeLimitMs,0]);
    }
  });
  if (scoreRows.length) {
    const sh = ss.getSheetByName(APP.SHEETS.SCORES);
    sh.getRange(sh.getLastRow()+1,1,scoreRows.length,scoreRows[0].length).setValues(scoreRows);
  }
  // Tulis kolom IsCorrect sekaligus (bukan per baris).
  const ansSheet = ss.getSheetByName(APP.SHEETS.ANSWERS);
  const data = ansSheet.getDataRange().getValues();
  const hd = data[0], cId = hd.indexOf('AnswerID'), cOk = hd.indexOf('IsCorrect');
  if (data.length > 1) {
    for (let r=1;r<data.length;r++) {
      if (Object.prototype.hasOwnProperty.call(correctByAnswer, data[r][cId])) data[r][cOk] = correctByAnswer[data[r][cId]];
    }
    ansSheet.getRange(2,cOk+1,data.length-1,1).setValues(data.slice(1).map(r=>[r[cOk]]));
  }
  updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{Phase:'QUESTION_CLOSED',UpdatedAt:new Date()});
  log_(sessionId,'HOST','CLOSE_QUESTION','Closed '+q.QuestionID+'; answers='+answers.length+'; squads='+squads.length);
  return {ok:true};
}

function revealQuestionResult(sessionId, hostToken) {
  requireHost_(sessionId,hostToken);
  return withLock_(() => revealResult_(sessionId));
}

function revealResult_(sessionId) {
  const s=findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
  if (s.Phase!=='QUESTION_CLOSED') throw new Error('Tutup pertanyaan terlebih dahulu.');
  updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{Phase:'QUESTION_RESULT',UpdatedAt:new Date()});
  return {ok:true};
}

function advanceAfterQuestion(sessionId, hostToken) {
  requireHost_(sessionId,hostToken);
  return withLock_(() => advance_(sessionId, false));
}

/** autoStart=true (mode otomatis): langsung memulai pertanyaan berikutnya tanpa layar instruksi. */
function advance_(sessionId, autoStart) {
  const s=findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
  if (s.Phase!=='QUESTION_RESULT' && s.Phase!=='QUESTION_CLOSED') throw new Error('Hasil pertanyaan belum siap.');
  const next=Number(s.QuestionNumber)+1;
  if (next<=APP.MAX_QUESTIONS_PER_GATE) {
    if (autoStart) {
      const r = startQuestion_(sessionId,next,true);
      return {ok:true,nextQuestion:next,gateComplete:false,timeLimit:r.timeLimit};
    }
    updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{Phase:'GATE_INSTRUCTION',CurrentQuestionID:'',UpdatedAt:new Date()});
    return {ok:true,nextQuestion:next,gateComplete:false};
  }
  updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{Phase:'GATE_RESULT',CurrentQuestionID:'',UpdatedAt:new Date()});
  return {ok:true,gateComplete:true};
}

/* ---------- Pengaturan sesi (durasi per Gate & mode otomatis) ---------- */
function normSettings_(raw) {
  raw = raw || {};
  const out = {gateTime:{}, auto:!!raw.auto, countdownSec:0, introSec:0, lastError:String(raw.lastError||'').slice(0,200)};
  const names = {1:'Numerix',2:'Logic',3:'Memory'};
  [1,2,3].forEach(g => {
    let v = Number((raw.gateTime||{})[g]);
    if (!isFinite(v) || (raw.gateTime||{})[g] === undefined || (raw.gateTime||{})[g] === '') v = DEFAULT_SETTINGS.gateTime[g];
    v = Math.round(v);
    if (v < 5 || v > 1800) throw new Error('Durasi Gate '+g+' ('+names[g]+') harus antara 5 detik dan 30 menit.');
    out.gateTime[g] = v;
  });
  let r = Number(raw.countdownSec); if (!isFinite(r) || raw.countdownSec === undefined || raw.countdownSec === '') r = DEFAULT_SETTINGS.countdownSec;
  let i = Number(raw.introSec);  if (!isFinite(i) || raw.introSec === undefined || raw.introSec === '') i = DEFAULT_SETTINGS.introSec;
  r = Math.round(r); i = Math.round(i);
  if (r < 0 || r > 120) throw new Error('Hitung mundur antar pertanyaan harus antara 0 dan 120 detik.');
  if (i < 0 || i > 300) throw new Error('Jeda instruksi harus antara 0 dan 300 detik.');
  out.countdownSec = r; out.introSec = i;
  return out;
}

function getSessionSettings_(sessionId) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('SET_'+sessionId);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  let st;
  try {
    const row = findOne_(APP.SHEETS.SETTINGS,'Key',sessionId+'.Config');
    st = normSettings_(row ? JSON.parse(row.Value) : {});
  } catch (e) { st = normSettings_({}); }
  cache.put('SET_'+sessionId, JSON.stringify(st), 300);
  return st;
}

function saveSettings_(sessionId, st) {
  const key = sessionId+'.Config', val = JSON.stringify(st);
  if (!updateRow_(APP.SHEETS.SETTINGS,'Key',key,{Value:val})) getSS_().getSheetByName(APP.SHEETS.SETTINGS).appendRow([key,val]);
  CacheService.getScriptCache().put('SET_'+sessionId, val, 300);
}

/** Admin menyimpan durasi per Gate + mode otomatis. Berlaku untuk pertanyaan yang dimulai setelahnya. */
function saveSessionSettings(sessionId, hostToken, raw) {
  requireHost_(sessionId,hostToken);
  const st = normSettings_(raw);
  st.lastError = '';
  withLock_(() => saveSettings_(sessionId, st));
  log_(sessionId,'HOST','SAVE_SETTINGS','time='+JSON.stringify(st.gateTime)+'; auto='+st.auto+'; hitungmundur='+st.countdownSec+'s; intro='+st.introSec+'s');
  return st;
}

/**
 * Mesin otomatis: dipanggil dari getSessionView. Bila fase sekarang sudah jatuh tempo, lakukan satu langkah:
 * ACTIVE (waktu habis) -> kunci & hitung skor -> tampil hasil -> pertanyaan berikutnya.
 * Awal Gate: instruksi -> pertanyaan 1. Akhir Gate (setelah pertanyaan ke-5) berhenti di GATE_RESULT.
 */
function autoTick_(sessionId, session) {
  const now = Date.now();
  const phase = session.Phase;
  const st0 = getSessionSettings_(sessionId);
  const since = now - new Date(session.UpdatedAt).getTime();
  let due = false;
  if (phase === 'QUESTION_ACTIVE') {
    due = now >= new Date(session.QuestionStartedAt).getTime() + (Number(session.TimeLimit)||APP.DEFAULT_TIME_LIMIT)*1000 + AUTO_CLOSE_GRACE_MS;
  } else if (phase === 'QUESTION_CLOSED') {
    due = since >= AUTO_REVEAL_DELAY_MS;
  } else if (phase === 'QUESTION_RESULT') {
    due = since >= st0.countdownSec*1000;
  } else if (phase === 'GATE_INSTRUCTION') {
    due = since >= (Number(session.QuestionNumber) === 0 ? st0.introSec*1000 : 1000);
  }
  if (!due) return false;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(300)) return false;   // request lain sedang menggerakkan; lewati
  try {
    const s = findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
    const st = getSessionSettings_(sessionId);
    if (!s || !st.auto || s.Status !== 'PLAYING' || s.Phase !== phase ||
        Number(s.QuestionNumber) !== Number(session.QuestionNumber) ||
        new Date(s.UpdatedAt).getTime() !== new Date(session.UpdatedAt).getTime()) return false;
    try {
      if (phase === 'QUESTION_ACTIVE') { closeQuestion_(sessionId); revealResult_(sessionId); } // kunci + hitung + tampilkan hasil sekaligus
      else if (phase === 'QUESTION_CLOSED') revealResult_(sessionId);
      else if (phase === 'QUESTION_RESULT') advance_(sessionId, true);
      else if (phase === 'GATE_INSTRUCTION') startQuestion_(sessionId, null, true);
      log_(sessionId,'AUTO','AUTO_STEP',phase);
    } catch (err) {
      st.auto = false;
      st.lastError = 'Mode otomatis dihentikan: ' + err.message;
      saveSettings_(sessionId, st);
      log_(sessionId,'AUTO','AUTO_STOP',err.message);
    }
    return true;
  } finally { lock.releaseLock(); }
}

function finishGate(sessionId,hostToken) {
  requireHost_(sessionId,hostToken);
  const s=findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
  if(s.Phase!=='GATE_RESULT') throw new Error('Gate belum selesai.');
  if(Number(s.GateNumber)>=3){
    updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{Status:'COMPLETED',Phase:'FINAL_RESULT',UpdatedAt:new Date()});
  } else {
    updateRow_(APP.SHEETS.SESSIONS,'SessionID',sessionId,{Phase:'NEXT_GATE',UpdatedAt:new Date()});
  }
  return {ok:true};
}

function submitAnswer(sessionId,squadId,answer,key) {
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const s=findOne_(APP.SHEETS.SESSIONS,'SessionID',sessionId);
    if(!s || s.Phase!=='QUESTION_ACTIVE') throw new Error('Pertanyaan tidak sedang menerima jawaban.');
    const squad=findOne_(APP.SHEETS.SQUADS,'SquadID',squadId);
    if(!squad || squad.SessionID!==sessionId) throw new Error('Klan tidak terdaftar dalam sesi.');
    if(squad.Status!=='READY' || !key || String(squad.JoinToken)!==String(key)) throw new Error('Perangkat ini tidak terdaftar untuk klan tersebut. Gabung ulang.');
    const q=findOne_(APP.SHEETS.QUESTIONS,'QuestionID',s.CurrentQuestionID);
    const started=new Date(s.QuestionStartedAt).getTime();
    const elapsed=Date.now()-started;
    const limit=(Number(s.TimeLimit)||APP.DEFAULT_TIME_LIMIT)*1000+ANSWER_TOLERANCE_MS;
    if(elapsed>limit) throw new Error('Waktu menjawab sudah habis.');
    const prior=getRows_(APP.SHEETS.ANSWERS).find(a=>a.SessionID===sessionId && a.SquadID===squadId && a.QuestionID===q.QuestionID && a.Accepted===true);
    if(prior) throw new Error('Klan ini sudah mengirim jawaban.');
    const value=String(answer||'').trim().toUpperCase();
    if(!['A','B','C','D'].includes(value)) throw new Error('Pilih salah satu jawaban.');
    const id='AN-'+Utilities.getUuid().slice(0,10);
    getSS_().getSheetByName(APP.SHEETS.ANSWERS).appendRow([
      id,sessionId,squadId,q.QuestionID,value,new Date(),elapsed,'',true
    ]);
    log_(sessionId,squad.SquadNameSnapshot,'SUBMIT_ANSWER','Jawaban terkirim');
    return {ok:true,responseMs:elapsed};
  } finally {
    lock.releaseLock();
  }
}

function getQuestionBank() {
  ensureSetup_();
  return getRows_(APP.SHEETS.QUESTIONS).map(q=>({
    id:q.QuestionID,gate:Number(q.GateNumber),number:Number(q.QuestionNumber),type:q.Type,
    prompt:q.Prompt,a:q.OptionA,b:q.OptionB,c:q.OptionC,d:q.OptionD,
    correct:q.CorrectAnswer,timeLimit:Number(q.TimeLimit),memoryStimulus:q.MemoryStimulus
  }));
}

/** Admin may replace/edit question bank using this endpoint. */
function saveQuestions(hostToken, questions) {
  if(!isValidHostToken_(hostToken)) throw new Error('Token admin tidak valid.');
  if(!Array.isArray(questions)) throw new Error('Format pertanyaan tidak valid.');
  questions.forEach(q=>{
    if(Number(q.gate)<1||Number(q.gate)>3||Number(q.number)<1||Number(q.number)>5) throw new Error('Maksimal 5 pertanyaan per Gate.');
    if(!q.prompt||!q.correct) throw new Error('Pertanyaan dan kunci jawaban wajib diisi.');
  });
  const sh=getSS_().getSheetByName(APP.SHEETS.QUESTIONS);
  if(sh.getLastRow()>1) sh.getRange(2,1,sh.getLastRow()-1,HEADERS.Questions.length).clearContent();
  const rows=questions.map(q=>[
    q.id||'Q-'+Utilities.getUuid().slice(0,10),Number(q.gate),Number(q.number),q.type||'MCQ',
    q.prompt,q.a||'',q.b||'',q.c||'',q.d||'',String(q.correct).toUpperCase(),
    Number(q.timeLimit)||APP.DEFAULT_TIME_LIMIT,q.memoryStimulus||'',true
  ]);
  if(rows.length) {
    sh.getRange(2,6,rows.length,4).setNumberFormat('@');
    sh.getRange(2,12,rows.length,1).setNumberFormat('@');
    sh.getRange(2,1,rows.length,rows[0].length).setValues(rows);
  }
  return {ok:true,count:rows.length};
}

function publicQuestion_(q,phase,limit) {
  return {
    id:q.QuestionID,gate:Number(q.GateNumber),number:Number(q.QuestionNumber),type:q.Type,
    prompt:q.Prompt,a:q.OptionA,b:q.OptionB,c:q.OptionC,d:q.OptionD,
    timeLimit:Number(limit)||Number(q.TimeLimit)||APP.DEFAULT_TIME_LIMIT,
    memoryStimulus:q.MemoryStimulus||'',
    // Never send correct answer to player/host during active question.
    correct:phase==='QUESTION_RESULT'?q.CorrectAnswer:undefined
  };
}

function buildLeaderboard_(squads,scores) {
  return squads.map(s=>{
    const mine=scores.filter(x=>x.SquadID===s.SquadID);
    const correct=mine.filter(x=>x.IsCorrect===true || String(x.IsCorrect)==='true');
    return {
      squadId:s.SquadID,name:s.SquadNameSnapshot,
      points:mine.reduce((n,x)=>n+(Number(x.Points)||0),0),
      correct:correct.length,
      answered:mine.length,
      accuracy:mine.length?Math.round(correct.length/mine.length*100):0,
      responseMs:correct.reduce((n,x)=>n+(Number(x.ResponseMs)||0),0)
    };
  }).sort((a,b)=>b.points-a.points||b.correct-a.correct||a.responseMs-b.responseMs);
}

function seedDemoQuestions_() {
  const sh=getSS_().getSheetByName(APP.SHEETS.QUESTIONS);
  if(sh.getLastRow()>1) return;
  const bank=[
    [1,1,'NUMERIX','Berapakah hasil 12 + 8 × 2?','28','40','32','20','A',20,''],
    [1,2,'NUMERIX','Lanjutkan pola: 3, 6, 12, 24, ...','36','42','48','54','C',20,''],
    [1,3,'NUMERIX','Angka manakah yang paling besar?','0,75','0,8','0,65','0,7','B',20,''],
    [1,4,'NUMERIX','Jika 5 kotak berisi 4 bola masing-masing, berapa jumlah bola?','9','15','20','25','C',20,''],
    [1,5,'NUMERIX','Berapa hasil 100 − 37?','53','63','67','73','B',20,''],
    [2,1,'LOGIC','Apa yang melanjutkan pola: ▲ ■ ▲ ■ ▲ ...?','▲','■','●','◆','B',20,''],
    [2,2,'LOGIC','Semua Zor adalah Biru. Bima adalah Zor. Maka Bima adalah ...','Merah','Hijau','Biru','Kuning','C',20,''],
    [2,3,'LOGIC','Mana yang berbeda?','Segitiga','Persegi','Lingkaran','Kubus','D',20,''],
    [2,4,'LOGIC','Jika hari ini Rabu, dua hari setelah besok adalah ...','Jumat','Sabtu','Minggu','Senin','B',20,''],
    [2,5,'LOGIC','Urutan huruf: A, C, E, G, ...','H','I','J','K','B',20,''],
    [3,1,'MEMORY','Simbol apakah yang berada di urutan ke-3?','★','◆','●','▲','C',15,'▲  ●  ●  ◆  ★'],
    [3,2,'MEMORY','Angka apakah yang muncul paling akhir?','4','7','2','9','D',15,'4  7  2  9'],
    [3,3,'MEMORY','Warna apakah yang berada di urutan kedua?','Merah','Biru','Hijau','Kuning','B',15,'Merah — Biru — Kuning — Hijau'],
    [3,4,'MEMORY','Bentuk apakah yang berada di urutan pertama?','Bintang','Bulan','Hati','Petir','A',15,'Bintang — Hati — Petir — Bulan'],
    [3,5,'MEMORY','Ada berapa angka yang ditampilkan?','3','4','5','6','C',15,'8  2  5  1  7']
  ];
  const rows=bank.map((b,i)=>['Q-DEMO-'+(i+1),b[0],b[1],b[2],b[3],b[4],b[5],b[6],b[7],b[8],b[9],b[10],true]);
  sh.getRange(2,6,rows.length,4).setNumberFormat('@');   // opsi A-D sebagai teks ("0,75" tidak berubah jadi angka)
  sh.getRange(2,12,rows.length,1).setNumberFormat('@');  // MemoryStimulus sebagai teks
  sh.getRange(2,1,rows.length,rows[0].length).setValues(rows);
}

function ensureSetup_() {
  const ss=getSS_();
  if(Object.keys(HEADERS).some(n=>!ss.getSheetByName(n))) setupDatabase();
  const qs=ss.getSheetByName(APP.SHEETS.QUESTIONS);
  if(qs.getLastRow()<2) seedDemoQuestions_();
}
function requireHost_(id,token) {
  const s=findOne_(APP.SHEETS.SESSIONS,'SessionID',id);
  if(!s||s.HostToken!==token) throw new Error('Akses admin ditolak.');
  return s;
}
function isValidHostToken_(token) {
  return getRows_(APP.SHEETS.SESSIONS).some(s=>s.HostToken===token);
}
function sanitizeSession_(s) {
  const o={};
  ['SessionID','SessionName','Status','SelectedClanCount','GateNumber','QuestionNumber','Phase','CurrentQuestionID','QuestionStartedAt','TimeLimit','CreatedAt'].forEach(k=>o[k]=s[k]);
  o.QuestionStartedAt=s.QuestionStartedAt?new Date(s.QuestionStartedAt).getTime():null;
  // Objek Date tidak bisa dikirim lewat google.script.run (hasilnya null) -> jadikan angka.
  o.CreatedAt=s.CreatedAt?new Date(s.CreatedAt).getTime():null;
  o.UpdatedAt=s.UpdatedAt?new Date(s.UpdatedAt).getTime():null;
  return o;
}
function getRows_(sheetName) {
  const sh=getSS_().getSheetByName(sheetName);
  if(!sh||sh.getLastRow()<2) return [];
  const values=sh.getDataRange().getValues();
  const headers=values.shift();
  return values.filter(r=>r.some(v=>v!==''&&v!==null)).map(r=>{
    const o={};headers.forEach((h,i)=>o[h]=r[i]);return o;
  });
}
function findOne_(sheetName, ...pairs) {
  return getRows_(sheetName).find(r=>{
    for(let i=0;i<pairs.length;i+=2) if(String(r[pairs[i]])!==String(pairs[i+1])) return false;
    return true;
  })||null;
}
function updateRow_(sheetName,key,value,patch) {
  const sh=getSS_().getSheetByName(sheetName);
  const data=sh.getDataRange().getValues(),headers=data[0],col=headers.indexOf(key);
  for(let r=1;r<data.length;r++) if(String(data[r][col])===String(value)) {
    Object.keys(patch).forEach(k=>{const c=headers.indexOf(k);if(c>=0)data[r][c]=patch[k];});
    sh.getRange(r+1,1,1,headers.length).setValues([data[r]]);
    return true;
  }
  return false;
}
function appendUniqueScore_(sessionId,squadId,questionId,gate,points,correct,response,bonus) {
  const exists=getRows_(APP.SHEETS.SCORES).some(x=>x.SessionID===sessionId&&x.SquadID===squadId&&x.QuestionID===questionId);
  if(exists)return;
  getSS_().getSheetByName(APP.SHEETS.SCORES).appendRow([
    'SC-'+Utilities.getUuid().slice(0,10),sessionId,squadId,questionId,gate,points,correct,response,bonus
  ]);
}
function log_(sessionId,actor,action,detail) {
  getSS_().getSheetByName(APP.SHEETS.LOGS).appendRow([
    'LG-'+Utilities.getUuid().slice(0,10),sessionId,actor,action,detail,new Date()
  ]);
}
