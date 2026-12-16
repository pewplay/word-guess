// Word Guess by PewPlay — zero-bar notebook HUD (mode top-left, big
// guess scoreboard top-centre, red fullscreen top-right also in the
// menu, mini ping bottom-left online only) over the original word
// list, Daily/Unlimited solo, green/amber/gray clues and statistics.
// Added duel
// on the SAME secret word: vs Computer, 2 players passing the device
// (letters hidden, only colours shown for the rival) and Online lobby.
// Turn-based, so no pewplay-net.js / latency rule 4a and no lag-test:
// a guess is one reliable event. Online the host arbitrates and the
// secret word never reaches the guest until the game is over; the
// guest only receives turn, counts and colour marks (plus its own
// guesses echoed back). Every relay payload carries k: type.
(function () {
  'use strict';
  var GAME_ID = 'word-guess';
  var ANSWERS = window.WORD_LIST.answers;
  var VALID_ALL = window.WORD_LIST.valid.concat(ANSWERS);
  var VALID = {};
  VALID_ALL.forEach(function (w) { VALID[w] = 1; });
  var ROWS = ['QWERTYUIOP', 'ASDFGHJKL', '<ZXCVBNM>'];
  var LEVELS = ['Easy', 'Normal', 'Hard'];
  var EPOCH = Date.UTC(2026, 0, 1);
  var REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var REVEAL = REDUCED ? 0.05 : 0.95;

  /* ---------- storage (old keys kept: mode/daily/stats-0/stats-1/muted) ---------- */
  function store(k, v) {
    try {
      if (v === undefined) {
        var raw = localStorage.getItem(GAME_ID + ':' + k);
        return raw === null ? null : JSON.parse(raw);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) {}
    return v;
  }

  /* ---------- sound (from code) ---------- */
  var muted = store('muted') === true;
  var audio = null;
  function tone(f, d, type, vol, delay) {
    if (muted) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      var t = audio.currentTime + (delay || 0);
      var o = audio.createOscillator(), g = audio.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(vol || 0.06, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(audio.destination);
      o.start(t); o.stop(t + d + 0.02);
    } catch (e) {}
  }
  function sKey() { tone(520, 0.03, 'square', 0.035); }
  function sBad() { tone(160, 0.1, 'square', 0.05); }
  function sReveal(marks) {
    marks.forEach(function (c, i) {
      tone(c === 'g' ? 660 : c === 'y' ? 520 : 330, 0.08, 'triangle', 0.07, i * 0.12 + 0.05);
    });
  }
  function sWin() { [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.16, 'triangle', 0.08, i * 0.11); }); }
  function sLose() { [392, 330, 262].forEach(function (f, i) { tone(f, 0.18, 'triangle', 0.07, i * 0.13); }); }

  /* ---------- core scoring (original) ---------- */
  function score(guess, ans) {
    var res = ['x', 'x', 'x', 'x', 'x'], left = {}, i;
    for (i = 0; i < 5; i++) {
      if (guess[i] === ans[i]) res[i] = 'g';
      else left[ans[i]] = (left[ans[i]] || 0) + 1;
    }
    for (i = 0; i < 5; i++) if (res[i] !== 'g' && left[guess[i]]) { res[i] = 'y'; left[guess[i]]--; }
    return res;
  }
  function pattern(guess, ans) { // numeric code 0..242, for the solver
    var m = score(guess, ans), code = 0;
    for (var i = 0; i < 5; i++) code = code * 3 + (m[i] === 'g' ? 2 : m[i] === 'y' ? 1 : 0);
    return code;
  }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function todayNo() { return Math.floor((Date.now() - EPOCH) / 86400000); }
  function dailyAnswer(day) { return ANSWERS[((day % ANSWERS.length) + ANSWERS.length) % ANSWERS.length]; }

  /* ---------- computer solver ----------
     Easy: a word that fits the clues, but about 1 guess in 4 wasted on
     a random valid word (simulated mean ~4.1 guesses, ~4% unsolved in 6).
     Normal: a random word that fits every clue (mean ~3.5).
     Hard: the valid word with the most informative colour pattern over
     the remaining answers, opening CRANE (mean ~3.0, always within 4). */
  function candidates(history) {
    return ANSWERS.filter(function (w) {
      return history.every(function (h) { return pattern(h.word, w) === h.code; });
    });
  }
  function cpuGuess(level, history) {
    var cands = candidates(history);
    if (!cands.length) return pick(VALID_ALL);
    if (level === 0) {
      if (history.length && Math.random() < 0.25) return pick(VALID_ALL);
      return pick(cands);
    }
    if (level === 1) return pick(cands);
    if (!history.length) return 'crane';
    var candSet = {};
    cands.forEach(function (w) { candSet[w] = 1; });
    var buckets = new Int32Array(243), best = cands[0], bestE = -1;
    for (var gi = 0; gi < VALID_ALL.length; gi++) {
      var g = VALID_ALL[gi];
      buckets.fill(0);
      for (var ci = 0; ci < cands.length; ci++) buckets[pattern(g, cands[ci])]++;
      var e = 0;
      for (var b = 0; b < 243; b++) if (buckets[b]) {
        var p = buckets[b] / cands.length;
        e -= p * Math.log2(p);
      }
      if (candSet[g]) e += 0.001;
      if (e > bestE) { bestE = e; best = g; }
    }
    return best;
  }

  /* ---------- state ---------- */
  var mode = 'solo';           // solo | cpu | duo | online
  var soloMode = store('mode') === 1 ? 1 : 0;   // 0 Daily, 1 Unlimited (old key)
  var level = [0, 1, 2].indexOf(store('level')) >= 0 ? store('level') : 1;
  var S = null;                // {answer, first, turn, phase, winner, reason, finalFor, players:[{guesses,marks},{guesses,marks}]}
  var current = '';
  var playing = false, paused = false, panelOpen = false, panelKind = '';
  var revealing = false, revealPlayer = -1, shakeRow = false;
  var recorded = false, demoMode = false;
  var firstNext = { cpu: 0, duo: 0 };
  var timers = [];
  var room = null, mySlot = 0, seq = 0, appliedSeq = -1, gameNo = 0;
  var againMe = false, againPeer = false, pendingGuess = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false;

  function newPlayers() {
    return [{ guesses: [], marks: [] }, { guesses: [], marks: [] }];
  }
  function names() {
    if (mode === 'cpu') return ['You', 'Computer'];
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    if (mode === 'online') return mySlot === 0 ? ['You', 'Rival'] : ['Rival', 'You'];
    return ['You', ''];
  }
  function meIdx() { return mode === 'online' ? mySlot : 0; }
  function viewIdx() {
    // cpu/online: always my own board (rival letters are never shown);
    // duo: the player who just guessed, until the pass screen covers it.
    if (mode === 'duo') return revealing && revealPlayer >= 0 ? revealPlayer : (S ? S.turn : 0);
    return meIdx();
  }
  function stats(m) {
    return store('stats-' + m) || { played: 0, wins: 0, streak: 0, maxStreak: 0, dist: [0, 0, 0, 0, 0, 0] };
  }

  /* ---------- tiny scheduler (pausable) ---------- */
  function after(sec, fn) {
    var t = { left: sec, fn: fn, dead: false };
    timers.push(t);
    return t;
  }
  function clearTimers() { timers.forEach(function (t) { t.dead = true; }); timers = []; }

  /* ---------- duel rules ----------
     Alternate guesses on the same word, six each. Whoever solves it in
     fewer guesses wins: if the first to solve has used more guesses
     than the rival, the rival gets one equalising guess (solving too
     is a draw). If nobody solves it, most greens wins, then most
     yellows, then a draw. */
  function feedbackTotals(idx) {
    var g = 0, y = 0;
    S.players[idx].marks.forEach(function (row) {
      row.forEach(function (c) { if (c === 'g') g++; else if (c === 'y') y++; });
    });
    return [g, y];
  }
  function endDuel(winner, reason) {
    S.phase = 'over'; S.winner = winner; S.reason = reason;
  }
  // Applies one scored guess; returns 'over' | 'final' | 'next'.
  function applyGuess(idx, word) {
    var marks = score(word, S.answer);
    S.players[idx].guesses.push(word);
    S.players[idx].marks.push(marks);
    var other = 1 - idx;
    var solved = word === S.answer;
    if (solved) {
      if (S.finalFor === idx) { endDuel(-1, 'Both found it in ' + S.players[idx].guesses.length + ' guesses.'); }
      else if (S.players[other].guesses.length < S.players[idx].guesses.length) {
        S.finalFor = other; S.solver = idx; S.turn = other;
        return 'final';
      } else {
        endDuel(idx, names()[idx] + ' found it in ' + S.players[idx].guesses.length + ' guesses.');
      }
      return 'over';
    }
    if (S.finalFor === idx) {
      endDuel(S.solver, names()[S.solver] + ' found it in ' + S.players[S.solver].guesses.length + ' guesses.');
      return 'over';
    }
    if (S.players[0].guesses.length >= 6 && S.players[1].guesses.length >= 6) {
      var a = feedbackTotals(0), b = feedbackTotals(1);
      if (a[0] !== b[0]) endDuel(a[0] > b[0] ? 0 : 1, 'Nobody found it. Most green tiles wins.');
      else if (a[1] !== b[1]) endDuel(a[1] > b[1] ? 0 : 1, 'Nobody found it. Most yellow tiles wins.');
      else endDuel(-1, 'Nobody found it, and the colours are level.');
      return 'over';
    }
    S.turn = other;
    return 'next';
  }

  /* ---------- DOM ---------- */
  var $ = function (id) { return document.getElementById(id); };
  var startEl, stageEl, hudEl, hudModeName, hudTurn, hudCount, hudNote, scoreEl,
      sbNameL, sbNameR, sbScoreL, sbScoreR, sbMid, sbSideL, sbSideR, resultEl, boardEl,
      rivalBox, rivalEl, rivalLabel, rivalNote, mainLabel, keysEl,
      overlayEl, recordEl, copyBtn, resignBtn;
  function setResult(t) { resultEl.textContent = t; }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  var MARK = { g: '✓', y: '~', x: '' };
  var MARK_WORD = { g: 'right spot', y: 'wrong spot', x: 'not in the word' };

  function keyStateFor(idx) {
    var st = {}, rank = { g: 3, y: 2, x: 1 };
    if (!S) return st;
    S.players[idx].guesses.forEach(function (g, r) {
      for (var i = 0; i < 5; i++) {
        var k = g[i], m = S.players[idx].marks[r][i];
        if (!st[k] || rank[m] > rank[st[k]]) st[k] = m;
      }
    });
    return st;
  }
  function inputOpen() {
    if (!playing || !S || S.phase !== 'play' || panelOpen || revealing || pendingGuess) return false;
    if (mode === 'solo') return true;
    if (mode === 'cpu') return S.turn === 0;
    if (mode === 'duo') return true;
    return S.turn === mySlot; // online
  }
  function render() {
    if (!S) return;
    var view = viewIdx(), rival = 1 - view;
    var n = names();
    // HUD: mode panel top-left, big guess scoreboard top-centre
    stageEl.classList.toggle('duel', mode !== 'solo');
    if (mode === 'solo') {
      hudModeName.textContent = soloMode === 0 ? 'Daily #' + (todayNo() + 1) : 'Unlimited';
      hudTurn.textContent = S.phase === 'over' ? 'Game over'
        : (6 - S.players[0].guesses.length) + ' tries left';
      hudCount.textContent = S.players[0].guesses.length + ' / 6 guesses';
      sbNameL.textContent = 'You'; sbScoreL.textContent = S.players[0].guesses.length;
      sbNameR.textContent = 'Tries left';
      sbScoreR.textContent = Math.max(0, 6 - S.players[0].guesses.length);
      sbMid.textContent = 'FIVE LETTERS · SIX TRIES';
      sbSideL.classList.add('turn'); sbSideR.classList.remove('turn');
    } else {
      hudModeName.textContent = mode === 'cpu' ? 'vs Computer · ' + LEVELS[level]
        : mode === 'duo' ? '2 players' : 'Online duel';
      hudTurn.textContent = S.phase === 'over' ? 'Game over'
        : (S.finalFor === S.turn ? 'Last guess: ' : 'Turn: ') + n[S.turn];
      hudCount.textContent = n[0] + ' ' + S.players[0].guesses.length + ' · ' + n[1] + ' ' + S.players[1].guesses.length;
      sbNameL.textContent = n[0]; sbScoreL.textContent = S.players[0].guesses.length;
      sbNameR.textContent = n[1]; sbScoreR.textContent = S.players[1].guesses.length;
      sbMid.textContent = S.phase === 'over' ? 'GAME OVER' : 'FEWEST GUESSES WINS';
      sbSideL.classList.toggle('turn', S.phase === 'play' && S.turn === 0);
      sbSideR.classList.toggle('turn', S.phase === 'play' && S.turn === 1);
    }
    // main board
    mainLabel.textContent = mode === 'solo' ? '' : n[view] + (mode === 'duo' ? ' — your board' : '');
    var p = S.players[view], html = '';
    for (var r = 0; r < 6; r++) {
      var isCurrent = r === p.guesses.length && S.phase === 'play' && view === (mode === 'duo' ? S.turn : meIdx()) && !revealing;
      html += '<div class="brow' + (isCurrent && shakeRow ? ' shake' : '') +
        (S.phase === 'over' && S.winner === view && r === p.guesses.length - 1 && p.guesses[r] === S.answer ? ' bounce' : '') + '" role="row">';
      for (var c = 0; c < 5; c++) {
        if (r < p.guesses.length) {
          var m = p.marks[r][c], ch = p.guesses[r][c];
          var flip = revealing && revealPlayer === view && r === p.guesses.length - 1;
          html += '<div class="tile ' + m + (flip ? ' flip' : '') + '"' +
            (flip ? ' style="animation-delay:' + (c * 0.12) + 's"' : '') +
            ' role="gridcell" aria-label="' + ch.toUpperCase() + ', ' + MARK_WORD[m] + '">' +
            esc(ch.toUpperCase()) + (MARK[m] ? '<span class="mark" aria-hidden="true">' + MARK[m] + '</span>' : '') + '</div>';
        } else if (isCurrent && current[c]) {
          html += '<div class="tile typed' + (c === current.length - 1 ? ' pop' : '') + '" role="gridcell">' + esc(current[c].toUpperCase()) + '</div>';
        } else {
          html += '<div class="tile" role="gridcell"></div>';
        }
      }
      html += '</div>';
    }
    boardEl.innerHTML = html;
    // rival colours only (never letters)
    if (mode === 'solo') {
      rivalBox.classList.add('hidden');
    } else {
      rivalBox.classList.remove('hidden');
      rivalLabel.textContent = n[rival];
      var rp = S.players[rival], rh = '';
      for (var rr = 0; rr < 6; rr++) {
        rh += '<div class="rrow">';
        for (var cc = 0; cc < 5; cc++) {
          if (rr < rp.marks.length) {
            var rm = rp.marks[rr][cc];
            var rflip = revealing && revealPlayer === rival && rr === rp.marks.length - 1;
            rh += '<div class="rtile ' + rm + (rflip ? ' flip' : '') + '"' +
              (rflip ? ' style="animation-delay:' + (cc * 0.12) + 's"' : '') +
              ' aria-label="' + MARK_WORD[rm] + '">' + MARK[rm] + '</div>';
          } else rh += '<div class="rtile"></div>';
        }
        rh += '</div>';
      }
      rivalEl.innerHTML = rh;
      rivalNote.textContent = rp.guesses.length + ' / 6 guesses · colours only';
    }
    // keyboard for the viewing player
    var st = keyStateFor(view), open = inputOpen(), kh = '';
    ROWS.forEach(function (row) {
      kh += '<div class="krow">';
      row.split('').forEach(function (ch) {
        if (ch === '<' || ch === '>') {
          kh += '<button class="key wide" type="button" data-ch="' + ch + '"' + (open ? '' : ' disabled') +
            ' aria-label="' + (ch === '<' ? 'Delete letter' : 'Enter guess') + '">' + (ch === '<' ? '⌫' : 'ENTER') + '</button>';
        } else {
          var ks = st[ch.toLowerCase()];
          kh += '<button class="key' + (ks ? ' ' + ks : '') + '" type="button" data-ch="' + ch + '"' + (open ? '' : ' disabled') +
            ' aria-label="Letter ' + ch + (ks ? ', ' + MARK_WORD[ks] : '') + '">' + ch +
            (ks && MARK[ks] ? '<span class="mark" aria-hidden="true">' + MARK[ks] + '</span>' : '') + '</button>';
        }
      });
      kh += '</div>';
    });
    keysEl.innerHTML = kh;
    copyBtn.classList.toggle('hidden', !(mode === 'solo' && S.phase === 'over'));
    resignBtn.classList.toggle('hidden', !(S.phase === 'play' && !panelOpen));
    resignBtn.textContent = mode === 'solo' ? 'Give up' : 'Resign';
  }
  function clearBoardDom() { // duo pass screen: no letters left in the DOM
    boardEl.innerHTML = ''; keysEl.innerHTML = ''; rivalEl.innerHTML = '';
  }

  /* ---------- panels ---------- */
  function showPanel(eyebrow, title, text, buttons, kind) {
    panelOpen = true; panelKind = kind || '';
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = title;
    $('ov-text').textContent = text;
    var box = $('actions');
    box.innerHTML = '';
    buttons.forEach(function (b, i) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pp-btn' + (i === 0 ? ' primary' : '');
      btn.textContent = b.label;
      btn.addEventListener('click', function () { btn.blur(); b.fn(); });
      box.appendChild(btn);
    });
    overlayEl.classList.remove('hidden');
    var first = box.querySelector('button');
    if (first) first.focus();
  }
  function hidePanel() {
    panelOpen = false; panelKind = '';
    overlayEl.classList.add('hidden');
  }
  function openMenu() {
    leaveOnline();
    clearTimers();
    playing = false; paused = false; S = null; current = '';
    revealing = false; pendingGuess = false;
    hidePanel();
    stageEl.classList.add('hidden');
    hudEl.classList.add('hidden');
    scoreEl.classList.add('hidden');
    netRtt = null; syncPing();
    startEl.classList.remove('hidden');
    refreshStart();
  }
  function showStage() {
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden');
    hudEl.classList.remove('hidden');
    scoreEl.classList.remove('hidden');
    syncPing();
    hidePanel();
  }

  /* ---------- solo (original Daily / Unlimited) ---------- */
  function startSolo(m) {
    mode = 'solo'; soloMode = m;
    store('mode', m);
    leaveOnline(); clearTimers();
    S = { answer: null, first: 0, turn: 0, phase: 'play', winner: null, reason: '', finalFor: -1, solver: -1, players: newPlayers() };
    current = ''; playing = true; paused = false; recorded = false; revealing = false;
    showStage();
    if (m === 0) {
      var day = todayNo();
      S.answer = dailyAnswer(day);
      var saved = store('daily');
      if (saved && saved.day === day && saved.guesses) {
        saved.guesses.forEach(function (g) {
          S.players[0].guesses.push(g);
          S.players[0].marks.push(score(g, S.answer));
        });
        if (saved.done) {
          S.phase = 'over';
          S.winner = saved.won ? 0 : -2;
          recorded = true;
          setResult(saved.won ? 'Solved! Come back tomorrow for a new word.'
            : 'The word was ' + S.answer.toUpperCase() + '. Come back tomorrow.');
          render();
          after(0.6, function () { soloOverPanel(true); });
          return;
        }
      }
      setResult('Daily #' + (day + 1) + ' — six tries, same word for everyone.');
    } else {
      S.answer = pick(ANSWERS);
      setResult('Unlimited — a fresh word, six tries.');
    }
    render();
  }
  function recordSolo(won) {
    if (recorded || demoMode) return;
    recorded = true;
    var st = stats(soloMode);
    st.played++;
    if (won) {
      st.wins++; st.streak++;
      st.maxStreak = Math.max(st.maxStreak, st.streak);
      st.dist[S.players[0].guesses.length - 1]++;
    } else st.streak = 0;
    store('stats-' + soloMode, st);
    if (soloMode === 0) store('daily', { day: todayNo(), guesses: S.players[0].guesses, done: true, won: won });
  }
  function shareText() {
    var won = S.winner === 0;
    var head = soloMode === 0 ? 'Word Guess #' + (todayNo() + 1) : 'Word Guess';
    var grid = S.players[0].marks.map(function (row) {
      return row.map(function (c) { return c === 'g' ? '🟩' : c === 'y' ? '🟨' : '⬛'; }).join('');
    }).join('\n');
    return head + ' ' + (won ? S.players[0].guesses.length : 'X') + '/6\n' + grid + '\nhttps://www.pewplay.com/word-guess/';
  }
  function copyResult() {
    var text = shareText();
    function ok() { setResult('Copied! Share your grid without spoilers.'); }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove(); ok();
      } catch (e) {}
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, fallback);
      else fallback();
    } catch (e) { fallback(); }
  }
  function soloOverPanel(already) {
    var st = stats(soloMode), won = S.winner === 0;
    var dist = st.dist.map(function (n, i) { return (i + 1) + ': ' + n; }).join('  ');
    var text = (won ? '' : 'The word was ' + S.answer.toUpperCase() + '.\n') +
      'Played ' + st.played + ' · Win ' + (st.played ? Math.round(st.wins / st.played * 100) : 0) +
      '% · Streak ' + st.streak + ' · Best ' + st.maxStreak + '\n' + dist;
    var buttons = [{ label: 'Copy result', fn: copyResult }];
    if (soloMode === 1) buttons.push({ label: 'New word', fn: function () { startSolo(1); } });
    else buttons.push({ label: 'Play Unlimited', fn: function () { startSolo(1); } });
    buttons.push({ label: 'Main menu', fn: openMenu });
    showPanel(soloMode === 0 ? 'Daily #' + (todayNo() + 1) : 'Unlimited',
      won ? 'Solved in ' + S.players[0].guesses.length + '!' : 'Out of guesses',
      text, buttons, 'over');
  }

  /* ---------- duel flow (cpu / duo / online host) ---------- */
  function startDuel(m, first) {
    mode = m;
    if (m !== 'online') { leaveOnline(); }
    clearTimers();
    S = { answer: pick(ANSWERS), first: first, turn: first, phase: 'play', winner: null,
          reason: '', finalFor: -1, solver: -1, players: newPlayers() };
    current = ''; playing = true; paused = false; recorded = false; revealing = false; pendingGuess = false;
    showStage();
    if (m === 'duo') {
      clearBoardDom();
      setResult(names()[first] + ' guesses first.');
      render();
      showPanel('2 players', 'Pass to ' + names()[first],
        'Same secret word, one guess each in turn. You only see the rival\'s colours, never their letters. ' +
        names()[first] + ', guess first — ' + names()[1 - first] + ', look away!',
        [{ label: 'I am ' + names()[first], fn: function () { hidePanel(); render(); } },
         { label: 'Main menu', fn: openMenu }], 'pass');
      clearBoardDom();
      return;
    }
    setResult(first === 0 ? 'You guess first. Same word for the Computer.'
      : 'Computer guesses first. Same word for you both.');
    render();
    if (m === 'cpu' && first === 1) scheduleCpu();
  }
  function recordDuel() {
    if (recorded || demoMode || mode !== 'cpu') return;
    recorded = true;
    var d = store('duel-' + level) || { w: 0, l: 0, d: 0 };
    if (S.winner === 0) d.w++; else if (S.winner === 1) d.l++; else d.d++;
    store('duel-' + level, d);
  }
  function duelOverPanel() {
    recordDuel();
    var n = names();
    var title;
    if (mode === 'duo') title = S.winner < 0 ? 'It is a draw' : n[S.winner] + ' wins!';
    else title = S.winner < 0 ? 'It is a draw' : S.winner === meIdx() ? 'You win!' : n[S.winner] + ' wins';
    var text = 'The word was ' + S.answer.toUpperCase() + '. ' + S.reason + '\n' +
      n[0] + ': ' + S.players[0].guesses.length + ' guesses · ' + n[1] + ': ' + S.players[1].guesses.length + ' guesses.';
    if (mode === 'cpu') {
      var d = store('duel-' + level) || { w: 0, l: 0, d: 0 };
      text += '\nvs Computer (' + LEVELS[level] + '): ' + d.w + ' won · ' + d.l + ' lost · ' + d.d + ' drawn.';
    }
    var buttons;
    if (mode === 'online') {
      buttons = [{ label: 'Rematch', fn: requestRematch }, { label: 'Leave match', fn: openMenu }];
    } else {
      buttons = [{ label: 'Play again', fn: function () {
        var f = 1 - S.first;
        firstNext[mode] = f;
        startDuel(mode, f);
      } }, { label: 'Main menu', fn: openMenu }];
    }
    showPanel(mode === 'cpu' ? 'vs Computer · ' + LEVELS[level] : mode === 'duo' ? '2 players' : 'Online',
      title, text, buttons, 'over');
  }
  function afterGuess(idx, outcome) {
    // runs after the reveal animation
    revealing = false; revealPlayer = -1;
    if (outcome === 'over') {
      if (mode === 'solo') {
        var won = S.winner === 0;
        if (won) { sWin(); setResult(['Genius!', 'Magnificent!', 'Impressive!', 'Splendid!', 'Great!', 'Phew!'][S.players[0].guesses.length - 1]); }
        else { sLose(); setResult('The word was ' + S.answer.toUpperCase() + '.'); }
        render();
        after(0.7, function () { soloOverPanel(false); });
      } else {
        var meWon = mode === 'duo' ? S.winner >= 0 : S.winner === meIdx();
        if (S.winner < 0) tone(440, 0.2, 'triangle', 0.07);
        else if (meWon) sWin(); else sLose();
        setResult(S.reason + ' The word was ' + S.answer.toUpperCase() + '.');
        render();
        after(0.8, duelOverPanel);
      }
      return;
    }
    if (outcome === 'final') {
      setResult(names()[S.solver] + ' found it in ' + S.players[S.solver].guesses.length +
        '! ' + names()[S.turn] + ', one last guess to draw.');
    } else if (mode === 'cpu') {
      setResult(S.turn === 0 ? 'Your turn.' : 'Computer is thinking…');
    } else if (mode === 'online') {
      setResult(S.turn === mySlot ? 'Your turn.' : 'Waiting for your rival…');
    } else if (mode === 'duo') {
      setResult(names()[S.turn] + ' to guess.');
    }
    render();
    if (mode === 'duo') {
      var next = S.turn;
      clearBoardDom();
      showPanel('2 players', 'Pass to ' + names()[next],
        (outcome === 'final'
          ? names()[S.solver] + ' found the word! ' + names()[next] + ', one last guess to draw.'
          : names()[next] + ', your turn. The other board stays hidden.'),
        [{ label: 'I am ' + names()[next], fn: function () { hidePanel(); render(); } },
         { label: 'Main menu', fn: openMenu }], 'pass');
      clearBoardDom();
    } else if (mode === 'cpu' && S.turn === 1) {
      scheduleCpu();
    }
  }
  function submitLocal(idx, word) {
    var outcome;
    if (mode === 'solo') {
      var marks = score(word, S.answer);
      S.players[0].guesses.push(word);
      S.players[0].marks.push(marks);
      if (soloMode === 0 && !demoMode) {
        var done = word === S.answer || S.players[0].guesses.length >= 6;
        store('daily', { day: todayNo(), guesses: S.players[0].guesses, done: done, won: word === S.answer });
      }
      if (word === S.answer) { S.phase = 'over'; S.winner = 0; outcome = 'over'; recordSolo(true); }
      else if (S.players[0].guesses.length >= 6) { S.phase = 'over'; S.winner = -2; outcome = 'over'; recordSolo(false); }
      else outcome = 'next';
    } else {
      outcome = applyGuess(idx, word);
    }
    current = '';
    revealing = true; revealPlayer = idx;
    sReveal(S.players[idx].marks[S.players[idx].marks.length - 1]);
    render();
    after(REVEAL, function () { afterGuess(idx, outcome); });
    return outcome;
  }
  function scheduleCpu() {
    after(0.55, function () {
      if (!playing || mode !== 'cpu' || !S || S.phase !== 'play' || S.turn !== 1) return;
      // solver history uses only its own guesses and their marks:
      var history = S.players[1].guesses.map(function (g, i) {
        var code = 0;
        S.players[1].marks[i].forEach(function (c) { code = code * 3 + (c === 'g' ? 2 : c === 'y' ? 1 : 0); });
        return { word: g, code: code };
      });
      var word = cpuGuess(level, history);
      submitLocal(1, word);
    });
  }

  /* ---------- input ---------- */
  function type(ch) {
    if (!inputOpen()) return;
    if (ch === '<') { current = current.slice(0, -1); sKey(); render(); return; }
    if (ch === '>') return submitCurrent();
    if (current.length < 5 && /^[A-Z]$/.test(ch)) {
      current += ch.toLowerCase();
      tone(520 + current.length * 30, 0.03, 'square', 0.035);
      render();
    }
  }
  function invalidGuess(msg) {
    sBad();
    setResult(msg);
    shakeRow = true;
    render();
    after(0.4, function () { shakeRow = false; render(); });
  }
  function submitCurrent() {
    if (!inputOpen()) return;
    if (current.length < 5) return invalidGuess('Not enough letters.');
    if (!VALID[current]) return invalidGuess('Not in word list.');
    var word = current;
    if (mode === 'online' && !room.isHost) {
      pendingGuess = true;
      current = '';
      setResult('Sending your guess…');
      render();
      sendMsg({ k: 'guess', word: word, n: S.players[mySlot].guesses.length, gameNo: gameNo });
      return;
    }
    var idx = mode === 'duo' ? S.turn : meIdx();
    var outcome = submitLocal(idx, word);
    if (mode === 'online') broadcastState(outcome);
  }
  function resign() {
    if (!playing || !S || S.phase !== 'play' || panelOpen || revealing) return;
    if (mode === 'solo') {
      S.phase = 'over'; S.winner = -2;
      recordSolo(false);
      if (soloMode === 0 && !demoMode) {
        store('daily', { day: todayNo(), guesses: S.players[0].guesses, done: true, won: false });
      }
      sLose();
      setResult('The word was ' + S.answer.toUpperCase() + '.');
      render();
      after(0.5, function () { soloOverPanel(false); });
      return;
    }
    if (mode === 'cpu' && S.turn !== 0) return;
    if (mode === 'online') {
      if (room.isHost) {
        endDuel(1, 'Host resigned.');
        broadcastState('over');
        afterGuess(0, 'over');
      } else {
        sendMsg({ k: 'resign', gameNo: gameNo });
        setResult('Resigning…');
      }
      return;
    }
    var loser = mode === 'duo' ? S.turn : 0;
    endDuel(1 - loser, names()[loser] + ' resigned.');
    afterGuess(loser, 'over');
  }

  /* ---------- online: host arbitrates, word stays with the host ---------- */
  function sendMsg(msg) {
    if (!room) return;
    if (!room.sendDirect(msg, { reliable: true })) room.send(msg.k, msg);
  }
  function publicState() {
    // Redacted snapshot for the guest: turn, counts and colour marks for
    // both boards, the guest's own guesses echoed back, and the secret
    // word ONLY once the game is over. Host letters never leave.
    return {
      k: 'state', seq: ++seq, gameNo: gameNo, first: S.first, turn: S.turn,
      phase: S.phase, winner: S.winner, reason: S.reason,
      finalFor: S.finalFor, solver: S.solver,
      marks: [S.players[0].marks, S.players[1].marks],
      guestGuesses: S.players[1].guesses.slice(),
      hostCount: S.players[0].guesses.length,
      answer: S.phase === 'over' ? S.answer : null
    };
  }
  function broadcastState() { if (room && mode === 'online' && room.isHost) sendMsg(publicState()); }
  // Firebase RTDB relay drops null and empty arrays/objects and stores
  // arrays as numeric-keyed objects: normalize everything received.
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var out = [];
      Object.keys(v).forEach(function (k) { if (/^\d+$/.test(k)) out[Number(k)] = v[k]; });
      for (var i = 0; i < out.length; i++) if (!(i in out)) out[i] = undefined;
      return out;
    }
    return [];
  }
  function normalizeMarks(v) {
    var rows = asArray(v);
    return [0, 1].map(function (p) {
      return asArray(rows[p]).map(function (row) {
        var cells = asArray(row);
        var out = [];
        for (var c = 0; c < 5; c++) out.push(cells[c] === 'g' || cells[c] === 'y' ? cells[c] : 'x');
        return out;
      });
    });
  }
  function applyState(m) {
    if (!m || m.gameNo !== gameNo || m.seq <= appliedSeq) return;
    appliedSeq = m.seq;
    var prevHost = S ? S.players[0].guesses.length : 0;
    var prevGuest = S ? S.players[1].guesses.length : 0;
    var prevPhase = S ? S.phase : '';
    var marks = normalizeMarks(m.marks);
    var guestGuesses = asArray(m.guestGuesses).map(function (g) {
      return typeof g === 'string' && g.length === 5 ? g : '?????';
    });
    var hostCount = typeof m.hostCount === 'number' ? m.hostCount : marks[0].length;
    m = {
      seq: m.seq, gameNo: m.gameNo,
      answer: typeof m.answer === 'string' ? m.answer : null,
      first: m.first === 1 ? 1 : 0,
      turn: m.turn === 1 ? 1 : 0,
      phase: m.phase === 'over' ? 'over' : 'play',
      winner: typeof m.winner === 'number' ? m.winner : null,
      reason: typeof m.reason === 'string' ? m.reason : '',
      finalFor: typeof m.finalFor === 'number' ? m.finalFor : -1,
      solver: typeof m.solver === 'number' ? m.solver : -1,
      hostCount: hostCount, guestGuesses: guestGuesses, marks: marks
    };
    S = {
      answer: m.answer, first: m.first, turn: m.turn, phase: m.phase,
      winner: m.winner, reason: m.reason, finalFor: m.finalFor, solver: m.solver,
      players: [
        { guesses: new Array(m.hostCount).fill('?????'), marks: m.marks[0] },
        { guesses: m.guestGuesses, marks: m.marks[1] }
      ]
    };
    pendingGuess = false;
    var grew = -1;
    if (m.hostCount > prevHost) grew = 0;
    else if (m.guestGuesses.length > prevGuest) grew = 1;
    if (grew >= 0 && prevPhase === 'play') {
      revealing = true; revealPlayer = grew;
      sReveal(S.players[grew].marks[S.players[grew].marks.length - 1]);
      render();
      var outcome = S.phase === 'over' ? 'over' : (S.finalFor === S.turn && S.solver >= 0 ? 'final' : 'next');
      after(REVEAL, function () { afterGuess(grew, outcome); });
    } else {
      if (S.phase === 'play') {
        setResult(S.finalFor === S.turn && S.solver >= 0
          ? names()[S.solver] + ' found it! ' + names()[S.turn] + ', one last guess to draw.'
          : S.turn === mySlot ? 'Your turn.' : 'Waiting for your rival…');
      }
      render();
      if (S.phase === 'over' && prevPhase !== 'over') afterGuess(1 - mySlot, 'over');
    }
  }
  function receive(msg) {
    if (!room || mode !== 'online' || !msg) return;
    if (msg.k === 'ping') { try { sendMsg({ k: 'pong', t: msg.t }); } catch (e) {} return; }
    if (msg.k === 'pong') {
      if (msg.t) { var rtt = performance.now() - msg.t;
        netRtt = netRtt == null ? rtt : netRtt + (rtt - netRtt) * 0.4; syncPing(); }
      return;
    }
    if (msg.k === 'state') { if (!room.isHost) applyState(msg); return; }
    if (msg.k === 'again') { againPeer = true; checkRematch(); return; }
    if (msg.k === 'newmatch') {
      if (room.isHost) return;
      gameNo = msg.gameNo; appliedSeq = -1; againMe = false; againPeer = false;
      pendingGuess = false; current = ''; revealing = false;
      S = { answer: null, first: msg.first, turn: msg.first, phase: 'play', winner: null,
            reason: '', finalFor: -1, solver: -1, players: newPlayers() };
      hidePanel();
      setResult(msg.first === mySlot ? 'Rematch — you guess first.' : 'Rematch — rival guesses first.');
      render();
      return;
    }
    if (!room.isHost || !S || msg.gameNo !== gameNo) return;
    if (msg.k === 'guess' && S.phase === 'play' && S.turn === 1 &&
        msg.n === S.players[1].guesses.length && VALID[msg.word]) {
      var outcome = submitLocal(1, msg.word);
      broadcastState(outcome);
    } else if (msg.k === 'resign' && S.phase === 'play') {
      endDuel(0, 'Rival resigned.');
      broadcastState('over');
      afterGuess(1, 'over');
    }
  }
  function requestRematch() {
    againMe = true;
    sendMsg({ k: 'again' });
    showPanel('Online', 'Waiting for your rival', 'Waiting for your rival to accept the rematch…',
      [{ label: 'Waiting…', fn: function () {} }, { label: 'Leave match', fn: openMenu }], 'again-wait');
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    gameNo++; seq = 0;
    var first = 1 - S.first;
    S = { answer: pick(ANSWERS), first: first, turn: first, phase: 'play', winner: null,
          reason: '', finalFor: -1, solver: -1, players: newPlayers() };
    current = ''; revealing = false; pendingGuess = false;
    hidePanel();
    sendMsg({ k: 'newmatch', gameNo: gameNo, first: first });
    setResult(first === mySlot ? 'Rematch — you guess first.' : 'Rematch — rival guesses first.');
    render();
    broadcastState();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    seq = 0; appliedSeq = -1; gameNo = 0; waitingShown = false; netRtt = null;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    current = ''; revealing = false; pendingGuess = false;
    clearTimers();
    showStage();
    S = { answer: r.isHost ? pick(ANSWERS) : null, first: 0, turn: 0, phase: 'play',
          winner: null, reason: '', finalFor: -1, solver: -1, players: newPlayers() };
    setResult(mySlot === 0 ? 'You guess first. Same word for your rival.'
      : 'Rival guesses first. Same word for you both.');
    render();
    if (r.isHost) broadcastState();
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      var msg = e.d || {}; msg.k = msg.k || e.type;
      receive(msg);
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      receive(msg);
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', text, text,
      [{ label: 'Main menu', fn: openMenu }], 'left');
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
    netRtt = null; if (pingEl) syncPing();
  }
  /* mini ping, bottom-left, online only (turn-based probe every 2 s) */
  var pingEl = null, pingMs = null, netRtt = null;
  function syncPing() {
    if (!pingEl) return;
    var show = playing && mode === 'online' && netRtt != null;
    pingEl.classList.toggle('hidden', !show);
    if (show) {
      var ms = Math.round(netRtt);
      pingMs.textContent = ms + ' ms';
      pingEl.className = ms <= 150 ? '' : ms <= 400 ? 'warn' : 'bad';
    }
  }

  /* ---------- pause / start screen ---------- */
  function togglePause() {
    if (!playing) return;
    if (panelOpen && panelKind === 'pause') { hidePanel(); paused = false; render(); return; }
    if (panelOpen) return;
    paused = true;
    showPanel('Paused', 'Word Guess',
      mode === 'online' ? 'The online game keeps going while this panel is open.'
        : 'Take your time. The word is not going anywhere.',
      [{ label: 'Resume', fn: function () { hidePanel(); paused = false; render(); } },
       { label: 'Main menu', fn: openMenu }], 'pause');
  }
  function refreshStart() {
    document.querySelectorAll('.solo-seg').forEach(function (b) {
      var on = Number(b.dataset.solo) === soloMode;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('.lvl').forEach(function (b) {
      var on = Number(b.dataset.level) === level;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    });
    var d = stats(0), u = stats(1);
    var parts = [];
    if (d.played) parts.push('Daily streak ' + d.streak + ' · best ' + d.maxStreak + ' · ' + d.played + ' played');
    if (u.played) parts.push('Unlimited ' + u.wins + '/' + u.played + ' solved');
    recordEl.textContent = parts.join('   ·   ');
  }

  /* ---------- demo positions for screenshots (?demo=1..3) ---------- */
  function demo(n) {
    demoMode = true;
    if (n === 1) {
      startSolo(1);
      S.answer = 'crane';
      ['audio', 'stern', 'crate'].forEach(function (g) {
        S.players[0].guesses.push(g);
        S.players[0].marks.push(score(g, S.answer));
      });
      current = 'cra';
      setResult('Unlimited — a fresh word, six tries.');
      render();
    } else if (n === 2) {
      startDuel('cpu', 0);
      S.answer = 'pilot';
      S.players[0].guesses = ['raise', 'clout'];
      S.players[0].marks = S.players[0].guesses.map(function (g) { return score(g, S.answer); });
      S.players[1].guesses = ['crane', 'point'];
      S.players[1].marks = S.players[1].guesses.map(function (g) { return score(g, S.answer); });
      S.turn = 0;
      setResult('Your turn.');
      render();
    } else if (n === 3) {
      mode = 'duo';
      clearTimers();
      S = { answer: 'sweet', first: 0, turn: 1, phase: 'play', winner: null, reason: '',
            finalFor: -1, solver: -1, players: newPlayers() };
      S.players[0].guesses = ['house', 'sweat'];
      S.players[0].marks = S.players[0].guesses.map(function (g) { return score(g, S.answer); });
      S.players[1].guesses = ['crane', 'shelf'];
      S.players[1].marks = S.players[1].guesses.map(function (g) { return score(g, S.answer); });
      current = 'sw';
      playing = true;
      showStage();
      setResult('Player 2 to guess.');
      render();
    }
  }

  /* ---------- wiring ---------- */
  function init() {
    startEl = $('start'); stageEl = $('stage'); hudEl = $('hud-mode');
    hudModeName = $('hud-mode-name');
    hudTurn = $('hud-turn'); hudCount = $('hud-count'); hudNote = $('hud-note');
    scoreEl = $('scoreboard');
    sbNameL = $('sb-name-l'); sbNameR = $('sb-name-r');
    sbScoreL = $('sb-score-l'); sbScoreR = $('sb-score-r'); sbMid = $('sb-mid-label');
    sbSideL = $('sb-side-l'); sbSideR = $('sb-side-r');
    pingEl = $('ping'); pingMs = $('ping-ms');
    resultEl = $('result'); boardEl = $('board');
    rivalBox = $('rivalbox'); rivalEl = $('rival'); rivalLabel = $('rival-label'); rivalNote = $('rival-note');
    mainLabel = $('main-label'); keysEl = $('keys');
    overlayEl = $('overlay'); recordEl = $('record');
    copyBtn = $('btn-copy'); resignBtn = $('btn-resign');

    var soundBtn = $('btn-sound');
    function paintSound() {
      soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
      soundBtn.setAttribute('aria-pressed', muted ? 'false' : 'true');
      soundBtn.style.opacity = muted ? '0.45' : '1';
    }
    paintSound();
    soundBtn.addEventListener('click', function () {
      muted = !muted; store('muted', muted); paintSound(); soundBtn.blur();
      if (!muted) sKey();
    });
    $('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); togglePause(); });
    /* fullscreen: red button inside the game, also in the menu.
       Safari iPhone has no element fullscreen: button hidden.
       If the request is refused (iframe without allowfullscreen) it hides. */
    var btnFs = $('btn-fullscreen');
    function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
    function fsSupported() {
      var el = document.documentElement;
      return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
                (el.requestFullscreen || el.webkitRequestFullscreen));
    }
    function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
    if (!fsSupported()) btnFs.classList.add('hidden');
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    btnFs.addEventListener('click', function (e) {
      e.currentTarget.blur(); sKey();
      try {
        var pr;
        if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
        else {
          var el = document.documentElement;
          pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
        }
        if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
      } catch (err) { btnFs.classList.add('hidden'); }
    });
    copyBtn.addEventListener('click', function (e) { e.currentTarget.blur(); copyResult(); });
    resignBtn.addEventListener('click', function (e) { e.currentTarget.blur(); resign(); });
    document.querySelectorAll('.solo-seg').forEach(function (b) {
      b.addEventListener('click', function () { soloMode = Number(b.dataset.solo); store('mode', soloMode); refreshStart(); b.blur(); });
    });
    document.querySelectorAll('.lvl').forEach(function (b) {
      b.addEventListener('click', function () { level = Number(b.dataset.level); store('level', level); refreshStart(); b.blur(); });
    });
    $('btn-solo').addEventListener('click', function (e) { e.currentTarget.blur(); startSolo(soloMode); });
    $('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); startDuel('cpu', firstNext.cpu); });
    $('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); startDuel('duo', firstNext.duo); });
    $('btn-online').addEventListener('click', function (e) {
      e.currentTarget.blur();
      if (!window.PewPlayLobby) return;
      window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Word Guess', onReady: startOnline, onCancel: openMenu });
    });
    keysEl.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ch]');
      if (!b || b.disabled) return;
      b.blur();
      type(b.dataset.ch);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (fsElement()) return;   // Esc leaves fullscreen, no pause
        togglePause(); return;
      }
      if (!playing || panelOpen) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Enter') { e.preventDefault(); type('>'); }
      else if (e.key === 'Backspace') { e.preventDefault(); type('<'); }
      else if (/^[a-zA-Z]$/.test(e.key)) type(e.key.toUpperCase());
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && playing && mode !== 'online' && !panelOpen) togglePause();
    });
    window.addEventListener('pagehide', leaveOnline);

    refreshStart();
    var m = /[?&]demo=([123])/.exec(location.search);
    if (m) demo(Number(m[1]));

    var last = performance.now();
    function loop(now) {
      var dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!paused || mode === 'online') {
        for (var i = timers.length - 1; i >= 0; i--) {
          var t = timers[i];
          if (t.dead) { timers.splice(i, 1); continue; }
          t.left -= dt;
          if (t.left <= 0) { timers.splice(i, 1); t.fn(); }
        }
      }
      if (mode === 'online' && room && playing) {
        beatTimer -= dt;
        if (beatTimer <= 0) {
          beatTimer = 2;
          try { room.setMine({ t: Date.now() }); } catch (e) {}
          try { sendMsg({ k: 'ping', t: performance.now() }); } catch (e) {}
        }
        var silent = (now - lastPeerSeen) / 1000;
        if (silent > 9 && S && S.phase === 'play' && !waitingShown) {
          waitingShown = true;
          hudNote.textContent = 'Waiting for your rival…';
          hudNote.classList.remove('hidden');
        } else if (silent <= 9 && waitingShown) {
          waitingShown = false;
          hudNote.classList.add('hidden');
        }
        if (silent > 30 && S && S.phase === 'play') {
          leftAlone('Your rival lost the connection or closed the game.');
          lastPeerSeen = now;
        }
      }
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
