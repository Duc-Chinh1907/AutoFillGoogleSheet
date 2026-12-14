// Chạy: ./tests/run.sh  (dùng JavaScriptCore có sẵn trên macOS, không cần cài gì)
// Kiểm tra các hàm thuần trong apps-script/Code.gs và userscript/zalo-don-hang.user.js.
load('apps-script/Code.gs');
load('userscript/zalo-don-hang.user.js');

let passed = 0;
let failed = 0;
function eq(actual, expected, name) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { passed++; } else { failed++; print('FAIL ' + name + '\n   nhận: ' + a + '\n   cần : ' + e); }
}

// Số điện thoại trong test là số giả.
const ORDER_1 = '1 mì trộn bò mĩ 45k\n1 cơm thố xá xíu 40k\n1 khoai tây chiên 25k\nTẶNG 1 nước\nShip 10k\nhttps://maps.app.goo.gl/AAAAAAAAAAAAAAAAA?g_st=ic\nsđt:0900000001';
const ORDER_2 = '1 pizza chicago L xúc xích 199k\n1 khoai tây chiên 25k\n1 đùi gà 33k\nTẶNG 2 nước\nShip 15k\nCc phenika\n0900000002';
const ORDER_3 = '1 combo 260k\npizza 120k\n ( lấy trà chanh) \n1 mì cay thập cẩm 60k\nSdt 090 0000003\nShip 20k\nhttps://maps.app.goo.gl/BBBBBBBBBBBBBBBBB?g_st=ic\nCk';

const MAP = new Map([['lan ctv', 'Lan'], ['minh', 'Minh']]);
let seq = 0;
const msg = (sender, text, extra) => Object.assign({ key: 'k' + (seq++), sender, date: '2026-11-03', time: '10:00', mine: false, text }, extra || {});
const run = list => classifyMessages_(list, MAP, CONFIG).map(r => [r.result, r.ctv, r.keys.length]);

// --- 3 đơn mẫu thật ---
eq(run([msg('Lan CTV', ORDER_1)]), [['order', 'Lan', 1]], 'đơn mẫu 1');
eq(run([msg('Lan CTV', ORDER_2)]), [['order', 'Lan', 1]], 'đơn mẫu 2');
eq(run([msg('Lan CTV', ORDER_3)]), [['order', 'Lan', 1]], 'đơn mẫu 3');
eq(classifyMessages_([msg('Lan CTV', ORDER_1)], MAP, CONFIG)[0].text, ORDER_1, 'ghi nguyên văn tin vào Đơn Hàng');

// --- tin trò chuyện / tin của mình ---
eq(run([msg('Lan CTV', 'ok anh, đơn này làm gấp giúp em nhé')]), [['skip', '', 1]], 'tin trò chuyện bị bỏ qua');
eq(run([msg('', ORDER_1, { mine: true })]), [['skip', '', 1]], 'tin của mình bị bỏ qua');
eq(run([msg('Lan CTV', 'Ship 15k nha anh')]), [['review', 'Lan', 1]], 'có giá nhưng không có món → cần kiểm tra (vẫn điền sẵn Tên CTV)');
eq(run([msg('Người lạ', 'Ship 15k nha anh')]), [['review', '', 1]], 'không có trong CTV_Map → Tên CTV trống');
eq(run([msg('Lan CTV', '150k')]), [['review', 'Lan', 1]], '"150k" đứng riêng: Sheet tính là món, nhưng thiếu SĐT → cần kiểm tra');

// --- khớp quy tắc công thức "Tổng tiền hàng" của Sheet (dòng bắt đầu bằng số, kết thúc "…k") ---
eq(run([msg('Lan CTV', '1 cơm thố 40K\nShip 10k\n0900000001')]), [['review', 'Lan', 1]], 'giá "40K" hoa → Sheet không tính được → cần kiểm tra');
eq(run([msg('Lan CTV', '2 trà chanh 30.000đ\nShip 10k\n0900000001')]), [['review', 'Lan', 1]], 'giá "30.000đ" → cần kiểm tra');
eq(run([msg('Lan CTV', '  1 mì   trộn 45k  \nShip 10k\n0900000001')]), [['order', 'Lan', 1]], 'thừa dấu cách vẫn nhận (giống TRIM)');
eq(run([msg('Lan CTV', '1 cơm thố 40K'), msg('Lan CTV', 'sđt 0900000001')]), [['review', 'Lan', 2]], 'tin bổ sung vẫn gộp vào đơn cần kiểm tra');
eq(classifyMessages_([msg('Lan CTV', '1 cơm thập cẩm 75k \n\nyoung house  \n0900000001')], MAP, CONFIG)[0].text,
  '1 cơm thập cẩm 75k\n\nyoung house\n0900000001', 'bỏ dấu cách cuối dòng (tránh #N/A ở cột Tổng tiền hàng)');

// --- tên CTV phải có trong ô chọn của cột Tên CTV ---
const CHOICES = new Map([['lan', 'Lan'], ['phúc-vy', 'Phúc-Vy']]);
const runC = (list, map) => classifyMessages_(list, map, CONFIG, CHOICES).map(r => [r.result, r.ctv]);
eq(runC([msg('Lan CTV', ORDER_1)], MAP), [['order', 'Lan']], 'tên có trong ô chọn');
eq(runC([msg('Minh', ORDER_1)], MAP), [['review', '']], 'tên không có trong ô chọn → cần kiểm tra');
eq(runC([msg('Vy', ORDER_1)], new Map([['vy', 'phúc-vy']])), [['order', 'Phúc-Vy']], 'ghi đúng chữ hoa/thường theo ô chọn');

// --- thiếu trường bắt buộc ---
eq(run([msg('Lan CTV', '1 đùi gà 33k')]), [['review', 'Lan', 1]], 'có món nhưng không SĐT/ship/link → cần kiểm tra');
eq(run([msg('Người lạ', ORDER_2)]), [['review', '', 1]], 'chưa có trong CTV_Map → cần kiểm tra');
eq(run([msg('Lan CTV', ORDER_2, { date: '' })]), [['review', 'Lan', 1]], 'không rõ ngày → cần kiểm tra');
eq(run([msg('', ORDER_2)]), [['review', '', 1]], 'không rõ người gửi → cần kiểm tra');

// --- gộp tin bổ sung ---
eq(run([msg('Lan CTV', '1 đùi gà 33k\n1 khoai tây chiên 25k', { time: '10:00' }), msg('Lan CTV', 'sđt 0900000004\nShip 10k', { time: '10:02' })]),
  [['order', 'Lan', 2]], 'gộp SĐT gửi ngay sau đơn');
eq(run([msg('Lan CTV', '1 đùi gà 33k', { time: '10:00' }), msg('Lan CTV', '0900000004', { time: '10:30' })]),
  [['review', 'Lan', 1], ['review', 'Lan', 1]], 'không gộp khi cách quá 5 phút');
eq(run([msg('Lan CTV', '1 đùi gà 33k'), msg('Minh', '0900000004'), msg('Lan CTV', 'ship 10k')]),
  [['review', 'Lan', 1], ['review', 'Minh', 1], ['review', 'Lan', 1]], 'không gộp khi người khác chen giữa');
eq(run([msg('Lan CTV', ORDER_1), msg('Lan CTV', 'cảm ơn anh')]), [['order', 'Lan', 1], ['skip', '', 1]], 'không gộp câu trò chuyện vào đơn');
eq(run([msg('Lan CTV', ORDER_1), msg('Lan CTV', ORDER_2)]), [['order', 'Lan', 1], ['order', 'Lan', 1]], '2 đơn liên tiếp là 2 đơn');

// --- nhận diện SĐT ---
eq(features_('Sdt 090 0000003').hasPhone, true, 'SĐT có dấu cách');
eq(features_('+84 900 000 005').hasPhone, true, 'SĐT +84');
eq(features_('mã 1234567890123').hasPhone, false, 'dãy số dài không phải SĐT');

// --- đọc vạch ngày (userscript) ---
const NOW = new Date(2026, 10, 3, 9, 0); // Thứ Ba 03/11/2026
eq(parseDividerDate('Hôm nay', NOW), '2026-11-03', 'Hôm nay');
eq(parseDividerDate('14:20 Hôm qua', NOW), '2026-11-02', 'Hôm qua có giờ');
eq(parseDividerDate('02/11/2026', NOW), '2026-11-02', 'dd/mm/yyyy');
eq(parseDividerDate('Thứ Hai, 02/11', NOW), '2026-11-02', 'thứ + dd/mm');
eq(parseDividerDate('Thứ Hai', NOW), '2026-11-02', 'Thứ Hai');
eq(parseDividerDate('Chủ nhật', NOW), '2026-11-01', 'Chủ nhật');
eq(parseDividerDate('Thứ Ba', NOW), '2026-10-27', 'cùng thứ hôm nay → tuần trước');
eq(parseDividerDate('28/12', new Date(2027, 0, 5)), '2026-12-28', 'dd/mm năm trước');
eq(parseDividerDate('31/02/2026', NOW), null, 'ngày không tồn tại');
eq(parseDividerDate('Tin nhắn đã được ghim', NOW), null, 'chữ lạ → không đoán');
eq(parseTime('9:05'), '09:05', 'giờ');

// --- che chữ khi chẩn đoán ---
eq(maskText('14:30'), '14:30', 'giữ giờ');
eq(maskText('Hôm nay'), 'Hôm nay', 'giữ Hôm nay');
eq(maskText('Thứ Hai, 02/11/2026'), 'Thứ Hai, 02/11/2026', 'giữ vạch ngày');
eq(maskText('1 mì trộn 45k'), '[13 ký tự]', 'che nội dung đơn');
eq(maskText('Chủ nhật ơi gọi lại'), '[19 ký tự]', 'che câu bắt đầu bằng Chủ nhật');

// --- ghép thứ tự khi cuộn ---
const order = [];
const store = new Map();
const m = uid => ({ uid });
eq(mergeSnapshot(order, store, [m('c'), m('d'), m('e')]), 3, 'lần quét 1');
eq(mergeSnapshot(order, store, [m('a'), m('b'), m('c')]), 2, 'lần quét 2 (cuộn lên)');
eq(mergeSnapshot(order, store, [m('d'), m('e'), m('f')]), 1, 'lần quét 3 (cuộn xuống)');
eq(order, ['a', 'b', 'c', 'd', 'e', 'f'], 'thứ tự đúng');

// --- bỏ chọn ở bảng Xem trước ---
const skipRes = [
  { result: 'order', reason: '', keys: ['a'] },
  { result: 'review', reason: 'x', keys: ['b', 'c'] },
  { result: 'skip', reason: 'Tin trò chuyện, không phải đơn', keys: ['d'] },
  { result: 'order', reason: '', keys: ['e'] },
];
eq(applyUserSkips_(skipRes, new Set(['a', 'c', 'd'])), 2, 'đếm số đơn bị bỏ chọn (không tính tin vốn đã bỏ qua)');
eq(skipRes.map(r => r.result), ['skip', 'skip', 'skip', 'order'], 'đơn bỏ chọn chuyển thành bỏ qua, đơn khác giữ nguyên');
eq(skipRes[1].reason, 'Anh bỏ chọn khi xem trước', 'ghi lý do bỏ chọn (kể cả khi chỉ bỏ chọn 1 tin trong đơn gộp)');
eq(skipRes[2].reason, 'Tin trò chuyện, không phải đơn', 'tin vốn bỏ qua giữ lý do cũ');

// --- sắp xếp đơn theo ngày ---
const D = (d) => new Date(2026, 10, d);
eq(dateOrder_([D(3), D(1), D(2)]), [1, 2, 0], 'sắp theo ngày');
eq(dateOrder_([D(2), D(1), D(2), D(1)]), [1, 3, 0, 2], 'cùng ngày giữ thứ tự cũ');
eq(dateOrder_(['', D(1), 'chữ', D(1)]), [1, 3, 0, 2], 'ô trống / không phải ngày xuống cuối');
eq(dateOrder_([D(1), D(2)]), [0, 1], 'đã đúng thứ tự thì không đổi');

// --- dọn lịch sử _DaXuLy ---
const CUT = D(10).getTime();
eq(countExpired_([D(1), D(5), D(10), D(12)], CUT), 2, 'xóa các dòng trước hạn ở đầu danh sách');
eq(countExpired_([D(1), D(11), D(2)], CUT), 1, 'dừng ở dòng đầu tiên chưa quá hạn');
eq(countExpired_(['', D(1)], CUT), 0, 'dòng đầu trống thì không xóa gì');
eq(countExpired_([], CUT), 0, 'tab trống');

// --- thông báo Bot Zalo ---
const SUM = { written: 3, mainSheet: 'Đơn', details: [
  { result: 'order', sender: 'Lan', time: '10:00', reason: '' },
  { result: 'review', sender: 'Minh', time: '10:05', reason: 'Không thấy SĐT, link bản đồ hoặc phí ship' },
  { result: 'review', sender: '', time: '', reason: 'Không rõ người gửi' },
] };
eq(writeNotice_(SUM, false), '⚠️ 2 tin cần kiểm tra (xem tab Cần kiểm tra):\n• Minh lúc 10:05: Không thấy SĐT, link bản đồ hoặc phí ship\n• (không rõ người gửi): Không rõ người gửi',
  'báo tin cần kiểm tra');
eq(writeNotice_(SUM, true).split('\n')[0], '✅ Đã ghi 3 đơn mới vào tab "Đơn".', 'bật báo mỗi lần Ghi');
eq(writeNotice_({ written: 0, details: [] }, true), '', 'không có gì thì không báo');
eq(writeNotice_({ written: 2, details: [] }, false), '', 'tắt báo mỗi lần Ghi, không có tin cần kiểm tra');
const many = { written: 0, details: Array.from({ length: 12 }, () => ({ result: 'review', sender: 'A', time: '', reason: 'x' })) };
eq(writeNotice_(many, false).split('\n').slice(-1)[0], '… và 2 tin nữa.', 'chỉ liệt kê 10 tin cần kiểm tra');

const ORD = [{ ctv: 'Lan', total: 100000, ck: 8000 }, { ctv: 'Minh', total: 250000, ck: 20000 }, { ctv: 'Lan', total: 60000, ck: 4800 }, { ctv: '', total: 0, ck: 0 }];
eq(summaryText_('Tổng kết đơn ngày 13/12/2026', ORD, 2, true),
  '📋 Tổng kết đơn ngày 13/12/2026\nTổng: 4 đơn – 410.000đ – CK CTV 32.800đ\n• Minh: 1 đơn – 250.000đ – CK 20.000đ\n• Lan: 2 đơn – 160.000đ – CK 12.800đ\n• (chưa có Tên CTV): 1 đơn – 0đ – CK 0đ\n⚠️ Còn 2 tin chờ duyệt ở tab Cần kiểm tra.',
  'tổng kết có tiền, xếp theo tiền');
eq(summaryText_('T', ORD, 0, false), '📋 T\nTổng: 4 đơn\n• Lan: 2 đơn\n• (chưa có Tên CTV): 1 đơn\n• Minh: 1 đơn\n✓ Không còn tin nào chờ duyệt.', 'không có cột tiền → chỉ đếm đơn');
eq(summaryText_('T', [], 0, true), '📋 T\nChưa có đơn nào được ghi.\n✓ Không còn tin nào chờ duyệt.', 'không có đơn');
eq(formatVnd_(1234567), '1.234.567đ', 'định dạng tiền');
eq(formatVnd_(0), '0đ', 'tiền 0');

eq(weekDays_('2026-12-13'), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'], 'tuần chứa Chủ nhật');
eq(weekDays_('2026-12-14')[0], '2026-12-14', 'thứ 2 là đầu tuần');
eq(weekDays_('2026-12-31').slice(-1)[0], '2027-01-03', 'tuần qua năm mới');

const SO = [
  { text: '1 cơm 40k\nship 5k\n0912 345 678\nCc Phenika', code: 'DH001' },
  { text: '1 mì 45k\n+84987654321', code: 'DH002' },
  { text: '1 trà 20k\n0912.345.678', code: 'DH003' },
];
eq(searchOrders_(SO, '0912345678').map(o => o.code), ['DH003', 'DH001'], 'tìm SĐT dù viết cách/chấm, mới nhất trước');
eq(searchOrders_(SO, '0987654321').map(o => o.code), ['DH002'], '+84 khớp với 0');
eq(searchOrders_(SO, 'phênika').map(o => o.code), ['DH001'], 'tìm chữ không phân biệt dấu, hoa/thường');
eq(searchOrders_(SO, 'ab').length, 0, 'ít hơn 3 ký tự thì không tìm');
eq(searchText_('xyz', [], true), '🔎 Không thấy đơn nào có "xyz" trong tab đơn hàng tuần này.', 'không thấy');
eq(searchText_('0912', [{ code: 'DH003', dateLabel: '07/12', ctv: 'Lan', total: 20000, text: '1 trà 20k' }], true),
  '🔎 "0912": 1 đơn\n\n1) DH003 – 07/12 – Lan – 20.000đ\n1 trà 20k', 'hiện kết quả tìm');

eq(reminderText_('23:10', 20), '', 'vừa ghi xong thì không nhắc');
eq(reminderText_('19:42', 230), '⏰ Lần ghi đơn cuối hôm nay lúc 19:42. Anh mở Zalo Web gom và ghi nốt đơn cuối ngày nhé.', 'lâu chưa ghi thì nhắc');
eq(reminderText_('', Infinity).startsWith('⏰ Hôm nay chưa có lần ghi đơn nào'), true, 'cả ngày chưa ghi');

eq(splitText_('abc\ndef\ngh', 7), ['abc\ndef', 'gh'], 'cắt tin ở chỗ xuống dòng');
eq(splitText_('abcdefghij', 4), ['abcd', 'efgh', 'ij'], 'dòng quá dài thì cắt cứng');
eq(splitText_('ngắn', 2000), ['ngắn'], 'tin ngắn giữ nguyên');

const cmdOf = s => parseBotCommand_(s).cmd;
eq(['hôm nay', 'Hôm Nay', '/homnay', 'hom nay', ' HÔM NAY ', 'hn', 'hôm nay?'].map(cmdOf), Array(7).fill('today'), 'lệnh hôm nay');
eq(['hôm qua', 'Hom qua', 'hq'].map(cmdOf), ['yesterday', 'yesterday', 'yesterday'], 'lệnh hôm qua');
eq(['tuần này', 'Tuan nay', 'tuần', 'đối soát'].map(cmdOf), Array(4).fill('week'), 'lệnh tuần này');
eq(['tuần trước', 'tuan truoc'].map(cmdOf), ['lastweek', 'lastweek'], 'lệnh tuần trước');
eq(parseBotCommand_('Tìm Phenika'), { cmd: 'search', arg: 'Phenika' }, 'lệnh tìm giữ nguyên chữ cần tìm');
eq(parseBotCommand_('tra 0912 345 678'), { cmd: 'search', arg: '0912 345 678' }, 'lệnh tra');
eq(parseBotCommand_('0912345678'), { cmd: 'search', arg: '0912345678' }, 'gửi riêng SĐT là tìm');
eq(['hi', '', 'hôm nay có đơn không', 'timeline'].map(cmdOf), ['help', 'help', 'help', 'help'], 'tin khác → hướng dẫn');

eq(maskUrls_('{"url":"https://script.google.com/macros/s/AKfycbxEXAMPLE0000/exec?bot=deadbeef"}'),
  '{"url":"https://script.google.com/macros/s/AKfycb…/exec?bot=***"}', 'che mã bí mật và ID Web App');

const P = s => parseBotCommand_(s);
eq(P('gửi nhóm hôm qua'), { cmd: 'group', period: { kind: 'day', n: 1 } }, 'gửi nhóm hôm qua');
eq(P('Gui nhom tuan'), { cmd: 'group', period: { kind: 'week', n: 0 } }, 'gửi nhóm tuần');
eq(P('gửi nhóm tuần trước'), { cmd: 'group', period: { kind: 'week', n: 1 } }, 'gửi nhóm tuần trước');
eq(P('gửi nhóm hn'), { cmd: 'group', period: { kind: 'day', n: 0 } }, 'gửi nhóm hôm nay');
eq(P('gửi nhóm'), { cmd: 'group', period: null }, 'gửi nhóm thiếu ngày → hướng dẫn');
eq(['ok', 'OK', 'Đồng ý', 'oke'].map(cmdOf), Array(4).fill('confirm'), 'xác nhận gửi');
eq(['hủy', 'Huy', 'thôi'].map(cmdOf), Array(3).fill('cancel'), 'hủy gửi');
eq(cmdOf('chọn nhóm'), 'pickgroup', 'chọn nhóm');
eq(groupSummaryText_('Chiết khấu CTV ngày 13/12/2026', ORD.concat([{ ctv: 'Hoa', ck: 1000 }, { ctv: 'Tú', ck: 500 }]), true),
  '📣 Chiết khấu CTV ngày 13/12/2026\nTổng: 6 đơn\n🥇 Minh: 1 đơn – 20.000đ\n🥈 Lan: 2 đơn – 12.800đ\n🥉 Hoa: 1 đơn – 1.000đ\n• Tú: 1 đơn – 500đ',
  'tin gửi nhóm: chỉ chiết khấu, có huy chương, bỏ dòng chưa có Tên CTV');
eq(groupSummaryText_('X', [], true), '📣 X\nChưa có đơn nào.', 'tin gửi nhóm khi không có đơn');

const GO = [{ ctv: 'Hoa❤️', ck: 5000 }, { ctv: 'Cúc', ck: 3000 }, { ctv: 'Lan', ck: 2000 }, { ctv: 'Bảo-Khánh Linh', ck: 1000 }];
eq(groupSummaryText_('X', GO, true, ['Hoa', 'cúc', 'Bao Khanh Linh']), '📣 X\nTổng: 1 đơn\n🥇 Lan: 1 đơn – 2.000đ', 'bỏ CTV gửi riêng khỏi tin nhóm (không phân biệt dấu, emoji)');
eq(excludedText_(GO, true, ['Hoa', 'Cúc']), '🙈 Không có trong tin nhóm (anh gửi riêng):\n• Hoa❤️: 1 đơn – 5.000đ\n• Cúc: 1 đơn – 3.000đ', 'số liệu CTV gửi riêng');
eq(excludedText_(GO, true, []), '', 'không bỏ ai');
eq(P('bỏ nhóm Hoa, Cúc, Bảo-Khánh Linh, Phúc-Vy'), { cmd: 'exclude', names: ['Hoa', 'Cúc', 'Bảo-Khánh Linh', 'Phúc-Vy'] }, 'lệnh bỏ nhóm');
eq(P('thêm nhóm Cúc'), { cmd: 'include', names: ['Cúc'] }, 'lệnh thêm nhóm');
eq(P('bỏ nhóm'), { cmd: 'exclude', names: [] }, 'bỏ nhóm không tên → xem danh sách');

eq(maskToken_('Địa chỉ không khả dụng: https://bot-api.zaloplatforms.com/bot111111:FakeTokenAbcXyz/sendMessage'),
  'Địa chỉ không khả dụng: https://bot-api.zaloplatforms.com/bot***/sendMessage', 'che Bot Token trong thông báo lỗi');

eq(groupTableRows_(GO, true, ['Hoa']), { count: 3, rows: [
  { rank: '🥇', name: 'Cúc', n: 1, ck: 3000 }, { rank: '🥈', name: 'Lan', n: 1, ck: 2000 }, { rank: '🥉', name: 'Bảo-Khánh Linh', n: 1, ck: 1000 }] },
  'dòng bảng ảnh: bỏ CTV gửi riêng, huy chương');
const GSPEC = tableSpec_({ title: 'T', sub: 'Tổng: 2 đơn', rows: [{ rank: '🥇', name: 'Lan', n: 2, ck: 9600 }], hasMoney: true });
const TR = tableRequests_('p1', GSPEC);
const cellTexts = reqs => reqs.filter(r => r.insertText && r.insertText.cellLocation).map(r => r.insertText.text);
eq(cellTexts(TR), ['#', 'CTV', 'Số đơn', 'Chiết khấu', '🥇', 'Lan', '2', '9.600đ'], 'bảng nhóm có đủ tiêu đề cột và số liệu');
eq(TR.find(r => r.createTable).createTable.rows, 2, 'bảng nhóm: 1 dòng tiêu đề + 1 dòng CTV');
eq(tableSpec_(GSPEC), GSPEC, 'mô tả bảng đã có thì giữ nguyên');
eq(tableHeight_(12), 84 + 13 * 30 + 20, 'chiều cao ảnh vừa 12 dòng');

const SUMO = [
  { ctv: 'Lan', total: 100000, ck: 8000 }, { ctv: 'Cúc', total: 300000, ck: 24000 },
  { ctv: 'Lan', total: 150000, ck: 12000 }, { ctv: '', total: 10000, ck: 0 },
];
const SSPEC = summaryTableSpec_('Tổng kết đơn ngày 13/12/2026', SUMO, 2, true);
eq(SSPEC.head, ['#', 'CTV', 'Số đơn', 'Tiền hàng', 'Chiết khấu'], 'bảng tổng kết có cột tiền hàng');
eq(SSPEC.rows, [['🥇', 'Cúc', '1', '300.000đ', '24.000đ'], ['🥈', 'Lan', '2', '250.000đ', '20.000đ'], ['🥉', '(chưa có Tên CTV)', '1', '10.000đ', '0đ']],
  'bảng tổng kết xếp theo tiền hàng, giống tin chữ');
eq(SSPEC.footer, ['', 'Tổng', '4', '560.000đ', '44.000đ'], 'dòng Tổng cuối bảng');
eq(SSPEC.sub, '⚠️ Còn 2 tin chờ duyệt ở tab ' + CONFIG.REVIEW_SHEET + '.', 'phụ đề báo tin chờ duyệt');
const TRS = tableRequests_('p1', SSPEC);
eq(TRS.find(r => r.createTable).createTable.rows, 5, 'bảng tổng kết: tiêu đề + 3 CTV + dòng Tổng');
eq(cellTexts(TRS).slice(-4), ['Tổng', '4', '560.000đ', '44.000đ'], 'ô trống của dòng Tổng không chèn chữ');
eq(TRS.filter(r => r.updateTableCellProperties && r.updateTableCellProperties.tableRange.location.rowIndex === 4)
  .map(r => r.updateTableCellProperties.tableCellProperties.tableCellBackgroundFill.solidFill.color.rgbColor), [rgb_(TABLE_STYLE.footer)], 'dòng Tổng có màu nền riêng');
eq(summaryTableSpec_('T', SUMO, 0, false).head, ['#', 'CTV', 'Số đơn'], 'không có cột tiền thì chỉ đếm đơn');
for (const spec of [GSPEC, tableSpec_({ title: 'T', sub: 'S', rows: [], hasMoney: false }), SSPEC, summaryTableSpec_('T', SUMO, 0, false)]) {
  const w = tableRequests_('p1', spec).filter(r => r.updateTableColumnProperties)
    .map(r => r.updateTableColumnProperties.tableColumnProperties.columnWidth.magnitude);
  eq(Math.min.apply(null, w) >= 32 && w.reduce((a, b) => a + b, 0) === spec.width - 2 * TABLE_STYLE.margin, true,
    'cột ≥ 32pt (Slides bắt buộc), tổng = độ rộng bảng: ' + spec.head.join('|') + ' rộng ' + spec.width);
}
eq(summaryText_('X', SUMO, 0, true).split('\n').slice(0, 3), ['📋 X', 'Tổng: 4 đơn – 560.000đ – CK CTV 44.000đ', '• Cúc: 1 đơn – 300.000đ – CK 24.000đ'], 'tin chữ tổng kết không đổi');
const PX = pptxParts_(540, 494);
eq(/<p:sldSz cx="6858000" cy="6273800"\/>/.test(PX['ppt/presentation.xml']), true, 'PowerPoint đúng khổ 540 × 494pt');
eq(Object.keys(PX).filter(k => !k.endsWith('.rels') && k !== '[Content_Types].xml')
  .every(k => PX['[Content_Types].xml'].includes('PartName="/' + k + '"')), true, 'mọi phần đều khai trong [Content_Types].xml');
{
  const bad = [];
  Object.keys(PX).filter(k => k.endsWith('.rels')).forEach(k => {
    const dir = k.replace(/_rels\/[^/]+$/, '');
    (PX[k].match(/Target="[^"]+"/g) || []).forEach(t => {
      const parts = (dir + t.slice(8, -1)).split('/');
      const out = [];
      parts.forEach(x => { if (x === '..') out.pop(); else if (x) out.push(x); });
      if (!PX[out.join('/')]) bad.push(k + ' → ' + t);
    });
  });
  eq(bad, [], 'mọi liên kết trong .rels trỏ tới phần có thật');
}

// --- xem riêng 1 CTV ---
const W0 = { kind: 'week', n: 0 };
eq(parseBotCommand_('ctv Lan'), { cmd: 'ctv', arg: 'Lan', period: W0 }, 'ctv: mặc định tuần này');
eq(parseBotCommand_('CTV ngo ha tuần trước'), { cmd: 'ctv', arg: 'ngo ha', period: { kind: 'week', n: 1 } }, 'ctv … tuần trước');
eq(parseBotCommand_('ctv Bảo-Khánh Linh tuần trước'), { cmd: 'ctv', arg: 'Bảo-Khánh Linh', period: { kind: 'week', n: 1 } }, 'ctv: tên có gạch nối');
eq(parseBotCommand_('ctv Hoa ❤️ hôm qua'), { cmd: 'ctv', arg: 'Hoa ❤️', period: { kind: 'day', n: 1 } }, 'ctv: tên có emoji + hôm qua');
eq(parseBotCommand_('ctv tùng hôm nay'), { cmd: 'ctv', arg: 'tùng', period: { kind: 'day', n: 0 } }, 'ctv … hôm nay');
eq(parseBotCommand_('ctv'), { cmd: 'ctv', arg: '', period: W0 }, 'ctv không tên');
eq(parseBotCommand_('ctv tuần'), { cmd: 'ctv', arg: '', period: W0 }, 'ctv chỉ có thời gian');
eq(cmdOf('ctvabc'), 'help', 'ctv phải cách tên');

eq(parseBotCommand_('check đơn ctv: Lan'), { cmd: 'check', arg: 'Lan' }, 'check đơn ctv: <tên>');
eq(parseBotCommand_('Check Đơn CTV Ngô Hà'), { cmd: 'check', arg: 'Ngô Hà' }, 'check đơn ctv không có dấu hai chấm');
eq(parseBotCommand_('check don ctv:Bảo-Khánh Linh'), { cmd: 'check', arg: 'Bảo-Khánh Linh' }, 'check không dấu, dính tên');
eq(parseBotCommand_('check Hoa❤️'), { cmd: 'check', arg: 'Hoa❤️' }, 'check <tên>');
eq(parseBotCommand_('check đơn ctv'), { cmd: 'check', arg: '' }, 'check thiếu tên');
eq(cmdOf('checkin'), 'help', 'check phải cách tên');
eq(parseBotCommand_('check Dona'), { cmd: 'check', arg: 'Dona' }, 'tên bắt đầu bằng "Don" không bị cắt');
eq(parseBotCommand_('check ctvien'), { cmd: 'check', arg: 'ctvien' }, 'tên bắt đầu bằng "ctv" không bị cắt');
eq(checkFileName_('Hoa❤️'), 'Check đơn - Hoa❤️.pdf', 'tên file PDF');
eq(checkFileName_('A/B: C'), 'Check đơn - A B C.pdf', 'bỏ ký tự cấm trong tên file');
const NAMES = ['Ngô Hà', 'Nguyễn Thị Hạnh', 'Lê Thu Hằng', 'Lê Văn Tùng', 'Hoa❤️', 'Bảo-Khánh Linh', 'Ngô Hà'];
eq(pickCtv_(NAMES, 'ha'), { name: 'Ngô Hà' }, 'trùng nguyên chữ thắng chứa chuỗi');
eq(pickCtv_(NAMES, 'Ngô Hà'), { name: 'Ngô Hà' }, 'trùng cả tên');
eq(pickCtv_(NAMES, 'tung'), { name: 'Lê Văn Tùng' }, 'gõ một chữ không dấu');
eq(pickCtv_(NAMES, 'hoa'), { name: 'Hoa❤️' }, 'tên có emoji');
eq(pickCtv_(NAMES, 'khanh linh'), { name: 'Bảo-Khánh Linh' }, 'tên có gạch nối');
eq(pickCtv_(NAMES, 'le'), { many: ['Lê Thu Hằng', 'Lê Văn Tùng'] }, 'khớp nhiều CTV');
eq(pickCtv_(NAMES, 'han'), { many: ['Bảo-Khánh Linh', 'Lê Thu Hằng', 'Nguyễn Thị Hạnh'] }, 'chứa chuỗi khớp nhiều');
eq(pickCtv_(NAMES, 'xyz'), { none: true }, 'không khớp');
eq(pickCtv_(['Ngô Hà', 'Ngô  Hà '], 'ngo'), { name: 'Ngô Hà' }, 'cùng CTV khác dấu cách tính là 1');
eq(pickCtv_(NAMES, '❤️'), { none: true }, 'chỉ emoji');

const CD = [
  { date: '2026-12-15', total: 100000, ck: 8000 },
  { date: '2026-12-14', total: 50000, ck: 4000 },
  { date: '2026-12-15', total: 30000, ck: 2400 },
];
eq(ctvDetailText_('Ngô Hà', 'tuần 14/12 – 20/12/2026', CD, true, true),
  '👤 Ngô Hà – tuần 14/12 – 20/12/2026\nTổng: 3 đơn – 180.000đ – CK 14.400đ\n\nT2 14/12: 1 đơn – 50.000đ – CK 4.000đ\nT3 15/12: 2 đơn – 130.000đ – CK 10.400đ',
  'xem CTV theo tuần, chia ngày');
eq(ctvDetailText_('Ngô Hà', 'ngày 15/12/2026', CD.slice(0, 1), true, false),
  '👤 Ngô Hà – ngày 15/12/2026\nTổng: 1 đơn – 100.000đ – CK 8.000đ', 'xem CTV 1 ngày');
eq(ctvDetailText_('Ngô Hà', 'tuần 14/12 – 20/12/2026', CD, false, true).split('\n')[3], 'T2 14/12: 1 đơn', 'không có cột tiền');
eq(ctvMissingText_('hoa', 'Hoa❤️', 'tuần 14/12 – 20/12/2026', W0),
  '👤 Hoa❤️ chưa có đơn nào trong tuần 14/12 – 20/12/2026.\nXem tuần trước: nhắn "ctv hoa tuần trước".', 'đầu tuần mới: gợi ý tuần trước');
eq(ctvMissingText_('hoa', 'Hoa❤️', 'ngày 14/12/2026', { kind: 'day', n: 0 }).split('\n')[1], 'Xem hôm qua: nhắn "ctv hoa hôm qua".', 'gợi ý hôm qua');
eq(ctvMissingText_('hoa', 'Hoa❤️', 'tuần 07/12 – 13/12/2026', { kind: 'week', n: 1 }), '👤 Hoa❤️ chưa có đơn nào trong tuần 07/12 – 13/12/2026.', 'tuần trước: không gợi ý thêm');
eq(ctvMissingText_('xyz', '', 'tuần 14/12 – 20/12/2026', W0), 'Không thấy CTV nào tên "xyz" trong tab đơn hàng.', 'không có CTV này');
eq(ctvDetailText_('Ngô Hà', 'ngày 15/12/2026', [], true, false), '👤 Ngô Hà – ngày 15/12/2026\nChưa có đơn nào.', 'CTV chưa có đơn');

// --- đếm tin bot gửi ---
eq(cmdOf('Hạn mức'), 'usage', 'lệnh hạn mức');
eq(cmdOf('han muc'), 'usage', 'hạn mức không dấu');
eq(cmdOf('đếm tin'), 'usage', 'lệnh đếm tin');
let U = usageAdd_(null, '2026-12', 'Trả lời tin nhắn', 'chữ', '14/12/2026');
U = usageAdd_(U, '2026-12', 'Trả lời tin nhắn', 'ảnh', '14/12/2026');
U = usageAdd_(U, '2026-12', 'Tổng kết 2h sáng', 'ảnh', '15/12/2026');
eq([U.total, U.since, U.purpose, U.type], [3, '14/12/2026', { 'Trả lời tin nhắn': 2, 'Tổng kết 2h sáng': 1 }, { 'chữ': 1, 'ảnh': 2 }], 'đếm theo mục và loại');
eq(usageText_(U, '2026-12').split('\n').slice(0, 5), ['📊 Tin bot đã gửi tháng 12/2026: 3', '(bắt đầu đếm từ 14/12/2026)',
  '• Trả lời tin nhắn: 2', '• Tổng kết 2h sáng: 1', 'Loại: 2 ảnh, 1 chữ'], 'tin hạn mức');
const U2 = usageAdd_(U, '2027-01', 'Khác', 'chữ', '01/01/2027');
eq([U2.month, U2.total, U2.since, U2.hist], ['2027-01', 1, '', { '2026-12': 3 }], 'sang tháng mới: đếm lại, tháng cũ vào lịch sử');
eq(usageText_(U, '2027-01').split('\n').slice(0, 2), ['📊 Tin bot đã gửi tháng 01/2027: 0', 'Các tháng trước: 12/2026: 3'], 'chưa gửi tin nào trong tháng mới');
let UH = null;
['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'].forEach(m => { UH = usageAdd_(UH, m, 'Khác', 'chữ', 'x'); });
eq(Object.keys(UH.hist).sort(), ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07'], 'chỉ giữ 6 tháng gần nhất');
eq(usageAdd_(U, '2026-12', 'Khác', 'chữ', 'x') !== U && U.total === 3, true, 'không sửa bảng đếm cũ');

// --- bỏ người nhận ---
const CH = [{ id: 'a1111', name: 'Anh' }, { id: 'b2222', name: 'Chị' }, { id: 'c3333', name: 'Anh' }];
eq(removeChats_(CH, '2'), { kept: [CH[0], CH[2]], removed: [CH[1]], bad: [] }, 'bỏ 1 người');
eq(removeChats_(CH, '1, 3').removed, [CH[0], CH[2]], 'bỏ nhiều người');
eq(removeChats_(CH, '4').bad, ['4'], 'số ngoài danh sách');
eq(removeChats_(CH, 'abc').bad, ['abc'], 'không phải số');
eq(removeChats_(CH, '').removed, [], 'không gõ gì');
eq(chatLabel_(CH[2]), 'Anh (…3333)', 'tên người nhận kèm mã để phân biệt người trùng tên');

print('\n' + passed + ' đạt, ' + failed + ' lỗi');
if (failed) throw new Error('Có test lỗi');
