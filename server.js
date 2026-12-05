// =====================================================
//  カジノ島からの脱出 - サーバー
//  Node.js + Express + Socket.io
// =====================================================
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const PORT = process.env.PORT || 3000;

// ===== ゲーム設定 =====
const START_MONEY = 0; // 最初は無一文。釣りで稼ぐ
const GOAL_PARTS = [
  { id: 'hull',    name: '船体',       price: 15000 },
  { id: 'engine',  name: 'エンジン',   price: 15000 },
  { id: 'sail',    name: '帆とマスト', price: 8000 },
  { id: 'fuel',    name: '燃料タンク', price: 5000 },
  { id: 'rudder',  name: '舵',         price: 5000 },
  { id: 'compass', name: 'コンパス',   price: 2000 },
]; // 合計 50,000円
const STATIONS = {
  fishing:  { x: 25,  z: 73, r: 10 },
  shipyard: { x: -46, z: 16, r: 14 },
};
const COLORS = ['#ff5555', '#55aaff', '#ffcc33', '#66dd66', '#ff88dd', '#aa77ff', '#ff9944', '#44dddd'];

// ===== ユーティリティ =====
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const toInt = (v) => { v = Math.floor(Number(v)); return Number.isFinite(v) ? v : 0; };
function makeDeck() {
  const d = [];
  for (let s = 0; s < 4; s++) for (let r = 2; r <= 14; r++) d.push({ r, s });
  for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}
function validBet(p, amount, min = 1) {
  const a = toInt(amount);
  if (a < min || a > p.money) return 0;
  return a;
}
const dist = (p, st) => Math.hypot(p.x - st.x, p.z - st.z);
function sendMe(p) { io.to(p.id).emit('me', { money: p.money, parts: p.parts, escaped: p.escaped }); }
function announce(room, text) { io.to(room.code).emit('announce', text); }
function weightedPick(list, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < list.length; i++) { r -= weights[i]; if (r <= 0) return list[i]; }
  return list[list.length - 1];
}

// ===== ルーム =====
const rooms = new Map();
function getRoom(code) {
  let r = rooms.get(code);
  if (!r) {
    r = {
      code,
      players: {},
      roulette: { phase: 'bet', timeLeft: 15, result: null, bets: [], history: [] },
      poker: makePoker(),
      escapeCount: 0,
    };
    rooms.set(code, r);
  }
  return r;
}
const pub = (p) => ({ id: p.id, name: p.name, color: p.color, x: p.x, z: p.z, ry: p.ry, escaped: p.escaped });

// ===== 釣り =====
const FISH = [
  { name: '長靴',         emoji: '👢', min: 1,    max: 1,    w: 8,   tier: 0 },
  { name: 'イワシ',       emoji: '🐟', min: 30,   max: 60,   w: 40,  tier: 0 },
  { name: 'アジ',         emoji: '🐟', min: 50,   max: 100,  w: 30,  tier: 1 },
  { name: 'タイ',         emoji: '🐠', min: 150,  max: 300,  w: 15,  tier: 2 },
  { name: 'マグロ',       emoji: '🐟', min: 400,  max: 800,  w: 7,   tier: 3 },
  { name: 'カジキ',       emoji: '🗡️', min: 1000, max: 2000, w: 3,   tier: 4 },
  { name: '黄金のサカナ', emoji: '✨', min: 5000, max: 5000, w: 0.6, tier: 5 },
];

// ===== スロット =====
const SLOT = [
  { s: '🍒', w: 30, m: 5 },
  { s: '🍋', w: 25, m: 8 },
  { s: '🔔', w: 20, m: 15 },
  { s: '⭐', w: 12, m: 25 },
  { s: '💎', w: 8,  m: 50 },
  { s: '7️⃣', w: 5,  m: 100 },
];

// ===== ブラックジャック =====
function bjVal(cards) {
  let t = 0, a = 0;
  for (const c of cards) { if (c.r === 14) { t += 11; a++; } else t += Math.min(c.r, 10); }
  while (t > 21 && a) { t -= 10; a--; }
  return t;
}

// ===== ルーレット =====
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const RL_TYPES = ['num', 'red', 'black', 'odd', 'even', 'low', 'high', 'd1', 'd2', 'd3'];
function rlMult(type, n, r) {
  switch (type) {
    case 'num':   return r === n ? 35 : -1;
    case 'red':   return r !== 0 && RED.has(r) ? 1 : -1;
    case 'black': return r !== 0 && !RED.has(r) ? 1 : -1;
    case 'odd':   return r !== 0 && r % 2 === 1 ? 1 : -1;
    case 'even':  return r !== 0 && r % 2 === 0 ? 1 : -1;
    case 'low':   return r >= 1 && r <= 18 ? 1 : -1;
    case 'high':  return r >= 19 ? 1 : -1;
    case 'd1':    return r >= 1 && r <= 12 ? 2 : -1;
    case 'd2':    return r >= 13 && r <= 24 ? 2 : -1;
    case 'd3':    return r >= 25 ? 2 : -1;
  }
  return -1;
}
function emitRoulette(room) {
  const rl = room.roulette;
  io.to(room.code).emit('rlState', {
    phase: rl.phase, timeLeft: rl.timeLeft,
    result: rl.phase === 'bet' ? null : rl.result,
    history: rl.history,
    bets: rl.bets.map((b) => ({ pid: b.pid, name: b.name, color: b.color, type: b.type, n: b.n, amount: b.amount })),
  });
}
function rlTick(room) {
  const rl = room.roulette;
  rl.timeLeft--;
  if (rl.phase === 'bet' && rl.timeLeft <= 0) {
    rl.phase = 'spin'; rl.result = rnd(0, 36); rl.timeLeft = 7;
  } else if (rl.phase === 'spin' && rl.timeLeft <= 0) {
    const r = rl.result, wins = {};
    for (const b of rl.bets) {
      const m = rlMult(b.type, b.n, r);
      if (m > 0) wins[b.pid] = (wins[b.pid] || 0) + b.amount * (m + 1);
    }
    for (const pid in wins) {
      const p = room.players[pid];
      if (!p) continue;
      p.money += wins[pid];
      sendMe(p);
      io.to(pid).emit('rlWin', { win: wins[pid], result: r });
      if (wins[pid] >= 5000) announce(room, `🎡 ${p.name} がルーレットで ¥${wins[pid].toLocaleString()} 獲得！`);
    }
    rl.history.unshift(r);
    if (rl.history.length > 12) rl.history.pop();
    rl.phase = 'result'; rl.timeLeft = 5;
  } else if (rl.phase === 'result' && rl.timeLeft <= 0) {
    rl.phase = 'bet'; rl.timeLeft = 15; rl.bets = []; rl.result = null;
  }
  emitRoulette(room);
}

// ===== ポーカー（テキサスホールデム・固定リミット） =====
const PK = { SB: 10, BB: 20, SEATS: 6, MIN_BUYIN: 200, BOT_STACK: 1000, ACT_TIME: 20, MAX_RAISES: 4 };
const BOT_NAMES = ['ボス・ゴンゾ', 'マダム・ルビー', '船長ジャック', 'カード職人ミノル', 'ラッキー・リン', 'ミスター・K'];
const HAND_NAMES = ['ハイカード', 'ワンペア', 'ツーペア', 'スリーカード', 'ストレート', 'フラッシュ', 'フルハウス', 'フォーカード', 'ストレートフラッシュ'];

function makePoker() {
  return { seats: Array(PK.SEATS).fill(null), phase: 'waiting', deck: [], board: [], dealer: -1, toAct: -1,
    currentBet: 0, raises: 0, street: 0, timer: 0, botDelay: 0, waitTimer: 3, lastResult: null, log: [], handNo: 0 };
}
function newSeat(pid, name, isBot, stack, color = null) {
  return { pid, name, isBot, color, stack, hole: [], bet: 0, total: 0, inHand: false, folded: false, allIn: false, acted: false, leaving: false };
}
function eval5(cards) {
  const rs = cards.map((c) => c.r).sort((a, b) => b - a);
  const flush = cards.every((c) => c.s === cards[0].s);
  const uniq = [...new Set(rs)];
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (rs[0] - rs[4] === 4) straightHigh = rs[0];
    else if (rs[0] === 14 && rs[1] === 5) straightHigh = 5;
  }
  const cnt = {};
  rs.forEach((r) => (cnt[r] = (cnt[r] || 0) + 1));
  const g = Object.entries(cnt).map(([r, c]) => [c, +r]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  let cat, kick;
  if (straightHigh && flush) { cat = 8; kick = [straightHigh]; }
  else if (g[0][0] === 4) { cat = 7; kick = [g[0][1], g[1][1]]; }
  else if (g[0][0] === 3 && g[1][0] === 2) { cat = 6; kick = [g[0][1], g[1][1]]; }
  else if (flush) { cat = 5; kick = rs; }
  else if (straightHigh) { cat = 4; kick = [straightHigh]; }
  else if (g[0][0] === 3) { cat = 3; kick = g.map((x) => x[1]); }
  else if (g[0][0] === 2 && g[1][0] === 2) { cat = 2; kick = g.map((x) => x[1]); }
  else if (g[0][0] === 2) { cat = 1; kick = g.map((x) => x[1]); }
  else { cat = 0; kick = rs; }
  let score = cat;
  for (let i = 0; i < 5; i++) score = score * 15 + (kick[i] || 0);
  return score;
}
function bestHand(cards) {
  let best = -1;
  const n = cards.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++)
    for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
      const s = eval5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
      if (s > best) best = s;
    }
  return best;
}
const handCat = (score) => Math.floor(score / 15 ** 5);

function pkLog(t, txt) { t.log.push(txt); if (t.log.length > 8) t.log.shift(); }
const pkInHand = (s) => !!s && s.inHand && !s.folded;
const pkCanAct = (s) => pkInHand(s) && !s.allIn;
const pkPot = (t) => t.seats.reduce((a, s) => a + (s ? s.total : 0), 0);
const pkSeatOf = (t, pid) => t.seats.findIndex((s) => s && s.pid === pid);
function pkPut(s, amt) {
  const a = Math.max(0, Math.min(amt, s.stack));
  s.stack -= a; s.bet += a; s.total += a;
  if (s.stack === 0) s.allIn = true;
  return a;
}
function pkNextSeat(t, from, pred) {
  for (let k = 1; k <= PK.SEATS; k++) {
    const i = (((from + k) % PK.SEATS) + PK.SEATS) % PK.SEATS;
    const s = t.seats[i];
    if (s && pred(s)) return i;
  }
  return -1;
}
const pkNeeds = (t) => (s) => pkCanAct(s) && (!s.acted || s.bet < t.currentBet);

function pkCleanup(room) {
  const t = room.poker;
  t.seats.forEach((s, i) => {
    if (!s) return;
    if (s.leaving) { t.seats[i] = null; return; }
    if (s.stack <= 0) {
      pkLog(t, `${s.name} はチップが尽きて席を立った`);
      if (!s.isBot) io.to(s.pid).emit('toast', 'ポーカーのチップがなくなりました');
      t.seats[i] = null;
    }
  });
}
function pkStartHand(room) {
  const t = room.poker;
  pkCleanup(room);
  const ready = t.seats.filter((s) => s && s.stack > 0).length;
  if (ready < 2) { t.phase = 'waiting'; emitPoker(room); return; }
  t.deck = makeDeck(); t.board = []; t.street = 0; t.raises = 0; t.lastResult = null; t.handNo++;
  t.seats.forEach((s) => {
    if (!s) return;
    s.inHand = s.stack > 0; s.folded = false; s.allIn = false; s.acted = false; s.bet = 0; s.total = 0;
    s.hole = s.inHand ? [t.deck.pop(), t.deck.pop()] : [];
  });
  const live = (s) => s.inHand;
  t.dealer = pkNextSeat(t, t.dealer, live);
  let sb, bb;
  if (ready === 2) { sb = t.dealer; bb = pkNextSeat(t, sb, live); }
  else { sb = pkNextSeat(t, t.dealer, live); bb = pkNextSeat(t, sb, live); }
  pkPut(t.seats[sb], PK.SB);
  pkPut(t.seats[bb], PK.BB);
  t.currentBet = PK.BB;
  t.phase = 'betting';
  pkLog(t, `── 新しいハンド (SB ${t.seats[sb].name} / BB ${t.seats[bb].name}) ──`);
  pkAfter(room, bb);
}
function pkAfter(room, from) {
  const t = room.poker;
  const alive = t.seats.filter(pkInHand);
  if (alive.length === 1) return pkWinUncontested(room, alive[0]);
  const pending = t.seats.filter(pkNeeds(t));
  const canAct = alive.filter((s) => !s.allIn);
  if (pending.length === 0 || (canAct.length <= 1 && pending.every((s) => s.bet >= t.currentBet))) {
    return pkNextStreet(room);
  }
  t.toAct = pkNextSeat(t, from, pkNeeds(t));
  t.timer = PK.ACT_TIME;
  t.botDelay = rnd(1, 2);
  emitPoker(room);
}
function pkNextStreet(room) {
  const t = room.poker;
  t.seats.forEach((s) => { if (s) { s.bet = 0; s.acted = false; } });
  t.currentBet = 0; t.raises = 0; t.street++;
  if (t.street === 1) { t.board.push(t.deck.pop(), t.deck.pop(), t.deck.pop()); pkLog(t, 'フロップ'); }
  else if (t.street === 2) { t.board.push(t.deck.pop()); pkLog(t, 'ターン'); }
  else if (t.street === 3) { t.board.push(t.deck.pop()); pkLog(t, 'リバー'); }
  if (t.street >= 4) return pkShowdown(room);
  if (t.seats.filter(pkCanAct).length <= 1) return pkNextStreet(room); // 全員オールイン → 最後までめくる
  t.toAct = pkNextSeat(t, t.dealer, pkCanAct);
  t.timer = PK.ACT_TIME;
  t.botDelay = rnd(1, 2);
  emitPoker(room);
}
function pkWinUncontested(room, s) {
  const t = room.poker;
  const amount = pkPot(t);
  s.stack += amount;
  pkLog(t, `${s.name} が ${amount} を獲得（全員フォールド）`);
  t.lastResult = { showdown: false, winners: [{ name: s.name, amount, hand: '' }], hands: [] };
  pkEndHand(room);
}
function pkShowdown(room) {
  const t = room.poker;
  const all = t.seats.filter((s) => s && s.inHand);
  const alive = t.seats.map((s, i) => ({ s, i })).filter((o) => pkInHand(o.s));
  alive.forEach((o) => { o.score = bestHand([...o.s.hole, ...t.board]); });
  const levels = [...new Set(alive.map((o) => o.s.total))].sort((a, b) => a - b);
  const won = new Map();
  let prev = 0, paid = 0;
  for (const lv of levels) {
    let amt = 0;
    for (const s of all) amt += Math.max(0, Math.min(s.total, lv) - prev);
    const elig = alive.filter((o) => o.s.total >= lv);
    const best = Math.max(...elig.map((o) => o.score));
    const ws = elig.filter((o) => o.score === best);
    const share = Math.floor(amt / ws.length);
    let rem = amt - share * ws.length;
    for (const o of ws) {
      const gain = share + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      o.s.stack += gain; paid += gain;
      won.set(o.i, (won.get(o.i) || 0) + gain);
    }
    prev = lv;
  }
  const left = pkPot(t) - paid;
  if (left > 0) {
    const top = alive.reduce((a, b) => (b.score > a.score ? b : a));
    top.s.stack += left;
    won.set(top.i, (won.get(top.i) || 0) + left);
  }
  t.lastResult = {
    showdown: true,
    winners: [...won].map(([i, amount]) => ({ name: t.seats[i].name, amount, hand: HAND_NAMES[handCat(alive.find((o) => o.i === i).score)] })),
    hands: alive.map((o) => ({ seat: o.i, name: o.s.name, cards: o.s.hole, hand: HAND_NAMES[handCat(o.score)] })),
  };
  for (const w of t.lastResult.winners) pkLog(t, `🏆 ${w.name} が ${w.amount} を獲得（${w.hand}）`);
  const big = t.lastResult.winners.find((w) => w.amount >= 3000);
  if (big) announce(room, `♠ ${big.name} がポーカーで ${big.amount.toLocaleString()} チップ獲得！`);
  pkEndHand(room);
}
function pkEndHand(room) {
  const t = room.poker;
  t.phase = 'result'; t.toAct = -1; t.waitTimer = 6;
  emitPoker(room);
}
function pkDo(room, i, action) {
  const t = room.poker, s = t.seats[i];
  if (!s) return;
  const toCall = t.currentBet - s.bet;
  const raiseSize = t.street >= 2 ? PK.BB * 2 : PK.BB;
  if (action === 'raise' && (t.raises >= PK.MAX_RAISES || s.stack <= toCall)) action = 'call';
  if (action === 'check' && toCall > 0) action = 'call';
  if (action === 'call' && toCall <= 0) action = 'check';
  switch (action) {
    case 'fold': s.folded = true; pkLog(t, `${s.name}: フォールド`); break;
    case 'check': pkLog(t, `${s.name}: チェック`); break;
    case 'call': {
      const a = pkPut(s, toCall);
      pkLog(t, `${s.name}: コール ${a}${s.allIn ? '（オールイン）' : ''}`);
      break;
    }
    case 'raise': {
      pkPut(s, toCall + raiseSize);
      if (s.bet > t.currentBet) {
        t.currentBet = s.bet; t.raises++;
        t.seats.forEach((o) => { if (o && o !== s && pkCanAct(o)) o.acted = false; });
      }
      pkLog(t, `${s.name}: レイズ → ${s.bet}${s.allIn ? '（オールイン）' : ''}`);
      break;
    }
    default: return;
  }
  s.acted = true;
  pkAfter(room, i);
}
function pkBotDecide(t, s) {
  const toCall = t.currentBet - s.bet;
  let str;
  if (t.board.length === 0) {
    const [a, b] = s.hole;
    const hi = Math.max(a.r, b.r), lo = Math.min(a.r, b.r);
    str = a.r === b.r ? 0.55 + hi / 30 : (hi + lo) / 30 + (a.s === b.s ? 0.05 : 0);
  } else {
    str = [0.2, 0.5, 0.68, 0.78, 0.84, 0.88, 0.93, 0.97, 1][handCat(bestHand([...s.hole, ...t.board]))];
  }
  str += (Math.random() - 0.5) * 0.25;
  if (toCall <= 0) return str > 0.65 && Math.random() < 0.6 ? 'raise' : 'check';
  if (str < 0.32) return Math.random() < 0.75 ? 'fold' : 'call';
  if (str > 0.78) return 'raise';
  return 'call';
}
function pkRemoveSeat(room, i) {
  const t = room.poker, s = t.seats[i];
  if (!s) return;
  if (!s.isBot) { const p = room.players[s.pid]; if (p) { p.money += s.stack; sendMe(p); } }
  if (t.phase === 'betting' && s.inHand) {
    // ハンド中はチップ計算のため席を残す
    s.stack = 0; s.leaving = true;
    if (!s.folded) {
      s.folded = true;
      pkLog(t, `${s.name} は降りて席を立った`);
      if (t.toAct === i) return pkAfter(room, i);
      const alive = t.seats.filter(pkInHand);
      if (alive.length === 1) return pkWinUncontested(room, alive[0]);
    }
  } else {
    pkLog(t, `${s.name} が席を立った`);
    t.seats[i] = null;
  }
  emitPoker(room);
}
function pkTick(room) {
  const t = room.poker;
  if (t.phase === 'betting') {
    const s = t.seats[t.toAct];
    if (!s || !pkCanAct(s)) return pkAfter(room, t.toAct);
    if (s.isBot) {
      if (--t.botDelay <= 0) pkDo(room, t.toAct, pkBotDecide(t, s));
    } else if (--t.timer <= 0) {
      pkDo(room, t.toAct, t.currentBet - s.bet > 0 ? 'fold' : 'check');
    } else emitPoker(room);
  } else {
    if (t.waitTimer > 0) t.waitTimer--;
    if (t.waitTimer <= 0) {
      const ready = t.seats.filter((s) => s && s.stack > 0 && !s.leaving).length;
      if (ready >= 2) pkStartHand(room);
      else if (t.phase !== 'waiting') { pkCleanup(room); t.phase = 'waiting'; emitPoker(room); }
    }
  }
}
function pkView(t, pid) {
  const mySeat = pkSeatOf(t, pid);
  const shown = t.phase === 'result' && t.lastResult && t.lastResult.showdown
    ? new Set(t.lastResult.hands.map((h) => h.seat)) : new Set();
  return {
    phase: t.phase, handNo: t.handNo, board: t.board, pot: pkPot(t), currentBet: t.currentBet, toAct: t.toAct, dealer: t.dealer,
    timer: t.timer, mySeat, raiseSize: t.street >= 2 ? PK.BB * 2 : PK.BB, canRaise: t.raises < PK.MAX_RAISES,
    lastResult: t.lastResult, log: t.log, minBuyIn: PK.MIN_BUYIN,
    seats: t.seats.map((s, i) => s ? {
      name: s.name, isBot: s.isBot, color: s.color, stack: s.stack, bet: s.bet, folded: s.folded, allIn: s.allIn, inHand: s.inHand,
      cards: s.inHand ? (i === mySeat || shown.has(i) ? s.hole : [null, null]) : [],
    } : null),
  };
}
function emitPoker(room) {
  for (const pid in room.players) io.to(pid).emit('pkState', pkView(room.poker, pid));
}

// ===== 接続 =====
io.on('connection', (socket) => {
  let room = null, me = null;
  const toast = (msg) => socket.emit('toast', msg);

  socket.on('join', (data) => {
    if (me) return;
    const name = String(data?.name || '').trim().slice(0, 12) || 'ななしの漂流者';
    const code = String(data?.room || '').trim().slice(0, 12) || 'main';
    room = getRoom(code);
    const n = Object.keys(room.players).length;
    me = {
      id: socket.id, name, color: COLORS[n % COLORS.length],
      x: rnd(-4, 4), z: 25 + rnd(-3, 3), ry: Math.PI,
      money: START_MONEY, parts: {}, escaped: false,
      fishAt: 0, slotAt: 0, bj: null,
    };
    room.players[socket.id] = me;
    socket.join(code);
    socket.emit('init', { id: socket.id, room: code, parts: GOAL_PARTS, players: Object.values(room.players).map(pub) });
    socket.to(code).emit('playerJoined', pub(me));
    sendMe(me);
    emitRoulette(room);
    socket.emit('pkState', pkView(room.poker, socket.id));
    announce(room, `🏝️ ${name} がカジノ島に流れ着いた`);
  });

  socket.on('move', (d) => {
    if (!me) return;
    const x = Number(d?.x), z = Number(d?.z), ry = Number(d?.ry);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    me.x = Math.max(-120, Math.min(120, x));
    me.z = Math.max(-120, Math.min(120, z));
    me.ry = Number.isFinite(ry) ? ry : 0;
  });

  socket.on('chat', (txt) => {
    if (!me) return;
    const text = String(txt || '').trim().slice(0, 80);
    if (text) io.to(room.code).emit('chat', { name: me.name, color: me.color, text });
  });

  // --- 釣り ---
  socket.on('fish', (d) => {
    if (!me) return;
    const now = Date.now();
    if (now - me.fishAt < 2000) return;
    me.fishAt = now;
    if (dist(me, STATIONS.fishing) > STATIONS.fishing.r) return socket.emit('fishResult', { ok: false, msg: '釣り場から離れています' });
    const score = Math.max(0, Math.min(1, Number(d?.score) || 0));
    if (score < 0.25) return socket.emit('fishResult', { ok: false, msg: '逃げられた…' });
    const f = weightedPick(FISH, FISH.map((x) => x.w * (1 + score * x.tier * 0.6)));
    let value = rnd(f.min, f.max);
    const perfect = score >= 0.95;
    if (perfect) value = Math.round(value * 1.2);
    me.money += value;
    sendMe(me);
    socket.emit('fishResult', { ok: true, name: f.name, emoji: f.emoji, value, perfect });
    if (f.tier >= 4) announce(room, `🎣 ${me.name} が ${f.name} を釣り上げた！（¥${value.toLocaleString()}）`);
  });

  // --- スロット ---
  socket.on('slot', (d) => {
    if (!me) return;
    const now = Date.now();
    if (now - me.slotAt < 900) return;
    const bet = validBet(me, d?.bet, 10);
    if (!bet) return socket.emit('slotResult', { ok: false, msg: 'ベットは10円以上・所持金以内で' });
    me.slotAt = now;
    me.money -= bet;
    const reels = [0, 0, 0].map(() => weightedPick(SLOT, SLOT.map((x) => x.w)));
    let mult = 0, kind = 'はずれ';
    if (reels[0] === reels[1] && reels[1] === reels[2]) { mult = reels[0].m; kind = '3つそろい！'; }
    else {
      const pair = reels.find((r, i) => reels.indexOf(r) !== i);
      if (pair) {
        if (pair.s === '💎' || pair.s === '7️⃣') { mult = 5; kind = `${pair.s}ペア！`; }
        else { mult = 1; kind = 'ペア（払い戻し）'; }
      }
    }
    const win = bet * mult;
    me.money += win;
    socket.emit('slotResult', { ok: true, reels: reels.map((r) => r.s), mult, win, kind, money: me.money });
    if (mult >= 50) announce(room, `🎰 ${me.name} がスロットで ${mult}倍！ ¥${win.toLocaleString()}！`);
  });

  // --- ブラックジャック ---
  function bjEmit() {
    const b = me.bj;
    if (!b) return;
    const hide = b.status === 'playing';
    socket.emit('bjState', {
      player: b.p, dealer: hide ? [b.d[0], null] : b.d,
      pv: bjVal(b.p), dv: hide ? bjVal([b.d[0]]) : bjVal(b.d),
      status: b.status, result: b.result, bet: b.bet, payout: b.payout,
      canDouble: hide && b.p.length === 2 && me.money >= b.bet,
    });
  }
  function bjFinish() {
    const b = me.bj;
    const pv = bjVal(b.p);
    if (pv > 21) { b.result = 'バースト… 負け'; b.payout = 0; }
    else {
      while (bjVal(b.d) < 17) b.d.push(b.deck.pop());
      const dv = bjVal(b.d);
      if (dv > 21 || pv > dv) { b.result = dv > 21 ? 'ディーラーがバースト！ 勝ち！' : '勝ち！'; b.payout = b.bet * 2; }
      else if (pv === dv) { b.result = '引き分け'; b.payout = b.bet; }
      else { b.result = '負け…'; b.payout = 0; }
    }
    b.status = 'done';
    me.money += b.payout;
    sendMe(me);
    bjEmit();
  }
  socket.on('bjStart', (d) => {
    if (!me || (me.bj && me.bj.status === 'playing')) return;
    const bet = validBet(me, d?.bet, 10);
    if (!bet) return toast('ベットは10円以上・所持金以内で');
    me.money -= bet;
    const deck = makeDeck();
    const b = me.bj = { deck, bet, p: [deck.pop(), deck.pop()], d: [deck.pop(), deck.pop()], status: 'playing', result: '', payout: 0 };
    const pbj = bjVal(b.p) === 21, dbj = bjVal(b.d) === 21;
    if (pbj || dbj) {
      b.status = 'done';
      if (pbj && dbj) { b.result = '両者ブラックジャック 引き分け'; b.payout = bet; }
      else if (pbj) { b.result = 'ブラックジャック！'; b.payout = Math.floor(bet * 2.5); }
      else { b.result = 'ディーラーのブラックジャック…'; b.payout = 0; }
      me.money += b.payout;
      if (pbj && bet >= 2000) announce(room, `🃏 ${me.name} がブラックジャック！ ¥${b.payout.toLocaleString()}`);
    }
    sendMe(me);
    bjEmit();
  });
  socket.on('bjHit', () => {
    const b = me?.bj;
    if (!b || b.status !== 'playing') return;
    b.p.push(b.deck.pop());
    if (bjVal(b.p) >= 21) bjFinish(); else bjEmit();
  });
  socket.on('bjStand', () => { if (me?.bj?.status === 'playing') bjFinish(); });
  socket.on('bjDouble', () => {
    const b = me?.bj;
    if (!b || b.status !== 'playing' || b.p.length !== 2 || me.money < b.bet) return;
    me.money -= b.bet; b.bet *= 2;
    b.p.push(b.deck.pop());
    bjFinish();
  });

  // --- ルーレット ---
  socket.on('rlBet', (d) => {
    if (!me) return;
    const rl = room.roulette;
    if (rl.phase !== 'bet') return toast('いまはベットできません');
    const type = String(d?.type);
    if (!RL_TYPES.includes(type)) return;
    const n = toInt(d?.n);
    if (type === 'num' && (n < 0 || n > 36)) return;
    const amount = validBet(me, d?.amount, 10);
    if (!amount) return toast('お金が足りません');
    if (rl.bets.filter((b) => b.pid === me.id).length >= 60) return toast('これ以上ベットできません');
    me.money -= amount;
    rl.bets.push({ pid: me.id, name: me.name, color: me.color, type, n: type === 'num' ? n : 0, amount });
    sendMe(me);
    emitRoulette(room);
  });
  socket.on('rlClear', () => {
    if (!me) return;
    const rl = room.roulette;
    if (rl.phase !== 'bet') return;
    const mine = rl.bets.filter((b) => b.pid === me.id);
    me.money += mine.reduce((a, b) => a + b.amount, 0);
    rl.bets = rl.bets.filter((b) => b.pid !== me.id);
    sendMe(me);
    emitRoulette(room);
  });

  // --- ポーカー ---
  socket.on('pkSit', (d) => {
    if (!me) return;
    const t = room.poker;
    if (pkSeatOf(t, me.id) >= 0) return;
    const buy = validBet(me, d?.buyIn, PK.MIN_BUYIN);
    if (!buy) return toast(`バイインは${PK.MIN_BUYIN}円以上・所持金以内で`);
    const i = t.seats.findIndex((s) => !s);
    if (i < 0) return toast('満席です（CPUを外すと座れます）');
    me.money -= buy;
    t.seats[i] = newSeat(me.id, me.name, false, buy, me.color);
    pkLog(t, `${me.name} が着席（${buy}チップ）`);
    if (t.phase !== 'betting') t.waitTimer = Math.max(t.waitTimer, 2);
    sendMe(me);
    emitPoker(room);
  });
  socket.on('pkLeave', () => { if (me) { const i = pkSeatOf(room.poker, me.id); if (i >= 0) pkRemoveSeat(room, i); } });
  socket.on('pkAddBot', () => {
    if (!me) return;
    const t = room.poker;
    const i = t.seats.findIndex((s) => !s);
    if (i < 0) return toast('満席です');
    const used = new Set(t.seats.filter(Boolean).map((s) => s.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'CPU';
    t.seats[i] = newSeat('bot_' + Math.random().toString(36).slice(2, 8), name, true, PK.BOT_STACK);
    pkLog(t, `CPU「${name}」が着席`);
    if (t.phase !== 'betting') t.waitTimer = Math.max(t.waitTimer, 2);
    emitPoker(room);
  });
  socket.on('pkRemoveBots', () => {
    if (!me) return;
    room.poker.seats.forEach((s, i) => { if (s && s.isBot) pkRemoveSeat(room, i); });
    emitPoker(room);
  });
  socket.on('pkAct', (d) => {
    if (!me) return;
    const t = room.poker;
    const i = pkSeatOf(t, me.id);
    if (i < 0 || t.phase !== 'betting' || t.toAct !== i) return;
    pkDo(room, i, String(d?.action));
  });

  // --- 造船所・脱出 ---
  socket.on('buyPart', (id) => {
    if (!me) return;
    const part = GOAL_PARTS.find((p) => p.id === id);
    if (!part || me.parts[id]) return;
    if (dist(me, STATIONS.shipyard) > STATIONS.shipyard.r) return toast('造船所から離れています');
    if (me.money < part.price) return toast('お金が足りません');
    me.money -= part.price;
    me.parts[id] = true;
    sendMe(me);
    const n = GOAL_PARTS.filter((p) => me.parts[p.id]).length;
    announce(room, `⚓ ${me.name} が「${part.name}」を購入！（${n}/${GOAL_PARTS.length}）`);
  });
  socket.on('escape', () => {
    if (!me || me.escaped) return;
    if (!GOAL_PARTS.every((p) => me.parts[p.id])) return toast('部品がそろっていません');
    if (dist(me, STATIONS.shipyard) > STATIONS.shipyard.r) return toast('造船所から離れています');
    me.escaped = true;
    const rank = ++room.escapeCount;
    sendMe(me);
    io.to(room.code).emit('escaped', { id: me.id, name: me.name, rank });
    announce(room, `🚢 ${me.name} が島から脱出した！（${rank}番目）`);
  });
  socket.on('restart', () => {
    if (!me || !me.escaped) return;
    me.money = START_MONEY; me.parts = {}; me.escaped = false; me.bj = null;
    sendMe(me);
  });

  socket.on('disconnect', () => {
    if (!me) return;
    const i = pkSeatOf(room.poker, me.id);
    if (i >= 0) pkRemoveSeat(room, i);
    delete room.players[me.id];
    io.to(room.code).emit('playerLeft', me.id);
    announce(room, `${me.name} が島を去った`);
    if (Object.keys(room.players).length === 0) rooms.delete(room.code);
  });
});

// ===== ループ =====
setInterval(() => {
  for (const room of rooms.values()) {
    rlTick(room);
    pkTick(room);
    io.to(room.code).emit('board', Object.values(room.players).map((p) => ({
      name: p.name, color: p.color, money: p.money, escaped: p.escaped,
      parts: GOAL_PARTS.filter((g) => p.parts[g.id]).length,
    })));
  }
}, 1000);

setInterval(() => {
  for (const room of rooms.values()) {
    const st = {};
    for (const p of Object.values(room.players)) st[p.id] = [+p.x.toFixed(2), +p.z.toFixed(2), +p.ry.toFixed(2)];
    io.to(room.code).emit('state', st);
  }
}, 66);

server.listen(PORT, () => console.log(`🎰 カジノ島サーバー起動: http://localhost:${PORT}`));
