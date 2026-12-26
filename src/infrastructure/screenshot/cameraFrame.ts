import { boardness, rgbaToGray, type GrayImage } from "@scoriiu/fenshot";

export const PREVIEW_SIZE = 256;
const HOLD_MS = 500;
const BOARD_SIZE = 384;
const MAX_ROTATION = 10;
const INITIAL_RADIUS = 4;
const MIN_CHECKERBOARD_CORRELATION = 0.8;

// At a grid intersection one diagonal is lighter than the other. Requiring
// both samples on each diagonal to agree suppresses edges of pieces and text.
function intersectionMap({ data, width }: GrayImage, radius: number) {
  const map = new Float32Array(data.length);
  for (let y = radius; y < width - radius; y++) {
    for (let x = radius; x < width - radius; x++) {
      const top = (y - radius) * width + x;
      const bottom = (y + radius) * width + x;
      const a = data[top - radius],
        b = data[top + radius];
      const c = data[bottom - radius],
        d = data[bottom + radius];
      map[y * width + x] =
        Math.max(0, Math.min(a, d) - Math.max(b, c)) -
        Math.max(0, Math.min(b, c) - Math.max(a, d));
    }
  }
  return map;
}

// Project board coordinates (-4 to +4 squares from the center) into the
// preview. The denominator accounts for squares shrinking with distance.
type Grid = {
  x: number;
  y: number;
  colX: number;
  colY: number;
  rowX: number;
  rowY: number;
  tiltX: number;
  tiltY: number;
};

function project(grid: Grid, col: number, row: number) {
  const depth = 1 + grid.tiltX * col + grid.tiltY * row;
  return {
    x: grid.x + (grid.colX * col + grid.rowX * row) / depth,
    y: grid.y + (grid.colY * col + grid.rowY * row) / depth,
  };
}

function gridScore(map: Float32Array, grid: Grid) {
  let score = 0;
  for (let row = -3; row <= 3; row++) {
    for (let col = -3; col <= 3; col++) {
      const point = project(grid, col, row);
      const x = Math.round(point.x),
        y = Math.round(point.y);
      if (x < 0 || y < 0 || x >= PREVIEW_SIZE || y >= PREVIEW_SIZE) return 0;
      const sign = (row + col) % 2 === 0 ? 1 : -1;
      score += sign * map[y * PREVIEW_SIZE + x];
    }
  }
  return score;
}

function initialGrid(map: Float32Array, minBoardWidth: number) {
  const minStep = Math.ceil(minBoardWidth / 8);
  // No need to see the outer border, which may blend into the screen.
  let best = 0;
  let grid: Grid | null = null;
  for (let degrees = -MAX_ROTATION; degrees <= MAX_ROTATION; degrees += 2) {
    const angle = (degrees * Math.PI) / 180;
    for (let step = minStep; step <= PREVIEW_SIZE / 8; step++) {
      const colX = step * Math.cos(angle),
        colY = step * Math.sin(angle);
      const margin = 4 * step;
      for (let x = margin; x <= PREVIEW_SIZE - margin; x += INITIAL_RADIUS) {
        for (let y = margin; y <= PREVIEW_SIZE - margin; y += INITIAL_RADIUS) {
          const candidate = {
            x,
            y,
            colX,
            colY,
            rowX: -colY,
            rowY: colX,
            tiltX: 0,
            tiltY: 0,
          };
          const score = gridScore(map, candidate);
          if (score > best) {
            best = score;
            grid = candidate;
          }
        }
      }
    }
  }
  return grid;
}

function findGrid(
  preview: GrayImage,
  minBoardWidth: number,
  anchor: Grid | null = null,
) {
  const coarse = intersectionMap(preview, INITIAL_RADIUS);
  // Track a detected board locally instead of searching the whole frame again.
  let grid = anchor ?? initialGrid(coarse, minBoardWidth);
  if (!grid) return null;
  // Refine the perspective and both axes independently, narrowing the
  // sampling radius as the predicted intersections approach the real ones.
  for (let radius = INITIAL_RADIUS; radius >= 1; radius--) {
    const map =
      radius === INITIAL_RADIUS ? coarse : intersectionMap(preview, radius);
    let best = gridScore(map, grid);
    for (const fraction of [0.6, 0.3, 0.15]) {
      // Scale each parameter to move intersections two to three squares
      // from the center by about the same number of preview pixels.
      const delta = radius * fraction;
      const tilt = delta / (6 * grid.colX);
      const steps = {
        tiltX: tilt,
        tiltY: tilt,
        x: delta,
        y: delta,
        colX: delta / 2,
        rowY: delta / 2,
        rowX: delta / 2,
        colY: delta / 2,
      };
      for (let pass = 0; pass < 5; pass++) {
        const previous = best;
        for (const key of Object.keys(steps) as (keyof Grid)[]) {
          const start = grid[key];
          for (const direction of [-1, 1]) {
            const candidate: Grid = {
              ...grid,
              [key]: start + direction * steps[key],
            };
            const score = gridScore(map, candidate);
            if (score > best) {
              best = score;
              grid = candidate;
            }
          }
        }
        if (previous === best) break;
      }
    }
  }
  return grid;
}

function rectify({ data, width }: GrayImage, grid: Grid, size: number) {
  const board = new Float32Array(size * size);
  const scale = width / PREVIEW_SIZE;
  for (let y = 0; y < size; y++) {
    const row = ((y + 0.5) * 8) / size - 4;
    for (let x = 0; x < size; x++) {
      const col = ((x + 0.5) * 8) / size - 4;
      const point = project(grid, col, row);
      const sx = (point.x + 0.5) * scale - 0.5;
      const sy = (point.y + 0.5) * scale - 0.5;
      // Never fill in squares outside the captured image.
      if (sx < 0 || sy < 0 || sx >= width - 1 || sy >= width - 1) return null;
      const ix = Math.floor(sx),
        iy = Math.floor(sy);
      const dx = sx - ix,
        dy = sy - iy;
      const index = iy * width + ix;
      board[y * size + x] =
        (data[index] * (1 - dx) + data[index + 1] * dx) * (1 - dy) +
        (data[index + width] * (1 - dx) + data[index + width + 1] * dx) * dy;
    }
  }
  const image = { data: board, width: size, height: size };
  const bounds = { x0: 0, y0: 0, x1: size, y1: size };
  return boardness(image, bounds) >= MIN_CHECKERBOARD_CORRELATION
    ? image
    : null;
}

function sameFraming(first: Grid, next: Grid) {
  // Allow hand tremor but restart the hold for pans, zooms and rotations.
  for (const row of [-4, 4]) {
    for (const col of [-4, 4]) {
      const a = project(first, col, row);
      const b = project(next, col, row);
      if (Math.hypot(a.x - b.x, a.y - b.y) > PREVIEW_SIZE * 0.02) return false;
    }
  }
  return true;
}

export function createBoardDetector() {
  let anchor: Grid | null = null;
  let steadySince = 0;
  let lastSample = 0;
  return (pixels: Uint8ClampedArray, now: number) => {
    // A suspended tab or stalled camera cannot count toward the hold.
    if (now - lastSample > HOLD_MS) anchor = null;
    lastSample = now;
    const gray = rgbaToGray(pixels, PREVIEW_SIZE, PREVIEW_SIZE);
    const grid = findGrid(gray, PREVIEW_SIZE * 0.5, anchor);
    // Twelve pixels per square suffice to check the alternating backgrounds.
    if (!grid || !rectify(gray, grid, 8 * 12)) {
      anchor = null;
      return "searching";
    }
    if (!anchor || !sameFraming(anchor, grid)) {
      anchor = grid;
      steadySince = now;
    }
    return now - steadySince >= HOLD_MS ? "steady" : "detected";
  };
}

function normalizeContrast({ data, width, height }: GrayImage) {
  // Ignore the darkest and brightest 1% so glare and stray border pixels
  // don't set the exposure for the entire board.
  const histogram = new Uint32Array(256);
  for (const value of data) histogram[Math.round(value)]++;
  function percentile(fraction: number) {
    let count = data.length * fraction;
    for (let i = 0; i < histogram.length; i++) {
      count -= histogram[i];
      if (count <= 0) return i;
    }
    return 255;
  }
  const low = percentile(0.01),
    high = percentile(0.99);
  if (high <= low) return null;
  const image = new ImageData(width, height);
  for (let i = 0; i < data.length; i++) {
    const value = 30 + ((data[i] - low) * 215) / (high - low);
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = value;
    image.data[i * 4 + 3] = 255;
  }
  return image;
}

export async function alignCameraFrame(frame: ImageBitmap) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  const gray = (size: number) => {
    canvas.width = canvas.height = size;
    context.imageSmoothingQuality = "high";
    context.drawImage(frame, 0, 0, size, size);
    return rgbaToGray(context.getImageData(0, 0, size, size).data, size, size);
  };

  // Full recognition can search for smaller boards than the live preview.
  const grid = findGrid(gray(PREVIEW_SIZE), PREVIEW_SIZE * 0.4);
  if (!grid) return null;
  const board = rectify(gray(Math.min(frame.width, 1024)), grid, BOARD_SIZE);
  if (!board) return null;
  const image = normalizeContrast(board);
  return image && createImageBitmap(image).catch(() => null);
}
