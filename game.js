// Game rules and physics for one match. No networking here.

const WIDTH = 900;
const HEIGHT = 540;
const WALL = 10;
const GOAL_HEIGHT = 170;
const GOAL_TOP = (HEIGHT - GOAL_HEIGHT) / 2;
const GOAL_BOTTOM = GOAL_TOP + GOAL_HEIGHT;
const PUCK_R = 15;
const PADDLE_R = 26;
const WINNING_SCORE = 7;

const SUBSTEPS = 4; // keeps fast paddles and pucks from passing through each other
const MAX_PUCK_SPEED = 15;
const MAX_PADDLE_SPEED = 45; // px per frame

const SLOTS = [
  { team: 'red', x: 140, y: HEIGHT * 0.33, color: '#ff3b5c' },
  { team: 'blue', x: WIDTH - 140, y: HEIGHT * 0.33, color: '#00d2ff' },
  { team: 'red', x: 140, y: HEIGHT * 0.67, color: '#ff7b00' },
  { team: 'blue', x: WIDTH - 140, y: HEIGHT * 0.67, color: '#00ff88' },
];

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const round1 = (value) => Math.round(value * 10) / 10;

/** One room = one separate match. */
export class Room {
  constructor(code) {
    this.code = code;
    this.players = new Map(); // socket id -> player
    this.spectators = []; // socket ids waiting for a free slot
    this.resetGame();
  }

  resetPuck() {
    this.puck = {
      x: WIDTH / 2,
      y: HEIGHT / 2,
      vx: 5.5 * pick([-1, 1]),
      vy: pick([-4, -3, 3, 4]),
    };
  }

  resetGame() {
    this.scores = { red: 0, blue: 0 };
    this.winner = null;
    this.resetPuck();
  }

  /** Adds a player if a slot is free, else a spectator; returns player_assigned data. */
  add(id) {
    const used = new Set([...this.players.values()].map((p) => p.slot));
    const slot = SLOTS.findIndex((_, i) => !used.has(i));
    if (slot === -1) {
      this.spectators.push(id);
      return { slot: -1, team: 'spectator' };
    }
    const info = SLOTS[slot];
    this.players.set(id, { ...info, slot, tx: info.x, ty: info.y });
    return { slot, team: info.team, color: info.color };
  }

  /** Returns { id, assigned } if a spectator got the free slot, else null. */
  remove(id) {
    if (this.players.delete(id)) {
      if (this.spectators.length === 0) return null;
      const promoted = this.spectators.shift();
      return { id: promoted, assigned: this.add(promoted) };
    }
    this.spectators = this.spectators.filter((other) => other !== id);
    return null;
  }

  /** Sets where a player's paddle should go, limited to their own half. */
  setTarget(id, x, y) {
    const player = this.players.get(id);
    if (!player) return;
    const [low, high] = player.team === 'red'
      ? [WALL + PADDLE_R, WIDTH / 2 - PADDLE_R - 4]
      : [WIDTH / 2 + PADDLE_R + 4, WIDTH - WALL - PADDLE_R];
    player.tx = clamp(x, low, high);
    player.ty = clamp(y, WALL + PADDLE_R, HEIGHT - WALL - PADDLE_R);
  }

  movePaddles(maxStep) {
    for (const p of this.players.values()) {
      const dx = p.tx - p.x;
      const dy = p.ty - p.y;
      const dist = Math.hypot(dx, dy);
      const k = dist <= maxStep ? 1 : maxStep / dist;
      p.x += dx * k;
      p.y += dy * k;
    }
  }

  hitPaddles(events) {
    const { puck } = this;
    const minDist = PUCK_R + PADDLE_R;
    for (const p of this.players.values()) {
      let dx = puck.x - p.x;
      let dy = puck.y - p.y;
      let dist = Math.hypot(dx, dy);
      if (dist >= minDist) continue;
      if (dist === 0) {
        dx = p.team === 'red' ? 1 : -1;
        dy = 0;
        dist = 1;
      }
      const nx = dx / dist;
      const ny = dy / dist;
      puck.x = p.x + nx * minDist;
      puck.y = p.y + ny * minDist;
      const speed = Math.min(Math.hypot(puck.vx, puck.vy) + 1.3, MAX_PUCK_SPEED);
      puck.vx = nx * speed;
      puck.vy = ny * speed;
      events.add('hit');
    }
  }

  hitWalls(events) {
    const { puck } = this;
    const inGoalMouth = GOAL_TOP < puck.y && puck.y < GOAL_BOTTOM;
    const pastWallLine = puck.x < WALL || puck.x > WIDTH - WALL;

    // a puck already inside the goal bounces off the posts instead of slipping out
    const top = (pastWallLine ? GOAL_TOP : WALL) + PUCK_R;
    const bottom = (pastWallLine ? GOAL_BOTTOM : HEIGHT - WALL) - PUCK_R;
    if (puck.y < top) {
      puck.y = top;
      puck.vy = Math.abs(puck.vy);
      events.add('wall');
    } else if (puck.y > bottom) {
      puck.y = bottom;
      puck.vy = -Math.abs(puck.vy);
      events.add('wall');
    }

    if (inGoalMouth || pastWallLine) return;
    const left = WALL + PUCK_R;
    const right = WIDTH - WALL - PUCK_R;
    if (puck.x < left) {
      puck.x = left;
      puck.vx = Math.abs(puck.vx);
      events.add('wall');
    } else if (puck.x > right) {
      puck.x = right;
      puck.vx = -Math.abs(puck.vx);
      events.add('wall');
    }
  }

  checkGoal(events) {
    let team;
    if (this.puck.x < 0) team = 'blue';
    else if (this.puck.x > WIDTH) team = 'red';
    else return;

    this.scores[team] += 1;
    events.add('goal');
    this.resetPuck();
    if (this.scores[team] >= WINNING_SCORE) this.winner = team;
  }

  /** Advances the game by one frame and returns the sounds to play. */
  step() {
    const events = new Set();
    for (let i = 0; i < SUBSTEPS && !this.winner; i++) {
      this.movePaddles(MAX_PADDLE_SPEED / SUBSTEPS);
      this.puck.x += this.puck.vx / SUBSTEPS;
      this.puck.y += this.puck.vy / SUBSTEPS;
      this.hitPaddles(events);
      this.hitWalls(events);
      this.checkGoal(events);
    }
    return events;
  }

  /** The state sent to every client in the room. */
  snapshot(events = []) {
    return {
      players: [...this.players.values()].map((p) => ({
        slot: p.slot,
        color: p.color,
        x: round1(p.x),
        y: round1(p.y),
      })),
      puck: { x: round1(this.puck.x), y: round1(this.puck.y) },
      scores: this.scores,
      winner: this.winner,
      sounds: [...events],
    };
  }
}
