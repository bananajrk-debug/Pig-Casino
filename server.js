// =====================================================
//  カジノ島からの脱出 - サーバー
//  Node.js + Express + Socket.io
//  お金は2種類：円（釣り・船の部品）と PC＝ピッグコイン（カジノ専用）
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
const START_MONEY = 0;   // 円。最初は無一文 → 釣りで稼ぐ
const PC_PER_10YEN = 20; // 10円 = 20PC
const GOAL_PARTS = [
  { id: 'hull',    name: '船体',       price: 15000 },
  { id: 'engine',  name: 'エンジン',   price: 15000 },
  { id: 'sail',    name: '帆とマスト', price: 8000 },
  { id: 'fuel',    name: '燃料タンク', price: 5000 },
  { id: 'rudder',  name: '舵',         price: 5000 },
  { id: 'compass', name: 'コンパス',   price: 2000 },
]; // 合計 50,000円
// クライアントの配置と合わせる（少し広めに判定）
const STATIONS = {
  fishing: [{ x: 30, z: 121 }, { x: -30, z: 121 }],
  fishR: 9,
  shipyard: { x: -104, z: 0, r: 18 },
  bank: { x: 30, z: -15, r: 10 },
  shop: { x: 14, z: 30, r: 12 },
  bar: { x: -37, z: 20, r: 14 },
};
const RODS = [
  { id: 0, name: 'ふつうの竿', price: 0,    boost: 0 },
  { id: 1, name: '丈夫な竿',   price: 1500, boost: 0.6 },
  { id: 2, name: '黄金の竿',   price: 6000, boost: 1.4 },
];
const DRINKS = [
  { id: 'juice', name: 'ヤシの実ジュース', price: 10 },
  { id: 'cider', name: 'ブタサイダー',     price: 20 },
  { id: 'milk',  name: 'ラッキーミルク',   price: 50, luck: true }, // 3分間、釣りの稼ぎ+10%
];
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
function validPC(p, amount, min = 1) { const a = toInt(amount); return a < min || a > p.pc ? 0 : a; }
const dist = (p, st) => Math.hypot(p.x - st.x, p.z - st.z);
function sendMe(p) {
  io.to(p.id).emit('me', { money: p.money, pc: p.pc, parts: p.parts, escaped: p.escaped, rod: p.rod, lucky: p.luckUntil > Date.now() });
}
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
    r = { code, players: {}, escapeCount: 0 };
    r.roulettes = [makeRoulette(15), makeRoulette(8)];
    r.pokers = [makePoker(r, 0), makePoker(r, 1)];
    r.race = makeRace();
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
  { s: 'cherry',  w: 30, m: 5 },
  { s: 'lemon',   w: 25, m: 8 },
  { s: 'bell',    w: 20, m: 15 },
  { s: 'bar',     w: 12, m: 25 },
  { s: 'coin',    w: 8,  m: 50 },
  { s: 'seven',   w: 5,  m: 100 },
];

// ===== ブラックジャック =====
function bjVal(cards) {
  let t = 0, a = 0;
  for (const c of cards) { if (c.r === 14) { t += 11; a++; } else t += Math.min(c.r, 10); }
  while (t > 21 && a) { t -= 10; a--; }
  return t;
}

// ===== ハイ＆ロー =====
function hlOdds(r) {
  const hiP = (14 - r) / 13, loP = (r - 2) / 13;
  const m = (p) => (p <= 0 ? 0 : Math.max(1.05, Math.floor((0.95 / p) * 100) / 100));
  return { hiM: m(hiP), loM: m(loP) };
}

// ===== ルーレット（2台） =====
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const RL_TYPES = ['num', 'red', 'black', 'odd', 'even', 'low', 'high', 'd1', 'd2', 'd3'];
function makeRoulette(first) { return { phase: 'bet', timeLeft: first, result: null, bets: [], history: [] }; }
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
function emitRoulette(room, ti) {
  const rl = room.roulettes[ti];
  io.to(room.code).emit('rlState', {
    t: ti, phase: rl.phase, timeLeft: rl.timeLeft,
    result: rl.phase === 'bet' ? null : rl.result, history: rl.history,
    bets: rl.bets.map((b) => ({ pid: b.pid, name: b.name, color: b.color, type: b.type, n: b.n, amount: b.amount })),
  });
}
function rlTick(room, ti) {
  const rl = room.roulettes[ti];
  rl.timeLeft--;
  if (rl.phase === 'bet' && rl.timeLeft <= 0) {
    rl.phase = 'spin'; rl.result = rnd(0, 36); rl.timeLeft = 7;
  } else if (rl.phase === 'spin' && rl.timeLeft <= 0) {
    const r = rl.result, wins = {};
    for (const b of rl.bets) { const m = rlMult(b.type, b.n, r); if (m > 0) wins[b.pid] = (wins[b.pid] || 0) + b.amount * (m + 1); }
    for (const pid in wins) {
      const p = room.players[pid];
      if (!p) continue;
      p.pc += wins[pid];
      sendMe(p);
      io.to(pid).emit('rlWin', { t: ti, win: wins[pid], result: r });
      if (wins[pid] >= 10000) announce(room, `🎡 ${p.name} がルーレットで ${wins[pid].toLocaleString()}PC 獲得！`);
    }
    rl.history.unshift(r);
    if (rl.history.length > 12) rl.history.pop();
    rl.phase = 'result'; rl.timeLeft = 5;
  } else if (rl.phase === 'result' && rl.timeLeft <= 0) {
    rl.phase = 'bet'; rl.timeLeft = 15; rl.bets = []; rl.result = null;
  }
  emitRoulette(room, ti);
}

// ===== ブタレース =====
const RACERS = ['ブーちゃん', 'トンカツ号', 'ハムハム', 'ベーコン王', 'ピンクサンダー'];
function makeRace() { const r = { phase: 'bet', timeLeft: 25, bets: [], history: [], result: null, raceNo: 0, startAt: 0 }; raceOdds(r); return r; }
function raceOdds(r) {
  r.str = RACERS.map(() => 0.6 + Math.random());
  const total = r.str.reduce((a, b) => a + b, 0);
  r.odds = r.str.map((s) => Math.max(1.3, Math.round((0.9 / (s / total)) * 10) / 10));
}
function emitRace(room) {
  const r = room.race;
  io.to(room.code).emit('raceState', {
    phase: r.phase, timeLeft: r.timeLeft, names: RACERS, odds: r.odds, history: r.history, raceNo: r.raceNo,
    result: r.phase === 'bet' ? null : r.result, elapsed: r.phase === 'race' ? (Date.now() - r.startAt) / 1000 : 0,
    bets: r.bets.map((b) => ({ pid: b.pid, name: b.name, color: b.color, lane: b.lane, amount: b.amount })),
  });
}
function raceTick(room) {
  const r = room.race;
  r.timeLeft--;
  if (r.phase === 'bet' && r.timeLeft <= 0) {
    // 強さで重みづけして着順を決める
    const left = RACERS.map((_, i) => i), order = [];
    while (left.length) { const i = weightedPick(left, left.map((k) => r.str[k])); order.push(i); left.splice(left.indexOf(i), 1); }
    const times = []; let t = 9.5 + Math.random() * 0.6;
    for (let k = 0; k < order.length; k++) { times[order[k]] = t; t += 0.15 + Math.random() * 0.6; }
    r.result = { order, times };
    r.phase = 'race'; r.raceNo++; r.startAt = Date.now();
    r.timeLeft = Math.ceil(Math.max(...times)) + 2;
  } else if (r.phase === 'race' && r.timeLeft <= 0) {
    const win = r.result.order[0], wins = {};
    for (const b of r.bets) if (b.lane === win) wins[b.pid] = (wins[b.pid] || 0) + Math.floor(b.amount * r.odds[win]);
    for (const pid in wins) {
      const p = room.players[pid];
      if (!p) continue;
      p.pc += wins[pid]; sendMe(p);
      io.to(pid).emit('raceWin', { win: wins[pid], lane: win });
      if (wins[pid] >= 10000) announce(room, `🐷 ${p.name} がブタレースで ${wins[pid].toLocaleString()}PC 的中！`);
    }
    r.history.unshift(win);
    if (r.history.length > 8) r.history.pop();
    r.phase = 'result'; r.timeLeft = 6;
  } else if (r.phase === 'result' && r.timeLeft <= 0) {
    r.phase = 'bet'; r.timeLeft = 25; r.bets = []; r.result = null; raceOdds(r);
  }
  emitRace(room);
}

// ===== ポーカー（テキサスホールデム・固定リミット、2台） =====
const PK = { SB: 10, BB: 20, SEATS: 6, MIN_BUYIN: 400, BOT_STACK: 2000, ACT_TIME: 20, MAX_RAISES: 4 };
const BOT_NAMES = ['ボス・ゴンゾ', 'マダム・ルビー', '船長ジャック', 'カード職人ミノル', 'ラッキー・リン', 'ミスター・K', '酔いどれトン吉', 'ハムレット卿'];
const HAND_NAMES = ['ハイカード', 'ワンペア', 'ツーペア', 'スリーカード', 'ストレート', 'フラッシュ', 'フルハウス', 'フォーカード', 'ストレートフラッシュ'];

function makePoker(room, ti) {
  return { room, ti, seats: Array(PK.SEATS).fill(null), phase: 'waiting', deck: [], board: [], dealer: -1, toAct: -1,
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
function pkCleanup(t) {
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
function pkStartHand(t) {
  pkCleanup(t);
  const ready = t.seats.filter((s) => s && s.stack > 0).length;
  if (ready < 2) { t.phase = 'waiting'; emitPoker(t); return; }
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
  pkAfter(t, bb);
}
function pkAfter(t, from) {
  const alive = t.seats.filter(pkInHand);
  if (alive.length === 1) return pkWinUncontested(t, alive[0]);
  const pending = t.seats.filter(pkNeeds(t));
  const canAct = alive.filter((s) => !s.allIn);
  if (pending.length === 0 || (canAct.length <= 1 && pending.every((s) => s.bet >= t.currentBet))) return pkNextStreet(t);
  t.toAct = pkNextSeat(t, from, pkNeeds(t));
  t.timer = PK.ACT_TIME;
  t.botDelay = rnd(1, 2);
  emitPoker(t);
}
function pkNextStreet(t) {
  t.seats.forEach((s) => { if (s) { s.bet = 0; s.acted = false; } });
  t.currentBet = 0; t.raises = 0; t.street++;
  if (t.street === 1) { t.board.push(t.deck.pop(), t.deck.pop(), t.deck.pop()); pkLog(t, 'フロップ'); }
  else if (t.street === 2) { t.board.push(t.deck.pop()); pkLog(t, 'ターン'); }
  else if (t.street === 3) { t.board.push(t.deck.pop()); pkLog(t, 'リバー'); }
  if (t.street >= 4) return pkShowdown(t);
  if (t.seats.filter(pkCanAct).length <= 1) return pkNextStreet(t);
  t.toAct = pkNextSeat(t, t.dealer, pkCanAct);
  t.timer = PK.ACT_TIME;
  t.botDelay = rnd(1, 2);
  emitPoker(t);
}
function pkWinUncontested(t, s) {
  const amount = pkPot(t);
  s.stack += amount;
  pkLog(t, `${s.name} が ${amount} を獲得（全員フォールド）`);
  t.lastResult = { showdown: false, winners: [{ name: s.name, amount, hand: '' }], hands: [] };
  pkEndHand(t);
}
function pkShowdown(t) {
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
  const big = t.lastResult.winners.find((w) => w.amount >= 6000);
  if (big) announce(t.room, `♠ ${big.name} がポーカーで ${big.amount.toLocaleString()}PC 獲得！`);
  pkEndHand(t);
}
function pkEndHand(t) { t.phase = 'result'; t.toAct = -1; t.waitTimer = 6; emitPoker(t); }
function pkDo(t, i, action) {
  const s = t.seats[i];
  if (!s) return;
  const toCall = t.currentBet - s.bet;
  const raiseSize = t.street >= 2 ? PK.BB * 2 : PK.BB;
  if (action === 'raise' && (t.raises >= PK.MAX_RAISES || s.stack <= toCall)) action = 'call';
  if (action === 'check' && toCall > 0) action = 'call';
  if (action === 'call' && toCall <= 0) action = 'check';
  switch (action) {
    case 'fold': s.folded = true; pkLog(t, `${s.name}: フォールド`); break;
    case 'check': pkLog(t, `${s.name}: チェック`); break;
    case 'call': { const a = pkPut(s, toCall); pkLog(t, `${s.name}: コール ${a}${s.allIn ? '（オールイン）' : ''}`); break; }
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
  pkAfter(t, i);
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
function pkRemoveSeat(t, i) {
  const s = t.seats[i];
  if (!s) return;
  if (!s.isBot) { const p = t.room.players[s.pid]; if (p) { p.pc += s.stack; sendMe(p); } }
  if (t.phase === 'betting' && s.inHand) {
    s.stack = 0; s.leaving = true;
    if (!s.folded) {
      s.folded = true;
      pkLog(t, `${s.name} は降りて席を立った`);
      if (t.toAct === i) return pkAfter(t, i);
      const alive = t.seats.filter(pkInHand);
      if (alive.length === 1) return pkWinUncontested(t, alive[0]);
    }
  } else {
    pkLog(t, `${s.name} が席を立った`);
    t.seats[i] = null;
  }
  emitPoker(t);
}
function pkTick(t) {
  if (t.phase === 'betting') {
    const s = t.seats[t.toAct];
    if (!s || !pkCanAct(s)) return pkAfter(t, t.toAct);
    if (s.isBot) { if (--t.botDelay <= 0) pkDo(t, t.toAct, pkBotDecide(t, s)); }
    else if (--t.timer <= 0) pkDo(t, t.toAct, t.currentBet - s.bet > 0 ? 'fold' : 'check');
    else emitPoker(t);
  } else {
    if (t.waitTimer > 0) t.waitTimer--;
    if (t.waitTimer <= 0) {
      const ready = t.seats.filter((s) => s && s.stack > 0 && !s.leaving).length;
      if (ready >= 2) pkStartHand(t);
      else if (t.phase !== 'waiting') { pkCleanup(t); t.phase = 'waiting'; emitPoker(t); }
    }
  }
}
function pkView(t, pid) {
  const mySeat = pkSeatOf(t, pid);
  const shown = t.phase === 'result' && t.lastResult && t.lastResult.showdown ? new Set(t.lastResult.hands.map((h) => h.seat)) : new Set();
  return {
    t: t.ti, phase: t.phase, handNo: t.handNo, board: t.board, pot: pkPot(t), currentBet: t.currentBet, toAct: t.toAct, dealer: t.dealer,
    timer: t.timer, mySeat, raiseSize: t.street >= 2 ? PK.BB * 2 : PK.BB, canRaise: t.raises < PK.MAX_RAISES,
    lastResult: t.lastResult, log: t.log, minBuyIn: PK.MIN_BUYIN,
    seats: t.seats.map((s, i) => s ? {
      name: s.name, isBot: s.isBot, color: s.color, stack: s.stack, bet: s.bet, folded: s.folded, allIn: s.allIn, inHand: s.inHand,
      cards: s.inHand ? (i === mySeat || shown.has(i) ? s.hole : [null, null]) : [],
    } : null),
  };
}
function emitPoker(t) { for (const pid in t.room.players) io.to(pid).emit('pkState', pkView(t, pid)); }
function pkSeatedAnywhere(room, pid) { return room.pokers.some((t) => pkSeatOf(t, pid) >= 0); }

// ===== 接続 =====
io.on('connection', (socket) => {
  let room = null, me = null;
  const toast = (msg) => socket.emit('toast', msg);
  const pokerAt = (d) => { const ti = toInt(d?.t); return room.pokers[ti] || null; };

  socket.on('join', (data) => {
    if (me) return;
    const name = String(data?.name || '').trim().slice(0, 12) || 'ななしのブタ';
    const code = String(data?.room || '').trim().slice(0, 12) || 'main';
    room = getRoom(code);
    const n = Object.keys(room.players).length;
    me = {
      id: socket.id, name, color: COLORS[n % COLORS.length],
      x: rnd(-4, 4), z: 88 + rnd(-2, 2), ry: Math.PI,
      money: START_MONEY, pc: 0, parts: {}, escaped: false, rod: 0, luckUntil: 0,
      fishAt: 0, slotAt: 0, drinkAt: 0, bj: null, hl: null,
    };
    room.players[socket.id] = me;
    socket.join(code);
    socket.emit('init', { id: socket.id, room: code, parts: GOAL_PARTS, rods: RODS, drinks: DRINKS, racers: RACERS, rate: PC_PER_10YEN, players: Object.values(room.players).map(pub) });
    socket.to(code).emit('playerJoined', pub(me));
    sendMe(me);
    room.roulettes.forEach((_, ti) => emitRoulette(room, ti));
    room.pokers.forEach((t) => socket.emit('pkState', pkView(t, socket.id)));
    emitRace(room);
    announce(room, `🏝️ ${name} がカジノ島に流れ着いた`);
  });

  socket.on('move', (d) => {
    if (!me) return;
    const x = Number(d?.x), z = Number(d?.z), ry = Number(d?.ry);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    me.x = Math.max(-200, Math.min(200, x));
    me.z = Math.max(-200, Math.min(200, z));
    me.ry = Number.isFinite(ry) ? ry : 0;
  });
  socket.on('chat', (txt) => {
    if (!me) return;
    const text = String(txt || '').trim().slice(0, 80);
    if (text) io.to(room.code).emit('chat', { name: me.name, color: me.color, text });
  });

  // --- 両替所：10円 = 20PC ---
  socket.on('exchange', (d) => {
    if (!me) return;
    if (dist(me, STATIONS.bank) > STATIONS.bank.r) return toast('両替所の窓口で両替できます');
    let amt = toInt(d?.amount);
    if (d?.dir === 'toPC') {
      amt = Math.floor(amt / 10) * 10;
      if (amt < 10 || amt > me.money) return toast('10円単位・所持金の範囲で両替できます');
      me.money -= amt; me.pc += (amt / 10) * PC_PER_10YEN;
      socket.emit('exchanged', { dir: 'toPC', yen: amt, pc: (amt / 10) * PC_PER_10YEN });
    } else if (d?.dir === 'toYen') {
      amt = Math.floor(amt / PC_PER_10YEN) * PC_PER_10YEN;
      if (amt < PC_PER_10YEN || amt > me.pc) return toast(`${PC_PER_10YEN}PC単位・持っているPCの範囲で戻せます`);
      me.pc -= amt; me.money += (amt / PC_PER_10YEN) * 10;
      socket.emit('exchanged', { dir: 'toYen', yen: (amt / PC_PER_10YEN) * 10, pc: amt });
    } else return;
    sendMe(me);
  });

  // --- 釣り ---
  socket.on('fish', (d) => {
    if (!me) return;
    const now = Date.now();
    if (now - me.fishAt < 2000) return;
    me.fishAt = now;
    if (!STATIONS.fishing.some((s) => dist(me, s) < STATIONS.fishR)) return socket.emit('fishResult', { ok: false, msg: '釣り場から離れています' });
    const score = Math.max(0, Math.min(1, Number(d?.score) || 0));
    if (score < 0.25) return socket.emit('fishResult', { ok: false, msg: '逃げられた…' });
    const boost = RODS[me.rod].boost;
    const f = weightedPick(FISH, FISH.map((x) => x.w * (1 + score * x.tier * 0.6) * (1 + boost * x.tier * 0.3)));
    let value = rnd(f.min, f.max);
    const perfect = score >= 0.95;
    if (perfect) value = Math.round(value * 1.2);
    const lucky = me.luckUntil > now;
    if (lucky) value = Math.round(value * 1.1);
    me.money += value;
    sendMe(me);
    socket.emit('fishResult', { ok: true, name: f.name, emoji: f.emoji, value, perfect, lucky });
    if (f.tier >= 4) announce(room, `🎣 ${me.name} が ${f.name} を釣り上げた！（¥${value.toLocaleString()}）`);
  });

  // --- 釣具屋 ---
  socket.on('buyRod', (id) => {
    if (!me) return;
    const rod = RODS[toInt(id)];
    if (!rod || rod.id <= me.rod) return;
    if (dist(me, STATIONS.shop) > STATIONS.shop.r) return toast('釣具屋から離れています');
    if (me.money < rod.price) return toast('お金が足りません');
    me.money -= rod.price; me.rod = rod.id;
    sendMe(me);
    socket.emit('toast', `「${rod.name}」を手に入れた！ 珍しい魚が釣れやすくなった`);
  });

  // --- 酒場 ---
  socket.on('drink', (id) => {
    if (!me) return;
    const dr = DRINKS.find((x) => x.id === id);
    if (!dr) return;
    const now = Date.now();
    if (now - me.drinkAt < 4000) return;
    if (dist(me, STATIONS.bar) > STATIONS.bar.r) return toast('カウンターで注文してね');
    if (me.money < dr.price) return toast('お金が足りません');
    me.drinkAt = now; me.money -= dr.price;
    if (dr.luck) me.luckUntil = now + 180000;
    sendMe(me);
    io.to(room.code).emit('drank', { id: me.id, drink: dr.id, name: dr.name });
  });

  // --- スロット（PC） ---
  socket.on('slot', (d) => {
    if (!me) return;
    const now = Date.now();
    if (now - me.slotAt < 900) return;
    const bet = validPC(me, d?.bet, 20);
    if (!bet) return socket.emit('slotResult', { ok: false, msg: 'ベットは20PC以上・持っているPC以内で（PCは両替所で）' });
    me.slotAt = now;
    me.pc -= bet;
    const reels = [0, 0, 0].map(() => weightedPick(SLOT, SLOT.map((x) => x.w)));
    let mult = 0, kind = 'はずれ';
    if (reels[0] === reels[1] && reels[1] === reels[2]) { mult = reels[0].m; kind = '3つそろい！'; }
    else {
      const pair = reels.find((r, i) => reels.indexOf(r) !== i);
      if (pair) {
        if (pair.s === 'coin' || pair.s === 'seven') { mult = 5; kind = 'ラッキーペア！'; }
        else { mult = 1; kind = 'ペア（払い戻し）'; }
      }
    }
    const win = bet * mult;
    me.pc += win;
    socket.emit('slotResult', { ok: true, reels: reels.map((r) => r.s), mult, win, kind, pc: me.pc });
    if (mult >= 50) announce(room, `🎰 ${me.name} がスロットで ${mult}倍！ ${win.toLocaleString()}PC！`);
  });

  // --- ブラックジャック（PC） ---
  function bjEmit() {
    const b = me.bj;
    if (!b) return;
    const hide = b.status === 'playing';
    socket.emit('bjState', {
      player: b.p, dealer: hide ? [b.d[0], null] : b.d,
      pv: bjVal(b.p), dv: hide ? bjVal([b.d[0]]) : bjVal(b.d),
      status: b.status, result: b.result, bet: b.bet, payout: b.payout,
      canDouble: hide && b.p.length === 2 && me.pc >= b.bet,
    });
  }
  function bjFinish() {
    const b = me.bj, pv = bjVal(b.p);
    if (pv > 21) { b.result = 'バースト… 負け'; b.payout = 0; }
    else {
      while (bjVal(b.d) < 17) b.d.push(b.deck.pop());
      const dv = bjVal(b.d);
      if (dv > 21 || pv > dv) { b.result = dv > 21 ? 'ディーラーがバースト！ 勝ち！' : '勝ち！'; b.payout = b.bet * 2; }
      else if (pv === dv) { b.result = '引き分け（プッシュ）'; b.payout = b.bet; }
      else { b.result = '負け…'; b.payout = 0; }
    }
    b.status = 'done';
    me.pc += b.payout;
    sendMe(me);
    bjEmit();
  }
  socket.on('bjStart', (d) => {
    if (!me || (me.bj && me.bj.status === 'playing')) return;
    const bet = validPC(me, d?.bet, 20);
    if (!bet) return toast('ベットは20PC以上・持っているPC以内で（PCは両替所で）');
    me.pc -= bet;
    const deck = [...makeDeck(), ...makeDeck(), ...makeDeck(), ...makeDeck()].sort(() => Math.random() - 0.5);
    const b = me.bj = { deck, bet, p: [deck.pop(), deck.pop()], d: [deck.pop(), deck.pop()], status: 'playing', result: '', payout: 0 };
    const pbj = bjVal(b.p) === 21, dbj = bjVal(b.d) === 21;
    if (pbj || dbj) {
      b.status = 'done';
      if (pbj && dbj) { b.result = '両者ブラックジャック 引き分け'; b.payout = bet; }
      else if (pbj) { b.result = 'ブラックジャック！'; b.payout = Math.floor(bet * 2.5); }
      else { b.result = 'ディーラーのブラックジャック…'; b.payout = 0; }
      me.pc += b.payout;
      if (pbj && bet >= 4000) announce(room, `🃏 ${me.name} がブラックジャック！ ${b.payout.toLocaleString()}PC`);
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
    if (!b || b.status !== 'playing' || b.p.length !== 2 || me.pc < b.bet) return;
    me.pc -= b.bet; b.bet *= 2;
    b.p.push(b.deck.pop());
    bjFinish();
  });

  // --- ハイ＆ロー（PC） ---
  function hlEmit() {
    const h = me.hl;
    if (!h) return;
    socket.emit('hlState', { card: h.card, pot: h.pot, bet: h.bet, status: h.status, streak: h.streak, last: h.last, ...hlOdds(h.card.r) });
  }
  const drawCard = () => ({ r: rnd(2, 14), s: rnd(0, 3) });
  socket.on('hlStart', (d) => {
    if (!me || (me.hl && me.hl.status === 'playing')) return;
    const bet = validPC(me, d?.bet, 20);
    if (!bet) return toast('ベットは20PC以上・持っているPC以内で（PCは両替所で）');
    me.pc -= bet;
    me.hl = { bet, pot: bet, card: drawCard(), status: 'playing', streak: 0, last: null };
    sendMe(me); hlEmit();
  });
  socket.on('hlGuess', (g) => {
    const h = me?.hl;
    if (!h || h.status !== 'playing' || (g !== 'high' && g !== 'low')) return;
    const { hiM, loM } = hlOdds(h.card.r), mult = g === 'high' ? hiM : loM;
    if (!mult) return;
    const next = drawCard();
    const win = g === 'high' ? next.r > h.card.r : next.r < h.card.r;
    h.last = { prev: h.card, next, guess: g, win };
    if (win) { h.pot = Math.floor(h.pot * mult); h.streak++; h.card = next; }
    else { h.status = 'lose'; h.pot = 0; h.card = next; }
    hlEmit();
  });
  socket.on('hlTake', () => {
    const h = me?.hl;
    if (!h || h.status !== 'playing' || h.streak === 0) return;
    me.pc += h.pot; h.status = 'done';
    if (h.pot >= h.bet * 8 && h.pot >= 4000) announce(room, `🔼 ${me.name} がハイ＆ローで ${h.streak}連勝！ ${h.pot.toLocaleString()}PC`);
    sendMe(me); hlEmit();
  });

  // --- ルーレット（PC・2台） ---
  socket.on('rlBet', (d) => {
    if (!me) return;
    const ti = toInt(d?.t), rl = room.roulettes[ti];
    if (!rl) return;
    if (rl.phase !== 'bet') return toast('いまはベットできません');
    const type = String(d?.type);
    if (!RL_TYPES.includes(type)) return;
    const n = toInt(d?.n);
    if (type === 'num' && (n < 0 || n > 36)) return;
    const amount = validPC(me, d?.amount, 10);
    if (!amount) return toast('PCが足りません（PCは両替所で）');
    if (rl.bets.filter((b) => b.pid === me.id).length >= 60) return toast('これ以上ベットできません');
    me.pc -= amount;
    rl.bets.push({ pid: me.id, name: me.name, color: me.color, type, n: type === 'num' ? n : 0, amount });
    sendMe(me);
    emitRoulette(room, ti);
  });
  socket.on('rlClear', (d) => {
    if (!me) return;
    const ti = toInt(d?.t), rl = room.roulettes[ti];
    if (!rl || rl.phase !== 'bet') return;
    me.pc += rl.bets.filter((b) => b.pid === me.id).reduce((a, b) => a + b.amount, 0);
    rl.bets = rl.bets.filter((b) => b.pid !== me.id);
    sendMe(me);
    emitRoulette(room, ti);
  });

  // --- ブタレース ---
  socket.on('raceBet', (d) => {
    if (!me) return;
    const r = room.race;
    if (r.phase !== 'bet') return toast('いまは投票できません');
    const lane = toInt(d?.lane);
    if (lane < 0 || lane >= RACERS.length) return;
    const amount = validPC(me, d?.amount, 10);
    if (!amount) return toast('PCが足りません（PCは両替所で）');
    me.pc -= amount;
    r.bets.push({ pid: me.id, name: me.name, color: me.color, lane, amount });
    sendMe(me);
    emitRace(room);
  });

  // --- ポーカー（PC・2台） ---
  socket.on('pkSit', (d) => {
    if (!me) return;
    const t = pokerAt(d);
    if (!t || pkSeatedAnywhere(room, me.id)) return;
    const buy = validPC(me, d?.buyIn, PK.MIN_BUYIN);
    if (!buy) return toast(`バイインは${PK.MIN_BUYIN}PC以上・持っているPC以内で`);
    const i = t.seats.findIndex((s) => !s);
    if (i < 0) return toast('満席です（CPUを帰すと座れます）');
    me.pc -= buy;
    t.seats[i] = newSeat(me.id, me.name, false, buy, me.color);
    pkLog(t, `${me.name} が着席（${buy}PC）`);
    if (t.phase !== 'betting') t.waitTimer = Math.max(t.waitTimer, 2);
    sendMe(me);
    emitPoker(t);
  });
  socket.on('pkLeave', (d) => { if (!me) return; const t = pokerAt(d); if (!t) return; const i = pkSeatOf(t, me.id); if (i >= 0) pkRemoveSeat(t, i); });
  socket.on('pkAddBot', (d) => {
    if (!me) return;
    const t = pokerAt(d);
    if (!t) return;
    const i = t.seats.findIndex((s) => !s);
    if (i < 0) return toast('満席です');
    const used = new Set(t.seats.filter(Boolean).map((s) => s.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'CPU';
    t.seats[i] = newSeat('bot_' + Math.random().toString(36).slice(2, 8), name, true, PK.BOT_STACK);
    pkLog(t, `CPU「${name}」が着席`);
    if (t.phase !== 'betting') t.waitTimer = Math.max(t.waitTimer, 2);
    emitPoker(t);
  });
  socket.on('pkRemoveBots', (d) => {
    if (!me) return;
    const t = pokerAt(d);
    if (!t) return;
    t.seats.forEach((s, i) => { if (s && s.isBot) pkRemoveSeat(t, i); });
    emitPoker(t);
  });
  socket.on('pkAct', (d) => {
    if (!me) return;
    const t = pokerAt(d);
    if (!t) return;
    const i = pkSeatOf(t, me.id);
    if (i < 0 || t.phase !== 'betting' || t.toAct !== i) return;
    pkDo(t, i, String(d?.action));
  });

  // --- 造船所・脱出（円） ---
  socket.on('buyPart', (id) => {
    if (!me) return;
    const part = GOAL_PARTS.find((p) => p.id === id);
    if (!part || me.parts[id]) return;
    if (dist(me, STATIONS.shipyard) > STATIONS.shipyard.r) return toast('造船所から離れています');
    if (me.money < part.price) return toast('お金（円）が足りません。PCは両替所で円に戻せます');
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
    Object.assign(me, { money: START_MONEY, pc: 0, parts: {}, escaped: false, rod: 0, luckUntil: 0, bj: null, hl: null });
    sendMe(me);
  });

  socket.on('disconnect', () => {
    if (!me) return;
    room.pokers.forEach((t) => { const i = pkSeatOf(t, me.id); if (i >= 0) pkRemoveSeat(t, i); });
    delete room.players[me.id];
    io.to(room.code).emit('playerLeft', me.id);
    announce(room, `${me.name} が島を去った`);
    if (Object.keys(room.players).length === 0) rooms.delete(room.code);
  });
});

// ===== ループ =====
setInterval(() => {
  for (const room of rooms.values()) {
    room.roulettes.forEach((_, ti) => rlTick(room, ti));
    room.pokers.forEach(pkTick);
    raceTick(room);
    io.to(room.code).emit('board', Object.values(room.players).map((p) => ({
      name: p.name, color: p.color, money: p.money, pc: p.pc, escaped: p.escaped,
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

server.listen(PORT, () => console.log(`🐷 カジノ島サーバー起動: http://localhost:${PORT}`));
