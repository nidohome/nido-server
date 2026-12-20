// Zeigt einen Code, den jemand in Nido eingibt. Danach wechselt der Fernseher von selbst ins Live-Album.
(function () {
  var msg = document.getElementById('msg');
  function put(tag, text, cls) { var e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; msg.appendChild(e); }
  function ask(method, path, done) { var x = new XMLHttpRequest(); x.open(method, path); x.setRequestHeader('X-Nido', '1'); x.timeout = 15000; x.onloadend = function () { var d = null; try { d = JSON.parse(x.responseText); } catch (e) { /* kein JSON */ } done(x.status, d || {}); }; x.send(); }
  function start() {
    ask('POST', '/tv/code', function (s, d) {
      msg.textContent = '';
      if (s !== 200) { put('h1', 'Nido am Fernseher'); put('p', d.error || 'Der Nido Server ist gerade nicht erreichbar.'); setTimeout(start, 5000); return; }
      put('h1', 'Nido am Fernseher'); put('p', 'Öffne in Nido Photos einen geteilten Link, wähle „Auf Fernseher zeigen“ und gib diesen Code ein.'); put('div', d.code.slice(0, 3) + ' ' + d.code.slice(3), 'code'); wait(d.id);
    });
  }
  function wait(id) { ask('GET', '/tv/code?id=' + id, function (s, d) { if (d.path) location.href = d.path; else if (s === 404) start(); else setTimeout(function () { wait(id); }, 2000); }); }
  start();
})();
