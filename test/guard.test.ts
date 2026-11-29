// The message guard (0.3.0, server/core/guard.ts): loops between two agents and a chat's rate per minute,
// on a fake clock, with the saved part going through JSON as it does in the conversation file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOOP_WINDOW_MS, MAX_FACTOR, MAX_LOOPS, MessageGuard, RATE_WINDOW_MS, sanitizeGuardState, type GuardLimits } from '../server/core/guard.ts';
import { allowedMessage } from '../server/remote/authorise.ts';
import type { MessageGuardState } from '../shared/protocol.ts';

function rig(limits: GuardLimits, saved?: MessageGuardState) {
  const clock = { t: 1_000_000 };
  const lim = { ...limits };
  const saves: Array<MessageGuardState | undefined> = [];
  let stored: string | undefined = saved ? JSON.stringify(saved) : undefined;
  const guard = new MessageGuard({
    limits: () => lim,
    now: () => clock.t,
    load: () => (stored ? JSON.parse(stored) : undefined),
    save: (s) => {
      saves.push(s);
      stored = s ? JSON.stringify(s) : undefined;
    },
  });
  /** Sends `n` messages from a to b; returns how many passed. */
  const send = (a: string, b: string, n = 1) => {
    let ok = 0;
    for (let i = 0; i < n; i++) if (guard.check(a, b).ok) ok++;
    return ok;
  };
  return { guard, clock, lim, saves, send, stored: () => (stored ? (JSON.parse(stored) as MessageGuardState) : undefined) };
}

test('guard: a loop trips its pair only, counts both directions, and stays tripped', () => {
  const r = rig({ rate: 0, loop: 4 });
  assert.equal(r.send('bravo', 'charlie', 2), 2);
  assert.equal(r.send('charlie', 'bravo', 2), 2, 'either direction counts toward the same pair');
  const trip = r.guard.check('bravo', 'charlie');
  assert.equal(trip.ok, false);
  assert.ok(!trip.ok && trip.tripped && trip.kind === 'loop');
  assert.equal(
    !trip.ok && trip.text,
    'Error: Masthead stopped passing messages between "bravo" and "charlie": 5 in 10 minutes looks like a loop. Do not send it again; put what you need in your report, or end your turn. The person was asked whether to allow more.',
  );
  assert.match(!trip.ok && trip.notice ? trip.notice : '', /^"bravo" and "charlie" sent each other 5 messages in 10 minutes, which looks like a loop/);
  // Other pairs are not affected, even ones that share an agent.
  assert.equal(r.send('bravo', 'delta', 3), 3);
  assert.equal(r.send('delta', 'charlie', 3), 3);
  // Sticky: long after the window, both directions are still refused, and never trip again.
  r.clock.t += 5 * LOOP_WINDOW_MS;
  const later = r.guard.check('charlie', 'bravo');
  assert.ok(!later.ok && !later.tripped && later.kind === 'loop' && later.notice === undefined);
  assert.equal(r.send('bravo', 'charlie', 3), 0);
  const loops = r.stored()!.loops!;
  assert.equal(loops.length, 1);
  assert.deepEqual({ a: loops[0]!.a, b: loops[0]!.b, held: loops[0]!.held, limit: loops[0]!.limit }, { a: 'bravo', b: 'charlie', held: 5, limit: 4 });
  assert.equal(loops[0]!.last, r.clock.t, 'when the last one was held back');
});

test('guard: messages spread over more than 10 minutes are not a loop', () => {
  const r = rig({ rate: 0, loop: 3 });
  for (let i = 0; i < 20; i++) {
    assert.equal(r.send('bravo', 'charlie'), 1, `message ${i}`);
    r.clock.t += LOOP_WINDOW_MS / 3 + 1;
  }
  assert.equal(r.stored(), undefined);
});

test('guard: the rate throttles the whole chat and eases as the minute rolls on', () => {
  const r = rig({ rate: 5, loop: 0 });
  assert.equal(r.send('a', 'b', 3), 3);
  r.clock.t += 30_000;
  assert.equal(r.send('c', 'd', 2), 2);
  const first = r.guard.check('e', 'f');
  assert.ok(!first.ok && first.tripped && first.kind === 'rate');
  assert.equal(
    !first.ok && first.text,
    'Error: agents in this chat sent more than 5 messages in a minute, so Masthead is holding messages back. Wait a minute or end your turn; put what you need in your report. The person was told.',
  );
  const second = r.guard.check('a', 'b');
  assert.ok(!second.ok && !second.tripped, 'the person is told once per trip');
  // The first three leave the window: three more may go, the next is held back.
  r.clock.t += RATE_WINDOW_MS - 30_000;
  assert.equal(r.send('a', 'b', 4), 3);
  const rate = r.stored()!.rate!;
  assert.equal(rate.held, 3, 'every refusal counts toward held back');
  assert.equal(rate.limit, 5);
  // The trip stays on the card until Allow more, even once messages flow again.
  r.clock.t += RATE_WINDOW_MS;
  assert.equal(r.send('a', 'b', 5), 5);
  assert.ok(r.stored()!.rate);
  const again = r.guard.check('a', 'b');
  assert.ok(!again.ok && !again.tripped, 'still the same trip: no second notice');
  assert.equal(r.stored()!.rate!.held, 4);
});

test('guard: 0 switches a check off, and clears what it tripped', () => {
  const r = rig({ rate: 0, loop: 0 });
  assert.equal(r.send('a', 'b', 500), 500);
  assert.equal(r.saves.length, 0, 'nothing to save');
  r.lim.loop = 2;
  r.lim.rate = 3;
  r.clock.t += LOOP_WINDOW_MS;
  assert.equal(r.send('a', 'b', 3), 2);
  r.clock.t += RATE_WINDOW_MS;
  assert.equal(r.send('c', 'd', 2) + r.send('e', 'f', 2), 3);
  assert.ok(r.stored()!.loops && r.stored()!.rate);
  r.lim.loop = 0;
  r.lim.rate = 0;
  assert.equal(r.send('a', 'b', 10), 10, 'a stopped pair goes again once the check is off');
  assert.equal(r.stored(), undefined, 'the trips are cleared, so the card goes away');
});

test('guard: Allow more clears the trips and doubles the limit that tripped, up to 64 times', () => {
  const r = rig({ rate: 0, loop: 2 });
  assert.equal(r.send('a', 'b', 3), 2);
  r.guard.allowMore();
  let s = r.stored()!;
  assert.equal(s.loopFactor, 2);
  assert.equal(s.rateFactor, undefined, 'the rate did not trip');
  assert.equal(s.loops, undefined);
  // The window still holds the first two: twice the limit lets two more through.
  assert.equal(r.send('b', 'a', 3), 2);
  assert.ok(!r.guard.check('a', 'b').ok);
  assert.equal(r.stored()!.loops![0]!.limit, 4);
  for (let i = 0; i < 10; i++) {
    r.guard.allowMore();
    r.clock.t += LOOP_WINDOW_MS;
    r.send('a', 'b', 1000);
  }
  s = r.stored()!;
  assert.equal(s.loopFactor, MAX_FACTOR);
  assert.equal(s.loops![0]!.limit, 2 * MAX_FACTOR);
  // The rate the same way.
  const q = rig({ rate: 3, loop: 0 });
  assert.equal(q.send('a', 'b', 4), 3);
  q.guard.allowMore();
  assert.equal(q.stored()!.rateFactor, 2);
  assert.equal(q.send('c', 'd', 4), 3, 'six a minute now, three already sent');
  // Nothing tripped: Allow more changes nothing and saves nothing.
  const z = rig({ rate: 3, loop: 3 });
  z.guard.allowMore();
  assert.equal(z.saves.length, 0);
});

test('guard: trips, counts held back and factors survive a restart; the windows start afresh', () => {
  const r = rig({ rate: 10, loop: 3 });
  const spread = (g: typeof r, n: number) => {
    let ok = 0;
    for (let i = 0; i < n; i++) ok += g.send(`c${i}`, 'd');
    return ok;
  };
  assert.equal(r.send('a', 'b', 4), 3);
  r.guard.allowMore();
  assert.equal(r.send('a', 'b', 4), 3, 'the window kept three; six now allowed');
  r.clock.t += RATE_WINDOW_MS;
  assert.equal(spread(r, 11), 10);
  const before = r.stored()!;
  assert.ok(before.loops && before.rate && before.loopFactor === 2);
  // A new guard loading what was saved, as after a restart.
  const back = rig({ rate: 10, loop: 3 }, JSON.parse(JSON.stringify(before)));
  assert.deepEqual(back.guard.snapshot(), before);
  const held = back.guard.check('b', 'a');
  assert.ok(!held.ok && !held.tripped, 'the pair is still stopped');
  assert.equal(back.stored()!.loops![0]!.held, before.loops![0]!.held + 1);
  assert.equal(spread(back, 10), 10, 'the minute starts afresh');
  const rateAgain = back.guard.check('e', 'f');
  assert.ok(!rateAgain.ok && !rateAgain.tripped, 'the rate trip is the one from before the restart');
});

test('guard: save is called only when the saved part changes', () => {
  const r = rig({ rate: 10, loop: 5 });
  r.send('a', 'b', 5);
  r.send('c', 'd', 4);
  assert.equal(r.saves.length, 0);
  r.guard.check('a', 'b');
  assert.equal(r.saves.length, 1);
  r.guard.check('a', 'b');
  assert.equal(r.saves.length, 2, 'each refusal adds to held back');
  r.send('e', 'f', 1);
  assert.equal(r.saves.length, 2);
});

test('guard: past 10 looping pairs the card counts the rest, and they stay stopped after a restart', () => {
  const r = rig({ rate: 0, loop: 1 });
  for (let i = 0; i < MAX_LOOPS + 3; i++) {
    assert.equal(r.send(`x${i}`, `y${i}`, 2), 1);
  }
  const s = r.stored()!;
  assert.equal(s.loops!.length, MAX_LOOPS);
  assert.equal(s.more?.pairs, 3);
  assert.equal(s.more?.held, 3);
  assert.equal(s.more?.stopped?.length, 3);
  assert.equal(r.send(`x${MAX_LOOPS + 1}`, `y${MAX_LOOPS + 1}`), 0);
  assert.equal(r.stored()!.more?.held, 4);
  const back = rig({ rate: 0, loop: 1 }, JSON.parse(JSON.stringify(r.stored())));
  assert.equal(back.send(`y${MAX_LOOPS + 1}`, `x${MAX_LOOPS + 1}`), 0);
  assert.equal(back.stored()!.more?.held, 5);
  r.guard.allowMore();
  assert.equal(r.stored()!.more, undefined);
  assert.equal(r.stored()!.loopFactor, 2);
});

test('guard: a saved state from a file is cleaned before use', () => {
  assert.equal(sanitizeGuardState(null), undefined);
  assert.equal(sanitizeGuardState({ rate: 'x', loops: 'y', rateFactor: 1 }), undefined);
  const s = sanitizeGuardState({
    rate: { at: 10, last: 5, held: -3, limit: 7.9 },
    loops: [
      { a: 'b', b: 'c', at: 1, last: 2, held: 3, limit: 4 },
      { a: 'c', b: 'b', at: 1, last: 2, held: 3, limit: 4 }, // the same pair again
      { a: 'd', b: 'd', at: 1, held: 1, limit: 1 }, // one agent
      { a: 'e', at: 1, held: 1, limit: 1 },
      ...Array.from({ length: 12 }, (_, i) => ({ a: `p${i}`, b: `q${i}`, at: i, held: 1, limit: 1 })),
    ],
    more: { pairs: 0, held: 9 },
    rateFactor: 1000,
    loopFactor: 'two',
  })!;
  assert.deepEqual(s.rate, { at: 10, last: 10, held: 0, limit: 7 });
  assert.equal(s.loops!.length, MAX_LOOPS, 'the newest ten are kept');
  assert.equal(s.loops!.at(-1)!.a, 'p11');
  assert.equal(s.more, undefined);
  assert.equal(s.rateFactor, MAX_FACTOR);
  assert.equal(s.loopFactor, undefined);
});

test('guard: Allow more is for this computer and full or approve devices, never read-only ones', () => {
  assert.equal(allowedMessage('local', 'allow_messages'), true);
  assert.equal(allowedMessage('full', 'allow_messages'), true);
  assert.equal(allowedMessage('approve', 'allow_messages'), true);
  assert.equal(allowedMessage('read', 'allow_messages'), false);
});
