/**
 * Debug tests: blocked corridor must turn (and send L/R),
 * stationary (speed 0) must not be treated as "road blocked".
 */
import { analyzeSectors, suggestDirection } from "./vision/sectors.js";
import { CAR_CALIB } from "./vision/geometry.js";

function makeSectors({ corridorState, leftState, rightState, confObst = 0.5 }) {
  const n = 10;
  const sectors = [];
  for (let i = 0; i < n; i += 1) {
    const inCorridor = i >= 3 && i <= 6;
    const state = inCorridor ? corridorState : i < 3 ? leftState : rightState;
    sectors.push({
      index: i,
      inCorridor,
      state,
      confFloor: state === "CLEAR" ? 0.8 : 0.1,
      confObst: state === "BLOCKED" ? confObst : 0.05,
    });
  }
  return { sectors };
}

/** What BLE would get for a suggestion (logical command). */
export function carCommandFromSuggestion(suggestion) {
  const cmd = suggestion?.cmd;
  if (cmd === "L" || cmd === "R" || cmd === "F" || cmd === "S") return cmd;
  return "S";
}

export function runNavDebugTests() {
  const tests = [];

  {
    const tracks = Array.from({ length: 12 }, (_, i) => ({
      x: 160,
      y: 180,
      prevX: 160,
      prevY: 180,
      age: 3,
    }));
    const labels = tracks.map(() => "uncertain");
    const { sectors } = analyzeSectors(tracks, labels, 0.5, 320, 240, CAR_CALIB, {
      translating: false,
    });
    const corridor = sectors.filter((s) => s.inCorridor);
    const blocked = corridor.some((s) => s.state === "BLOCKED");
    const sug = suggestDirection({ sectors }, { translating: false });
    tests.push({
      name: "stationary_speed0_not_blocked",
      pass: !blocked && sug.cmd === "F" && /creep|measure/i.test(sug.reason),
      blocked,
      cmd: sug.cmd,
      reason: sug.reason,
    });
    tests.push({
      name: "stationary_sends_forward_not_stop",
      pass: carCommandFromSuggestion(sug) === "F",
      cmd: carCommandFromSuggestion(sug),
    });
  }

  {
    const res = makeSectors({
      corridorState: "BLOCKED",
      leftState: "CLEAR",
      rightState: "BLOCKED",
    });
    const sug = suggestDirection(res, { translating: true });
    tests.push({
      name: "blocked_turns_left_when_left_open",
      pass: sug.cmd === "L" && carCommandFromSuggestion(sug) === "L",
      cmd: sug.cmd,
      reason: sug.reason,
    });
  }

  {
    const res = makeSectors({
      corridorState: "BLOCKED",
      leftState: "BLOCKED",
      rightState: "CLEAR",
    });
    const sug = suggestDirection(res, { translating: true });
    tests.push({
      name: "blocked_turns_right_when_right_open",
      pass: sug.cmd === "R" && carCommandFromSuggestion(sug) === "R",
      cmd: sug.cmd,
      reason: sug.reason,
    });
  }

  {
    const res = makeSectors({
      corridorState: "BLOCKED",
      leftState: "BLOCKED",
      rightState: "BLOCKED",
    });
    const sug = suggestDirection(res, { translating: true });
    tests.push({
      name: "blocked_equal_sides_still_turns_not_stop",
      pass: sug.cmd === "L" && carCommandFromSuggestion(sug) !== "S",
      cmd: sug.cmd,
      reason: sug.reason,
    });
  }

  {
    const tracks = [];
    const labels = [];
    for (let i = 0; i < 8; i += 1) {
      tracks.push({ x: 160 + (i % 3) * 4, y: 170, prevX: 160, prevY: 170, age: 4 });
      labels.push("obstacle");
    }
    const { sectors } = analyzeSectors(tracks, labels, 0.6, 320, 240, CAR_CALIB, {
      translating: false,
    });
    const corridor = sectors.filter((s) => s.inCorridor);
    const blocked = corridor.some((s) => s.state === "BLOCKED");
    const sug = suggestDirection({ sectors }, { translating: false });
    tests.push({
      name: "parked_but_obstacles_visible_turns",
      pass: blocked && (sug.cmd === "L" || sug.cmd === "R") && sug.cmd !== "S",
      blocked,
      cmd: sug.cmd,
      reason: sug.reason,
    });
  }

  const passed = tests.filter((t) => t.pass).length;
  return {
    at: new Date().toISOString(),
    passed,
    total: tests.length,
    ok: passed === tests.length,
    tests,
  };
}
