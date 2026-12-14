/**
 * Đơn Zalo → Google Sheet
 *
 * Nhận tin nhắn nhóm Zalo do userscript (chạy trên chat.zalo.me) gửi lên,
 * tách ra đơn hàng và ghi vào tab đơn hàng. Chỉ ghi 3 cột: Ngày, Đơn Hàng, Tên CTV.
 * Các cột còn lại (Mã Đơn, Tổng tiền, Chiết khấu...) do công thức của Sheet tự tính.
 *
 * Tab phụ (tự tạo khi chạy "Cài đặt lần đầu"):
 *   - Cần kiểm tra : đơn không chắc chắn, chờ duyệt tay
 *   - CTV_Map      : tên Zalo → Tên CTV ghi vào Sheet
 *   - Nhật ký      : mỗi lần chạy ghi 1 dòng thống kê
 *   - _DaXuLy      : (ẩn) các tin đã xử lý, dùng để chống trùng
 *
 * Thông báo qua Bot Zalo (Zalo Bot Creator, tùy chọn): menu Đơn Zalo → Bot Zalo.
 */

const CONFIG = {
  HEADERS: { date: 'Ngày', order: 'Đơn Hàng', ctv: 'Tên CTV' },
  REVIEW_SHEET: 'Cần kiểm tra',
  CTV_MAP_SHEET: 'CTV_Map',
  LOG_SHEET: 'Nhật ký',
  PROCESSED_SHEET: '_DaXuLy',
  HEADER_SEARCH_ROWS: 5,     // tìm dòng tiêu đề trong 5 dòng đầu
  MERGE_WINDOW_MINUTES: 5,   // gộp tin bổ sung (SĐT, link...) của cùng CTV gửi ngay sau đơn
  MAX_TEXT_LENGTH: 5000,
  KEEP_PROCESSED_DAYS: 60,   // tab _DaXuLy chỉ nhớ tin đã xử lý trong 60 ngày gần nhất, cũ hơn thì tự xóa
};

const PROP = {
  TOKEN: 'API_TOKEN',
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  MAIN_SHEET: 'MAIN_SHEET_NAME',
  BOT_TOKEN: 'ZALO_BOT_TOKEN',          // Bot Token của Zalo Bot Creator
  BOT_CHATS: 'ZALO_BOT_CHATS',          // JSON [{ id, name }]: những người nhận thông báo
  BOT_EACH_WRITE: 'ZALO_BOT_EACH_WRITE', // '1' = báo sau mỗi lần Ghi có đơn mới
  BOT_HOOK_SECRET: 'ZALO_BOT_HOOK_SECRET', // có = đang bật trả lời tin nhắn (Zalo gửi tin tới Web App)
  BOT_HOOK_URL: 'ZALO_BOT_HOOK_URL',       // URL Web App (/exec) đã đăng ký với Zalo
  BOT_HOOK_LAST: 'ZALO_BOT_HOOK_LAST',     // lần gần nhất Zalo gửi tin tới Web App (để kiểm tra)
  BOT_TRIGGERS: 'ZALO_BOT_TRIGGERS_VERSION', // phiên bản lịch chạy đã tạo
  BOT_GROUP: 'ZALO_BOT_GROUP',                 // JSON { id, at }: nhóm CTV bot gửi bảng chiết khấu vào
  BOT_GROUP_PENDING: 'ZALO_BOT_GROUP_PENDING', // nhóm vừa nhắc bot, chờ anh nhắn "chọn nhóm"
  BOT_GROUP_DRAFT: 'ZALO_BOT_GROUP_DRAFT',     // JSON { text, at }: bản xem trước chờ anh nhắn "ok"
  BOT_GROUP_EXCLUDE: 'ZALO_BOT_GROUP_EXCLUDE', // JSON [tên CTV]: không đưa vào tin gửi nhóm (anh gửi riêng)
  BOT_USAGE: 'ZALO_BOT_USAGE',                 // JSON số tin bot đã gửi trong tháng (xem usageAdd_)
};

const BOT = {
  API: 'https://bot-api.zaloplatforms.com/bot',
  MAX_TEXT: 2000,           // Zalo giới hạn 2000 ký tự mỗi tin
  SUMMARY_HOUR: 2,          // tổng kết NGÀY HÔM TRƯỚC lúc khoảng 2h sáng (Google chạy trong khoảng 2:00–3:00)
  TRIGGERS_VERSION: '2',    // đổi giờ chạy thì tăng số này để lịch cũ được xóa và tạo lại
  SUMMARY_FN: 'guiTongKetNgay',
  REMIND_FN: 'nhacGhiDon',
  REMIND_HOUR: 23,          // nhắc ghi đơn lúc khoảng 23h30 (Google chạy trong khoảng 23:15–23:45)
  REMIND_MINUTE: 30,
  REMIND_IF_IDLE_MINUTES: 60, // chỉ nhắc khi đã hơn 60 phút chưa có lần Ghi nào
  SEARCH_MAX: 5,            // số đơn tối đa trả về khi tìm
  DRAFT_MINUTES: 30,        // bản xem trước tin gửi nhóm chỉ giữ 30 phút
  MAX_REVIEW_LINES: 10,
};

const REVIEW_HEADERS = ['Nhận lúc', 'Ngày', 'Giờ', 'Tên Zalo', 'Tên CTV', 'Đơn Hàng', 'Lý do', 'Duyệt', 'Trạng thái'];
const LOG_HEADERS = ['Thời điểm', 'Chế độ', 'Tin nhận', 'Trùng (bỏ)', 'Tin mới', 'Đơn đã ghi', 'Cần kiểm tra', 'Bỏ qua', 'Dòng đã ghi / Lỗi',
  'Thời gian chạy (giây)', 'Từng bước (giây)'];

// ===================== Web App =====================

function doGet() {
  return json_({ ok: true, message: 'Web App đơn Zalo đang chạy.' });
}

function doPost(e) {
  // Tin nhắn người dùng gửi bot, do Zalo chuyển tới (webhook): URL có thêm ?bot=<mã bí mật> (hoặc /exec/<mã>).
  const raw = e && e.postData ? e.postData.contents : '';
  if (e && ((e.parameter && e.parameter.bot !== undefined) || e.pathInfo)) return json_(handleBotHook_(raw, e));

  let body;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    return json_({ ok: false, error: 'Dữ liệu gửi lên không phải JSON.' });
  }
  // Có dạng tin Zalo nhưng thiếu mã trong URL: vẫn ghi lại để kiểm tra (handleBotHook_ sẽ từ chối).
  if (body && !body.token && (body.event_name || (body.result && body.result.event_name))) return json_(handleBotHook_(raw, e));

  const token = PropertiesService.getScriptProperties().getProperty(PROP.TOKEN);
  if (!token || body.token !== token) {
    return json_({ ok: false, error: 'Sai mã bí mật (token). Kiểm tra lại phần Cài đặt của userscript.' });
  }
  if (!Array.isArray(body.messages)) {
    return json_({ ok: false, error: 'Thiếu danh sách tin nhắn.' });
  }

  const timer = newTimer_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return json_({ ok: false, error: 'Đang có lần chạy khác, thử lại sau ít giây.' });
  }
  timer.lap('chờ lần chạy khác');
  let response;
  let notice = '';
  try {
    response = processMessages_(body.messages, { dryRun: !!body.dryRun, group: String(body.group || ''), timer: timer });
    console.log(JSON.stringify(Object.assign({}, response, { details: undefined })));
    if (!response.dryRun) {
      notice = writeNotice_(response, PropertiesService.getScriptProperties().getProperty(PROP.BOT_EACH_WRITE) === '1');
    }
  } catch (err) {
    console.error(err);
    try {
      appendLog_(ensureAuxSheets_(getSpreadsheet_()).log, { mode: body.dryRun ? 'Xem trước' : 'Ghi', error: String(err) }, timer);
    } catch (ignored) { /* không ghi được log thì thôi, vẫn trả lỗi về */ }
    response = { ok: false, error: String(err && err.message || err) };
    if (!body.dryRun) notice = '❌ Ghi đơn từ Zalo Web bị lỗi:\n' + response.error;
  } finally {
    lock.releaseLock();
  }
  // Gửi sau khi nhả khóa, và chỉ khi có việc cần báo, để không làm chậm các lần ghi khác.
  botPurpose_ = 'Báo sau khi Ghi';
  if (notice) notifyZalo_(notice);
  return json_(response);
}

/**
 * Đo thời gian từng bước để biết lần ghi chậm ở đâu (kết quả ghi vào tab Nhật ký).
 * Apps Script gom các lệnh ghi lại và chỉ gửi đi (rồi chờ Sheet tính lại công thức) khi có lệnh đọc sau đó,
 * nên lap() gọi SpreadsheetApp.flush() để thời gian ghi và tính lại công thức tính đúng vào bước vừa làm.
 */
function newTimer_() {
  const start = Date.now();
  let last = start;
  const steps = [];
  return {
    lap(name) {
      SpreadsheetApp.flush();
      const now = Date.now();
      steps.push(name + ' ' + secs_(now - last));
      last = now;
    },
    total: () => Number(secs_(Date.now() - start)),
    steps: () => steps.join(', '),
  };
}

function secs_(ms) {
  return (ms / 1000).toFixed(1);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ===================== Xử lý chính =====================

function processMessages_(raw, opts) {
  const timer = opts.timer || newTimer_();
  const ss = getSpreadsheet_();
  const aux = ensureAuxSheets_(ss);
  const main = getMainSheet_(ss); // kiểm tra cấu hình ngay cả khi chỉ xem trước
  timer.lap('mở Sheet');

  const messages = raw.map(sanitizeMessage_).filter(Boolean);
  messages.forEach(m => { m.key = messageKey_(m, opts.group); });

  const processed = loadProcessedKeys_(aux.processed);
  const seen = new Set();
  const fresh = [];
  let duplicates = 0;
  messages.forEach(m => {
    if (processed.has(m.key) || seen.has(m.key)) {
      duplicates++;
    } else {
      seen.add(m.key);
      fresh.push(m);
    }
  });

  const ctv = loadCtvMap_(aux.ctvMap);
  const ctvChoices = getCtvChoices_(main, findHeaders_(main));
  timer.lap('đọc tin đã xử lý + CTV');
  const results = classifyMessages_(fresh, ctv.map, CONFIG, ctvChoices);

  const userSkipped = applyUserSkips_(results, new Set(fresh.filter(m => m.userSkip).map(m => m.key)));
  const orders = results.filter(r => r.result === 'order');
  const reviews = results.filter(r => r.result === 'review');
  const skipped = results.filter(r => r.result === 'skip');

  // Thêm sẵn tên Zalo chưa có vào CTV_Map (cột Tên CTV để trống) để anh điền, kể cả khi xem trước.
  addMissingCtvNames_(aux.ctvMap, results, ctv.allNames);
  timer.lap('tách đơn + CTV_Map');

  let rows = [];
  if (!opts.dryRun) {
    if (orders.length) {
      const added = appendOrders_(main, orders);
      timer.lap('ghi đơn mới');
      rows = sortOrdersByDate_(main, added);
      timer.lap('sắp xếp theo ngày');
    }
    if (reviews.length) {
      appendReviews_(aux.review, reviews);
      timer.lap('ghi Cần kiểm tra');
    }
    markProcessed_(aux.processed, results);
    pruneProcessed_(aux.processed);
    timer.lap('chống trùng');
  }

  const summary = {
    ok: true,
    dryRun: opts.dryRun,
    mainSheet: main.getName(),
    received: raw.length,
    invalid: raw.length - messages.length,
    duplicates: duplicates,
    newMessages: fresh.length,
    written: orders.length,
    review: reviews.length,
    skipped: skipped.length,
    userSkipped: userSkipped,
    rows: rows,
  };
  summary.seconds = timer.total();
  appendLog_(aux.log, Object.assign({ mode: opts.dryRun ? 'Xem trước' : 'Ghi' }, summary), timer);

  // cids: vị trí các tin (trong danh sách userscript gửi lên) thuộc từng dòng, để userscript biết bỏ chọn tin nào.
  const cidByKey = new Map(fresh.map(m => [m.key, m.cid]));
  summary.details = results.map(r => ({
    result: r.result, reason: r.reason, date: r.date, time: r.time,
    sender: r.sender, ctv: r.ctv, text: r.text, parts: r.keys.length,
    cids: r.keys.map(k => cidByKey.get(k)),
  }));
  return summary;
}

function sanitizeMessage_(m) {
  if (!m || typeof m !== 'object') return null;
  const text = String(m.text || '').normalize('NFC').replace(/\r\n?/g, '\n').trim().slice(0, CONFIG.MAX_TEXT_LENGTH);
  if (!text) return null;
  return {
    msgId: String(m.msgId || '').slice(0, 100),
    sender: String(m.sender || '').normalize('NFC').trim().slice(0, 200),
    date: /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? m.date : '',
    time: /^\d{1,2}:\d{2}$/.test(m.time) ? m.time : '',
    mine: !!m.mine,
    text: text,
    cid: Number.isInteger(m.cid) ? m.cid : -1,
    userSkip: !!m.skip,
  };
}

function messageKey_(m, group) {
  if (m.msgId) return 'id:' + m.msgId;
  const raw = [group, m.sender, m.date, m.time, m.text].join('\u241F');
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  return 'h:' + digest.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

// ===================== Tách đơn (hàm thuần, không đụng Sheet) =====================

const PRICE_PATTERN = '\\d+(?:[.,]\\d{3})*\\s*(?:k|đ|vnđ|vnd)(?![a-z])';
const RE = {
  // Dòng món theo đúng quy tắc công thức cột "Tổng tiền hàng": sau khi TRIM, bắt đầu bằng số
  // và kết thúc bằng "<số>k" (k thường). Vd. "1 mì trộn bò mĩ 45k", "1 combo 260k".
  item: /^\d+.*\d+\s*k\s*$/,
  // Trông như dòng món nhưng công thức Sheet không tính được tiền: "1 cơm 40K", "2 trà 30.000đ"
  looseItem: new RegExp('^\\d{1,3}\\s*x?\\s+[^\\d\\s].*?' + PRICE_PATTERN, 'i'),
  price: new RegExp(PRICE_PATTERN, 'i'),
  phone: /(?<!\d)(?:\+?84|0)(?:[\s.\-]?\d){9}(?!\d)/,
  map: /maps\.app\.goo\.gl|goo\.gl\/maps|google\.[a-z.]+\/maps/i,
  ship: /\bship\b/i,
};

function features_(text) {
  const lines = text.split('\n').map(l => l.replace(/\s+/g, ' ').trim()); // giống TRIM() của Sheets
  const f = {
    hasItem: lines.some(l => RE.item.test(l)),
    hasLooseItem: lines.some(l => RE.looseItem.test(l)),
    hasPrice: RE.price.test(text),
    hasPhone: RE.phone.test(text),
    hasMap: RE.map.test(text),
    hasShip: RE.ship.test(text),
  };
  f.hasContact = f.hasPhone || f.hasMap || f.hasShip;
  return f;
}

/**
 * Gộp tin và phân loại. Mỗi kết quả có result = 'order' | 'review' | 'skip'.
 * Tin bổ sung (không có dòng món nhưng có SĐT/link/giá) của cùng người gửi, gửi ngay sau
 * một tin có món, được gộp vào đơn đó.
 */
function classifyMessages_(messages, ctvMap, cfg, ctvChoices) {
  const groups = [];
  let open = null;
  messages.forEach(m => {
    if (m.mine) {
      open = null;
      groups.push({ parts: [m], mine: true });
      return;
    }
    const f = features_(m.text);
    if (open && !f.hasItem && (f.hasContact || f.hasPrice) && m.sender && m.sender === open.sender
        && closeInTime_(open.last, m, cfg.MERGE_WINDOW_MINUTES)) {
      open.parts.push(m);
      open.last = m;
      return;
    }
    const g = { parts: [m], sender: m.sender, last: m };
    groups.push(g);
    open = f.hasItem || f.hasLooseItem ? g : null;
  });
  return groups.map(g => judgeGroup_(g, ctvMap, ctvChoices || null));
}

function closeInTime_(a, b, minutes) {
  if (a.date && b.date && a.date !== b.date) return false;
  if (!a.time || !b.time) return true; // Zalo không hiện giờ ở mọi tin; tin liền kề cùng người gửi coi là gần nhau
  const toMin = t => { const [h, mm] = t.split(':').map(Number); return h * 60 + mm; };
  return Math.abs(toMin(b.time) - toMin(a.time)) <= minutes;
}

/** ctvChoices: Map(tên đã chuẩn hóa → tên đúng) lấy từ ô chọn của cột Tên CTV, hoặc null nếu cột không có ô chọn. */
function judgeGroup_(g, ctvMap, ctvChoices) {
  const first = g.parts[0];
  const r = {
    keys: g.parts.map(p => p.key),
    date: first.date, time: first.time, sender: first.sender, ctv: '',
    // Bỏ dấu cách thừa cuối mỗi dòng: công thức cột Tổng tiền hàng báo #N/A với dòng "…45k ".
    // Chỉ áp dụng cho chữ ghi vào Sheet, khóa chống trùng vẫn tính trên nội dung gốc.
    text: g.parts.map(p => p.text.replace(/[ \t ]+$/gm, '')).join('\n'),
    result: 'skip', reason: '',
  };
  if (g.mine) {
    r.reason = 'Tin của chính anh';
    return r;
  }

  const f = features_(r.text);
  if (!f.hasItem) {
    if (f.hasLooseItem) {
      r.result = 'review';
      r.reason = 'Có món nhưng Sheet sẽ không tính được tiền: dòng món phải bắt đầu bằng số và kết thúc bằng giá dạng "45k" (k thường)';
    } else if (f.hasPrice || f.hasPhone || f.hasMap) {
      r.result = 'review';
      r.reason = 'Có giá/SĐT/link nhưng không thấy dòng món dạng "1 tên món 45k"';
    } else {
      r.reason = 'Tin trò chuyện, không phải đơn';
    }
    // Điền sẵn Tên CTV (nếu tra được) để anh khỏi gõ khi duyệt tay.
    if (r.result === 'review') r.ctv = resolveCtv_(r.sender, ctvMap, ctvChoices).ctv;
    return r;
  }

  const reasons = [];
  if (!f.hasContact) reasons.push('Không thấy SĐT, link bản đồ hoặc phí ship');
  if (!r.date) reasons.push('Không xác định được ngày');
  if (!r.sender) {
    reasons.push('Không rõ người gửi');
  } else {
    const c = resolveCtv_(r.sender, ctvMap, ctvChoices);
    if (c.problem) reasons.push(c.problem);
    r.ctv = c.ctv;
  }
  r.result = reasons.length ? 'review' : 'order';
  r.reason = reasons.join('; ');
  return r;
}

/** Tên Zalo → Tên CTV (đúng chữ hoa/thường theo ô chọn), hoặc lý do không tra được. */
function resolveCtv_(sender, ctvMap, ctvChoices) {
  if (!sender) return { ctv: '', problem: 'Không rõ người gửi' };
  const mapped = ctvMap.get(norm_(sender)) || '';
  if (!mapped) return { ctv: '', problem: 'Chưa có Tên CTV cho "' + sender + '" trong tab ' + CONFIG.CTV_MAP_SHEET };
  if (ctvChoices && !ctvChoices.has(norm_(mapped))) {
    return { ctv: '', problem: 'Tên CTV "' + mapped + '" (tab ' + CONFIG.CTV_MAP_SHEET + ') không có trong ô chọn của cột Tên CTV' };
  }
  return { ctv: ctvChoices ? ctvChoices.get(norm_(mapped)) : mapped, problem: '' };
}

/**
 * Tin anh bỏ chọn ở bảng Xem trước: không ghi, nhưng vẫn đánh dấu đã xử lý (skip) để lần sau không hiện lại.
 * Đổi `results` tại chỗ, trả về số đơn bị bỏ chọn.
 */
function applyUserSkips_(results, skippedKeys) {
  let n = 0;
  results.forEach(r => {
    if (r.result !== 'skip' && r.keys.some(k => skippedKeys.has(k))) {
      r.result = 'skip';
      r.reason = 'Anh bỏ chọn khi xem trước';
      n++;
    }
  });
  return n;
}

/**
 * Thứ tự sắp xếp theo ngày: trả về danh sách vị trí cũ theo thứ tự mới. Cùng ngày giữ thứ tự cũ,
 * ô không phải ngày (trống, chữ) xuống cuối.
 */
function dateOrder_(dates) {
  const key = i => (dates[i] instanceof Date ? dates[i].getTime() : Infinity);
  return Array.from({ length: dates.length }, (_, i) => i).sort((a, b) => key(a) - key(b) || a - b);
}

/** Số dòng đầu danh sách có thời điểm trước `cutoff` (ms); dừng ở dòng đầu tiên không quá hạn. */
function countExpired_(times, cutoff) {
  let n = 0;
  while (n < times.length && times[n] instanceof Date && times[n].getTime() < cutoff) n++;
  return n;
}

function norm_(s) {
  return String(s).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

// ===================== Ghi vào Sheet =====================

function getSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty(PROP.SPREADSHEET_ID);
  const ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Chưa chạy "Cài đặt lần đầu" trong menu Đơn Zalo.');
  return ss;
}

function getMainSheet_(ss) {
  const name = PropertiesService.getScriptProperties().getProperty(PROP.MAIN_SHEET);
  if (name) {
    const sheet = ss.getSheetByName(name);
    if (!sheet) throw new Error('Không thấy tab "' + name + '". Mở tab đơn hàng rồi chọn menu Đơn Zalo → "Đặt tab đang mở làm tab ghi đơn".');
    if (!findHeaders_(sheet)) throw new Error('Tab "' + name + '" thiếu cột ' + Object.values(CONFIG.HEADERS).join(' / ') + '.');
    return sheet;
  }
  // Tab Cần kiểm tra cũng có cột Ngày / Đơn Hàng / Tên CTV: không tính các tab phụ khi tự tìm.
  const aux = [CONFIG.REVIEW_SHEET, CONFIG.CTV_MAP_SHEET, CONFIG.LOG_SHEET, CONFIG.PROCESSED_SHEET];
  const candidates = ss.getSheets().filter(s => !aux.includes(s.getName()) && findHeaders_(s));
  if (candidates.length === 1) return candidates[0];
  throw new Error(candidates.length
    ? 'Có nhiều tab có cột đơn hàng (' + candidates.map(s => s.getName()).join(', ') + '). Mở đúng tab rồi chọn menu Đơn Zalo → "Đặt tab đang mở làm tab ghi đơn".'
    : 'Không tìm thấy tab nào có các cột ' + Object.values(CONFIG.HEADERS).join(' / ') + '.');
}

/** Trả về { headerRow, date, order, ctv } (số cột tính từ 1) hoặc null. */
function findHeaders_(sheet) {
  const lastCol = sheet.getLastColumn();
  const rows = Math.min(CONFIG.HEADER_SEARCH_ROWS, sheet.getLastRow());
  if (!lastCol || !rows) return null;
  const values = sheet.getRange(1, 1, rows, lastCol).getDisplayValues();
  const wanted = {};
  Object.keys(CONFIG.HEADERS).forEach(k => { wanted[k] = norm_(CONFIG.HEADERS[k]); });
  for (let r = 0; r < values.length; r++) {
    const cells = values[r].map(norm_);
    const found = { headerRow: r + 1 };
    let ok = true;
    Object.keys(wanted).forEach(k => {
      const idx = cells.indexOf(wanted[k]);
      if (idx < 0) ok = false; else found[k] = idx + 1;
    });
    if (ok) return found;
  }
  return null;
}

/**
 * Ghi các đơn vào sau dòng cuối cùng có dữ liệu ở 3 cột Ngày / Đơn Hàng / Tên CTV, theo thứ tự nhận được
 * (sortOrdersByDate_ sắp lại cả bảng ngay sau đó). Trả về số dòng đã ghi.
 */
function appendOrders_(sheet, orders) {
  const h = findHeaders_(sheet);
  if (!h) throw new Error('Tab "' + sheet.getName() + '" thiếu cột ' + Object.values(CONFIG.HEADERS).join(' / ') + '.');

  const start = findNextEmptyRow_(sheet, h);
  const n = orders.length;
  const limit = formulaRowLimit_(sheet);
  if (start + n - 1 > limit) {
    throw new Error('Tab "' + sheet.getName() + '" chỉ có công thức đến dòng ' + limit + ', không đủ chỗ cho ' + n +
      ' đơn mới (bắt đầu từ dòng ' + start + '). Anh kéo dài bảng và các công thức xuống thêm rồi chạy lại. Chưa ghi gì.');
  }
  const needed = start + n - 1 - sheet.getMaxRows();
  if (needed > 0) sheet.insertRowsAfter(sheet.getMaxRows(), needed);

  // Chỉ ghi 3 cột; các cột công thức (kể cả công thức mảng ở dòng 2) không bị đụng tới.
  sheet.getRange(start, h.date, n, 1).setValues(orders.map(o => [toDate_(o.date)]));
  sheet.getRange(start, h.order, n, 1).setValues(orders.map(o => [o.text]));
  sheet.getRange(start, h.ctv, n, 1).setValues(orders.map(o => [o.ctv]));
  return orders.map((o, i) => start + i);
}

/**
 * Sắp xếp lại 3 cột Ngày / Đơn Hàng / Tên CTV theo ngày (cùng ngày thì giữ thứ tự cũ, dòng không có
 * ngày xuống cuối). Không dùng Range.sort để không đụng các cột công thức: chỉ đọc 3 cột rồi ghi lại.
 * Mã Đơn đánh theo số dòng nên sẽ đổi theo; anh đã xác nhận Mã Đơn không quan trọng.
 * Trả về số dòng mới của các dòng `rows` (đã sắp tăng dần).
 */
function sortOrdersByDate_(sheet, rows) {
  const h = findHeaders_(sheet);
  const first = h.headerRow + 1;
  const n = findNextEmptyRow_(sheet, h) - first;
  if (n < 2) return rows || [];

  const cols = [h.date, h.order, h.ctv];
  const data = cols.map(c => sheet.getRange(first, c, n, 1).getValues());
  const idx = dateOrder_(data[0].map(r => r[0]));
  if (idx.some((v, i) => v !== i)) {
    cols.forEach((c, k) => sheet.getRange(first, c, n, 1).setValues(idx.map(i => data[k][i])));
  }
  const newRow = new Map(idx.map((oldI, newI) => [first + oldI, first + newI]));
  return (rows || []).map(r => newRow.get(r) || r).sort((a, b) => a - b);
}

function findNextEmptyRow_(sheet, h) {
  const lastRow = sheet.getLastRow();
  let last = h.headerRow;
  if (lastRow > h.headerRow) {
    [h.date, h.order, h.ctv].forEach(col => {
      const vals = sheet.getRange(h.headerRow + 1, col, lastRow - h.headerRow, 1).getValues();
      for (let i = vals.length - 1; i >= 0; i--) {
        if (vals[i][0] !== '' && vals[i][0] !== null) {
          last = Math.max(last, h.headerRow + 1 + i);
          break;
        }
      }
    });
  }
  return last + 1;
}

/**
 * Sheet kéo sẵn công thức (và bảng) xuống tới một dòng nhất định; dưới dòng đó không có công thức.
 * Nếu dòng cuối của tab có công thức thì đó là giới hạn, ngược lại không giới hạn.
 */
function formulaRowLimit_(sheet) {
  const last = sheet.getLastRow();
  const hasFormula = sheet.getRange(last, 1, 1, sheet.getLastColumn()).getFormulas()[0].some(Boolean);
  return hasFormula ? last : Infinity;
}

/** Danh sách tên trong ô chọn của cột Tên CTV → Map(tên chuẩn hóa → tên đúng), hoặc null nếu không đọc được. */
function getCtvChoices_(sheet, h) {
  const values = choicesFromValidation_(sheet.getRange(h.headerRow + 1, h.ctv)) || choicesFromSheetsApi_(sheet, h);
  if (!values) return null;
  const choices = new Map();
  values.map(v => String(v).trim()).filter(Boolean).forEach(v => choices.set(norm_(v), v));
  return choices.size ? choices : null;
}

/** Ô chọn kiểu "Xác thực dữ liệu" thông thường. */
function choicesFromValidation_(cell) {
  const rule = cell.getDataValidation();
  if (!rule) return null;
  const type = rule.getCriteriaType();
  const args = rule.getCriteriaValues();
  if (type === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) return args[0];
  if (type === SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE) return args[0].getValues().flat();
  return null;
}

/**
 * Cột kiểu "Menu thả xuống" của Bảng (Table) không đọc được bằng SpreadsheetApp.
 * Cần bật dịch vụ nâng cao "Google Sheets API" trong Apps Script (xem README, Bước 2).
 */
function choicesFromSheetsApi_(sheet, h) {
  if (typeof Sheets === 'undefined') return null;
  const listValues = cond => (cond && cond.type === 'ONE_OF_LIST' && cond.values)
    ? cond.values.map(v => v.userEnteredValue).filter(Boolean) : null;
  try {
    const a1 = "'" + sheet.getName().replace(/'/g, "''") + "'!" + sheet.getRange(h.headerRow + 1, h.ctv).getA1Notation();
    const res = Sheets.Spreadsheets.get(sheet.getParent().getId(), {
      ranges: [a1],
      fields: 'sheets(properties(sheetId),tables(range,columnProperties),data(rowData(values(dataValidation))))',
    });
    for (const s of res.sheets || []) {
      const cell = (((s.data || [])[0] || {}).rowData || [])[0];
      const fromCell = listValues(cell && cell.values && cell.values[0] && cell.values[0].dataValidation && cell.values[0].dataValidation.condition);
      if (fromCell) return fromCell;
      for (const t of s.tables || []) {
        const r = t.range || {};
        if ((r.sheetId || 0) !== sheet.getSheetId()) continue;
        const colIdx = h.ctv - 1 - (r.startColumnIndex || 0);
        const col = (t.columnProperties || []).find(c => (c.columnIndex || 0) === colIdx);
        const fromTable = listValues(col && col.dataValidationRule && col.dataValidationRule.condition);
        if (fromTable) return fromTable;
      }
    }
  } catch (err) {
    console.warn('Không đọc được ô chọn qua Sheets API: ' + err);
  }
  return null;
}

/** Cho cột "Tên CTV ghi vào Sheet" của tab CTV_Map dùng cùng ô chọn với tab đơn hàng. */
function applyCtvChoicesToMap_(ss) {
  const main = getMainSheet_(ss);
  const choices = getCtvChoices_(main, findHeaders_(main));
  if (!choices) return 0;
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(Array.from(choices.values()), true)
    .setAllowInvalid(true)
    .build();
  const mapSheet = ensureAuxSheets_(ss).ctvMap;
  mapSheet.getRange(2, 2, Math.max(mapSheet.getMaxRows() - 1, 1), 1).setDataValidation(rule);
  return choices.size;
}

function toDate_(d) {
  if (d instanceof Date) return d;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : '';
}

// ===================== Tab phụ =====================

function ensureAuxSheets_(ss) {
  const get = (name, headers, hide) => {
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      sh.setFrozenRows(1);
      if (hide) sh.hideSheet();
    }
    return sh;
  };
  return {
    review: get(CONFIG.REVIEW_SHEET, REVIEW_HEADERS),
    ctvMap: get(CONFIG.CTV_MAP_SHEET, ['Tên Zalo (người gửi)', 'Tên CTV ghi vào Sheet']),
    log: get(CONFIG.LOG_SHEET, LOG_HEADERS),
    processed: get(CONFIG.PROCESSED_SHEET, ['Khóa tin', 'Xử lý lúc', 'Kết quả', 'Tên Zalo'], true),
  };
}

function loadProcessedKeys_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return new Set();
  return new Set(sheet.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0])));
}

function markProcessed_(sheet, results) {
  const now = new Date();
  const rows = [];
  results.forEach(r => r.keys.forEach(k => rows.push([k, now, r.result, r.sender])));
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
}

/** Xóa các khóa tin xử lý quá CONFIG.KEEP_PROCESSED_DAYS ngày. Dòng luôn ghi nối tiếp nên dòng cũ nằm trên cùng. */
function pruneProcessed_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const times = sheet.getRange(2, 2, last - 1, 1).getValues().map(r => r[0]);
  const n = countExpired_(times, Date.now() - CONFIG.KEEP_PROCESSED_DAYS * 86400000);
  if (!n) return 0;
  // Không được xóa hết mọi dòng dưới tiêu đề (Sheets báo lỗi), nên trường hợp đó chỉ xóa nội dung.
  if (n >= sheet.getMaxRows() - 1) sheet.getRange(2, 1, n, sheet.getLastColumn()).clearContent();
  else sheet.deleteRows(2, n);
  return n;
}

function loadCtvMap_(sheet) {
  const map = new Map();
  const allNames = new Set();
  const last = sheet.getLastRow();
  if (last >= 2) {
    sheet.getRange(2, 1, last - 1, 2).getDisplayValues().forEach(([zalo, ctv]) => {
      if (!zalo.trim()) return;
      allNames.add(norm_(zalo));
      if (ctv.trim()) map.set(norm_(zalo), ctv.trim());
    });
  }
  return { map, allNames };
}

function addMissingCtvNames_(sheet, results, allNames) {
  const added = new Set();
  const rows = [];
  results.forEach(r => {
    if (r.result === 'skip' || !r.sender || r.ctv) return;
    const k = norm_(r.sender);
    if (allNames.has(k) || added.has(k)) return;
    added.add(k);
    rows.push([r.sender, '']);
  });
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 2).setValues(rows);
}

function appendReviews_(sheet, reviews) {
  const now = new Date();
  const rows = reviews.map(r => [now, toDate_(r.date), r.time, r.sender, r.ctv, r.text, r.reason, false, '']);
  const start = sheet.getLastRow() + 1;
  sheet.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
  sheet.getRange(start, REVIEW_HEADERS.indexOf('Duyệt') + 1, rows.length, 1).insertCheckboxes();
}

function appendLog_(sheet, s, timer) {
  // Tab Nhật ký tạo từ bản cũ chưa có 2 cột thời gian: thêm tiêu đề còn thiếu.
  if (sheet.getLastColumn() < LOG_HEADERS.length) {
    sheet.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]).setFontWeight('bold');
  }
  sheet.appendRow([
    new Date(), s.mode || '', s.received || 0, s.duplicates || 0, s.newMessages || 0,
    s.written || 0, s.review || 0, s.skipped || 0,
    s.error ? 'LỖI: ' + s.error : (s.rows && s.rows.length ? 'Dòng ' + s.rows[0] + '–' + s.rows[s.rows.length - 1] : ''),
    timer ? timer.total() : '', timer ? timer.steps() : '',
  ]);
}

// ===================== Menu trong Sheet =====================

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Đơn Zalo')
    .addItem('1. Cài đặt lần đầu', 'caiDatLanDau')
    .addItem('2. Đặt tab đang mở làm tab ghi đơn', 'datTabGhiDon')
    .addSeparator()
    .addItem('Chuyển các đơn đã duyệt (tab Cần kiểm tra)', 'chuyenDonDaDuyet')
    .addItem('Sắp xếp đơn theo ngày', 'sapXepTheoNgay')
    .addItem('Chạy thử bộ tách đơn với tin mẫu', 'chayThuTinMau')
    .addItem('Làm lại từ đầu (xóa lịch sử tin đã xử lý)', 'lamLaiTuDau')
    .addSeparator()
    .addItem('Xem mã bí mật (token)', 'xemMaBiMat')
    .addItem('Tạo mã bí mật mới', 'taoMaBiMatMoi')
    .addSeparator()
    .addSubMenu(SpreadsheetApp.getUi().createMenu('Bot Zalo (thông báo)')
      .addItem('Cài bot / thêm người nhận', 'caiBotZalo')
      .addItem('Bỏ người nhận', 'boNguoiNhan')
      .addItem('Gửi tổng kết hôm nay ngay', 'guiTongKetTuMenu')
      .addItem('Bật/tắt báo sau mỗi lần Ghi', 'batTatBaoMoiLanGhi')
      .addItem('Bật/tắt trả lời khi nhắn bot', 'batTatTraLoi')
      .addItem('Kiểm tra trả lời tin nhắn', 'kiemTraTraLoi')
      .addItem('Tắt bot (xóa token và người nhận)', 'tatBotZalo'))
    .addToUi();
}

function caiDatLanDau() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  props.setProperty(PROP.SPREADSHEET_ID, ss.getId());
  if (!props.getProperty(PROP.TOKEN)) props.setProperty(PROP.TOKEN, newToken_());
  ensureAuxSheets_(ss);

  let mainMsg;
  try {
    const main = getMainSheet_(ss);
    props.setProperty(PROP.MAIN_SHEET, main.getName());
    const n = applyCtvChoicesToMap_(ss);
    mainMsg = 'Tab ghi đơn: "' + main.getName() + '"\n' + (n
      ? '✓ Đã lấy ' + n + ' tên CTV từ ô chọn cột Tên CTV cho tab ' + CONFIG.CTV_MAP_SHEET + '.'
      : '⚠️ KHÔNG đọc được danh sách tên CTV từ cột Tên CTV' +
        (typeof Sheets === 'undefined'
          ? ' (chưa bật dịch vụ "Google Sheets API" trong Apps Script, xem README Bước 2).'
          : '. Gửi ảnh thông báo này cho người hỗ trợ.'));
  } catch (err) {
    mainMsg = 'CHƯA chọn được tab ghi đơn: ' + err.message;
  }
  ui.alert('Cài đặt xong',
    mainMsg + '\n\nMúi giờ dự án: ' + Session.getScriptTimeZone() + ' (cần là Asia/Ho_Chi_Minh)' +
    '\n\nMã bí mật (dán vào Cài đặt của userscript):\n' + props.getProperty(PROP.TOKEN) +
    '\n\nBước tiếp theo: Triển khai (Deploy) Web App theo README.', ui.ButtonSet.OK);
}

function datTabGhiDon() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  if (!findHeaders_(sheet)) {
    ui.alert('Tab "' + sheet.getName() + '" không có đủ các cột ' + Object.values(CONFIG.HEADERS).join(' / ') + ' trong ' + CONFIG.HEADER_SEARCH_ROWS + ' dòng đầu.');
    return;
  }
  PropertiesService.getScriptProperties().setProperty(PROP.MAIN_SHEET, sheet.getName());
  applyCtvChoicesToMap_(SpreadsheetApp.getActiveSpreadsheet());
  ui.alert('Đã đặt tab ghi đơn là "' + sheet.getName() + '".');
}

/**
 * Chạy fn khi đang giữ khóa chung với Web App, để menu không ghi tab đơn hàng cùng lúc với
 * Zalo Web (hai bên cùng tìm "dòng trống tiếp theo" sẽ ghi đè lên nhau).
 */
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Đang có lần ghi khác, thử lại sau ít giây.');
  try { return fn(); } finally { lock.releaseLock(); }
}

function chuyenDonDaDuyet() {
  const ui = SpreadsheetApp.getUi();
  const r = withLock_(() => transferReviews_(getSpreadsheet_()));
  ui.alert(r.empty ? 'Tab Cần kiểm tra đang trống.'
    : 'Đã chuyển ' + r.moved + ' đơn.' + (r.problems.length ? '\n\nChưa chuyển:\n' + r.problems.join('\n') : ''));
}

/**
 * Chuyển các dòng đã tick Duyệt (và chưa có Trạng thái) ở tab Cần kiểm tra sang tab đơn hàng.
 * Trả về { empty, moved, problems }.
 */
function transferReviews_(ss) {
  const aux = ensureAuxSheets_(ss);
  const sheet = aux.review;
  const last = sheet.getLastRow();
  if (last < 2) return { empty: true, moved: 0, problems: [] };

  const col = name => REVIEW_HEADERS.indexOf(name);
  const main = getMainSheet_(ss);
  const choices = getCtvChoices_(main, findHeaders_(main));
  const ctvMap = loadCtvMap_(aux.ctvMap).map;
  const data = sheet.getRange(2, 1, last - 1, REVIEW_HEADERS.length).getValues();
  const picked = [];
  const problems = [];
  data.forEach((row, i) => {
    if (row[col('Duyệt')] !== true || row[col('Trạng thái')]) return;
    const date = row[col('Ngày')];
    let ctv = String(row[col('Tên CTV')]).trim();
    if (!ctv) {
      // Ô Tên CTV trống: tra lại CTV_Map theo Tên Zalo (anh có thể vừa điền thêm vào CTV_Map).
      ctv = resolveCtv_(String(row[col('Tên Zalo')]).trim(), ctvMap, choices).ctv;
      if (ctv) sheet.getRange(i + 2, col('Tên CTV') + 1).setValue(ctv);
    }
    const text = String(row[col('Đơn Hàng')]).trim();
    if (!(date instanceof Date) || !ctv || !text) {
      problems.push('Dòng ' + (i + 2) + ': cần điền đủ Ngày (dạng ngày), Tên CTV, Đơn Hàng');
      return;
    }
    if (choices && !choices.has(norm_(ctv))) {
      problems.push('Dòng ' + (i + 2) + ': Tên CTV "' + ctv + '" không có trong ô chọn của cột Tên CTV');
      return;
    }
    picked.push({ row: i + 2, date, ctv: choices ? choices.get(norm_(ctv)) : ctv, text });
  });

  if (picked.length) {
    const appended = appendOrders_(main, picked);
    sortOrdersByDate_(main);
    // Sau khi sắp xếp, số dòng của đơn có thể còn đổi ở lần ghi sau, nên không ghi số dòng ở đây.
    picked.forEach(p => sheet.getRange(p.row, col('Trạng thái') + 1).setValue('Đã chuyển'));
    appendLog_(aux.log, { mode: 'Duyệt tay', written: picked.length, rows: appended });
  }
  return { empty: false, moved: picked.length, problems };
}

/** Sắp xếp các đơn đang có theo ngày (dùng khi anh tự gõ/sửa đơn tay trong tab đơn hàng). */
function sapXepTheoNgay() {
  withLock_(() => sortOrdersByDate_(getMainSheet_(getSpreadsheet_())));
  SpreadsheetApp.getUi().alert('Đã sắp xếp các đơn theo ngày.');
}

function chayThuTinMau() {
  const samples = [
    { sender: 'CTV Mẫu', date: '2026-11-03', time: '10:01', text: '1 mì trộn bò mĩ 45k\n1 cơm thố xá xíu 40k\nShip 10k\nsđt:0900000001' },
    { sender: 'CTV Mẫu', date: '2026-11-03', time: '10:05', text: 'ok anh' },
    { sender: 'Người lạ', date: '2026-11-03', time: '10:06', text: '1 đùi gà 33k\nShip 15k\n0900000002' },
  ];
  samples.forEach((m, i) => { m.key = 'mau' + i; });
  const results = classifyMessages_(samples, new Map([[norm_('CTV Mẫu'), 'CTV Mẫu']]), CONFIG);
  const lines = results.map(r => '• ' + r.result.toUpperCase() + ' – ' + r.sender + (r.reason ? ' – ' + r.reason : ''));
  SpreadsheetApp.getUi().alert('Kết quả chạy thử (không ghi gì vào Sheet)',
    lines.join('\n') + '\n\nKỳ vọng: ORDER, SKIP, REVIEW (thiếu Tên CTV).', SpreadsheetApp.getUi().ButtonSet.OK);
}

/**
 * Quên các tin đã xử lý (tab _DaXuLy) và xóa tab Cần kiểm tra, để gom lại từ đầu.
 * Không đụng tab đơn hàng: anh phải tự xóa đơn cũ ở đó trước, nếu không sẽ bị ghi trùng.
 */
function lamLaiTuDau() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert('Làm lại từ đầu',
    'Xóa lịch sử tin đã xử lý (tab _DaXuLy) và toàn bộ tab Cần kiểm tra?\n\n' +
    'Sau đó, mọi tin gom được sẽ được xử lý lại như mới.\n' +
    '⚠️ Chỉ làm khi anh ĐÃ XÓA các đơn cũ ở tab đơn hàng (cột Ngày, Đơn Hàng, Tên CTV). Nếu không, đơn sẽ bị ghi trùng.',
    ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;

  const aux = ensureAuxSheets_(getSpreadsheet_());
  [aux.processed, aux.review].forEach(sh => {
    const last = sh.getLastRow();
    if (last < 2) return;
    const range = sh.getRange(2, 1, last - 1, sh.getLastColumn());
    range.clearContent();
    range.clearDataValidations(); // bỏ ô tick "Duyệt"
  });
  appendLog_(aux.log, { mode: 'Làm lại từ đầu' });
  ui.alert('Đã xóa lịch sử. Trên Zalo Web, bấm "Xóa bộ nhớ tạm", rồi "▶ Bắt đầu gom" và cuộn lại các đơn cần ghi.');
}

function xemMaBiMat() {
  const token = PropertiesService.getScriptProperties().getProperty(PROP.TOKEN);
  SpreadsheetApp.getUi().alert(token ? 'Mã bí mật:\n' + token : 'Chưa có mã. Chạy "Cài đặt lần đầu" trước.');
}

function taoMaBiMatMoi() {
  const ui = SpreadsheetApp.getUi();
  if (ui.alert('Tạo mã mới? Mã cũ sẽ hết hiệu lực, phải dán mã mới vào userscript.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const token = newToken_();
  PropertiesService.getScriptProperties().setProperty(PROP.TOKEN, token);
  ui.alert('Mã bí mật mới:\n' + token);
}

function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

// ===================== Thông báo qua Bot Zalo =====================
// Dùng API của Zalo Bot Creator (https://bot.zaloplatforms.com/docs). Bot chỉ nhắn riêng cho những người
// đã nhắn bot trước (lấy được chat_id). Lỗi gửi thông báo không bao giờ làm hỏng việc ghi đơn.

/** Nội dung báo sau một lần Ghi: tin cần kiểm tra (luôn báo) và số đơn đã ghi (nếu bật). '' = không cần báo. */
function writeNotice_(summary, eachWrite) {
  const lines = [];
  if (eachWrite && summary.written) {
    lines.push('✅ Đã ghi ' + summary.written + ' đơn mới vào tab "' + summary.mainSheet + '".');
  }
  const reviews = (summary.details || []).filter(d => d.result === 'review');
  if (reviews.length) {
    lines.push('⚠️ ' + reviews.length + ' tin cần kiểm tra (xem tab ' + CONFIG.REVIEW_SHEET + '):');
    reviews.slice(0, BOT.MAX_REVIEW_LINES).forEach(r => {
      lines.push('• ' + (r.sender || '(không rõ người gửi)') + (r.time ? ' lúc ' + r.time : '') + ': ' + r.reason);
    });
    if (reviews.length > BOT.MAX_REVIEW_LINES) lines.push('… và ' + (reviews.length - BOT.MAX_REVIEW_LINES) + ' tin nữa.');
  }
  return lines.join('\n');
}

/** 1234567 → "1.234.567đ". */
function formatVnd_(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + 'đ';
}

/**
 * Tin tổng kết (ngày hoặc tuần). orders: [{ ctv, total, ck }]; pending: số tin còn chờ ở tab Cần kiểm tra;
 * hasMoney: Sheet có cột Tổng tiền hàng / Chiết khấu (CTV) không.
 */
function summaryText_(title, orders, pending, hasMoney) {
  const lines = ['📋 ' + title];
  const money = (total, ck) => hasMoney ? ' – ' + formatVnd_(total) + ' – CK ' + formatVnd_(ck) : '';
  if (!orders.length) {
    lines.push('Chưa có đơn nào được ghi.');
  } else {
    const sum = orderSums_(orders);
    lines.push('Tổng: ' + orders.length + ' đơn' + (hasMoney ? ' – ' + formatVnd_(sum.total) + ' – CK CTV ' + formatVnd_(sum.ck) : ''));
    ctvTotals_(orders, hasMoney).forEach(([name, g]) => lines.push('• ' + name + ': ' + g.n + ' đơn' + money(g.total, g.ck)));
  }
  lines.push(pendingText_(pending));
  return lines.join('\n');
}

function pendingText_(pending) {
  return pending ? '⚠️ Còn ' + pending + ' tin chờ duyệt ở tab ' + CONFIG.REVIEW_SHEET + '.' : '✓ Không còn tin nào chờ duyệt.';
}

/** Tổng tiền hàng và chiết khấu của danh sách đơn. */
function orderSums_(orders) {
  return orders.reduce((a, o) => ({ total: a.total + (o.total || 0), ck: a.ck + (o.ck || 0) }), { total: 0, ck: 0 });
}

/** [[tên, { n, total, ck }]] theo từng CTV, xếp theo tiền hàng (hoặc số đơn). Đơn chưa có Tên CTV gom chung một dòng. */
function ctvTotals_(orders, hasMoney) {
  const by = new Map();
  orders.forEach(o => {
    const name = String(o.ctv || '').trim() || '(chưa có Tên CTV)';
    const g = by.get(name) || { n: 0, total: 0, ck: 0 };
    g.n++; g.total += o.total || 0; g.ck += o.ck || 0;
    by.set(name, g);
  });
  return Array.from(by).sort((a, b) => (hasMoney ? b[1].total - a[1].total : 0) || b[1].n - a[1].n || a[0].localeCompare(b[0]));
}

/**
 * Tin gửi vào nhóm CTV: chỉ số đơn và chiết khấu CTV của từng người (không có tiền hàng), xếp theo chiết khấu,
 * 3 người đầu có huy chương.
 */
function groupSummaryText_(title, orders, hasMoney, exclude) {
  const skip = new Set((exclude || []).map(ctvKey_));
  orders = orders.filter(o => !skip.has(ctvKey_(o.ctv)));
  const lines = ['📣 ' + title];
  if (!orders.length) return lines.concat('Chưa có đơn nào.').join('\n');
  lines.push('Tổng: ' + orders.length + ' đơn');
  const medals = ['🥇', '🥈', '🥉'];
  ckByCtv_(orders, hasMoney).forEach(([name, g], i) =>
    lines.push((medals[i] || '•') + ' ' + name + ': ' + g.n + ' đơn' + (hasMoney ? ' – ' + formatVnd_(g.ck) : '')));
  return lines.join('\n');
}

/** Số liệu các CTV không gửi nhóm, để anh gửi riêng (chỉ hiện trong bản xem trước). '' nếu không có ai. */
function excludedText_(orders, hasMoney, exclude) {
  const skip = new Set((exclude || []).map(ctvKey_));
  const rows = ckByCtv_(orders.filter(o => skip.has(ctvKey_(o.ctv))), hasMoney);
  if (!rows.length) return '';
  return ['🙈 Không có trong tin nhóm (anh gửi riêng):']
    .concat(rows.map(([name, g]) => '• ' + name + ': ' + g.n + ' đơn' + (hasMoney ? ' – ' + formatVnd_(g.ck) : ''))).join('\n');
}

/**
 * Chọn 1 CTV theo tên gõ (bỏ dấu, gõ một phần được). Thứ tự ưu tiên: trùng cả tên → trùng nguyên chữ → chứa chuỗi.
 * Trả về { name } | { many: [tên...] } | { none: true }.
 */
function pickCtv_(names, query) {
  const q = ctvKey_(query);
  if (!q) return { none: true };
  const byKey = new Map();
  names.forEach(n => { n = String(n || '').trim(); if (ctvKey_(n) && !byKey.has(ctvKey_(n))) byKey.set(ctvKey_(n), n); });
  const uniq = Array.from(byKey.values());
  const words = s => foldVi_(s).split(/[^a-z0-9]+/).filter(Boolean);
  const qWords = words(query);
  const tiers = [
    n => ctvKey_(n) === q,
    n => { const w = words(n); return qWords.length > 0 && qWords.every(x => w.includes(x)); },
    n => ctvKey_(n).includes(q),
  ];
  for (const test of tiers) {
    const hit = uniq.filter(test);
    if (hit.length === 1) return { name: hit[0] };
    if (hit.length > 1) return { many: hit.sort((a, b) => a.localeCompare(b)) };
  }
  return { none: true };
}

/** Tin khi CTV không có đơn trong khoảng đang xem. known: tên CTV tìm thấy ở các ngày khác trong tab đơn hàng ('' nếu không). */
function ctvMissingText_(query, known, label, period) {
  if (!known) return 'Không thấy CTV nào tên "' + query + '" trong tab đơn hàng.';
  const prev = period.kind === 'week' && period.n === 0 ? 'tuần trước' : period.kind === 'day' && period.n === 0 ? 'hôm qua' : '';
  return '👤 ' + known + ' chưa có đơn nào trong ' + label + '.' +
    (prev ? '\nXem ' + prev + ': nhắn "ctv ' + query + ' ' + prev + '".' : '');
}

/** Tin xem riêng 1 CTV: tổng, rồi (perDay) chia theo ngày cũ → mới. orders: đơn của CTV đó [{ date, total, ck }]. */
function ctvDetailText_(name, label, orders, hasMoney, perDay) {
  const money = (total, ck) => hasMoney ? ' – ' + formatVnd_(total) + ' – CK ' + formatVnd_(ck) : '';
  const sum = list => list.reduce((a, o) => ({ total: a.total + (o.total || 0), ck: a.ck + (o.ck || 0) }), { total: 0, ck: 0 });
  const lines = ['👤 ' + name + ' – ' + label];
  if (!orders.length) return lines.concat('Chưa có đơn nào.').join('\n');
  const all = sum(orders);
  lines.push('Tổng: ' + orders.length + ' đơn' + money(all.total, all.ck));
  const byDay = new Map();
  orders.forEach(o => byDay.set(o.date, (byDay.get(o.date) || []).concat(o)));
  if (!perDay) return lines.join('\n');
  lines.push('');
  const dow = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  Array.from(byDay.keys()).sort((a, b) => (a || '9').localeCompare(b || '9')).forEach(d => {
    const list = byDay.get(d);
    const s = sum(list);
    const head = d ? dow[new Date(d + 'T00:00:00Z').getUTCDay()] + ' ' + d.slice(8, 10) + '/' + d.slice(5, 7) : '(không có ngày)';
    lines.push(head + ': ' + list.length + ' đơn' + money(s.total, s.ck));
  });
  return lines.join('\n');
}

/** [[tên, { n, ck }]] xếp theo chiết khấu (hoặc số đơn), bỏ đơn chưa có Tên CTV. */
function ckByCtv_(orders, hasMoney) {
  const by = new Map();
  orders.forEach(o => {
    const name = String(o.ctv || '').trim();
    if (!name) return;
    const g = by.get(name) || { n: 0, ck: 0 };
    g.n++; g.ck += o.ck || 0;
    by.set(name, g);
  });
  return Array.from(by).sort((a, b) => (hasMoney ? b[1].ck - a[1].ck : 0) || b[1].n - a[1].n || a[0].localeCompare(b[0]));
}

/** Các dòng bảng gửi nhóm: { count, rows: [{ rank, name, n, ck }] }, đã bỏ CTV gửi riêng, xếp theo chiết khấu. */
function groupTableRows_(orders, hasMoney, exclude) {
  const skip = new Set((exclude || []).map(ctvKey_));
  const kept = orders.filter(o => !skip.has(ctvKey_(o.ctv)));
  const medals = ['🥇', '🥈', '🥉'];
  return {
    count: kept.length,
    rows: ckByCtv_(kept, hasMoney).map(([name, g], i) => ({ rank: medals[i] || String(i + 1), name, n: g.n, ck: g.ck })),
  };
}

const TABLE_STYLE = {
  margin: 20, top: 84, bottom: 20, rowHeight: 30, fontSize: 13, font: 'Arial',
  header: '#1F4E79', headerText: '#FFFFFF', top3: '#FFF4D6', zebra: ['#FFFFFF', '#F2F5F9'], border: '#D0D7E2',
  footer: '#E3EAF4', money: '#157F3D', title: '#1F2937', sub: '#6B7280',
};

/**
 * Chiều cao trang (pt) vừa đủ cho bảng có n dòng dưới dòng tiêu đề cột. rowHeight 30 = chữ 13pt + lề trên dưới cố định
 * của ô Slides (~14pt), nên dòng không tự cao thêm.
 */
function tableHeight_(n) {
  return TABLE_STYLE.top + (n + 1) * TABLE_STYLE.rowHeight + TABLE_STYLE.bottom;
}

function rgb_(hex) {
  const v = parseInt(hex.slice(1), 16);
  return { red: (v >> 16 & 255) / 255, green: (v >> 8 & 255) / 255, blue: (v & 255) / 255 };
}

/**
 * Mô tả bảng ảnh gửi nhóm CTV (#, CTV, Số đơn, Chiết khấu), từ { title, sub, rows: [{ rank, name, n, ck }], hasMoney }.
 * Bảng đã có `head` (vd. bảng tổng kết) thì giữ nguyên.
 */
function tableSpec_(t) {
  if (t.head) return t;
  return {
    title: t.title, sub: t.sub, width: 540,
    head: t.hasMoney ? ['#', 'CTV', 'Số đơn', 'Chiết khấu'] : ['#', 'CTV', 'Số đơn'],
    widths: t.hasMoney ? [40, 0, 72, 104] : [40, 0, 90],
    align: t.hasMoney ? ['CENTER', 'START', 'END', 'END'] : ['CENTER', 'START', 'END'],
    green: t.hasMoney ? [3] : [],
    rows: t.rows.map(r => t.hasMoney ? [r.rank, r.name, String(r.n), formatVnd_(r.ck)] : [r.rank, r.name, String(r.n)]),
    footer: null,
  };
}

/** Bảng ảnh tổng kết gửi riêng cho anh: #, CTV, Số đơn, Tiền hàng, Chiết khấu, dòng Tổng ở cuối; xếp theo tiền hàng. */
function summaryTableSpec_(title, orders, pending, hasMoney) {
  const medals = ['🥇', '🥈', '🥉'];
  const sum = orderSums_(orders);
  return {
    title: '📋 ' + title, sub: pendingText_(pending), width: 620,
    head: hasMoney ? ['#', 'CTV', 'Số đơn', 'Tiền hàng', 'Chiết khấu'] : ['#', 'CTV', 'Số đơn'],
    widths: hasMoney ? [40, 0, 72, 118, 108] : [40, 0, 90],
    align: hasMoney ? ['CENTER', 'START', 'END', 'END', 'END'] : ['CENTER', 'START', 'END'],
    green: hasMoney ? [4] : [],
    rows: ctvTotals_(orders, hasMoney).map(([name, g], i) => [medals[i] || String(i + 1), name, String(g.n)]
      .concat(hasMoney ? [formatVnd_(g.total), formatVnd_(g.ck)] : [])),
    footer: ['', 'Tổng', String(orders.length)].concat(hasMoney ? [formatVnd_(sum.total), formatVnd_(sum.ck)] : []),
  };
}

/**
 * Lệnh Slides API (batchUpdate) vẽ tiêu đề + 1 bảng lên trang pageId theo mô tả spec
 * ({ title, sub, width, head, widths (0 = phần còn lại), align, green, rows, footer }). Hàm thuần, không gọi Google.
 */
function tableRequests_(pageId, spec) {
  const S = TABLE_STYLE;
  const pt = v => ({ magnitude: v, unit: 'PT' });
  const color = hex => ({ opaqueColor: { rgbColor: rgb_(hex) } });
  const inner = spec.width - 2 * S.margin;
  const rest = inner - spec.widths.reduce((a, b) => a + b, 0);
  const widths = spec.widths.map(w => w || rest);
  const reqs = [];
  const textBox = (id, text, y, h, size, bold, hex) => {
    reqs.push({ createShape: { objectId: id, shapeType: 'TEXT_BOX', elementProperties: { pageObjectId: pageId,
      size: { width: pt(inner), height: pt(h) }, transform: { scaleX: 1, scaleY: 1, translateX: S.margin, translateY: y, unit: 'PT' } } } });
    reqs.push({ insertText: { objectId: id, text } });
    reqs.push({ updateTextStyle: { objectId: id, textRange: { type: 'ALL' }, fields: 'bold,fontSize,fontFamily,foregroundColor',
      style: { bold, fontSize: pt(size), fontFamily: S.font, foregroundColor: color(hex) } } });
  };
  textBox('tieuDe', spec.title, 12, 36, 19, true, S.title);
  textBox('phuDe', spec.sub, 46, 26, 13, false, S.sub);

  const data = [spec.head].concat(spec.rows, spec.footer ? [spec.footer] : []);
  const last = data.length - 1;
  const isFooter = r => !!spec.footer && r === last;
  reqs.push({ createTable: { objectId: 'bangCtv', rows: data.length, columns: spec.head.length, elementProperties: { pageObjectId: pageId,
    size: { width: pt(inner), height: pt(data.length * S.rowHeight) },
    transform: { scaleX: 1, scaleY: 1, translateX: S.margin, translateY: S.top, unit: 'PT' } } } });
  widths.forEach((w, i) => reqs.push({ updateTableColumnProperties: { objectId: 'bangCtv', columnIndices: [i],
    tableColumnProperties: { columnWidth: pt(w) }, fields: 'columnWidth' } }));
  reqs.push({ updateTableRowProperties: { objectId: 'bangCtv', rowIndices: data.map((_, i) => i),
    tableRowProperties: { minRowHeight: pt(S.rowHeight) }, fields: 'minRowHeight' } });
  reqs.push({ updateTableBorderProperties: { objectId: 'bangCtv', borderPosition: 'ALL', fields: 'tableBorderFill.solidFill.color,weight',
    tableBorderProperties: { tableBorderFill: { solidFill: { color: { rgbColor: rgb_(S.border) } } }, weight: pt(1) } } });
  data.forEach((row, r) => {
    const top3 = r >= 1 && r <= 3 && !isFooter(r);
    const fill = r === 0 ? S.header : isFooter(r) ? S.footer : top3 ? S.top3 : S.zebra[r % 2];
    reqs.push({ updateTableCellProperties: { objectId: 'bangCtv', tableRange: { location: { rowIndex: r, columnIndex: 0 }, rowSpan: 1, columnSpan: spec.head.length },
      fields: 'tableCellBackgroundFill.solidFill.color,contentAlignment',
      tableCellProperties: { tableCellBackgroundFill: { solidFill: { color: { rgbColor: rgb_(fill) } } }, contentAlignment: 'MIDDLE' } } });
    row.forEach((text, c) => {
      if (!text) return;
      const cell = { rowIndex: r, columnIndex: c };
      reqs.push({ insertText: { objectId: 'bangCtv', cellLocation: cell, text } });
      const green = r > 0 && spec.green.includes(c);
      reqs.push({ updateTextStyle: { objectId: 'bangCtv', cellLocation: cell, textRange: { type: 'ALL' }, fields: 'bold,fontSize,fontFamily,foregroundColor',
        style: { bold: r === 0 || green || isFooter(r) || (top3 && c === 1), fontSize: pt(S.fontSize), fontFamily: S.font,
          foregroundColor: color(r === 0 ? S.headerText : green ? S.money : S.title) } } });
      if (spec.align[c] !== 'START') {
        reqs.push({ updateParagraphStyle: { objectId: 'bangCtv', cellLocation: cell, textRange: { type: 'ALL' },
          style: { alignment: spec.align[c] }, fields: 'alignment' } });
      }
    });
  });
  return reqs;
}

/**
 * Các file XML của một PowerPoint trống, 1 trang khổ widthPt × heightPt (pt): { đường dẫn: nội dung }.
 * Slides API không cho đặt khổ trang, nhưng nhập file PowerPoint vào Drive thì Slides giữ khổ của file. Hàm thuần.
 */
function pptxParts_(widthPt, heightPt) {
  const emu = v => Math.round(v * 12700);
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const CT = 'application/vnd.openxmlformats-officedocument.';
  const rels = list => head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    list.map(([id, type, target]) => '<Relationship Id="' + id + '" Type="' + (type.indexOf('http') === 0 ? type : REL + type) +
      '" Target="' + target + '"/>').join('') + '</Relationships>';
  const tree = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr/></p:spTree></p:cSld>';
  const three = x => x + x + x;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const clr = (name, hex) => '<a:' + name + '><a:srgbClr val="' + hex + '"/></a:' + name + '>';
  const font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
  return {
    '[Content_Types].xml': head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="' + CT + 'presentationml.presentation.main+xml"/>' +
      '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="' + CT + 'presentationml.slideMaster+xml"/>' +
      '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="' + CT + 'presentationml.slideLayout+xml"/>' +
      '<Override PartName="/ppt/slides/slide1.xml" ContentType="' + CT + 'presentationml.slide+xml"/>' +
      '<Override PartName="/ppt/theme/theme1.xml" ContentType="' + CT + 'theme+xml"/>' +
      '</Types>',
    '_rels/.rels': rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': head + '<p:presentation ' + NS + '>' +
      '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
      '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>' +
      '<p:sldSz cx="' + emu(widthPt) + '" cy="' + emu(heightPt) + '"/><p:notesSz cx="6858000" cy="9144000"/>' +
      '</p:presentation>',
    'ppt/_rels/presentation.xml.rels': rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'theme', 'theme/theme1.xml']]),
    'ppt/slideMasters/slideMaster1.xml': head + '<p:sldMaster ' + NS + '>' + tree +
      '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" ' +
      'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
      '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['rId2', 'theme', '../theme/theme1.xml']]),
    'ppt/slideLayouts/slideLayout1.xml': head + '<p:sldLayout ' + NS + ' type="blank" preserve="1">' +
      tree.replace('<p:cSld>', '<p:cSld name="Blank">') + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>',
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slides/slide1.xml': head + '<p:sld ' + NS + '>' + tree + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>',
    'ppt/slides/_rels/slide1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]),
    'ppt/theme/theme1.xml': head + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Bang">' +
      '<a:themeElements><a:clrScheme name="Bang">' + clr('dk1', '000000') + clr('lt1', 'FFFFFF') + clr('dk2', '1F2937') +
      clr('lt2', 'F2F5F9') + clr('accent1', '1F4E79') + clr('accent2', '157F3D') + clr('accent3', 'FFF4D6') +
      clr('accent4', 'D0D7E2') + clr('accent5', '6B7280') + clr('accent6', '9CA3AF') + clr('hlink', '1F4E79') +
      clr('folHlink', '6B7280') + '</a:clrScheme>' +
      '<a:fontScheme name="Bang"><a:majorFont>' + font + '</a:majorFont><a:minorFont>' + font + '</a:minorFont></a:fontScheme>' +
      '<a:fmtScheme name="Bang"><a:fillStyleLst>' + three(solid) + '</a:fillStyleLst>' +
      '<a:lnStyleLst>' + three('<a:ln w="6350">' + solid + '</a:ln>') + '</a:lnStyleLst>' +
      '<a:effectStyleLst>' + three('<a:effectStyle><a:effectLst/></a:effectStyle>') + '</a:effectStyleLst>' +
      '<a:bgFillStyleLst>' + three(solid) + '</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>',
  };
}

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** Khóa so tên CTV: bỏ dấu, hoa/thường, emoji, dấu cách, gạch ("Hoa❤️" = "hoa", "Bảo-Khánh Linh" = "baokhanhlinh"). */
function ctvKey_(name) {
  return foldVi_(name).replace(/[^a-z0-9]+/g, '');
}

/** 7 ngày (yyyy-MM-dd) từ thứ 2 đến Chủ nhật của tuần chứa ngày `day` (yyyy-MM-dd). */
function weekDays_(day) {
  const [y, m, d] = day.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const monday = t - ((new Date(t).getUTCDay() + 6) % 7) * 86400000;
  return Array.from({ length: 7 }, (_, i) => new Date(monday + i * 86400000).toISOString().slice(0, 10));
}

/** Bỏ dấu tiếng Việt, chữ thường. */
function foldVi_(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
}

/** Chuẩn hóa để tìm: bỏ dấu, nối số bị tách bởi dấu cách/chấm/gạch, +84 → 0. */
function searchKey_(s) {
  return foldVi_(s).replace(/(\d)[ .\-]+(?=\d)/g, '$1').replace(/\+?84(\d{9})(?!\d)/g, '0$1').replace(/\s+/g, ' ');
}

/** Tìm trong danh sách đơn [{ text, ... }], trả về các đơn khớp, mới nhất (cuối danh sách) trước. */
function searchOrders_(orders, query) {
  const q = searchKey_(query).trim();
  if (q.length < 3) return [];
  return orders.filter(o => searchKey_(o.text).includes(q)).reverse();
}

function searchText_(query, matches, hasMoney) {
  if (searchKey_(query).trim().length < 3) return 'Gõ ít nhất 3 ký tự để tìm, ví dụ "tìm 0912345678" hoặc "tìm phenika".';
  if (!matches.length) return '🔎 Không thấy đơn nào có "' + query + '" trong tab đơn hàng tuần này.';
  const lines = ['🔎 "' + query + '": ' + matches.length + ' đơn' + (matches.length > BOT.SEARCH_MAX ? ', hiện ' + BOT.SEARCH_MAX + ' đơn mới nhất' : '')];
  matches.slice(0, BOT.SEARCH_MAX).forEach((o, i) => {
    const head = [o.code, o.dateLabel, o.ctv || '(chưa có Tên CTV)', o.review ? 'đang ở tab ' + CONFIG.REVIEW_SHEET : hasMoney ? formatVnd_(o.total) : '']
      .filter(Boolean).join(' – ');
    const text = o.text.length > 300 ? o.text.slice(0, 300) + '…' : o.text;
    lines.push('', (i + 1) + ') ' + head, text);
  });
  return lines.join('\n');
}

/** Tin nhắc ghi đơn lúc cuối ngày; '' = không cần nhắc. lastLabel: giờ lần Ghi cuối hôm nay ('' nếu hôm nay chưa ghi). */
function reminderText_(lastLabel, minutesAgo) {
  if (lastLabel && minutesAgo < BOT.REMIND_IF_IDLE_MINUTES) return '';
  return lastLabel
    ? '⏰ Lần ghi đơn cuối hôm nay lúc ' + lastLabel + '. Anh mở Zalo Web gom và ghi nốt đơn cuối ngày nhé.'
    : '⏰ Hôm nay chưa có lần ghi đơn nào vào Sheet. Nếu hôm nay có đơn, anh mở Zalo Web gom và ghi nhé.';
}

/** Cắt tin dài thành nhiều tin ≤ max ký tự, ưu tiên cắt ở chỗ xuống dòng. */
function splitText_(text, max) {
  const parts = [];
  let cur = '';
  String(text).split('\n').forEach(line => {
    while (line.length > max) {
      if (cur) { parts.push(cur); cur = ''; }
      parts.push(line.slice(0, max));
      line = line.slice(max);
    }
    const next = cur ? cur + '\n' + line : line;
    if (next.length > max) { parts.push(cur); cur = line; } else { cur = next; }
  });
  if (cur) parts.push(cur);
  return parts;
}

/** Gọi API Bot Zalo, trả về `result`; lỗi thì ném Error có .code (vd. 401 sai token, 408 hết giờ chờ tin, 429 hết hạn mức). */
function zaloCall_(token, method, payload) {
  let res;
  // Lỗi mạng giữa Google và Zalo (vd. "Địa chỉ không khả dụng") thường chỉ chập chờn: thử lại tối đa 3 lần.
  for (let attempt = 1; !res; attempt++) {
    try {
      // Có tệp (ảnh) thì gửi dạng multipart/form-data, còn lại gửi JSON.
      const hasFile = Object.keys(payload || {}).some(k => payload[k] && typeof payload[k].getBytes === 'function');
      res = UrlFetchApp.fetch(BOT.API + token + '/' + method, hasFile
        ? { method: 'post', payload: payload, muteHttpExceptions: true }
        : { method: 'post', contentType: 'application/json', payload: JSON.stringify(payload || {}), muteHttpExceptions: true });
    } catch (err) {
      // Thông báo lỗi của UrlFetchApp có cả URL, tức là có Bot Token: che đi trước khi hiện hay ghi lại.
      const safe = new Error('Không kết nối được tới Zalo: ' + maskToken_(String(err && err.message || err)));
      if (attempt >= 3) throw safe;
      Utilities.sleep(1000 * attempt);
    }
  }
  let body = {};
  try { body = JSON.parse(res.getContentText()); } catch (ignored) { /* không phải JSON */ }
  if (body.ok) {
    if (/^send(Message|Photo|File|Sticker|Voice)$/.test(method)) countBotSend_(method);
    return body.result;
  }
  const err = new Error((body.description || 'HTTP ' + res.getResponseCode()) + ' (mã ' + (body.error_code || res.getResponseCode()) + ')');
  err.code = body.error_code || res.getResponseCode();
  throw err;
}

// ----- Đếm tin bot gửi -----

/** Việc đang làm, để đếm tin theo mục (mỗi lần chạy script là một tiến trình riêng nên biến này không lẫn). */
let botPurpose_ = 'Khác';

const BOT_SEND_TYPES = { sendMessage: 'chữ', sendPhoto: 'ảnh', sendFile: 'file', sendSticker: 'sticker', sendVoice: 'ghi âm' };

function monthKey_(d) {
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM');
}

/**
 * Cộng 1 tin vào bảng đếm { month, since, total, purpose: {mục: n}, type: {loại: n}, hist: {tháng: tổng} }.
 * Sang tháng mới thì tháng cũ chuyển vào hist (giữ 6 tháng). today: 'dd/MM/yyyy' lần đầu đếm. Hàm thuần.
 */
function usageAdd_(u, month, purpose, type, today) {
  u = u && typeof u === 'object' ? JSON.parse(JSON.stringify(u)) : null;
  if (!u || u.month !== month) {
    const hist = Object.assign({}, u && u.hist);
    if (u && u.month) hist[u.month] = u.total || 0;
    Object.keys(hist).sort().reverse().slice(6).forEach(k => delete hist[k]);
    u = { month, since: u ? '' : today, total: 0, purpose: {}, type: {}, hist };
  }
  u.total++;
  u.purpose[purpose] = (u.purpose[purpose] || 0) + 1;
  u.type[type] = (u.type[type] || 0) + 1;
  return u;
}

/** Tin trả lời lệnh "hạn mức". Hàm thuần. */
function usageText_(u, month) {
  const label = m => m.slice(5, 7) + '/' + m.slice(0, 4);
  const lines = [];
  const cur = u && u.month === month ? u : null;
  lines.push('📊 Tin bot đã gửi tháng ' + label(month) + ': ' + (cur ? cur.total : 0));
  if (cur && cur.since) lines.push('(bắt đầu đếm từ ' + cur.since + ')');
  if (cur) {
    Object.keys(cur.purpose).sort((a, b) => cur.purpose[b] - cur.purpose[a] || a.localeCompare(b))
      .forEach(k => lines.push('• ' + k + ': ' + cur.purpose[k]));
    lines.push('Loại: ' + Object.keys(cur.type).sort((a, b) => cur.type[b] - cur.type[a]).map(k => cur.type[k] + ' ' + k).join(', '));
  }
  const hist = Object.assign({}, u && u.hist);
  if (u && u.month !== month && u.month) hist[u.month] = u.total || 0;
  const months = Object.keys(hist).sort().reverse();
  if (months.length) lines.push('Các tháng trước: ' + months.map(m => label(m) + ': ' + hist[m]).join(', '));
  lines.push('Hạn mức mỗi tháng xem ở Zalo Bot Creator. Hết hạn mức thì Zalo báo lỗi mã 429.');
  return lines.join('\n');
}

function botUsage_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(PROP.BOT_USAGE) || 'null'); } catch (e) { return null; }
}

/** Ghi thêm 1 tin đã gửi. Không bao giờ làm hỏng việc gửi tin. */
function countBotSend_(method) {
  try {
    const now = new Date();
    const u = usageAdd_(botUsage_(), monthKey_(now), botPurpose_, BOT_SEND_TYPES[method] || method,
      Utilities.formatDate(now, Session.getScriptTimeZone(), 'dd/MM/yyyy'));
    PropertiesService.getScriptProperties().setProperty(PROP.BOT_USAGE, JSON.stringify(u));
  } catch (err) {
    console.error('Không đếm được tin: ' + err);
  }
}

// ----- Người nhận -----

/** Bỏ người nhận theo số thứ tự anh gõ ("2", "1,3"). Trả về { kept, removed, bad }. Hàm thuần. */
function removeChats_(chats, input) {
  const picks = String(input || '').split(/[\s,;.]+/).filter(Boolean);
  const bad = picks.filter(x => !/^\d+$/.test(x) || Number(x) < 1 || Number(x) > chats.length);
  const idx = new Set(picks.filter(x => bad.indexOf(x) < 0).map(x => Number(x) - 1));
  return { kept: chats.filter((_, i) => !idx.has(i)), removed: chats.filter((_, i) => idx.has(i)), bad };
}

/** Tên người nhận để hiện: tên Zalo + 4 ký tự cuối mã (phân biệt người trùng tên). */
function chatLabel_(c) {
  return (c.name || '(không tên)') + ' (…' + String(c.id).slice(-4) + ')';
}

function boNguoiNhan() {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const chats = botChats_();
  if (!chats.length) { ui.alert('Bot chưa có người nhận nào.'); return; }
  const asked = ui.prompt('Bỏ người nhận',
    'Người nhận hiện có:\n' + chats.map((c, i) => (i + 1) + '. ' + chatLabel_(c)).join('\n') +
    '\n\nGõ số thứ tự người cần bỏ (nhiều người thì cách nhau dấu phẩy, ví dụ: 2 hoặc 1,3):', ui.ButtonSet.OK_CANCEL);
  if (asked.getSelectedButton() !== ui.Button.OK) return;
  const r = removeChats_(chats, asked.getResponseText());
  if (r.bad.length || !r.removed.length) {
    ui.alert('Không hiểu "' + asked.getResponseText() + '". Chỉ gõ số thứ tự từ 1 đến ' + chats.length + '.');
    return;
  }
  const warn = r.kept.length ? '' : '\n\nBỏ hết thì bot không gửi cho ai nữa (vẫn giữ token và nhóm CTV). Thêm lại ở mục "Cài bot / thêm người nhận".';
  if (ui.alert('Bỏ ' + r.removed.map(chatLabel_).join(', ') + '?' + warn, ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  props.setProperty(PROP.BOT_CHATS, JSON.stringify(r.kept));
  ui.alert('Đã bỏ: ' + r.removed.map(chatLabel_).join(', ') +
    '\nNgười nhận còn lại: ' + (r.kept.length ? r.kept.map(chatLabel_).join(', ') : 'không còn ai') +
    '\n\nNgười đã bỏ nhắn bot thì bot không trả lời nữa.');
}

function botChats_() {
  try {
    const list = JSON.parse(PropertiesService.getScriptProperties().getProperty(PROP.BOT_CHATS) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (ignored) {
    return [];
  }
}

/** Gửi cho mọi người nhận. Trả về danh sách lỗi (rỗng = gửi được hết). */
function sendToAll_(text) {
  const token = PropertiesService.getScriptProperties().getProperty(PROP.BOT_TOKEN);
  const chats = botChats_();
  if (!token || !chats.length) return ['Chưa cài bot hoặc chưa có người nhận (menu Đơn Zalo → Bot Zalo → Cài bot).'];
  const errors = [];
  chats.forEach(c => {
    try {
      splitText_(text, BOT.MAX_TEXT).forEach(part => zaloCall_(token, 'sendMessage', { chat_id: c.id, text: part }));
    } catch (err) {
      errors.push((c.name || c.id) + ': ' + err.message);
    }
  });
  return errors;
}

/** Gửi thông báo mà không bao giờ ném lỗi (chưa cài bot thì bỏ qua). */
function notifyZalo_(text) {
  try {
    if (!PropertiesService.getScriptProperties().getProperty(PROP.BOT_TOKEN)) return;
    const errors = sendToAll_(text);
    if (errors.length) console.error('Gửi Bot Zalo lỗi: ' + errors.join(' | '));
  } catch (err) {
    console.error('Gửi Bot Zalo lỗi: ' + err);
  }
}

/** Đếm các dòng ở tab Cần kiểm tra chưa được chuyển (cột Trạng thái còn trống). */
function countPendingReviews_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const data = sheet.getRange(2, 1, last - 1, REVIEW_HEADERS.length).getValues();
  const order = REVIEW_HEADERS.indexOf('Đơn Hàng');
  const status = REVIEW_HEADERS.indexOf('Trạng thái');
  return data.filter(r => String(r[order]).trim() && !String(r[status]).trim()).length;
}

function moneyValue_(v) {
  return typeof v === 'number' ? v : Number(String(v || '').replace(/[^\d-]/g, '')) || 0;
}

/**
 * Đọc mọi đơn ở tab đơn hàng: [{ date (yyyy-MM-dd), dateLabel, ctv, text, total, ck, code }].
 * Tiền lấy từ cột công thức "Tổng tiền hàng" và "Chiết khấu (CTV)" (không có cột thì hasMoney = false).
 */
function readOrders_(ss) {
  const tz = Session.getScriptTimeZone();
  const main = getMainSheet_(ss);
  const h = findHeaders_(main);
  const first = h.headerRow + 1;
  const n = findNextEmptyRow_(main, h) - first;
  const header = main.getRange(h.headerRow, 1, 1, main.getLastColumn()).getDisplayValues()[0].map(norm_);
  const col = name => header.indexOf(norm_(name));
  const cTotal = col('Tổng tiền hàng');
  const cCk = col('Chiết khấu (CTV)');
  const cCode = header.findIndex(x => x.startsWith('mã đơn'));
  const hasMoney = cTotal >= 0 && cCk >= 0;
  if (n <= 0) return { orders: [], hasMoney };
  const values = main.getRange(first, 1, n, main.getLastColumn()).getValues();
  const display = main.getRange(first, h.ctv, n, 1).getDisplayValues();
  const orders = [];
  values.forEach((r, i) => {
    const d = r[h.date - 1];
    if (!(d instanceof Date) && !String(r[h.order - 1]).trim()) return;
    orders.push({
      date: d instanceof Date ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : '',
      dateLabel: d instanceof Date ? Utilities.formatDate(d, tz, 'dd/MM') : '',
      ctv: display[i][0],
      text: String(r[h.order - 1]),
      total: hasMoney ? moneyValue_(r[cTotal]) : 0,
      ck: hasMoney ? moneyValue_(r[cCk]) : 0,
      code: cCode >= 0 ? String(r[cCode]) : '',
    });
  });
  return { orders, hasMoney };
}

/**
 * Đơn của một ngày (kind 'day', n ngày trước) hoặc một tuần thứ 2–Chủ nhật (kind 'week', n tuần trước).
 * Trả về { label: 'ngày 13/12/2026' | 'tuần 07/12 – 13/12/2026', orders, all (mọi đơn trong tab), pending, hasMoney }.
 */
function periodOrders_(kind, n) {
  const ss = getSpreadsheet_();
  const tz = Session.getScriptTimeZone();
  const data = readOrders_(ss);
  const pending = countPendingReviews_(ensureAuxSheets_(ss).review);
  if (kind === 'week') {
    const days = weekDays_(Utilities.formatDate(new Date(Date.now() - (n || 0) * 7 * 86400000), tz, 'yyyy-MM-dd'));
    const label = d => d.slice(8, 10) + '/' + d.slice(5, 7);
    return { label: 'tuần ' + label(days[0]) + ' – ' + label(days[6]) + '/' + days[6].slice(0, 4),
      orders: data.orders.filter(o => days.includes(o.date)), all: data.orders, pending, hasMoney: data.hasMoney };
  }
  const day = new Date(Date.now() - (n || 0) * 86400000);
  const key = Utilities.formatDate(day, tz, 'yyyy-MM-dd');
  return { label: 'ngày ' + Utilities.formatDate(day, tz, 'dd/MM/yyyy'),
    orders: data.orders.filter(o => o.date === key), all: data.orders, pending, hasMoney: data.hasMoney };
}

/** Số liệu tổng kết: kind 'day' (n ngày trước) hoặc 'week' (n tuần trước, thứ 2–Chủ nhật), kèm tiêu đề. */
function summaryPeriod_(kind, n) {
  const p = periodOrders_(kind, n);
  p.title = (kind === 'week' ? 'Đối soát ' : 'Tổng kết đơn ') + p.label;
  return p;
}

/**
 * Gửi tổng kết p (từ summaryPeriod_) cho các chat: ảnh bảng (tiêu đề trong chú thích), vẽ ảnh lỗi hoặc chưa có đơn
 * thì gửi dạng chữ. Trả về danh sách lỗi gửi (rỗng = gửi được hết).
 */
function deliverSummary_(p, chatIds) {
  const token = PropertiesService.getScriptProperties().getProperty(PROP.BOT_TOKEN);
  let photo = null;
  let note = '';
  if (p.orders.length) {
    try {
      photo = renderTableImage_(summaryTableSpec_(p.title, p.orders, p.pending, p.hasMoney));
    } catch (err) {
      note = '⚠️ Không vẽ được ảnh bảng (' + err.message + '), gửi dạng chữ.\n\n';
    }
  }
  const text = note + summaryText_(p.title, p.orders, p.pending, p.hasMoney);
  const errors = [];
  chatIds.forEach(id => {
    try {
      if (photo) zaloCall_(token, 'sendPhoto', { chat_id: id, photo, caption: '📋 ' + p.title });
      else splitText_(text, BOT.MAX_TEXT).forEach(part => zaloCall_(token, 'sendMessage', { chat_id: id, text: part }));
    } catch (err) {
      errors.push(id + ': ' + err.message);
    }
  });
  return errors;
}

/** Trả lời "hôm nay", "tuần trước"...: gửi ảnh bảng cho chatId. '' = đã gửi; gửi ảnh lỗi thì trả chữ để bot gửi. */
function replySummary_(kind, n, chatId) {
  const p = summaryPeriod_(kind, n);
  const errors = deliverSummary_(p, [chatId]);
  return errors.length ? '⚠️ Gửi ảnh lỗi: ' + errors[0].replace(/^[^:]*: /, '') + '\n\n' + summaryText_(p.title, p.orders, p.pending, p.hasMoney) : '';
}

/** Gửi tổng kết cho mọi người nhận. Trả về danh sách lỗi (rỗng = gửi được hết). */
function sendSummaryToAll_(kind, n) {
  const props = PropertiesService.getScriptProperties();
  const chats = botChats_();
  if (!props.getProperty(PROP.BOT_TOKEN) || !chats.length) return ['Chưa cài bot hoặc chưa có người nhận (menu Đơn Zalo → Bot Zalo → Cài bot).'];
  let p;
  try {
    p = summaryPeriod_(kind, n);
  } catch (err) {
    return sendToAll_('❌ Không làm được tổng kết đơn:\n' + err.message);
  }
  const names = new Map(chats.map(c => [String(c.id), c.name || c.id]));
  return deliverSummary_(p, chats.map(c => String(c.id))).map(e => e.replace(/^([^:]*)/, id => names.get(id) || id));
}

const CHECK_SHEET = 'Check Đơn CTV';

/** Tên file PDF gửi Zalo: bỏ ký tự không dùng được trong tên file. */
function checkFileName_(name) {
  return 'Check đơn - ' + String(name).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() + '.pdf';
}

/**
 * Gửi file PDF tab Check Đơn CTV của 1 CTV cho chatId: tạm đổi ô B1 (ô chọn CTV) sang CTV đó, xuất PDF,
 * rồi đổi B1 về như cũ. Trả về chữ để bot trả lời ('' nếu đã gửi file).
 */
function sendCheckPdf_(query, chatId) {
  if (!query) return CHECK_HELP;
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(CHECK_SHEET);
  if (!sheet) return 'Không thấy tab "' + CHECK_SHEET + '" trong Sheet.';
  const pick = pickCtv_(readOrders_(ss).orders.map(o => o.ctv), query);
  if (pick.many) {
    return 'Có ' + pick.many.length + ' CTV khớp "' + query + '":\n' + pick.many.slice(0, 20).map(n => '• ' + n).join('\n') +
      '\nAnh gõ rõ tên hơn, ví dụ "check đơn ctv: ' + pick.many[0] + '".';
  }
  if (pick.none) return 'Không thấy CTV nào tên "' + query + '" trong tab đơn hàng.';

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return 'Sheet đang bận (đang ghi đơn), anh nhắn lại sau ít phút nhé.';
  let pdf;
  let summary;
  const cell = sheet.getRange('B1');
  const before = cell.getValue();
  try {
    cell.setValue(pick.name);
    SpreadsheetApp.flush();
    const orders = sheet.getRange(2, 2, Math.max(1, sheet.getLastRow() - 1), 1).getValues()
      .filter(r => String(r[0]).trim() && String(r[0]) !== 'Không có đơn hàng').length;
    if (!orders) return '👤 ' + pick.name + ': không có đơn nào trong tab đơn hàng.';
    const total = moneyValue_(sheet.getRange('F3').getValue());
    const ck = moneyValue_(sheet.getRange('G3').getValue());
    summary = '📄 Check đơn ' + pick.name + ': ' + orders + ' đơn – tiền hàng ' + formatVnd_(total) + ' – CK ' + formatVnd_(ck) +
      '\n(mọi đơn của CTV này đang có trong tab đơn hàng)';
    // Xuất đúng vùng A1:G (bảng đơn + ô tổng), khổ A4 dọc, vừa chiều ngang, lặp dòng tiêu đề mỗi trang.
    const url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=pdf&gid=' + sheet.getSheetId() +
      '&r1=0&c1=0&r2=' + (orders + 1) + '&c2=7&size=A4&portrait=true&fitw=true&gridlines=false&printtitle=false' +
      '&sheetnames=false&pagenum=CENTER&fzr=true&top_margin=0.5&bottom_margin=0.5&left_margin=0.4&right_margin=0.4';
    const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return '❌ Không xuất được PDF (HTTP ' + res.getResponseCode() + ').\n' + summary;
    pdf = res.getBlob().setName(checkFileName_(pick.name)).setContentType('application/pdf');
  } finally {
    try { cell.setValue(before); SpreadsheetApp.flush(); } catch (err) { console.error('Không đổi lại được ô B1: ' + err); }
    lock.releaseLock();
  }
  try {
    zaloCall_(PropertiesService.getScriptProperties().getProperty(PROP.BOT_TOKEN), 'sendFile',
      { chat_id: chatId, file: pdf, file_name: pdf.getName(), caption: summary });
  } catch (err) {
    return '❌ Không gửi được file PDF: ' + err.message + '\n' + summary;
  }
  return '';
}

/** Tìm đơn ở tab đơn hàng và các tin còn chờ ở tab Cần kiểm tra. */
function buildSearch_(query) {
  const ss = getSpreadsheet_();
  const tz = Session.getScriptTimeZone();
  const data = readOrders_(ss);
  const review = ensureAuxSheets_(ss).review;
  const pendingRows = [];
  if (review.getLastRow() >= 2) {
    const col = name => REVIEW_HEADERS.indexOf(name);
    review.getRange(2, 1, review.getLastRow() - 1, REVIEW_HEADERS.length).getValues().forEach(r => {
      if (!String(r[col('Đơn Hàng')]).trim() || String(r[col('Trạng thái')]).trim()) return;
      const d = r[col('Ngày')];
      pendingRows.push({ text: String(r[col('Đơn Hàng')]), ctv: String(r[col('Tên CTV')] || r[col('Tên Zalo')]),
        dateLabel: d instanceof Date ? Utilities.formatDate(d, tz, 'dd/MM') : '', review: true });
    });
  }
  return searchText_(query, searchOrders_(pendingRows.concat(data.orders), query), data.hasMoney);
}

/** Thời điểm lần Ghi (hoặc duyệt tay) thành công gần nhất, theo tab Nhật ký; null nếu không thấy. */
function lastWriteAt_(logSheet) {
  const last = logSheet.getLastRow();
  if (last < 2) return null;
  const n = Math.min(500, last - 1);
  const rows = logSheet.getRange(last - n + 1, 1, n, 9).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    const [at, mode] = rows[i];
    if ((mode === 'Ghi' || mode === 'Duyệt tay') && at instanceof Date && !String(rows[i][8]).startsWith('LỖI')) return at;
  }
  return null;
}

/** Chạy tự động lúc khoảng 23h30: nhắc nếu đã lâu chưa ghi đơn. */
function nhacGhiDon() {
  botPurpose_ = 'Nhắc ghi đơn 23h30';
  const tz = Session.getScriptTimeZone();
  const now = new Date();
  const last = lastWriteAt_(ensureAuxSheets_(getSpreadsheet_()).log);
  const today = last && Utilities.formatDate(last, tz, 'yyyy-MM-dd') === Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const text = reminderText_(today ? Utilities.formatDate(last, tz, 'HH:mm') : '', today ? (now - last) / 60000 : Infinity);
  if (text) notifyZalo_(text);
}

/** Chạy tự động mỗi tối (trigger tạo khi cài bot). */
function guiTongKetNgay() {
  botPurpose_ = 'Tổng kết 2h sáng';
  try { ensureBotTriggers_(); } catch (err) { console.error(err); } // tự sửa lịch cho bản cài trước đây
  // Chạy lúc rạng sáng thì tổng kết ngày hôm trước (đã trọn ngày).
  const hour = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'H'));
  const errors = sendSummaryToAll_('day', hour < 12 ? 1 : 0);
  if (errors.length) throw new Error('Gửi tổng kết qua Bot Zalo lỗi: ' + errors.join(' | '));
}

/**
 * Google có thể chạy script với quyền cũ mà không hỏi thêm quyền mới (gọi ra ngoài, chạy theo lịch).
 * Gọi hàm này đầu mỗi mục menu Bot Zalo: thiếu quyền nào thì Google hiện hộp xin quyền.
 */
function requireBotScopes_() {
  if (ScriptApp.requireAllScopes) ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
}

function guiTongKetTuMenu() {
  botPurpose_ = 'Gửi tổng kết từ menu';
  requireBotScopes_();
  const ui = SpreadsheetApp.getUi();
  ensureBotTriggers_();
  const errors = sendSummaryToAll_('day', 0);
  ui.alert(errors.length ? 'Chưa gửi được:\n' + errors.join('\n') : 'Đã gửi tổng kết hôm nay qua Bot Zalo. Anh mở Zalo xem nhé.');
}

/** Tạo các lịch chạy còn thiếu: tổng kết khoảng 2h sáng, nhắc ghi đơn khoảng 23h30. Lịch tạo theo giờ cũ thì tạo lại. */
function ensureBotTriggers_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(PROP.BOT_TRIGGERS) !== BOT.TRIGGERS_VERSION) {
    deleteBotTriggers_();
    props.setProperty(PROP.BOT_TRIGGERS, BOT.TRIGGERS_VERSION);
  }
  const have = new Set(ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction()));
  const tz = Session.getScriptTimeZone();
  if (!have.has(BOT.SUMMARY_FN)) {
    ScriptApp.newTrigger(BOT.SUMMARY_FN).timeBased().everyDays(1).atHour(BOT.SUMMARY_HOUR).inTimezone(tz).create();
  }
  if (!have.has(BOT.REMIND_FN)) {
    ScriptApp.newTrigger(BOT.REMIND_FN).timeBased().everyDays(1).atHour(BOT.REMIND_HOUR).nearMinute(BOT.REMIND_MINUTE)
      .inTimezone(tz).create();
  }
}

function deleteBotTriggers_() {
  PropertiesService.getScriptProperties().deleteProperty(PROP.BOT_TRIGGERS);
  ScriptApp.getProjectTriggers().filter(t => [BOT.SUMMARY_FN, BOT.REMIND_FN].includes(t.getHandlerFunction()))
    .forEach(t => ScriptApp.deleteTrigger(t));
}

/**
 * Lưu Bot Token (kiểm tra bằng getMe), rồi chờ người dùng nhắn bot 1 tin để lấy chat_id người nhận.
 * Chạy lại để thêm người nhận khác (người đó nhắn bot trong lúc chờ).
 */
function caiBotZalo() {
  requireBotScopes_();
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty(PROP.BOT_TOKEN);

  const asked = ui.prompt('Cài Bot Zalo',
    (token ? 'Bot đã được cài. Để TRỐNG rồi bấm OK nếu chỉ muốn thêm người nhận.\n\n' : '') +
    'Dán Bot Token mà Zalo Bot Manager đã nhắn cho anh (dạng 12345678:abc...):', ui.ButtonSet.OK_CANCEL);
  if (asked.getSelectedButton() !== ui.Button.OK) return;
  const typed = asked.getResponseText().trim();
  if (typed) {
    if (token && typed !== token && props.getProperty(PROP.BOT_HOOK_SECRET)) {
      try { zaloCall_(token, 'deleteWebhook'); } catch (ignored) { /* bot cũ */ }
    }
    let me;
    try {
      me = zaloCall_(typed, 'getMe');
    } catch (err) {
      ui.alert(err.code
        ? 'Token không dùng được: ' + err.message + '\n\nKiểm tra lại token (chép đủ cả phần trước và sau dấu ":").'
        : 'Script chưa được cấp quyền gọi sang Zalo (không phải lỗi token):\n' + err.message +
          '\n\nTải lại trang Sheet rồi chạy lại mục này. Khi Google hỏi quyền, tick "Chọn tất cả" rồi bấm Tiếp tục.');
      return;
    }
    // Bot khác thì chat_id cũ không còn đúng. Cùng bot (chỉ tạo lại token) thì phần trước dấu ":" giữ nguyên: giữ người nhận.
    if (token && typed.split(':')[0] !== token.split(':')[0]) {
      props.deleteProperty(PROP.BOT_CHATS);
      props.deleteProperty(PROP.BOT_GROUP);
    }
    token = typed;
    props.setProperty(PROP.BOT_TOKEN, token);
    ui.alert('✓ Token đúng: bot "' + (me && me.account_name || '') + '".');
  } else if (!token) {
    ui.alert('Chưa có token. Chạy lại và dán Bot Token vào.');
    return;
  }

  const go = ui.alert('Lấy người nhận thông báo',
    'Bấm OK, rồi trong vòng 40 giây: mở chat với bot trong app Zalo và nhắn 1 tin bất kỳ (ví dụ "hi").\n\n' +
    'Ai muốn nhận thông báo thì người đó nhắn bot.', ui.ButtonSet.OK_CANCEL);
  if (go !== ui.Button.OK) return;

  // Đang bật trả lời tin nhắn thì Zalo không cho đọc tin bằng getUpdates: tạm tắt rồi bật lại.
  const hookOn = !!props.getProperty(PROP.BOT_HOOK_SECRET);
  let event = null;
  let readErr = '';
  try {
    if (hookOn) zaloCall_(token, 'deleteWebhook');
    for (let i = 0; i < 2 && !event && !readErr; i++) {
      try {
        const r = zaloCall_(token, 'getUpdates', { timeout: '20' });
        if (r && r.message && r.message.chat && r.message.chat.id) event = r;
      } catch (err) {
        if (err.code !== 408) readErr = err.message;
      }
    }
  } finally {
    if (hookOn) {
      try { registerWebhook_(token); } catch (err) { readErr += '\n⚠️ Chưa bật lại được trả lời tin nhắn: ' + err.message; }
    }
  }
  if (readErr && !event) { ui.alert('Không đọc được tin nhắn gửi bot: ' + readErr); return; }
  if (!event) {
    ui.alert('Chưa thấy tin nhắn nào gửi tới bot. Chạy lại "Cài bot / thêm người nhận" (để trống ô token) và nhắn bot ngay sau khi bấm OK.');
    return;
  }

  const chat = { id: String(event.message.chat.id), name: (event.message.from && event.message.from.display_name) || '' };
  const chats = botChats_();
  if (!chats.some(c => c.id === chat.id)) chats.push(chat);
  props.setProperty(PROP.BOT_CHATS, JSON.stringify(chats));
  ensureBotTriggers_();

  let sendErr = '';
  try {
    botPurpose_ = 'Cài bot';
    zaloCall_(token, 'sendMessage', { chat_id: chat.id, text:
      '✓ Đã kết nối với Sheet đơn hàng. Bot sẽ báo:\n• Tổng kết đơn ngày hôm trước khoảng ' + BOT.SUMMARY_HOUR + 'h sáng\n' +
      '• Nhắc ghi đơn khoảng 23h30 nếu đã lâu chưa ghi\n' +
      '• Tin cần kiểm tra và lỗi khi ghi đơn' +
      (props.getProperty(PROP.BOT_EACH_WRITE) === '1' ? '\n• Số đơn sau mỗi lần Ghi' : '') });
  } catch (err) {
    sendErr = '\n\n⚠️ Nhưng gửi tin xác nhận bị lỗi: ' + err.message;
  }
  ui.alert('Đã thêm người nhận: ' + (chat.name || chat.id) +
    '\n\nNgười nhận hiện có: ' + chats.map(c => c.name || c.id).join(', ') +
    '\nTổng kết ngày hôm trước tự gửi khoảng ' + BOT.SUMMARY_HOUR + 'h sáng.' + sendErr);
}

function batTatBaoMoiLanGhi() {
  const props = PropertiesService.getScriptProperties();
  const on = props.getProperty(PROP.BOT_EACH_WRITE) !== '1';
  props.setProperty(PROP.BOT_EACH_WRITE, on ? '1' : '0');
  SpreadsheetApp.getUi().alert(on
    ? 'Đã BẬT: mỗi lần Ghi có đơn mới, bot sẽ báo số đơn đã ghi.'
    : 'Đã TẮT báo sau mỗi lần Ghi. Bot vẫn báo tin cần kiểm tra, lỗi và tổng kết cuối ngày.');
}

function tatBotZalo() {
  requireBotScopes_();
  const ui = SpreadsheetApp.getUi();
  if (ui.alert('Tắt Bot Zalo? Xóa Bot Token, danh sách người nhận và lịch gửi tổng kết. Muốn dùng lại thì cài lại từ đầu.',
    ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(PROP.BOT_HOOK_SECRET)) {
    try { zaloCall_(props.getProperty(PROP.BOT_TOKEN), 'deleteWebhook'); } catch (ignored) { /* vẫn tắt phía Sheet */ }
  }
  [PROP.BOT_TOKEN, PROP.BOT_CHATS, PROP.BOT_EACH_WRITE, PROP.BOT_HOOK_SECRET, PROP.BOT_HOOK_URL,
    PROP.BOT_GROUP, PROP.BOT_GROUP_PENDING, PROP.BOT_GROUP_DRAFT, PROP.BOT_GROUP_EXCLUDE].forEach(k => props.deleteProperty(k));
  deleteBotTriggers_();
  ui.alert('Đã tắt Bot Zalo.');
}

// ----- Trả lời khi người dùng nhắn bot -----

/**
 * Tin người dùng nhắn → { cmd: 'today' | 'yesterday' | 'week' | 'lastweek' | 'search' | 'ctv' | 'check' | 'group' | 'confirm' | 'cancel'
 * | 'pickgroup' | 'usage' | 'help', arg, period }.
 * Không phân biệt dấu, hoa/thường, dấu "/" đầu. Gửi riêng một số điện thoại cũng là tìm.
 */
function parseBotCommand_(text) {
  const raw = String(text || '').trim().replace(/^\//, '');
  const t = foldVi_(raw).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(hom ?nay|hn|today)$/.test(t)) return { cmd: 'today' };
  if (/^(hom ?qua|hq|yesterday)$/.test(t)) return { cmd: 'yesterday' };
  if (/^(tuan ?nay|tuan|doi ?soat)$/.test(t)) return { cmd: 'week' };
  if (/^(tuan ?truoc)$/.test(t)) return { cmd: 'lastweek' };
  const g = /^gui nhom ?(.*)$/.exec(t);
  if (g) {
    const a = g[1].trim();
    const period = /^(hom ?nay|hn)$/.test(a) ? { kind: 'day', n: 0 } : /^(hom ?qua|hq)$/.test(a) ? { kind: 'day', n: 1 }
      : /^(tuan ?nay|tuan)$/.test(a) ? { kind: 'week', n: 0 } : /^tuan ?truoc$/.test(a) ? { kind: 'week', n: 1 } : null;
    return { cmd: 'group', period };
  }
  const ex = /^(bo|them) nhom( |$)/.exec(t);
  if (ex) {
    const names = raw.replace(/^\S+\s+\S+\s*/, '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
    return { cmd: ex[1] === 'bo' ? 'exclude' : 'include', names };
  }
  // "check đơn ctv: Lan", "check don Lan", "check Lan": gửi PDF tab Check Đơn CTV của CTV đó.
  const chk = /^\s*\/?check(?:\s*[đd][ơo]n(?![\p{L}\d]))?(?:\s*ctv(?![\p{L}\d]))?\s*[:：\-]?\s*/iu.exec(raw);
  if (chk && /^check( |$)/.test(t)) return { cmd: 'check', arg: raw.slice(chk[0].length).trim() };
  if (/^ctv( |$)/.test(t)) {
    const all = t.replace(/^ctv ?/, '');
    let rest = all;
    let period = { kind: 'week', n: 0 };
    const suffix = [[/ ?tuan ?truoc$/, { kind: 'week', n: 1 }], [/ ?(tuan ?nay|tuan)$/, { kind: 'week', n: 0 }],
      [/ ?(hom ?nay|hn)$/, { kind: 'day', n: 0 }], [/ ?(hom ?qua|hq)$/, { kind: 'day', n: 1 }]];
    for (const [re, per] of suffix) {
      if (re.test(rest)) { rest = rest.replace(re, ''); period = per; break; }
    }
    // Giữ tên như anh gõ (có dấu): bỏ ở cuối đúng số chữ của phần chỉ thời gian.
    const count = x => x ? x.split(' ').length : 0;
    const rawWords = raw.split(/\s+/).slice(1);
    const name = rest ? rawWords.slice(0, rawWords.length - (count(all) - count(rest))).join(' ') : '';
    return { cmd: 'ctv', arg: name, period };
  }
  if (/^(ok|oke|okay|dong y|yes)$/.test(t)) return { cmd: 'confirm' };
  if (/^(huy|thoi|no)$/.test(t)) return { cmd: 'cancel' };
  if (/^chon nhom$/.test(t)) return { cmd: 'pickgroup' };
  if (/^(han ?muc|quota|dem tin|so tin|thong ke tin)$/.test(t)) return { cmd: 'usage' };
  if (/^(tim|tra)( |$)/.test(foldVi_(raw))) return { cmd: 'search', arg: raw.replace(/^\S+\s*/, '').trim() };
  if (/^\+?\d[\d .\-]{6,}$/.test(raw)) return { cmd: 'search', arg: raw };
  return { cmd: 'help' };
}

const BOT_HELP = 'Bot đơn hàng hiểu các tin sau:\n' +
  '• hôm nay / hôm qua: tổng kết đơn trong ngày\n' +
  '• tuần này / tuần trước: đối soát CTV từ thứ 2 đến Chủ nhật\n' +
  '• check đơn ctv: <tên>: gửi file PDF tab Check Đơn CTV của CTV đó (mọi đơn đang có trong DATA)\n' +
  '• ctv <tên>: số đơn, tiền và chiết khấu của 1 CTV tuần này, chia theo ngày (thêm "tuần trước" / "hôm nay" / "hôm qua" ở cuối để đổi khoảng)\n' +
  '• hạn mức: số tin bot đã gửi trong tháng\n' +
  '• tìm <SĐT hoặc chữ trong đơn>: tìm đơn, ví dụ "tìm 0912345678" hoặc "tìm phenika"\n' +
  '• gửi nhóm hôm qua / hôm nay / tuần / tuần trước: gửi bảng chiết khấu vào nhóm CTV (xem trước, nhắn "ok" mới gửi)\n' +
  '• bỏ nhóm <tên, tên>: không đưa các CTV này vào tin gửi nhóm; thêm nhóm <tên>: đưa lại; bỏ nhóm: xem danh sách';

const CHECK_HELP = 'Nhắn "check đơn ctv:" và tên CTV, ví dụ "check đơn ctv: Lan". Gõ một phần tên, không dấu cũng được.';

const CTV_HELP = 'Nhắn "ctv" và tên CTV, ví dụ "ctv Lan" (tuần này) hoặc "ctv Lan tuần trước". Gõ một phần tên, không dấu cũng được.';

const GROUP_HELP = 'Nhắn "gửi nhóm hôm qua", "gửi nhóm hôm nay", "gửi nhóm tuần" hoặc "gửi nhóm tuần trước".';

function botReply_(text, chatId) {
  const c = parseBotCommand_(text);
  if (c.cmd === 'group') return c.period ? groupDraft_(c.period, chatId) : GROUP_HELP;
  if (c.cmd === 'confirm') return sendGroupDraft_();
  if (c.cmd === 'cancel') {
    PropertiesService.getScriptProperties().deleteProperty(PROP.BOT_GROUP_DRAFT);
    return 'Đã bỏ, không gửi gì vào nhóm.';
  }
  if (c.cmd === 'pickgroup') return pickPendingGroup_();
  if (c.cmd === 'exclude' || c.cmd === 'include') return editGroupExclude_(c.cmd, c.names);
  if (c.cmd === 'today') return replySummary_('day', 0, chatId);
  if (c.cmd === 'yesterday') return replySummary_('day', 1, chatId);
  if (c.cmd === 'week') return replySummary_('week', 0, chatId);
  if (c.cmd === 'lastweek') return replySummary_('week', 1, chatId);
  if (c.cmd === 'search') return buildSearch_(c.arg);
  if (c.cmd === 'ctv') return buildCtvDetail_(c.arg, c.period);
  if (c.cmd === 'check') return sendCheckPdf_(c.arg, chatId);
  if (c.cmd === 'usage') {
    // Tính trước cả tin trả lời này (nó chỉ được đếm sau khi gửi), để số anh thấy khớp với thực tế.
    const now = new Date();
    const u = usageAdd_(botUsage_(), monthKey_(now), botPurpose_, 'chữ', Utilities.formatDate(now, Session.getScriptTimeZone(), 'dd/MM/yyyy'));
    return usageText_(u, monthKey_(now)).replace('\n', ' (tính cả tin này)\n');
  }
  return BOT_HELP;
}

// ----- Gửi bảng chiết khấu vào nhóm CTV -----

function botGroup_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(PROP.BOT_GROUP) || 'null'); } catch (e) { return null; }
}

/** Soạn tin gửi nhóm, lưu làm bản nháp, trả về bản xem trước cho anh. */
/**
 * Vẽ bảng thành ảnh PNG: tạo file Google Slides tạm đúng cỡ bảng, vẽ bằng dịch vụ nâng cao Slides (Google Slides API),
 * lấy ảnh thu nhỏ cỡ lớn (rộng 1600px), rồi bỏ file tạm vào thùng rác.
 */
function renderTableImage_(table) {
  if (typeof Slides === 'undefined') {
    throw new Error('Chưa bật dịch vụ "Google Slides API" trong Apps Script (Dịch vụ → + → Google Slides API)');
  }
  if (typeof Drive === 'undefined') {
    throw new Error('Chưa bật dịch vụ "Drive API" trong Apps Script (Dịch vụ → + → Drive API)');
  }
  const call = (what, fn) => {
    try { return fn(); } catch (err) { throw new Error(what + ': ' + (err && err.message || err)); }
  };
  // Slides API không cho đặt khổ trang: tạo PowerPoint trống đúng khổ (cao vừa số CTV), nhập vào Drive thành Google Slides.
  const spec = tableSpec_(table);
  const parts = pptxParts_(spec.width, tableHeight_(spec.rows.length + (spec.footer ? 1 : 0)));
  const pptx = Utilities.zip(Object.keys(parts).map(p => Utilities.newBlob(parts[p], 'application/xml', p)), 'bang.pptx')
    .setContentType(PPTX_MIME);
  const name = 'Bot Zalo – bảng tạm (tự xóa)';
  const file = call('Drive', () => Drive.Files.create
    ? Drive.Files.create({ name, mimeType: MimeType.GOOGLE_SLIDES }, pptx)
    : Drive.Files.insert({ title: name, mimeType: MimeType.GOOGLE_SLIDES }, pptx, { convert: true }));
  try {
    const pres = call('Google Slides', () => Slides.Presentations.get(file.id));
    const slide = pres.slides[0];
    const clear = (slide.pageElements || []).map(e => ({ deleteObject: { objectId: e.objectId } }));
    call('Google Slides', () => Slides.Presentations.batchUpdate(
      { requests: clear.concat(tableRequests_(slide.objectId, spec)) }, file.id));
    const thumb = call('Google Slides', () => Slides.Presentations.Pages.getThumbnail(file.id, slide.objectId,
      { 'thumbnailProperties.mimeType': 'PNG', 'thumbnailProperties.thumbnailSize': 'LARGE' }));
    return UrlFetchApp.fetch(thumb.contentUrl).getBlob().setName('chiet-khau.png');
  } finally {
    try { DriveApp.getFileById(file.id).setTrashed(true); } catch (err) { console.error('Không xóa được file tạm: ' + err); }
  }
}

/**
 * Soạn tin gửi nhóm và gửi bản xem trước cho anh (chatId): ảnh bảng kèm chú thích. Vẽ ảnh lỗi thì dùng tin chữ.
 * Trả về chữ để bot trả lời ('' nếu đã gửi ảnh xem trước).
 */
function groupDraft_(period, chatId) {
  if (!botGroup_()) return 'Bot chưa biết nhóm CTV. Vào nhóm CTV, nhắn "@<tên bot> hi" (nhắc tên bot), rồi thử lại.';
  const props = PropertiesService.getScriptProperties();
  const p = periodOrders_(period.kind, period.n);
  const exclude = groupExclude_();
  const title = 'Chiết khấu CTV ' + p.label;
  const text = groupSummaryText_(title, p.orders, p.hasMoney, exclude);
  const t = groupTableRows_(p.orders, p.hasMoney, exclude);
  const table = { title: '📣 ' + title, sub: 'Tổng: ' + t.count + ' đơn', rows: t.rows, hasMoney: p.hasMoney };
  const others = excludedText_(p.orders, p.hasMoney, exclude);
  const notes = (others ? others + '\n\n' : '') +
    (p.pending ? '⚠️ Còn ' + p.pending + ' tin chờ duyệt ở tab ' + CONFIG.REVIEW_SHEET + ', số liệu có thể còn thiếu.\n' : '') +
    'Nhắn "ok" để gửi, "hủy" để bỏ.';

  let imageErr = '';
  if (t.rows.length) {
    try {
      const blob = renderTableImage_(table);
      zaloCall_(props.getProperty(PROP.BOT_TOKEN), 'sendPhoto',
        { chat_id: chatId, photo: blob, caption: ('👀 Xem trước ảnh sẽ gửi vào nhóm CTV.\n\n' + notes).slice(0, BOT.MAX_TEXT) });
      props.setProperty(PROP.BOT_GROUP_DRAFT, JSON.stringify({ kind: 'image', table, text, at: Date.now() }));
      return '';
    } catch (err) {
      imageErr = '⚠️ Không tạo/gửi được ảnh bảng (' + maskToken_(err.message) + '), sẽ gửi dạng chữ.\n\n';
    }
  }
  props.setProperty(PROP.BOT_GROUP_DRAFT, JSON.stringify({ kind: 'text', text, at: Date.now() }));
  return imageErr + '👀 Xem trước tin sẽ gửi vào nhóm CTV:\n\n' + text + '\n\n' + notes;
}

function groupExclude_() {
  try {
    const list = JSON.parse(PropertiesService.getScriptProperties().getProperty(PROP.BOT_GROUP_EXCLUDE) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

/** "bỏ nhóm A, B" thêm vào danh sách không gửi nhóm; "thêm nhóm A" bỏ ra; không kèm tên thì xem danh sách. */
function editGroupExclude_(cmd, names) {
  let list = groupExclude_();
  if (names.length) {
    // Dùng đúng tên CTV trong Sheet nếu khớp (vd. gõ "Hoa" → "Hoa❤️").
    const known = new Map();
    try { readOrders_(getSpreadsheet_()).orders.forEach(o => { if (o.ctv) known.set(ctvKey_(o.ctv), o.ctv); }); } catch (e) { /* không đọc được thì giữ tên gõ */ }
    names = names.map(n => known.get(ctvKey_(n)) || n);
    const keys = new Set(names.map(ctvKey_));
    list = list.filter(n => !keys.has(ctvKey_(n)));
    if (cmd === 'exclude') list = list.concat(names);
    PropertiesService.getScriptProperties().setProperty(PROP.BOT_GROUP_EXCLUDE, JSON.stringify(list));
  }
  return (list.length ? '🙈 Không gửi vào nhóm: ' + list.join(', ') + '.' : 'Tất cả CTV đều có trong tin gửi nhóm.') +
    '\n(Nhắn "bỏ nhóm <tên>" để thêm người, "thêm nhóm <tên>" để đưa lại vào tin nhóm.)';
}

function sendGroupDraft_() {
  const props = PropertiesService.getScriptProperties();
  let draft = null;
  try { draft = JSON.parse(props.getProperty(PROP.BOT_GROUP_DRAFT) || 'null'); } catch (e) { /* hỏng thì coi như không có */ }
  const group = botGroup_();
  if (!draft || Date.now() - draft.at > BOT.DRAFT_MINUTES * 60000) {
    return 'Không có tin nào chờ gửi vào nhóm (bản xem trước chỉ giữ ' + BOT.DRAFT_MINUTES + ' phút). ' + GROUP_HELP;
  }
  if (!group) return 'Bot chưa biết nhóm CTV.';
  const token = props.getProperty(PROP.BOT_TOKEN);
  const before = botPurpose_;
  botPurpose_ = 'Gửi vào nhóm CTV';
  try {
    if (draft.kind === 'image') {
      // Vẽ lại từ số liệu đã duyệt (không lưu được ảnh giữa hai tin nhắn).
      zaloCall_(token, 'sendPhoto', { chat_id: group.id, photo: renderTableImage_(draft.table) });
    } else {
      splitText_(draft.text, BOT.MAX_TEXT).forEach(part => zaloCall_(token, 'sendMessage', { chat_id: group.id, text: part }));
    }
  } catch (err) {
    return '❌ Gửi vào nhóm CTV lỗi: ' + maskToken_(err.message) + (draft.kind === 'image' ? '\nNhắn "ok" lần nữa để thử lại.' : '');
  } finally {
    botPurpose_ = before;
  }
  props.deleteProperty(PROP.BOT_GROUP_DRAFT);
  return '✓ Đã gửi vào nhóm CTV.';
}

/**
 * Tin trong một nhóm có nhắc tên bot. Người nhắc là người nhận của bot (anh) → nhận luôn nhóm đó làm nhóm CTV.
 * Không rõ người nhắc → giữ chờ, nhắn riêng cho anh để anh nhắn "chọn nhóm". Tin trong nhóm thì bot không trả lời trong nhóm.
 */
function handleGroupEvent_(m) {
  const props = PropertiesService.getScriptProperties();
  const gid = String(m.chat.id);
  const fromId = String((m.from && m.from.id) || '');
  const who = (m.from && m.from.display_name) || fromId;
  const group = botGroup_();
  if (group && group.id === gid) return 'Bỏ qua: tin của ' + who + ' trong nhóm CTV';
  const at = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM HH:mm');
  const owner = botChats_().find(c => c.id === fromId);
  const token = props.getProperty(PROP.BOT_TOKEN);
  if (owner) {
    props.setProperty(PROP.BOT_GROUP, JSON.stringify({ id: gid, at }));
    props.deleteProperty(PROP.BOT_GROUP_PENDING);
    try {
      zaloCall_(token, 'sendMessage', { chat_id: owner.id, text: '✓ Đã nhận nhóm CTV (nhóm anh vừa nhắc bot lúc ' + at + ').\n' +
        'Từ giờ anh nhắn riêng cho bot "gửi nhóm hôm qua" hoặc "gửi nhóm tuần" để gửi bảng chiết khấu vào nhóm.' });
    } catch (err) { console.error(err); }
    return 'Đã nhận nhóm CTV ' + gid + ' (do ' + who + ' nhắc bot)';
  }
  if (group) return 'Bỏ qua: tin từ nhóm khác (' + gid + ') của ' + who;
  props.setProperty(PROP.BOT_GROUP_PENDING, JSON.stringify({ id: gid, at, by: who }));
  sendToAll_('Bot vừa được ' + who + ' nhắc trong một nhóm lúc ' + at + '. Nếu đó là nhóm CTV, anh nhắn riêng cho bot "chọn nhóm".');
  return 'Nhóm ' + gid + ' chờ anh xác nhận (nhắc bởi ' + who + ')';
}

function pickPendingGroup_() {
  const props = PropertiesService.getScriptProperties();
  let pending = null;
  try { pending = JSON.parse(props.getProperty(PROP.BOT_GROUP_PENDING) || 'null'); } catch (e) { /* không có */ }
  if (!pending) return 'Chưa có nhóm nào chờ chọn. Vào nhóm CTV, nhắn "@<tên bot> hi" trước.';
  props.setProperty(PROP.BOT_GROUP, JSON.stringify({ id: pending.id, at: pending.at }));
  props.deleteProperty(PROP.BOT_GROUP_PENDING);
  return '✓ Đã chọn nhóm (do ' + pending.by + ' nhắc bot lúc ' + pending.at + ') làm nhóm CTV. ' + GROUP_HELP;
}

/** Nhận một lần Zalo gọi Web App, ghi lại kết quả (xem bằng menu Kiểm tra trả lời tin nhắn). */
function handleBotHook_(raw, e) {
  let status;
  const params = Object.assign({}, e.parameter || {});
  if (params.bot === undefined && e.pathInfo) params.bot = String(e.pathInfo).replace(/^\/+/, '');
  try {
    const body = JSON.parse(raw || '{}');
    // Sự kiện có event_name, có thể nằm thẳng trong body hoặc bọc trong result.
    const ev = body.event_name ? body : body.result && body.result.event_name ? body.result : null;
    status = ev ? handleBotEvent_(ev, params).status : 'Không thấy event_name trong dữ liệu Zalo gửi';
    if (params.bot === undefined) status += ' (URL Zalo gọi KHÔNG có mã ?bot=)';
  } catch (err) {
    status = 'Lỗi: ' + (err && err.message || err);
  }
  try {
    PropertiesService.getScriptProperties().setProperty(PROP.BOT_HOOK_LAST, JSON.stringify({
      at: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM HH:mm:ss'),
      status: status,
      raw: String(raw || '').slice(0, 600),
    }));
  } catch (ignored) { /* chỉ để kiểm tra */ }
  console.log('Bot Zalo: ' + status);
  return { ok: true };
}

/**
 * Xử lý một sự kiện Zalo gửi tới Web App. Chỉ trả lời tin chữ của người nhận đã được thêm (đơn hàng là dữ liệu riêng),
 * người lạ nhắn thì im lặng. Zalo có thể gửi lại cùng một tin (vì Web App trả về chuyển hướng) nên nhớ message_id 6 giờ.
 */
function handleBotEvent_(ev, params) {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty(PROP.BOT_HOOK_SECRET);
  if (!secret) return { status: 'Bỏ qua: trả lời tin nhắn đang tắt' };
  if (params.bot !== secret) return { status: 'Bỏ qua: ' + (params.bot === undefined ? 'thiếu' : 'sai') + ' mã bí mật trong URL' };
  const m = ev.message || {};
  if (!m.chat || !m.chat.id) return { status: 'Bỏ qua: không có chat.id' };
  const chatId = String(m.chat.id);
  const who = (m.from && m.from.display_name) || chatId;

  const cache = CacheService.getScriptCache();
  const seenKey = 'zalo-msg:' + (m.message_id || chatId + ':' + m.date);
  if (cache.get(seenKey)) return { status: 'Bỏ qua: Zalo gửi lại tin đã xử lý' };
  cache.put(seenKey, '1', 21600);

  if (m.chat.chat_type === 'GROUP') return { status: handleGroupEvent_(m) };
  if (ev.event_name !== 'message.text.received') return { status: 'Bỏ qua: không phải tin chữ (' + ev.event_name + ')' };
  if (!botChats_().some(c => c.id === chatId)) return { status: 'Bỏ qua: ' + who + ' (' + chatId + ') chưa được thêm làm người nhận' };

  try { ensureBotTriggers_(); } catch (err) { console.error('Không tạo được lịch chạy: ' + err); }
  botPurpose_ = 'Trả lời tin nhắn';
  let reply;
  try {
    reply = botReply_(m.text, chatId);
  } catch (err) {
    reply = '❌ Không đọc được Sheet: ' + err.message;
  }
  try {
    splitText_(reply, BOT.MAX_TEXT).forEach(part => zaloCall_(props.getProperty(PROP.BOT_TOKEN), 'sendMessage', { chat_id: chatId, text: part }));
  } catch (err) {
    return { status: 'Đọc được tin "' + m.text + '" của ' + who + ' nhưng gửi trả lời lỗi: ' + err.message };
  }
  return { status: 'Đã trả lời "' + m.text + '" của ' + who };
}

/** Menu: trạng thái webhook phía Zalo + lần gần nhất Zalo gọi tới Web App. */
function kiemTraTraLoi() {
  requireBotScopes_();
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty(PROP.BOT_TOKEN);
  if (!token) { ui.alert('Chưa cài bot.'); return; }
  const lines = ['Trả lời tin nhắn phía Sheet: ' + (props.getProperty(PROP.BOT_HOOK_SECRET) ? 'BẬT' : 'TẮT'),
    'Nhóm CTV: ' + (botGroup_() ? 'đã chọn (lúc ' + botGroup_().at + ')' : 'chưa chọn')];
  try {
    const info = zaloCall_(token, 'getWebhookInfo') || {};
    const url = String(info.url || '');
    lines.push('Zalo đang chuyển tin tới: ' + (url || '(chưa đăng ký)'));
    Object.keys(info).filter(k => k !== 'url').forEach(k => lines.push('  ' + k + ': ' + JSON.stringify(info[k])));
  } catch (err) {
    lines.push('Không hỏi được Zalo: ' + err.message);
  }
  if (props.getProperty(PROP.BOT_HOOK_SECRET) &&
      ui.alert('Nhờ Zalo gửi thử?', 'Nhờ Zalo gửi một tin thử tới Web App rồi xem có tới không (mất khoảng 10 giây)?',
        ui.ButtonSet.YES_NO) === ui.Button.YES) {
    const before = props.getProperty(PROP.BOT_HOOK_LAST);
    try {
      const r = zaloCall_(token, 'testWebhook');
      lines.push('', 'Zalo nhận lệnh gửi thử: ' + JSON.stringify(r));
    } catch (err) {
      lines.push('', 'Zalo từ chối gửi thử: ' + err.message);
    }
    for (let i = 0; i < 5 && props.getProperty(PROP.BOT_HOOK_LAST) === before; i++) Utilities.sleep(2000);
    lines.push(props.getProperty(PROP.BOT_HOOK_LAST) === before ? '→ Sau 10 giây vẫn KHÔNG có tin thử nào tới Web App.' : '→ Tin thử ĐÃ tới Web App.');
  }
  const last = props.getProperty(PROP.BOT_HOOK_LAST);
  if (last) {
    const l = JSON.parse(last);
    lines.push('', 'Lần gần nhất Zalo gửi tin tới Web App: ' + l.at, 'Kết quả: ' + l.status, '', 'Dữ liệu (rút gọn): ' + l.raw.slice(0, 300));
  } else {
    lines.push('', 'Zalo CHƯA gửi tin nào tới Web App kể từ bản cập nhật này.');
  }
  const saved = props.getProperty(PROP.BOT_HOOK_URL);
  if (saved) lines.splice(1, 0, 'URL Web App đã lưu: ' + saved + (isOurWebApp_(saved) ? ' (✓ đúng Web App)' : ' (✗ KHÔNG mở ra Web App đơn Zalo)'));
  ui.alert('Kiểm tra trả lời tin nhắn', maskUrls_(lines.join('\n')), ui.ButtonSet.OK);
}

/** URL có đúng là Web App đơn Zalo đang chạy không (mở thử, xem câu trả lời của doGet). */
function isOurWebApp_(url) {
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url || '')) return false;
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    return res.getResponseCode() === 200 && /Web App đơn Zalo đang chạy/.test(res.getContentText());
  } catch (ignored) {
    return false;
  }
}

/** Che Bot Token (dạng 123456:abcXYZ) trong chữ. */
function maskToken_(text) {
  return String(text).replace(/bot\d+:[A-Za-z0-9_\-]+/g, 'bot***').replace(/\b\d{6,}:[A-Za-z0-9_\-]{10,}/g, '***');
}

/** Che mã bí mật, Bot Token và phần giữa ID Web App trước khi hiện lên màn hình. */
function maskUrls_(text) {
  return maskToken_(text).replace(/bot=[^&"\s]+/g, 'bot=***').replace(/\/s\/([A-Za-z0-9_-]{6})[A-Za-z0-9_-]+\//g, '/s/$1…/');
}

/** Đăng ký URL Web App (kèm mã bí mật) để Zalo chuyển tin nhắn tới. */
function registerWebhook_(token) {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty(PROP.BOT_HOOK_SECRET);
  const url = props.getProperty(PROP.BOT_HOOK_URL);
  zaloCall_(token, 'setWebhook', { url: url + '?bot=' + secret, secret_token: secret });
}

function batTatTraLoi() {
  requireBotScopes_();
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty(PROP.BOT_TOKEN);
  if (!token) { ui.alert('Chưa cài bot. Chọn "Cài bot / thêm người nhận" trước.'); return; }

  if (props.getProperty(PROP.BOT_HOOK_SECRET)) {
    if (ui.alert('Đang BẬT trả lời tin nhắn. Tắt đi?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
    let warn = '';
    try { zaloCall_(token, 'deleteWebhook'); } catch (err) { warn = '\n⚠️ Zalo báo lỗi khi tắt: ' + err.message; }
    props.deleteProperty(PROP.BOT_HOOK_SECRET);
    ui.alert('Đã TẮT trả lời tin nhắn. Bot vẫn gửi tổng kết và cảnh báo như cũ.' + warn);
    return;
  }

  // ScriptApp.getService().getUrl() có thể trả về một bản triển khai cũ (đã gặp: Zalo báo 404),
  // nên chỉ dùng URL nào mở thử ra đúng Web App đơn Zalo; không có thì hỏi anh.
  let url = [props.getProperty(PROP.BOT_HOOK_URL), ScriptApp.getService().getUrl()].find(isOurWebApp_) || '';
  if (!url) {
    const asked = ui.prompt('URL Web App',
      'Dán URL Web App (giống ô "URL Web App" trong Cài đặt của khung Đơn Zalo trên Zalo Web, kết thúc bằng /exec):',
      ui.ButtonSet.OK_CANCEL);
    if (asked.getSelectedButton() !== ui.Button.OK) return;
    url = asked.getResponseText().trim();
    if (!isOurWebApp_(url)) {
      ui.alert('URL này không mở ra Web App đơn Zalo. Kiểm tra lại: phải là URL đang dùng trong Cài đặt của khung Đơn Zalo, bắt đầu bằng https://script.google.com/ và kết thúc bằng /exec.');
      return;
    }
  }
  props.setProperty(PROP.BOT_HOOK_URL, url);
  props.setProperty(PROP.BOT_HOOK_SECRET, newToken_());
  try {
    registerWebhook_(token);
  } catch (err) {
    props.deleteProperty(PROP.BOT_HOOK_SECRET);
    ui.alert('Zalo không nhận đăng ký: ' + err.message);
    return;
  }
  ui.alert('Đã BẬT trả lời tin nhắn.\n\nNhắn "hôm nay" cho bot để thử. Bot chỉ trả lời người đã được thêm làm người nhận.' +
    '\n\nLưu ý: mỗi tin bot trả lời cũng bị trừ vào hạn mức tin hằng tháng.');
}
