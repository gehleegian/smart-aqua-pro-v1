import { useEffect, useRef, useState } from 'react';

// Decorative aquarium for the landing page. Fish, sharks and food swim across
// the whole viewport, behind the page content. Everything is simulated in
// screen pixels so speeds and angles look the same on any screen size.
// Pure decoration: no real sensor data is shown or generated here.

type Point = { x: number; y: number };
type World = { w: number; h: number; minX: number; maxX: number; minY: number; maxY: number; floor: number };

type FeedPellet = Point & { id: string; size: number; speed: number; drift: number; driftPhase: number; createdAt: number };
type EatBurst = Point & { id: string; createdAt: number };

type GoldfishColor = 'orange' | 'gold' | 'calico' | 'black' | 'redcap';

type FishSpec = {
  id: string;
  /** Drawn goldfish variety: body colouring and tail shape. */
  color: GoldfishColor;
  tail: 'fan' | 'comet';
  /** Drawn body length in px. */
  size: number;
  /** Starting position as a fraction of the viewport. */
  startX: number;
  startY: number;
  roamSpeed: number;
  chaseSpeed: number;
  mouthOffset: number;
  mouthRadius: number;
  curiosity: number;
};

type Fish = FishSpec & Point & {
  targetX: number;
  targetY: number;
  direction: 1 | -1;
  mode: 'roaming' | 'chasing' | 'ignoring' | 'fleeing';
  chaseFeedId: string;
  ignoreUntil: number;
  nextDecisionAt: number;
  snackUntil: number;
  isSnacking: boolean;
};

type Shark = Point & {
  id: string;
  length: number;
  heading: number;
  speed: number;
  mode: 'cruise' | 'pursue' | 'rest';
  targetFishId: string;
  modeUntil: number;
  cruiseX: number;
  cruiseY: number;
  /** When the last turn-around started (side view: the body swings through the viewer). */
  turnAt: number;
};

const MAX_FEEDS = 26;
const FEED_TTL_MS = 11000;
const FEED_CLICK_COOLDOWN_MS = 180;
const EAT_BURST_TTL_MS = 650;
const TARGET_REACHED_PX = 12;

const FISH: FishSpec[] = [
  // Fancy goldfish (double fan tail), comets (long forked tail), a black moor and a red-cap oranda.
  { id: 'fancy-orange', color: 'orange', tail: 'fan', size: 78, startX: 0.3, startY: 0.45, roamSpeed: 36, chaseSpeed: 102, mouthOffset: 36, mouthRadius: 24, curiosity: 0.75 },
  { id: 'fancy-gold', color: 'gold', tail: 'fan', size: 64, startX: 0.48, startY: 0.62, roamSpeed: 40, chaseSpeed: 108, mouthOffset: 30, mouthRadius: 22, curiosity: 0.7 },
  { id: 'fancy-calico', color: 'calico', tail: 'fan', size: 70, startX: 0.15, startY: 0.35, roamSpeed: 34, chaseSpeed: 98, mouthOffset: 33, mouthRadius: 23, curiosity: 0.6 },
  { id: 'comet-orange', color: 'orange', tail: 'comet', size: 76, startX: 0.7, startY: 0.3, roamSpeed: 48, chaseSpeed: 122, mouthOffset: 35, mouthRadius: 24, curiosity: 0.68 },
  { id: 'comet-gold', color: 'gold', tail: 'comet', size: 62, startX: 0.9, startY: 0.8, roamSpeed: 46, chaseSpeed: 118, mouthOffset: 29, mouthRadius: 22, curiosity: 0.64 },
  { id: 'black-moor', color: 'black', tail: 'fan', size: 60, startX: 0.82, startY: 0.55, roamSpeed: 30, chaseSpeed: 92, mouthOffset: 28, mouthRadius: 22, curiosity: 0.55 },
  { id: 'redcap-oranda', color: 'redcap', tail: 'fan', size: 72, startX: 0.6, startY: 0.75, roamSpeed: 32, chaseSpeed: 96, mouthOffset: 34, mouthRadius: 23, curiosity: 0.62 },
  { id: 'fancy-orange-small', color: 'orange', tail: 'fan', size: 52, startX: 0.55, startY: 0.25, roamSpeed: 40, chaseSpeed: 106, mouthOffset: 24, mouthRadius: 21, curiosity: 0.72 },
  { id: 'comet-calico', color: 'calico', tail: 'comet', size: 66, startX: 0.22, startY: 0.7, roamSpeed: 44, chaseSpeed: 116, mouthOffset: 31, mouthRadius: 22, curiosity: 0.58 },
];

// Sharks (pixels per second; fish flee faster than a shark sprints, so they always get away).
const SHARK_CRUISE_SPEED = 46;
const SHARK_PURSUE_SPEED = 128;
const SHARK_TURN_CRUISE = 1.1;
const SHARK_TURN_PURSUE = 2.4;
const SHARK_MAX_PITCH = (35 * Math.PI) / 180;
const SHARK_DETECT_PX = 320;
const SHARK_NEAR_MISS_PX = 34;
const SHARK_PURSUIT_MS = 4500;
const SHARK_TURN_MS = 420;
const SHARK_EDGE_PX = 120;
const FISH_FLEE_PX = 170;
const FISH_FLEE_SPEED_FACTOR = 1.4;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const random = (min: number, max: number) => min + Math.random() * (max - min);

function readWorld(): World {
  const w = window.innerWidth;
  const h = window.innerHeight;
  // Keep clear of the fixed navigation bar at the top.
  return { w, h, minX: 24, maxX: w - 24, minY: 88, maxY: h - 28, floor: h - 24 };
}

function roamPoint(world: World): Point {
  return { x: random(world.minX + 20, world.maxX - 20), y: random(world.minY + 20, world.maxY - 20) };
}

function createFish(spec: FishSpec, world: World): Fish {
  const x = spec.startX * world.w;
  const y = clamp(spec.startY * world.h, world.minY, world.maxY);
  const target = roamPoint(world);
  return {
    ...spec, x, y, targetX: target.x, targetY: target.y, direction: target.x >= x ? 1 : -1,
    mode: 'roaming', chaseFeedId: '', ignoreUntil: 0, nextDecisionAt: 0, snackUntil: 0, isSnacking: false,
  };
}

function moveToward(fish: Fish, target: Point, speed: number, dt: number, world: World) {
  const dx = target.x - fish.x;
  const dy = target.y - fish.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= TARGET_REACHED_PX) return { x: fish.x, y: fish.y, direction: fish.direction };
  const travel = Math.min(distance, speed * dt);
  return {
    x: clamp(fish.x + (dx / distance) * travel, world.minX, world.maxX),
    y: clamp(fish.y + (dy / distance) * travel, world.minY, world.maxY),
    direction: (dx >= 0 ? 1 : -1) as 1 | -1,
  };
}

function nearestFeed(fish: Fish, feeds: FeedPellet[]) {
  let best: FeedPellet | null = null;
  let bestDistance = Infinity;
  for (const feed of feeds) {
    const distance = Math.hypot(feed.x - fish.x, feed.y - fish.y);
    if (distance < bestDistance) { best = feed; bestDistance = distance; }
  }
  return best;
}

/** Sharks swim mostly level: any heading stays within ±35° of horizontal. */
function limitPitch(angle: number) {
  const right = Math.cos(angle) >= 0;
  const pitch = clamp(Math.atan2(Math.sin(angle), Math.abs(Math.cos(angle))), -SHARK_MAX_PITCH, SHARK_MAX_PITCH);
  return right ? pitch : Math.PI - pitch;
}

const angleDifference = (target: number, current: number) => Math.atan2(Math.sin(target - current), Math.cos(target - current));

function createShark(id: string, length: number, start: Point, heading: number, huntDelayMs: number, world: World): Shark {
  const cruise = roamPoint(world);
  return {
    id, length, ...start, heading, speed: SHARK_CRUISE_SPEED, mode: 'cruise', targetFishId: '',
    modeUntil: performance.now() + huntDelayMs, cruiseX: cruise.x, cruiseY: cruise.y, turnAt: -Infinity,
  };
}

function updateShark(shark: Shark, fish: Fish[], now: number, dt: number, world: World): Shark {
  let { mode, targetFishId, modeUntil, cruiseX, cruiseY } = shark;
  const current = mode === 'pursue' ? fish.find((item) => item.id === targetFishId) : undefined;
  const currentDistance = current ? Math.hypot(current.x - shark.x, current.y - shark.y) : Infinity;

  if (mode === 'pursue' && (!current || now >= modeUntil || currentDistance > SHARK_DETECT_PX * 1.5 || currentDistance < SHARK_NEAR_MISS_PX)) {
    // Gave up, lost the fish, or lunged and missed: glide off and rest.
    mode = 'rest';
    targetFishId = '';
    modeUntil = now + random(3500, 7000);
    ({ x: cruiseX, y: cruiseY } = roamPoint(world));
  } else if (mode === 'rest' && now >= modeUntil) {
    mode = 'cruise';
    modeUntil = now + random(2500, 5000);
  } else if (mode === 'cruise' && now >= modeUntil) {
    let prey: Fish | null = null;
    let preyDistance = SHARK_DETECT_PX;
    for (const item of fish) {
      const distance = Math.hypot(item.x - shark.x, item.y - shark.y);
      if (distance < preyDistance) { prey = item; preyDistance = distance; }
    }
    if (prey) {
      mode = 'pursue';
      targetFishId = prey.id;
      modeUntil = now + SHARK_PURSUIT_MS;
    } else {
      modeUntil = now + random(1200, 2400);
    }
  }

  const prey = mode === 'pursue' ? fish.find((item) => item.id === targetFishId) : undefined;
  if (!prey && Math.hypot(cruiseX - shark.x, cruiseY - shark.y) < 40) ({ x: cruiseX, y: cruiseY } = roamPoint(world));
  // Aim a little ahead of a fleeing fish, like a predator cutting the angle.
  let aimX = prey ? prey.x + (prey.targetX - prey.x) * 0.25 : cruiseX;
  let aimY = prey ? prey.y + (prey.targetY - prey.y) * 0.25 : cruiseY;
  if (shark.x < world.minX + SHARK_EDGE_PX || shark.x > world.maxX - SHARK_EDGE_PX) aimX = world.w / 2;
  if (shark.y < world.minY + 30 || shark.y > world.maxY - 30) aimY = (world.minY + world.maxY) / 2;

  const desired = limitPitch(Math.atan2(aimY - shark.y, aimX - shark.x));
  let heading = shark.heading;
  let turnAt = shark.turnAt;
  if (Math.cos(desired) * Math.cos(heading) < 0 && now - turnAt > SHARK_TURN_MS * 2) {
    // Target is behind: turn around (mirrored heading), shown as a quick body swing.
    heading = Math.PI - heading;
    turnAt = now;
  } else {
    const turnRate = mode === 'pursue' ? SHARK_TURN_PURSUE : SHARK_TURN_CRUISE;
    heading = limitPitch(heading + clamp(angleDifference(desired, heading), -turnRate * dt, turnRate * dt));
  }
  const targetSpeed = mode === 'pursue' ? SHARK_PURSUE_SPEED : mode === 'rest' ? SHARK_CRUISE_SPEED * 0.7 : SHARK_CRUISE_SPEED;
  // Turning around costs speed, then the shark accelerates again.
  const baseSpeed = turnAt === now ? shark.speed * 0.5 : shark.speed;
  const speed = baseSpeed + (targetSpeed - baseSpeed) * Math.min(1, dt * (mode === 'pursue' ? 2.2 : 1.1));

  return {
    ...shark, mode, targetFishId, modeUntil, cruiseX, cruiseY, heading, speed, turnAt,
    x: clamp(shark.x + Math.cos(heading) * speed * dt, world.minX, world.maxX),
    y: clamp(shark.y + Math.sin(heading) * speed * dt, world.minY, world.maxY),
  };
}

/** Escape away from the shark, bent toward open water so fish are not pinned to a wall. */
function fleeTarget(fish: Fish, shark: Shark, world: World): Point {
  const ax = fish.x - shark.x;
  const ay = fish.y - shark.y;
  const al = Math.hypot(ax, ay) || 1;
  const cx = world.w / 2 - fish.x;
  const cy = (world.minY + world.maxY) / 2 - fish.y;
  const cl = Math.hypot(cx, cy) || 1;
  const x = ax / al + (cx / cl) * 0.55;
  const y = ay / al + (cy / cl) * 0.55;
  const l = Math.hypot(x, y) || 1;
  return { x: clamp(fish.x + (x / l) * 160, world.minX, world.maxX), y: clamp(fish.y + (y / l) * 160, world.minY, world.maxY) };
}

function updateFish(fish: Fish, feeds: FeedPellet[], sharks: Shark[], now: number, dt: number, world: World) {
  // A nearby shark beats food: drop everything and dart for open water.
  let threat: Shark | null = null;
  let threatDistance = Infinity;
  for (const shark of sharks) {
    const distance = Math.hypot(shark.x - fish.x, shark.y - fish.y);
    const radius = shark.mode === 'pursue' ? FISH_FLEE_PX * 1.25 : FISH_FLEE_PX * 0.7;
    if (distance < radius && distance < threatDistance) { threat = shark; threatDistance = distance; }
  }
  if (threat) {
    const target = fleeTarget(fish, threat, world);
    const moved = moveToward(fish, target, fish.chaseSpeed * FISH_FLEE_SPEED_FACTOR, dt, world);
    return {
      fish: { ...fish, ...moved, targetX: target.x, targetY: target.y, mode: 'fleeing', chaseFeedId: '', ignoreUntil: now + 800, nextDecisionAt: now + 900, snackUntil: 0, isSnacking: false } satisfies Fish,
      eaten: null,
    };
  }

  const tracked = fish.mode === 'chasing' ? feeds.find((feed) => feed.id === fish.chaseFeedId) ?? null : null;
  const nearest = nearestFeed(fish, feeds);
  let targetFeed = tracked;
  let mode: Fish['mode'] = tracked ? 'chasing' : 'roaming';
  let chaseFeedId = tracked?.id ?? '';
  let ignoreUntil = fish.ignoreUntil > now ? fish.ignoreUntil : 0;
  let nextDecisionAt = fish.nextDecisionAt;

  if (!targetFeed && nearest) {
    if (ignoreUntil > now) {
      mode = 'ignoring';
    } else if (now >= nextDecisionAt) {
      if (Math.random() < fish.curiosity) {
        targetFeed = nearest;
        mode = 'chasing';
        chaseFeedId = nearest.id;
        nextDecisionAt = now + random(900, 1800);
      } else {
        mode = 'ignoring';
        ignoreUntil = now + random(900, 2400);
        nextDecisionAt = ignoreUntil;
      }
    }
  }

  const reached = Math.hypot(fish.targetX - fish.x, fish.targetY - fish.y) < TARGET_REACHED_PX;
  const roam = !targetFeed && reached ? roamPoint(world) : null;
  const target = { x: targetFeed?.x ?? roam?.x ?? fish.targetX, y: targetFeed?.y ?? roam?.y ?? fish.targetY };
  const moved = moveToward(fish, target, targetFeed ? fish.chaseSpeed : fish.roamSpeed, dt, world);
  const next: Fish = {
    ...fish, ...moved, targetX: target.x, targetY: target.y, mode, chaseFeedId, ignoreUntil, nextDecisionAt,
    snackUntil: fish.snackUntil > now ? fish.snackUntil : 0, isSnacking: fish.snackUntil > now,
  };
  const mouth = { x: next.x + next.mouthOffset * next.direction, y: next.y };
  const eaten = targetFeed && Math.hypot(targetFeed.x - mouth.x, targetFeed.y - mouth.y) <= next.mouthRadius ? targetFeed : null;
  if (!eaten) return { fish: next, eaten: null };
  const after = roamPoint(world);
  return {
    fish: { ...next, targetX: after.x, targetY: after.y, mode: 'roaming', chaseFeedId: '', ignoreUntil: now + random(450, 950), nextDecisionAt: now + random(900, 1800), snackUntil: now + 420, isSnacking: true } satisfies Fish,
    eaten,
  };
}

function createPellet(at: Point, now: number, index: number, world: World): FeedPellet {
  return {
    id: `${Math.round(now)}-${index}-${Math.random().toString(36).slice(2)}`,
    x: clamp(at.x + random(-16, 16), world.minX, world.maxX),
    y: clamp(at.y + random(-10, 10), world.minY, world.maxY - 40),
    size: random(5, 8),
    speed: random(26, 38),
    drift: random(4, 9),
    driftPhase: random(0, Math.PI * 2),
    createdAt: now,
  };
}

// Feed requests from the page (a click on open water, or the keyboard button).
const feedListeners = new Set<(at: Point | null) => void>();
/** Drop food at a viewport point, or near the top centre when no point is given. */
export function feedLandingFish(at: Point | null = null) {
  feedListeners.forEach((listener) => listener(at));
}

/** Clicks on links, buttons, fields or text cards are for the page, not for feeding. */
const NOT_WATER = 'a, button, input, textarea, select, label, form, nav, [role="button"], [data-no-feed]';

/** Side-view shark: countershaded body, fins, gill slits; the tail beats faster in a chase. */
function SharkSprite({ id, length, mode }: { id: string; length: number; mode: Shark['mode'] }) {
  const gradient = `${id}-body`;
  const tailBeat = mode === 'pursue' ? '0.42s' : mode === 'rest' ? '1.7s' : '1.05s';
  return (
    <svg viewBox="0 0 200 80" width={length} height={length * 0.4} aria-hidden="true" style={{ filter: 'drop-shadow(0 8px 12px rgba(0, 12, 20, 0.45))' }}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3f505d" />
          <stop offset="0.48" stopColor="#6f8391" />
          <stop offset="0.6" stopColor="#c9d5dc" />
          <stop offset="1" stopColor="#eef3f6" />
        </linearGradient>
      </defs>
      <g className="shark-tail" style={{ animationDuration: tailBeat }}>
        <path d="M38 39 L5 5 Q15 28 20 40 Q14 52 10 62 L38 45 Z" fill="#4c5e6b" />
      </g>
      <path d="M34 40 C60 22 118 17 166 27 C184 31 197 36 199 41 C196 46 184 50 166 53 C120 61 64 57 34 40 Z" fill={`url(#${gradient})`} />
      <path d="M94 24 Q97 8 104 1 Q111 14 126 22 Z" fill="#46596a" />
      <path d="M52 33 L57 26 L63 32 Z" fill="#4c5e6b" />
      <path d="M128 51 Q116 66 101 73 Q110 59 114 51 Z" fill="#56697a" />
      <path d="M68 51 L63 58 L76 52 Z" fill="#5d7080" />
      <g stroke="#2d3a44" strokeOpacity="0.55" strokeWidth="1.2" fill="none" strokeLinecap="round">
        <path d="M144 34 Q142 40 144 46" />
        <path d="M149 33 Q147 40 149 47" />
        <path d="M154 33 Q152 40 154 46" />
        <path d="M171 48 Q181 49 190 45" />
      </g>
      <circle cx="177" cy="35.5" r="2.3" fill="#0b1418" />
      <circle cx="177.7" cy="34.8" r="0.6" fill="#ffffff" fillOpacity="0.7" />
    </svg>
  );
}

type GoldfishPalette = { back: string; side: string; belly: string; fin: string; finEdge: string; line: string; patch?: string; cap?: string };

const GOLDFISH_COLORS: Record<GoldfishColor, GoldfishPalette> = {
  orange: { back: '#c2410c', side: '#f97316', belly: '#fed7aa', fin: '#fb923c', finEdge: '#fdba74', line: '#7c2d12' },
  gold: { back: '#b45309', side: '#f59e0b', belly: '#fef3c7', fin: '#fbbf24', finEdge: '#fde68a', line: '#78350f' },
  calico: { back: '#fff7ed', side: '#fde2e2', belly: '#ffffff', fin: '#fecaca', finEdge: '#fff1f2', line: '#9f1239', patch: '#dc2626' },
  black: { back: '#09090b', side: '#1f2937', belly: '#3f3f46', fin: '#18181b', finEdge: '#52525b', line: '#a1a1aa' },
  redcap: { back: '#f8fafc', side: '#f1f5f9', belly: '#ffffff', fin: '#e2e8f0', finEdge: '#ffffff', line: '#64748b', cap: '#dc2626' },
};

/**
 * Side-view goldfish facing left: shaded body with scales, gill line, glossy eye,
 * translucent fins and a tail that sweeps (double fan, or a comet's long forked tail).
 */
function GoldfishSprite({ id, length, color, tail, mode }: { id: string; length: number; color: GoldfishColor; tail: FishSpec['tail']; mode: Fish['mode'] }) {
  const palette = GOLDFISH_COLORS[color];
  const body = `${id}-gf-body`;
  const fin = `${id}-gf-fin`;
  const sheen = `${id}-gf-sheen`;
  const tailBeat = mode === 'fleeing' ? '0.28s' : mode === 'chasing' ? '0.45s' : tail === 'comet' ? '0.7s' : '0.9s';
  // Comets are slimmer and more streamlined.
  const bodyPath = tail === 'comet'
    ? 'M8 36 C12 26 30 19 52 20 C68 21 80 28 82 36 C80 44 68 51 52 52 C30 53 12 46 8 36 Z'
    : 'M8 36 C10 22 30 12 52 14 C68 15 80 24 82 36 C80 48 68 57 52 58 C30 60 10 50 8 36 Z';
  return (
    <svg viewBox="0 0 124 72" width={length} height={length * 0.58} aria-hidden="true" style={{ filter: 'drop-shadow(0 4px 6px rgba(0, 12, 20, 0.35))', overflow: 'visible' }}>
      <defs>
        <linearGradient id={body} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={palette.back} />
          <stop offset="0.45" stopColor={palette.side} />
          <stop offset="1" stopColor={palette.belly} />
        </linearGradient>
        <linearGradient id={fin} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={palette.fin} stopOpacity="0.95" />
          <stop offset="1" stopColor={palette.finEdge} stopOpacity="0.4" />
        </linearGradient>
        <radialGradient id={sheen} cx="0.35" cy="0.3" r="0.6">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.35" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g className="goldfish-tail" style={{ animationDuration: tailBeat }}>
        {tail === 'comet' ? (
          <>
            <path d="M78 36 C92 27 108 12 123 4 C114 20 108 31 104 36 C108 41 114 52 123 68 C108 60 92 45 78 36 Z" fill={`url(#${fin})`} />
            <g stroke={palette.finEdge} strokeOpacity="0.5" strokeWidth="0.7" fill="none">
              <path d="M82 35 L118 9" /><path d="M84 36 L106 32" /><path d="M84 36 L106 40" /><path d="M82 37 L118 63" />
            </g>
          </>
        ) : (
          <>
            <path d="M78 34 C90 20 104 8 119 4 C114 16 110 27 101 36 Z" fill={`url(#${fin})`} />
            <path d="M78 38 C90 52 104 64 119 68 C114 56 110 45 101 36 Z" fill={`url(#${fin})`} />
            <g stroke={palette.finEdge} strokeOpacity="0.55" strokeWidth="0.7" fill="none">
              <path d="M82 34 L113 10" /><path d="M84 35 L108 22" /><path d="M84 37 L108 50" /><path d="M82 38 L113 62" />
            </g>
          </>
        )}
      </g>
      <path d={tail === 'comet' ? 'M38 21 C44 10 56 7 64 12 C61 15 60 18 61 21 Z' : 'M36 16 C42 4 56 1 66 7 C62 11 61 15 62 18 Z'} fill={`url(#${fin})`} />
      <path d="M50 54 C52 62 58 66 64 65 C62 61 61 57 62 53 Z" fill={`url(#${fin})`} />
      <path d={bodyPath} fill={`url(#${body})`} />
      {palette.patch ? (
        <g fill={palette.patch} fillOpacity="0.85">
          <path d="M30 18 C40 14 54 15 60 20 C56 27 44 29 34 25 Z" />
          <path d="M58 40 C64 36 74 38 78 42 C72 49 62 49 58 46 Z" />
          <circle cx="44" cy="40" r="4.5" />
        </g>
      ) : null}
      {palette.cap ? (
        // Oranda wen: a bumpy red cap over the head.
        <g fill={palette.cap}>
          <circle cx="16" cy="25" r="6" /><circle cx="23" cy="21" r="5.5" /><circle cx="29" cy="24" r="4.5" /><circle cx="12" cy="30" r="3.5" />
        </g>
      ) : null}
      <g stroke={palette.line} strokeOpacity="0.2" strokeWidth="0.8" fill="none">
        {[34, 42, 50, 58, 66].map((x) => (
          <g key={x}><path d={`M${x} 24 q4 4 0 8`} /><path d={`M${x + 4} 32 q4 4 0 8`} /><path d={`M${x} 40 q4 4 0 8`} /></g>
        ))}
      </g>
      <path d={bodyPath} fill={`url(#${sheen})`} />
      <path d="M26 44 C22 54 16 59 12 61 C20 60 30 55 34 46 Z" fill={`url(#${fin})`} />
      <path d="M25 25 C20 31 20 42 26 48" stroke={palette.line} strokeOpacity="0.4" strokeWidth="1.1" fill="none" />
      <path d="M8 36 q-2 1.5 -0.5 3.5" stroke={palette.line} strokeOpacity="0.6" strokeWidth="1" fill="none" />
      <circle cx="17" cy="32" r="4.4" fill={color === 'black' ? '#3f3f46' : '#f8fafc'} />
      <circle cx="16.4" cy="32" r="2.9" fill="#0b0b0f" />
      <circle cx="15.6" cy="30.9" r="0.9" fill="#ffffff" />
    </svg>
  );
}

type Scene = { fish: Fish[]; sharks: Shark[]; feeds: FeedPellet[]; bursts: EatBurst[]; now: number };

export function LandingAquarium() {
  const [scene, setScene] = useState<Scene | null>(null);
  const sceneRef = useRef<Scene | null>(null);
  const lastFeedRef = useRef(0);

  useEffect(() => {
    // Decoration only: honour "reduce motion" by showing nothing at all.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let world = readWorld();
    const start = performance.now();
    sceneRef.current = {
      fish: FISH.map((spec) => createFish(spec, world)),
      sharks: [
        createShark('shark-reef', 170, { x: world.w * 0.88, y: world.h * 0.3 }, Math.PI, 3000, world),
        createShark('shark-blacktip', 132, { x: world.w * 0.12, y: world.h * 0.72 }, 0, 7000, world),
      ],
      feeds: [],
      bursts: [],
      now: start,
    };

    const feed = (at: Point | null) => {
      const scene = sceneRef.current;
      const now = performance.now();
      if (!scene || now - lastFeedRef.current < FEED_CLICK_COOLDOWN_MS) return;
      lastFeedRef.current = now;
      const point = at ?? { x: world.w / 2 + random(-120, 120), y: world.minY + 40 };
      const slots = MAX_FEEDS - scene.feeds.length;
      if (slots <= 0) return;
      const count = Math.min(slots, 2 + Math.floor(Math.random() * 3));
      scene.feeds = [...scene.feeds, ...Array.from({ length: count }, (_, index) => createPellet(point, now, index, world))];
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (event.button !== 0 || target?.closest(NOT_WATER)) return;
      // Text and cards keep normal behaviour (selecting text); only open water feeds.
      if (target?.closest('p, h1, h2, h3, h4, dl, li, [class*="rounded-2xl"], [class*="rounded-xl"]')) return;
      feed({ x: event.clientX, y: event.clientY });
    };
    const onResize = () => { world = readWorld(); };
    feedListeners.add(feed);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', onResize);

    let frame = 0;
    let previous = start;
    const tick = (now: number) => {
      const scene = sceneRef.current!;
      const dt = Math.min((now - previous) / 1000, 0.08);
      previous = now;
      let feeds = scene.feeds
        .filter((item) => now - item.createdAt <= FEED_TTL_MS)
        .map((item) => ({
          ...item,
          x: clamp(item.x + Math.sin(now / 650 + item.driftPhase) * item.drift * dt, world.minX, world.maxX),
          y: Math.min(world.floor, item.y + item.speed * dt),
        }));
      const bursts = scene.bursts.filter((burst) => now - burst.createdAt < EAT_BURST_TTL_MS);
      const sharks = scene.sharks.map((shark) => updateShark(shark, scene.fish, now, dt, world));
      const fish = scene.fish.map((item) => {
        const result = updateFish(item, feeds, sharks, now, dt, world);
        if (result.eaten) {
          feeds = feeds.filter((pellet) => pellet.id !== result.eaten!.id);
          bursts.push({ id: `${result.eaten.id}-eaten`, x: result.eaten.x, y: result.eaten.y, createdAt: now });
        }
        return result.fish;
      });
      sceneRef.current = { fish, sharks, feeds, bursts, now };
      setScene(sceneRef.current);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(frame);
      feedListeners.delete(feed);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  if (!scene) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[5] overflow-hidden">
      {scene.feeds.map((feed) => (
        <div key={feed.id} className="absolute rounded-full bg-amber-300"
          style={{ left: feed.x, top: feed.y, width: feed.size, height: feed.size, transform: 'translate(-50%, -50%)', boxShadow: '0 0 10px rgba(251, 191, 36, 0.75)' }}>
          <div className="absolute inset-[2px] rounded-full bg-yellow-100/80" />
        </div>
      ))}
      {scene.bursts.map((burst) => (
        <div key={burst.id} className="absolute h-[18px] w-[18px] animate-ping rounded-full border border-amber-200/80"
          style={{ left: burst.x, top: burst.y, transform: 'translate(-50%, -50%)' }} />
      ))}
      {scene.sharks.map((shark) => {
        // Turning around: the body swings through the viewer, so it narrows and widens again.
        const turnProgress = clamp((scene.now - shark.turnAt) / SHARK_TURN_MS, 0, 1);
        const swing = turnProgress < 1 ? Math.max(0.18, Math.abs(Math.cos(turnProgress * Math.PI))) : 1;
        const facingLeft = Math.cos(shark.heading) < 0;
        return (
          <div key={shark.id} className="absolute select-none"
            style={{
              left: shark.x,
              top: shark.y,
              // Rotate to the heading; flip vertically when swimming left so the belly stays down.
              transform: `translate(-50%, -50%) rotate(${shark.heading}rad) scale(${swing}, ${facingLeft ? -1 : 1})`,
            }}>
            <SharkSprite id={shark.id} length={shark.length} mode={shark.mode} />
          </div>
        );
      })}
      {scene.fish.map((fish) => (
        <div key={fish.id} className="absolute select-none"
          style={{ left: fish.x, top: fish.y, transform: `translate(-50%, -50%) scaleX(${fish.direction === 1 ? -1 : 1})` }}>
          <span className={`inline-block transition-transform duration-200 ${
            fish.isSnacking ? 'scale-125 -rotate-6'
              : fish.mode === 'fleeing' ? 'scale-105 -rotate-12'
                : fish.mode === 'chasing' ? 'scale-110'
                  : fish.mode === 'ignoring' ? 'opacity-80' : ''
          }`}>
            <GoldfishSprite id={fish.id} length={fish.size} color={fish.color} tail={fish.tail} mode={fish.mode} />
          </span>
        </div>
      ))}
    </div>
  );
}
