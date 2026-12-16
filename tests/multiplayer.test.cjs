// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// word-guess online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => { delete window.RTCPeerConnection; });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  const pages = [host, guest];
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3500);
  const info = async p => p.evaluate(() => ({
    result: document.getElementById('result').textContent,
    count: document.getElementById('hud-count').textContent,
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    ovText: document.getElementById('ov-text').textContent,
    actions: [...document.querySelectorAll('#actions button')].map(b => b.textContent),
    board: document.getElementById('board').innerText.replace(/\s+/g, ''),
    rival: document.getElementById('rival').innerText.replace(/\s+/g, ''),
  }));
  const show = async label => console.log(label, 'HOST', JSON.stringify(await info(host)), 'GUEST', JSON.stringify(await info(guest)));
  await show('join');

  const words = ['crane', 'slate', 'audio', 'raise', 'clout', 'point', 'brick', 'fjord', 'glyph', 'waltz', 'jumpy', 'zesty', 'proxy', 'zebra', 'quilt', 'joker', 'vivid', 'boxer', 'fuzzy'];
  let wi = 0;
  async function playMatch(label) {
    for (let turn = 0; turn < 14; turn++) {
      // wait for someone's turn or game over overlay on both
      let actor = -1;
      for (let i = 0; i < 50; i++) {
        const h = await info(host), g = await info(guest);
        if (h.overlay && g.overlay) { console.log(label, 'over overlay both:', h.ovText, '|', g.ovText); return true; }
        const myTurn = s => /Your turn|you guess first|one last guess/i.test(s.result) && !s.overlay;
        if (myTurn(h) && !/Waiting/.test(h.result)) actor = 0;
        else if (myTurn(g) && !/Waiting/.test(g.result)) actor = 1;
        if (actor >= 0) break;
        await sleep(300);
      }
      if (actor < 0) { await show(label + ' STUCK'); return false; }
      const word = words[wi++ % words.length];
      console.log(label, 'turn', turn, 'actor', actor === 0 ? 'HOST' : 'GUEST', 'word', word);
      await pages[actor].keyboard.type(word);
      await pages[actor].keyboard.press('Enter');
      await sleep(1600);
      await show(label + ' after');
    }
    await show(label + ' end-loop');
    const h = await info(host), g = await info(guest);
    return h.overlay && g.overlay;
  }
  const ok1 = await playMatch('match1');
  console.log('match1 complete:', ok1);
  if (ok1) {
    // privacy: guest board must not contain host letters row; check rival grid has no letters
    const g = await info(guest);
    console.log('guest rival grid letters present:', /[A-Za-z]/.test(g.rival), JSON.stringify(g.rival));
    // rematch: click first action button (Play again?) on both
    for (const p of pages) {
      const btns2 = await p.$$('#actions button');
      console.log('actions:', await p.evaluate(() => [...document.querySelectorAll('#actions button')].map(b => b.textContent)));
      if (btns2.length) await btns2[0].click();
      await sleep(1000);
    }
    await sleep(2500);
    await show('rematch');
    const ok2 = await playMatch('match2');
    console.log('match2 complete:', ok2);
  }
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.forEach(l => console.log(l)); process.exit(1); });
