// 教練密碼登入。需在 firebase.initializeApp() 之後載入。
// 帳號是內部代號（不是任何人的真實信箱），教練只要選名字、輸入密碼。
(function () {
  var COACHES = ['shian', 'apple', 'sherry', 'jay', 'jenny', 'yoyo', 'dolly', 'elly'];
  var auth = firebase.auth();
  var overlay, outBtn, sawLoggedOut = false;

  function el(tag, css, text) {
    var e = document.createElement(tag);
    e.style.cssText = css;
    if (text) e.textContent = text;
    return e;
  }

  function showLogin() {
    if (overlay) return;
    var field = 'display:block;width:100%;box-sizing:border-box;margin-bottom:12px;padding:12px;font-size:16px;border:1px solid #ccc;border-radius:8px;background:#fff;color:#111';
    overlay = el('div', 'position:fixed;inset:0;z-index:2147483647;background:#111;display:flex;align-items:center;justify-content:center;padding:20px;font-family:sans-serif');
    var form = el('form', 'background:#fff;color:#111;border-radius:14px;padding:24px;width:100%;max-width:320px');
    form.appendChild(el('div', 'font-size:18px;font-weight:700;margin-bottom:16px', 'FMC 教練登入'));
    var sel = el('select', field);
    COACHES.forEach(function (id) {
      var o = document.createElement('option');
      o.value = id;
      o.textContent = id + ' 教練';
      sel.appendChild(o);
    });
    var pw = el('input', field);
    pw.type = 'password';
    pw.placeholder = '請輸入密碼';
    pw.autocomplete = 'current-password';
    var btn = el('button', 'width:100%;padding:12px;font-size:16px;border:0;border-radius:8px;background:#111;color:#fff;cursor:pointer', '登入');
    var err = el('div', 'color:#c00;font-size:13px;margin-top:10px;min-height:18px');
    form.appendChild(sel); form.appendChild(pw); form.appendChild(btn); form.appendChild(err);
    form.onsubmit = function (ev) {
      ev.preventDefault();
      btn.disabled = true; err.textContent = '';
      auth.signInWithEmailAndPassword(sel.value + '@fmc.local', pw.value).catch(function (e) {
        btn.disabled = false;
        err.textContent = e.code === 'auth/too-many-requests' ? '嘗試太多次，請稍後再試'
          : e.code === 'auth/network-request-failed' ? '網路連線失敗' : '密碼錯誤';
      });
    };
    overlay.appendChild(form);
    document.body.appendChild(overlay);
  }

  function showLogout() {
    if (outBtn) return;
    outBtn = el('button', 'position:fixed;left:8px;bottom:8px;z-index:9999;padding:4px 10px;font-size:11px;border:1px solid #999;border-radius:6px;background:#fff;color:#333;opacity:.7;cursor:pointer', '登出');
    outBtn.onclick = function () {
      if (confirm('確定要登出嗎？')) auth.signOut().then(function () { location.reload(); });
    };
    document.body.appendChild(outBtn);
  }

  auth.onAuthStateChanged(function (user) {
    if (!user) { sawLoggedOut = true; showLogin(); return; }
    // 登入前的資料讀取已被拒絕，重新整理才會載入
    if (sawLoggedOut) { location.reload(); return; }
    showLogout();
  });
})();
