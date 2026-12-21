// 後台「進修補助」分頁（登入的教練都能看，只有管理員能審核／刪除）。申請資料在 training/applications，附件在 training/files（點開才下載）。
(function () {
  var STATUS = { pending: ['待審核', 'amber'], approved: ['已核准', 'green'], rejected: ['未通過', 'red'] };
  var TYPES = ['image/jpeg', 'application/pdf'];
  var urls = [];
  var ADMIN = 'shian@fmc.local';
  var COACHES = ['shian', 'apple', 'sherry', 'jay', 'jenny', 'yoyo', 'dolly', 'elly'];

  function isAdmin() {
    var user = firebase.auth().currentUser;
    return !!user && user.email === ADMIN;
  }
  // 這只是畫面限制，資料庫規則仍允許所有教練讀寫
  firebase.auth().onAuthStateChanged(function (user) {
    document.getElementById('training-nav').style.display = user ? '' : 'none';
  });
  var coachSelect = document.getElementById('training-coach');
  COACHES.forEach(function (id) {
    var o = el('option', '', id + ' 教練');
    o.value = id;
    coachSelect.appendChild(o);
  });

  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  function toBlobUrl(f) {
    var bin = atob(f.data.split(',')[1]);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var type = TYPES.indexOf(f.type) >= 0 ? f.type : 'application/octet-stream';
    var url = URL.createObjectURL(new Blob([bytes], { type: type }));
    urls.push(url);
    return url;
  }

  function showFiles(id, box, btn) {
    btn.disabled = true;
    btn.textContent = '下載附件中…';
    fbdb.ref('training/files/' + id).once('value').then(function (snap) {
      box.textContent = '';
      Object.values(snap.val() || {}).forEach(function (f) {
        var url = toBlobUrl(f);
        var link = el('a', 'display:block;margin-top:8px;font-size:13px;color:var(--blue)', '⬇ ' + (f.kind === 'money' ? '金額證明｜' : '研習證明｜') + f.name);
        link.href = url;
        if (f.type === 'application/pdf') link.target = '_blank';
        else link.download = f.name.replace(/\.[^.]*$/, '') + '.jpg';
        box.appendChild(link);
        if (f.type === 'image/jpeg') {
          var img = el('img', 'max-width:100%;margin-top:6px;border:1px solid var(--border);border-radius:8px');
          img.src = url;
          box.appendChild(img);
        }
      });
      btn.remove();
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = '附件讀取失敗，再試一次';
      console.error(e);
    });
  }

  function money(n) { return '$' + Number(n || 0).toLocaleString(); }
  var MAX_PERCENT = 20, MAX_SUBSIDY = 6000;
  // 補助金額 = 申請金額 × 比例，四捨五入到元，單次研習最多 MAX_SUBSIDY
  function rawSubsidy(amount, percent) { return Math.round(Number(amount || 0) * percent / 100); }
  function subsidy(amount, percent) { return Math.min(MAX_SUBSIDY, rawSubsidy(amount, percent)); }
  function validPercent(p) { return Number.isInteger(p) && p >= 1 && p <= MAX_PERCENT; }

  function percentPicker(a) {
    var box = el('div', 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:12px;font-size:13px');
    var input = el('input', 'width:80px;margin:0');
    input.className = 'form-input';
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = 1;
    input.max = MAX_PERCENT;
    input.value = a.subsidyPercent || '';
    var result = el('b');
    function preview() {
      var p = Number(input.value);
      result.textContent = !validPercent(p) ? '請填 1～' + MAX_PERCENT
        : '補助 ' + money(subsidy(a.amount, p)) + (rawSubsidy(a.amount, p) > MAX_SUBSIDY ? '（已達單次上限）' : '');
    }
    input.oninput = preview;
    box.appendChild(el('span', '', '補助比例'));
    box.appendChild(input);
    box.appendChild(el('span', '', '%'));
    [10, 15, 20].forEach(function (p) {
      var b = el('button', 'padding:4px 10px', p + '%');
      b.type = 'button';
      b.className = 'btn';
      b.onclick = function () { input.value = p; preview(); };
      box.appendChild(b);
    });
    box.appendChild(result);
    preview();
    return { box: box, input: input };
  }

  function review(id, status, a, percent) {
    if (status === 'approved' && !validPercent(percent)) return alert('請先填補助比例（1～' + MAX_PERCENT + ' 的整數）');
    var note = prompt(status === 'approved'
      ? '核准補助 ' + money(subsidy(a.amount, percent)) + '（' + percent + '%）\n備註（可留空）'
      : '未通過原因（申請人看得到）', '');
    if (note === null) return;
    var user = firebase.auth().currentUser;
    fbdb.ref('training/applications/' + id).update({
      status: status,
      subsidyPercent: status === 'approved' ? percent : null,
      approvedAmount: status === 'approved' ? subsidy(a.amount, percent) : null,
      reviewNote: note.trim(),
      reviewedBy: user.email.split('@')[0],
      reviewedAt: firebase.database.ServerValue.TIMESTAMP
    }).then(function () {
      toast(status === 'approved' ? '已核准' : '已標記未通過');
      window.loadTraining();
    }).catch(function (e) { alert('儲存失敗：' + e.message); });
  }

  function remove(id, a) {
    if (!confirm('確定刪除 ' + a.coach + ' 教練的「' + a.title + '」？\n申請和附件會永久刪除，無法復原。')) return;
    var update = {};
    update['applications/' + id] = null;
    update['files/' + id] = null;
    fbdb.ref('training').update(update).then(function () {
      toast('已刪除');
      window.loadTraining();
    }).catch(function (e) { alert('刪除失敗：' + e.message); });
  }

  // 每位教練的申請筆數與金額
  function summary(rows, coach) {
    var box = document.getElementById('training-summary');
    box.textContent = '';
    var names = coach ? [coach] : COACHES.filter(function (c) {
      return rows.some(function (a) { return a.coach === c; });
    });
    if (!names.length) return;
    var table = el('table', 'width:100%;border-collapse:collapse;font-size:13px');
    function line(cells, bold) {
      var tr = el('tr', 'border-bottom:1px solid var(--border)' + (bold ? ';font-weight:700' : ''));
      cells.forEach(function (t, i) {
        tr.appendChild(el('td', 'padding:7px 4px;text-align:' + (i ? 'right' : 'left'), t));
      });
      table.appendChild(tr);
    }
    function total(list, key) {
      return money(list.reduce(function (n, a) { return n + Number(a[key] || 0); }, 0));
    }
    function stats(label, list, bold) {
      var by = function (s) { return list.filter(function (a) { return a.status === s; }); };
      line([label, list.length + ' 筆', total(list, 'amount'), total(by('approved'), 'approvedAmount'), total(by('pending'), 'amount')], bold);
    }
    line(['教練', '筆數', '研習總額', '已核准', '待審核'], true);
    names.forEach(function (c) {
      stats(c, rows.filter(function (a) { return a.coach === c; }));
    });
    if (names.length > 1) stats('合計', rows, true);
    var card = el('div', 'overflow-x:auto');
    card.className = 'card';
    card.appendChild(table);
    box.appendChild(card);
  }

  function card(id, a) {
    var s = STATUS[a.status] || [a.status, 'amber'];
    var c = el('div');
    c.className = 'card';
    var top = el('div', 'display:flex;justify-content:space-between;gap:10px;align-items:flex-start');
    top.appendChild(el('div', 'font-weight:700;font-size:15px', a.title));
    top.appendChild(el('span', 'white-space:nowrap;padding:3px 10px;border-radius:99px;font-size:11px;font-weight:700;background:var(--' + s[1] + '-bg);color:var(--' + s[1] + '-text)', s[0]));
    c.appendChild(top);
    c.appendChild(el('div', 'font-size:13px;color:var(--text2);margin-top:6px',
      a.coach + ' 教練・研習 ' + a.date + '・講師 ' + a.teacher + '・研習金額 $' + Number(a.amount || 0).toLocaleString() + '・送出 ' + new Date(a.createdAt).toLocaleDateString('zh-TW')));
    c.appendChild(el('div', 'font-size:13px;line-height:1.7;margin-top:10px;white-space:pre-wrap;overflow-wrap:anywhere', a.note));
    if (a.reviewedBy) {
      c.appendChild(el('div', 'font-size:12px;color:var(--text2);margin-top:8px',
        '審核人：' + a.reviewedBy + (a.reviewNote ? '・備註：' + a.reviewNote : '')));
    }
    if (a.status === 'approved') {
      c.appendChild(el('div', 'font-size:15px;font-weight:700;color:var(--green);margin-top:8px', a.subsidyPercent
        ? '核准 ' + money(a.approvedAmount) + '（研習金額 ' + money(a.amount) + ' 的 ' + a.subsidyPercent + '%）'
        : '尚未設定補助比例'));
    }
    var admin = isAdmin();
    var picker = admin ? percentPicker(a) : null;
    if (picker) c.appendChild(picker.box);
    var box = el('div');
    var see = el('button', '', '📎 查看附件（' + (a.fileNames || []).length + '）');
    see.className = 'btn';
    see.onclick = function () { showFiles(id, box, see); };
    var row = el('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px');
    row.appendChild(see);
    if (admin) [['approved', '✅ 核准'], ['rejected', '✖ 未通過']].forEach(function (x) {
      if (a.status === x[0] && x[0] === 'rejected') return;
      var b = el('button', '', a.status === x[0] ? '💾 更新比例' : x[1]);
      b.className = 'btn';
      b.onclick = function () { review(id, x[0], a, Number(picker.input.value)); };
      row.appendChild(b);
    });
    var del = el('button', 'margin-left:auto', '🗑️ 刪除');
    del.className = 'btn btn-danger';
    del.onclick = function () { remove(id, a); };
    if (admin) row.appendChild(del);
    c.appendChild(row);
    c.appendChild(box);
    return c;
  }

  window.loadTraining = function () {
    if (!firebase.auth().currentUser) return;
    var coach = document.getElementById('training-coach').value;
    var list = document.getElementById('training-list');
    var cnt = document.getElementById('training-count');
    var filter = document.getElementById('training-filter').value;
    list.textContent = '載入中...';
    fbdb.ref('training/applications').once('value').then(function (snap) {
      urls.forEach(URL.revokeObjectURL);
      urls = [];
      var all = Object.entries(snap.val() || {}).sort(function (a, b) { return b[1].createdAt - a[1].createdAt; });
      var mine = all.filter(function (e) { return !coach || e[1].coach === coach; });
      summary(mine.map(function (e) { return e[1]; }), coach);
      var shown = mine.filter(function (e) { return !filter || e[1].status === filter; });
      var pending = mine.filter(function (e) { return e[1].status === 'pending'; }).length;
      cnt.textContent = '共 ' + mine.length + ' 筆，待審核 ' + pending + ' 筆';
      list.textContent = shown.length ? '' : '沒有符合的申請';
      shown.forEach(function (e) { list.appendChild(card(e[0], e[1])); });
    }).catch(function (e) {
      list.textContent = '讀取失敗：' + e.message;
    });
  };
})();
