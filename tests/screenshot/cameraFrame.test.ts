import assert from "node:assert/strict";
import test from "node:test";
import {
  createBoardDetector,
  PREVIEW_SIZE,
} from "../../src/infrastructure/screenshot/cameraFrame.ts";

function checkerboard(left: number) {
  const pixels = new Uint8ClampedArray(PREVIEW_SIZE * PREVIEW_SIZE * 4);
  const cell = 24;
  for (let y = 0; y < 8 * cell; y++) {
    for (let x = 0; x < 8 * cell; x++) {
      if (left + x < 0) continue;
      const index = ((y + 32) * PREVIEW_SIZE + left + x) * 4;
      const dark = (Math.floor(x / cell) + Math.floor(y / cell)) % 2;
      pixels.fill(dark ? 140 : 240, index, index + 3);
      pixels[index + 3] = 255;
    }
  }
  return pixels;
}

test("auto capture tolerates small hand movements but restarts the hold after a pan", () => {
  const detect = createBoardDetector();
  assert.equal(detect(checkerboard(32), 0), "detected");
  assert.equal(detect(checkerboard(34), 250), "detected");
  assert.notEqual(detect(checkerboard(44), 500), "steady");
  assert.equal(detect(checkerboard(44), 750), "detected");
  assert.equal(detect(checkerboard(45), 950), "detected");
  assert.equal(detect(checkerboard(44), 1250), "steady");
});

test("a missing file or a gap in the preview interrupts auto capture", () => {
  const detect = createBoardDetector();
  const board = checkerboard(32);
  assert.equal(detect(board, 0), "detected");
  assert.equal(detect(checkerboard(-24), 250), "searching");
  assert.equal(detect(board, 500), "detected");
  assert.equal(detect(board, 1500), "detected");
  assert.equal(detect(board, 1750), "detected");
  assert.equal(detect(board, 2000), "steady");
});
