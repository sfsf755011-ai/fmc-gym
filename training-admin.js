// 後台「進修補助」分頁。申請資料在 training/applications，附件在 training/files（點開才下載）。
(function () {
  var STATUS = { pending: ['待審核', 'amber'], approved: ['已核准', 'green'], rejected: ['未通過', 'red'] };
  var TYPES = ['image/jpeg', 'application/pdf'];
  var urls = [];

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
        var link = el('a', 'display:block;margin-top:8px;font-size:13px;color:var(--blue)', '⬇ ' + f.name);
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

  function review(id, status) {
    var note = prompt(status === 'approved' ? '核准備註（可留空）' : '未通過原因（申請人看得到）', '');
    if (note === null) return;
    var user = firebase.auth().currentUser;
    fbdb.ref('training/applications/' + id).update({
      status: status,
      reviewNote: note.trim(),
      reviewedBy: user.email.split('@')[0],
      reviewedAt: firebase.database.ServerValue.TIMESTAMP
    }).then(function () {
      toast(status === 'approved' ? '已核准' : '已標記未通過');
      window.loadTraining();
    }).catch(function (e) { alert('儲存失敗：' + e.message); });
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
      a.coach + ' 教練・研習 ' + a.date + '・講師 ' + a.teacher + '・申請金額 $' + Number(a.amount || 0).toLocaleString() + '・送出 ' + new Date(a.createdAt).toLocaleDateString('zh-TW')));
    c.appendChild(el('div', 'font-size:13px;line-height:1.7;margin-top:10px;white-space:pre-wrap;overflow-wrap:anywhere', a.note));
    if (a.reviewedBy) {
      c.appendChild(el('div', 'font-size:12px;color:var(--text2);margin-top:8px',
        '審核人：' + a.reviewedBy + (a.reviewNote ? '・備註：' + a.reviewNote : '')));
    }
    var box = el('div');
    var see = el('button', '', '📎 查看附件（' + (a.fileNames || []).length + '）');
    see.className = 'btn';
    see.onclick = function () { showFiles(id, box, see); };
    var row = el('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px');
    row.appendChild(see);
    [['approved', '✅ 核准'], ['rejected', '✖ 未通過']].forEach(function (x) {
      if (a.status === x[0]) return;
      var b = el('button', '', x[1]);
      b.className = 'btn';
      b.onclick = function () { review(id, x[0]); };
      row.appendChild(b);
    });
    c.appendChild(row);
    c.appendChild(box);
    return c;
  }

  window.loadTraining = function () {
    var list = document.getElementById('training-list');
    var cnt = document.getElementById('training-count');
    var filter = document.getElementById('training-filter').value;
    list.textContent = '載入中...';
    fbdb.ref('training/applications').once('value').then(function (snap) {
      urls.forEach(URL.revokeObjectURL);
      urls = [];
      var all = Object.entries(snap.val() || {}).sort(function (a, b) { return b[1].createdAt - a[1].createdAt; });
      var shown = all.filter(function (e) { return !filter || e[1].status === filter; });
      var pending = all.filter(function (e) { return e[1].status === 'pending'; }).length;
      cnt.textContent = '共 ' + all.length + ' 筆，待審核 ' + pending + ' 筆';
      list.textContent = shown.length ? '' : '沒有符合的申請';
      shown.forEach(function (e) { list.appendChild(card(e[0], e[1])); });
    }).catch(function (e) {
      list.textContent = '讀取失敗：' + e.message;
    });
  };
})();
