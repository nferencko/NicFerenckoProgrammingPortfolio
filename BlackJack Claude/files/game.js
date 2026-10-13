(() => {
'use strict';

/* ===================== Config ===================== */
const START_BALANCE = 2500;
const MIN_BET = 5, MAX_BET = 500;
const DECKS = 6;
const CUT_AT = 78;            // reshuffle when fewer than this many cards remain (~75% penetration)
const MAX_HANDS = 4;
const CHIPS = [5, 25, 100, 500];
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const STORE_KEY = 'blackjack.balance.v1';

/* ===================== Helpers ===================== */
const $ = id => document.getElementById(id);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = ms => new Promise(r => setTimeout(r, reduceMotion ? Math.min(ms, 80) : ms));
const fmt = n => '$' + n.toLocaleString('en-US', {
  minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2
});

function rand(n) {                       // unbiased random int in [0, n)
  const a = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / n) * n;
  let x;
  do { crypto.getRandomValues(a); x = a[0]; } while (x >= limit);
  return x % n;
}
function buildShoe() {
  const cards = [];
  for (let d = 0; d < DECKS; d++)
    for (const suit of SUITS) for (const rank of RANKS) cards.push({ rank, suit });
  for (let i = cards.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}
const cardValue = rank => rank === 'A' ? 11 : ('JQK'.includes(rank) || rank === '10') ? 10 : parseInt(rank, 10);
function evalCards(cards) {
  let total = 0, aces = 0;
  for (const c of cards) { total += cardValue(c.rank); if (c.rank === 'A') aces++; }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return { total, soft: aces > 0 };
}
function handLabel(cards, isSplit) {
  const v = evalCards(cards);
  if (cards.length === 2 && v.total === 21 && !isSplit) return 'Blackjack';
  if (v.total > 21) return 'Bust ' + v.total;
  return (v.soft && v.total < 21 ? 'Soft ' : '') + v.total;
}
function loadBalance() {
  try {
    const v = parseFloat(localStorage.getItem(STORE_KEY));
    if (isFinite(v) && v >= MIN_BET) return v;
  } catch (e) {}
  return START_BALANCE;
}
function saveBalance() { try { localStorage.setItem(STORE_KEY, String(S.balance)); } catch (e) {} }

/* ===================== State ===================== */
let uid = 0, hid = 0;
const S = {
  balance: START_BALANCE,
  bet: 0, lastBet: 0,
  shoe: [],
  phase: 'betting',          // betting | dealing | insurance | player | dealer
  busy: false,
  hands: [], active: 0,
  dealer: [],
  insuranceBet: 0,
  wagered: 0, returned: 0
};
const newHand = bet => ({ id: ++hid, cards: [], bet, done: false, result: null, isSplit: false, splitAces: false, doubled: false });
const cur = () => S.hands[S.active];
const maxBet = () => Math.min(MAX_BET, Math.floor(S.balance / 5) * 5);
function draw() { const c = S.shoe.pop(); return { rank: c.rank, suit: c.suit, id: ++uid, down: false }; }

/* ===================== DOM ===================== */
const el = {
  balance: $('balance'), banner: $('banner'),
  dealerCards: $('dealerCards'), dealerTotal: $('dealerTotal'),
  hands: $('hands'), betspot: $('betspot'), spotStack: $('spotStack'), spotAmt: $('spotAmt'), spotHint: $('spotHint'),
  shoe: document.querySelector('.back-stack'), shoeCount: $('shoeCount'),
  betPanel: $('betPanel'), actionPanel: $('actionPanel'), insPanel: $('insPanel'),
  rack: $('rack'), betReadout: $('betReadout'), clearBtn: $('clearBtn'), dealBtn: $('dealBtn'),
  hit: $('hitBtn'), stand: $('standBtn'), dbl: $('doubleBtn'), split: $('splitBtn'), surrender: $('surrenderBtn'),
  insYes: $('insYes'), insNo: $('insNo'),
  rulesBtn: $('rulesBtn'), newBtn: $('newBtn'), rulesDlg: $('rulesDlg'), resetDlg: $('resetDlg'),
  table: $('table')
};
const cardEls = new Map();
const handEls = new Map();
const chipBtns = [];

function setBanner(t) { el.banner.textContent = t; }

function reconcile(parent, desired) {
  desired.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
  });
  while (parent.children.length > desired.length) parent.lastElementChild.remove();
}

function fillFront(node, c) {
  const f = node.querySelector('.front');
  f.classList.toggle('red', c.suit === '♥' || c.suit === '♦');
  const s = c.suit + '\uFE0E';
  const face = 'JQK'.includes(c.rank);
  f.innerHTML =
    `<span class="corner tl"><b>${c.rank}</b><i>${s}</i></span>` +
    `<span class="pip${face ? ' face' : ''}">${face ? `<b>${c.rank}</b>` : ''}<i>${s}</i></span>` +
    `<span class="corner br"><b>${c.rank}</b><i>${s}</i></span>`;
}
function getCardEl(c) {
  let node = cardEls.get(c.id);
  if (!node) {
    node = document.createElement('div');
    node.className = 'card' + (c.down ? ' down' : '');
    node.innerHTML = '<div class="inner"><div class="front"></div><div class="back"></div></div>';
    node._filled = false;
    cardEls.set(c.id, node);
  }
  if (!c.down && !node._filled) { fillFront(node, c); node._filled = true; }
  node.classList.toggle('down', !!c.down);
  return node;
}
function getHandEl(h) {
  let e = handEls.get(h.id);
  if (!e) {
    const root = document.createElement('div');
    root.className = 'hand enter';
    root.innerHTML = '<div class="result empty">&nbsp;</div><div class="cards"></div><div class="meta"><span class="pill total"></span><span class="wager"></span></div>';
    root.addEventListener('animationend', () => root.classList.remove('enter'), { once: true });
    e = { root, cards: root.querySelector('.cards'), total: root.querySelector('.total'), wager: root.querySelector('.wager'), result: root.querySelector('.result') };
    handEls.set(h.id, e);
  }
  return e;
}
function resultText(h) {
  switch (h.result) {
    case 'win': return 'Win +' + fmt(h.bet);
    case 'blackjack': return 'Blackjack +' + fmt(h.bet * 1.5);
    case 'push': return 'Push';
    case 'lose': return 'Lose −' + fmt(h.bet);
    case 'bust': return 'Bust −' + fmt(h.bet);
    case 'surrender': return 'Surrender −' + fmt(h.bet / 2);
    default: return '';
  }
}

function renderTable() {
  // dealer
  reconcile(el.dealerCards, S.dealer.map(getCardEl));
  if (!S.dealer.length) el.dealerTotal.textContent = '';
  else if (S.dealer.some(c => c.down) || S.dealer.length < 2) {
    const up = S.dealer[0];
    el.dealerTotal.textContent = up.rank === 'A' ? 'Ace' : String(cardValue(up.rank));
  } else el.dealerTotal.textContent = handLabel(S.dealer, false);

  // player hands
  const multi = S.hands.length > 1;
  const rootNodes = S.hands.map(h => getHandEl(h).root);
  reconcile(el.hands, rootNodes);
  S.hands.forEach((h, i) => {
    const e = getHandEl(h);
    reconcile(e.cards, h.cards.map(getCardEl));
    e.total.textContent = h.cards.length ? handLabel(h.cards, h.isSplit) : '';
    e.wager.textContent = fmt(h.bet);
    const isActive = S.phase === 'player' && multi && S.active === i;
    e.root.classList.toggle('active', isActive);
    e.root.classList.toggle('dim', S.phase === 'player' && multi && !isActive);
    const txt = resultText(h);
    e.result.textContent = txt || '\u00a0';
    e.result.classList.toggle('empty', !txt);
    if (h.result) e.result.dataset.r = h.result; else delete e.result.dataset.r;
  });
}

function betChips(amount) {
  const out = [];
  for (const v of [500, 100, 25, 5].filter(v => v <= MAX_BET)) {
    while (amount >= v && out.length < 10) { out.push(v); amount -= v; }
  }
  return out;
}

let shownBalance = null;
function updateUI() {
  // balance
  el.balance.textContent = fmt(S.balance);
  if (shownBalance !== null && S.balance !== shownBalance) {
    el.balance.classList.remove('up', 'down');
    void el.balance.offsetWidth;
    el.balance.classList.add(S.balance > shownBalance ? 'up' : 'down');
  }
  shownBalance = S.balance;
  el.shoeCount.textContent = S.shoe.length + ' cards';

  // panels
  el.betPanel.hidden = S.phase !== 'betting';
  el.insPanel.hidden = S.phase !== 'insurance';
  el.actionPanel.hidden = !(S.phase === 'player' || S.phase === 'dealing' || S.phase === 'dealer');

  // betting
  const room = maxBet() - S.bet;
  chipBtns.forEach(b => { b.disabled = S.busy || room < Number(b.dataset.v); });
  el.betReadout.textContent = fmt(S.bet);
  el.clearBtn.disabled = S.busy || S.bet === 0;
  el.dealBtn.disabled = S.busy || S.bet < MIN_BET;

  // bet spot (only on an empty table)
  const showSpot = S.hands.length === 0;
  el.betspot.hidden = !showSpot;
  if (showSpot) {
    const chips = betChips(S.bet);
    el.spotStack.style.height = (chips.length ? 28 + (chips.length - 1) * 5 : 0) + 'px';
    el.spotStack.innerHTML = chips.map((v, i) => `<span class="chip c${v}" style="--i:${i}"></span>`).join('');
    el.spotAmt.textContent = S.bet ? fmt(S.bet) : '';
    el.spotHint.hidden = S.bet > 0;
  }

  // actions
  const h = cur();
  const live = S.phase === 'player' && !S.busy && !!h;
  el.hit.disabled = !(live && !h.splitAces);
  el.stand.disabled = !live;
  el.dbl.disabled = !(live && h.cards.length === 2 && !h.splitAces && S.balance >= h.bet);
  el.split.disabled = !(live && canSplit(h));
  el.surrender.disabled = !(live && S.hands.length === 1 && h.cards.length === 2 && !h.isSplit);
  el.insYes.disabled = S.busy || !S.hands[0] || S.balance < S.hands[0].bet / 2;
  el.insNo.disabled = S.busy;
  el.newBtn.disabled = !(S.phase === 'betting' && !S.busy);

  renderTable();
}
function canSplit(h) {
  return h.cards.length === 2 && !h.splitAces && S.hands.length < MAX_HANDS &&
    cardValue(h.cards[0].rank) === cardValue(h.cards[1].rank) && S.balance >= h.bet;
}

function flyIn(node) {
  if (reduceMotion || !node || !node.animate) return;
  const s = el.shoe.getBoundingClientRect(), r = node.getBoundingClientRect();
  const dx = (s.left + s.width / 2) - (r.left + r.width / 2);
  const dy = (s.top + s.height / 2) - (r.top + r.height / 2);
  node.animate([
    { transform: `translate(${dx}px, ${dy}px) rotate(-14deg) scale(.7)`, opacity: .3 },
    { transform: 'none', opacity: 1 }
  ], { duration: 380, easing: 'cubic-bezier(.2,.8,.25,1)' });
}

async function dealTo(target, down = false) {
  const c = draw();
  c.down = down;
  (target === 'dealer' ? S.dealer : target.cards).push(c);
  updateUI();
  flyIn(cardEls.get(c.id));
  await sleep(340);
  return c;
}

function clearTable() {
  cardEls.clear(); handEls.clear();
  el.dealerCards.replaceChildren(); el.hands.replaceChildren();
  S.hands = []; S.dealer = [];
}

/* ===================== Betting ===================== */
function addChip(v) {
  if (S.phase !== 'betting' || S.busy || S.bet + v > maxBet()) return;
  S.bet += v;
  updateUI();
}
function clearBet() { if (S.phase !== 'betting' || S.busy) return; S.bet = 0; updateUI(); }

/* ===================== Round flow ===================== */
async function deal() {
  if (S.phase !== 'betting' || S.busy || S.bet < MIN_BET || S.bet > S.balance) return;
  S.busy = true;
  if (S.shoe.length < CUT_AT) {
    setBanner('Shuffling a fresh shoe…');
    S.shoe = buildShoe();
    updateUI();
    await sleep(900);
  }
  clearTable();
  S.lastBet = S.bet;
  S.balance -= S.bet;
  S.wagered = S.bet; S.returned = 0; S.insuranceBet = 0;
  saveBalance();
  const hand = newHand(S.bet);
  S.hands = [hand]; S.active = 0;
  S.phase = 'dealing';
  setBanner('');
  updateUI();

  await dealTo(hand);
  await dealTo('dealer');
  await dealTo(hand);
  await dealTo('dealer', true);

  if (S.dealer[0].rank === 'A') {
    S.phase = 'insurance'; S.busy = false;
    el.insText = $('insText');
    el.insText.textContent = `Dealer shows an ace. Insurance costs ${fmt(hand.bet / 2)} and pays 2 to 1.`;
    setBanner('');
    updateUI();
    return;
  }
  await peekAndContinue();
}

async function takeInsurance() {
  if (S.phase !== 'insurance' || S.busy) return;
  const amt = S.hands[0].bet / 2;
  if (S.balance < amt) return;
  S.balance -= amt; S.wagered += amt; S.insuranceBet = amt;
  saveBalance();
  S.phase = 'dealing';
  await peekAndContinue();
}
async function declineInsurance() {
  if (S.phase !== 'insurance' || S.busy) return;
  S.phase = 'dealing';
  await peekAndContinue();
}

async function revealHole() {
  const hole = S.dealer[1];
  if (hole && hole.down) { hole.down = false; updateUI(); await sleep(700); }
}
function resolveInsurance(dealerBJ) {
  if (!S.insuranceBet) return;
  if (dealerBJ) { const pay = S.insuranceBet * 3; S.balance += pay; S.returned += pay; }
  S.insuranceBet = 0;
  saveBalance();
}

async function peekAndContinue() {
  S.busy = true; S.phase = 'dealing'; updateUI();
  const up = S.dealer[0];
  const peeks = up.rank === 'A' || cardValue(up.rank) === 10;
  const dealerBJ = evalCards(S.dealer).total === 21;
  const playerBJ = evalCards(S.hands[0].cards).total === 21;
  const hadInsurance = S.insuranceBet > 0;

  if (peeks) { setBanner('Dealer checks for blackjack…'); await sleep(900); }

  if (playerBJ || (peeks && dealerBJ)) {
    await revealHole();
    if (peeks) resolveInsurance(dealerBJ);
    settle();
    return;
  }
  if (peeks) {
    resolveInsurance(false);
    setBanner(hadInsurance ? 'No blackjack. Insurance bet lost.' : 'No dealer blackjack.');
    await sleep(900);
  }
  await advance();
}

async function advance() {
  const next = S.hands.findIndex(h => !h.done);
  if (next === -1) { await dealerTurn(); return; }
  S.active = next;
  const h = S.hands[next];
  if (evalCards(h.cards).total === 21) {         // auto-stand on 21
    h.done = true; updateUI(); await sleep(500);
    return advance();
  }
  S.phase = 'player'; S.busy = false;
  setBanner(S.hands.length > 1 ? `Hand ${next + 1} of ${S.hands.length}: your move` : 'Your move');
  updateUI();
}

async function hit() {
  const h = cur();
  if (S.phase !== 'player' || S.busy || !h || h.splitAces) return;
  S.busy = true; updateUI();
  await dealTo(h);
  const t = evalCards(h.cards).total;
  if (t > 21) { h.done = true; h.result = 'bust'; updateUI(); await sleep(650); await advance(); }
  else if (t === 21) { h.done = true; updateUI(); await sleep(500); await advance(); }
  else { S.busy = false; updateUI(); }
}
async function stand() {
  const h = cur();
  if (S.phase !== 'player' || S.busy || !h) return;
  S.busy = true; h.done = true; updateUI();
  await sleep(250);
  await advance();
}
async function doubleDown() {
  const h = cur();
  if (S.phase !== 'player' || S.busy || !h || h.cards.length !== 2 || h.splitAces || S.balance < h.bet) return;
  S.busy = true;
  S.balance -= h.bet; S.wagered += h.bet; h.bet *= 2; h.doubled = true;
  saveBalance(); updateUI();
  await sleep(250);
  await dealTo(h);
  h.done = true;
  if (evalCards(h.cards).total > 21) h.result = 'bust';
  updateUI();
  await sleep(650);
  await advance();
}
async function splitHand() {
  const h = cur();
  if (S.phase !== 'player' || S.busy || !h || !canSplit(h)) return;
  S.busy = true;
  S.balance -= h.bet; S.wagered += h.bet; saveBalance();
  const nh = newHand(h.bet);
  h.isSplit = nh.isSplit = true;
  nh.cards.push(h.cards.pop());
  const aces = h.cards[0].rank === 'A';
  if (aces) h.splitAces = nh.splitAces = true;
  S.hands.splice(S.active + 1, 0, nh);
  updateUI();
  await sleep(350);
  await dealTo(h);
  await dealTo(nh);
  if (aces) { h.done = true; nh.done = true; }
  await sleep(300);
  await advance();
}
async function surrender() {
  const h = cur();
  if (S.phase !== 'player' || S.busy || !h || S.hands.length !== 1 || h.cards.length !== 2 || h.isSplit) return;
  S.busy = true;
  S.balance += h.bet / 2; S.returned += h.bet / 2; saveBalance();
  h.done = true; h.result = 'surrender';
  updateUI();
  await sleep(500);
  await advance();
}

async function dealerTurn() {
  S.phase = 'dealer'; S.busy = true; S.active = -1;
  setBanner("Dealer's turn");
  updateUI();
  await sleep(350);
  await revealHole();
  const needsDraw = S.hands.some(h => h.result !== 'bust' && h.result !== 'surrender');
  if (needsDraw) {
    while (evalCards(S.dealer).total < 17) {     // dealer stands on all 17s
      await dealTo('dealer');
      await sleep(250);
    }
  }
  settle();
}

function settle() {
  const dv = evalCards(S.dealer).total;
  const dealerBJ = S.dealer.length === 2 && dv === 21;
  for (const h of S.hands) {
    if (h.result) continue;                      // bust or surrender already settled
    const hv = evalCards(h.cards).total;
    const playerBJ = h.cards.length === 2 && hv === 21 && !h.isSplit;
    let payout = 0;
    if (playerBJ) {
      if (dealerBJ) { h.result = 'push'; payout = h.bet; }
      else { h.result = 'blackjack'; payout = h.bet * 2.5; }
    } else if (dealerBJ) { h.result = 'lose'; }
    else if (dv > 21 || hv > dv) { h.result = 'win'; payout = h.bet * 2; }
    else if (hv === dv) { h.result = 'push'; payout = h.bet; }
    else { h.result = 'lose'; }
    S.balance += payout; S.returned += payout;
  }
  const net = S.returned - S.wagered;
  let msg = dealerBJ ? 'Dealer has blackjack. ' : dv > 21 ? 'Dealer busts. ' : '';
  if (S.hands.length === 1 && S.hands[0].result === 'blackjack') msg = 'Blackjack! ';
  msg += net > 0 ? `You win ${fmt(net)}.` : net < 0 ? `You lose ${fmt(-net)}.` : (S.hands.length > 1 ? 'You break even.' : 'Push.');
  setBanner(msg);

  saveBalance();
  S.phase = 'betting'; S.busy = false; S.active = -1;
  S.bet = Math.min(S.lastBet, maxBet());
  if (S.bet < MIN_BET) S.bet = 0;
  updateUI();
  if (S.balance < MIN_BET) setTimeout(() => openReset(true), 1400);
}

/* ===================== Reset / dialogs ===================== */
function openReset(gameOver) {
  $('resetTitle').textContent = gameOver ? "You're out of chips" : 'Start a new game?';
  $('resetText').textContent = gameOver
    ? 'The house took the last of your balance. Start over with $2,500.'
    : 'Your balance will reset to $2,500.';
  $('resetCancel').hidden = !!gameOver;
  if (!el.resetDlg.open) el.resetDlg.showModal();
}
function resetGame() {
  S.balance = START_BALANCE; S.bet = 0; S.lastBet = 0;
  S.phase = 'betting'; S.busy = false; S.active = 0; S.insuranceBet = 0;
  S.shoe = buildShoe();
  clearTable(); saveBalance();
  setBanner('Place your bet.');
  updateUI();
}

/* ===================== Wire up ===================== */
CHIPS.forEach(v => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'chip c' + v; b.dataset.v = v;
  b.setAttribute('aria-label', 'Add $' + v);
  b.innerHTML = '<b>' + v + '</b>';
  b.addEventListener('click', () => addChip(v));
  el.rack.appendChild(b); chipBtns.push(b);
});
el.clearBtn.addEventListener('click', clearBet);
el.dealBtn.addEventListener('click', deal);
el.hit.addEventListener('click', hit);
el.stand.addEventListener('click', stand);
el.dbl.addEventListener('click', doubleDown);
el.split.addEventListener('click', splitHand);
el.surrender.addEventListener('click', surrender);
el.insYes.addEventListener('click', takeInsurance);
el.insNo.addEventListener('click', declineInsurance);
el.rulesBtn.addEventListener('click', () => el.rulesDlg.showModal());
$('rulesClose').addEventListener('click', () => el.rulesDlg.close());
el.newBtn.addEventListener('click', () => openReset(false));
$('resetCancel').addEventListener('click', () => el.resetDlg.close());
$('resetOk').addEventListener('click', () => { el.resetDlg.close(); resetGame(); });
el.resetDlg.addEventListener('cancel', e => { if (S.balance < MIN_BET) e.preventDefault(); });

document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
  switch (e.key.toLowerCase()) {
    case 'h': hit(); break;
    case 's': stand(); break;
    case 'd': doubleDown(); break;
    case 'p': splitHand(); break;
    case 'u': surrender(); break;
  }
});

/* ===================== Start ===================== */
S.balance = loadBalance();
S.shoe = buildShoe();
setBanner('Place your bet.');
updateUI();
})();
