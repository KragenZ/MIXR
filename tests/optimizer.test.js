const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeBpmPair, Core } = require("../mixr.js");

test("Camelot wheel converts valid pitch classes and rejects invalid inputs", () => {
  assert.deepEqual(Core.camelot(0, 1), { n: 8, l: "B" }); // C major -> 8B
  assert.deepEqual(Core.camelot(9, 0), { n: 8, l: "A" }); // A minor -> 8A
  assert.equal(Core.camStr(Core.camelot(7, 1)), "9B"); // G major -> 9B

  assert.equal(Core.camelot(-1, 1), null);
  assert.equal(Core.camelot(12, 1), null);
  assert.equal(Core.camelot(null, 1), null);
  assert.equal(Core.camelot(0, null), null);
  assert.equal(Core.camStr(null), "?");

  assert.deepEqual(Core.parseCamelot("1A"), { n: 1, l: "A" });
  assert.deepEqual(Core.parseCamelot("12B"), { n: 12, l: "B" });
  assert.equal(Core.parseCamelot("0A"), null);
  assert.equal(Core.parseCamelot("13B"), null);
  assert.equal(Core.parseCamelot("8C"), null);
  assert.equal(Core.parseCamelot(""), null);
});

test("Camelot keyCost scores harmonic neighbors vs off-wheel clashes", () => {
  const k8B = Core.parseCamelot("8B");
  const k8A = Core.parseCamelot("8A");
  const k9B = Core.parseCamelot("9B");
  const k9A = Core.parseCamelot("9A");
  const k10B = Core.parseCamelot("10B");
  const k2B = Core.parseCamelot("2B");

  assert.equal(Core.keyCost(k8B, k8B), 0); // identical
  assert.equal(Core.keyCost(k8B, k8A), 0.1); // relative minor
  assert.equal(Core.keyCost(k8B, k9B), 0.1); // adjacent +1 same letter
  assert.equal(Core.keyCost(k8B, k9A), 0.4); // diagonal adjacent
  assert.equal(Core.keyCost(k8B, k10B), 0.35); // +2 energy boost
  assert.equal(Core.keyCost(k8B, k2B), 2.0); // off-wheel clash
  assert.equal(Core.offWheel(k8B, k2B), true);
  assert.equal(Core.offWheel(k8B, k9B), false);

  assert.equal(Core.keyCost(null, null), 1.0);
  assert.equal(Core.keyCost(k8B, null), 0.5);
});

test("analyzeBpmPair handles direct, half-time, double-time, and invalid BPMs", () => {
  const direct = analyzeBpmPair(120, 123);
  assert.equal(direct.relation, "direct");
  assert.equal(direct.scale, 1);
  assert.equal(direct.gap, 3);
  assert.equal(direct.compatible, true);

  const dbl = analyzeBpmPair(70, 140);
  assert.equal(dbl.relation, "double");
  assert.equal(dbl.scale, 2);
  assert.equal(dbl.gap, 0);
  assert.equal(dbl.compatible, true);

  const half = analyzeBpmPair(140, 70);
  assert.equal(half.relation, "half");
  assert.equal(half.scale, 0.5);
  assert.equal(half.gap, 0);
  assert.equal(half.compatible, true);

  const nearHalf = analyzeBpmPair(140, 73);
  assert.equal(nearHalf.relation, "half");
  assert.equal(nearHalf.compatible, true);

  const far = analyzeBpmPair(90, 120, 8);
  assert.equal(far.compatible, false);

  assert.equal(analyzeBpmPair(0, 120), null);
  assert.equal(analyzeBpmPair(15, 120), null);
  assert.equal(analyzeBpmPair(120, -5), null);
  assert.equal(analyzeBpmPair(null, 120), null);
});

test("scoreOrder penalizes back-to-back artist and base-title repeats", () => {
  const mk = (title, artist) => ({
    title,
    artists: [artist],
    cam: Core.parseCamelot("8A"),
    bpm: 120,
    energy: null,
    durationMs: 200000,
  });

  const tracks = [mk("Track One", "Artist A"), mk("Track Two", "Artist A"), mk("Track Three", "Artist B")];
  const repeatedArtist = Core.scoreOrder(tracks, [0, 1, 2]);
  const separatedArtist = Core.scoreOrder(tracks, [0, 2, 1]);

  assert.ok(repeatedArtist.avgCost > separatedArtist.avgCost, "back-to-back same artist should increase avgCost");
  assert.ok(repeatedArtist.score < separatedArtist.score, "back-to-back same artist should lower flow score");

  const twinTracks = [mk("Night Drive", "Artist A"), mk("Night Drive (Remix)", "Artist B"), mk("Other Song", "Artist C")];
  const repeatedTitle = Core.scoreOrder(twinTracks, [0, 1, 2]);
  const separatedTitle = Core.scoreOrder(twinTracks, [0, 2, 1]);

  assert.ok(repeatedTitle.avgCost > separatedTitle.avgCost, "back-to-back same base title should increase avgCost");
  assert.equal(Core.check(twinTracks, [0, 1, 2]).twins, 1);
  assert.equal(Core.check(twinTracks, [0, 2, 1]).twins, 0);
});

test("order produces a complete permutation and estimateMixedDurationMs rewards compatible pairs", async () => {
  const tracks = [
    { title: "A1", artists: ["Alpha"], cam: Core.parseCamelot("8A"), bpm: 70, energy: 0.2, durationMs: 210000 },
    { title: "A2", artists: ["Alpha"], cam: Core.parseCamelot("8A"), bpm: 140, energy: 0.8, durationMs: 210000 },
    { title: "B1", artists: ["Beta"], cam: Core.parseCamelot("9A"), bpm: 140, energy: 0.5, durationMs: 210000 },
    { title: "C1", artists: ["Gamma"], cam: Core.parseCamelot("8B"), bpm: 138, energy: 0.65, durationMs: 210000 },
  ];

  const o = await Core.order(tracks, { steps: 5000, yieldEvery: 0 });
  const report = Core.check(tracks, o);
  assert.equal(report.complete, true);
  assert.ok(report.halfDoubleMatches >= 1, "should detect 70 <-> 140 BPM half/double-time relation");

  const compatibleEst = Core.estimateMixedDurationMs(
    [tracks[1], tracks[2]],
    [0, 1]
  );
  const clashingEst = Core.estimateMixedDurationMs(
    [
      { ...tracks[1], cam: Core.parseCamelot("1A"), bpm: 85 },
      { ...tracks[2], cam: Core.parseCamelot("7B"), bpm: 128 },
    ],
    [0, 1]
  );

  assert.ok(compatibleEst.savedMs > clashingEst.savedMs);
  assert.equal(compatibleEst.mixedMs, compatibleEst.rawMs - compatibleEst.savedMs);
});
