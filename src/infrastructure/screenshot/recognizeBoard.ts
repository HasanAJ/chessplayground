import {
  boardness,
  createRecognizer,
  findChessboardCorners,
  flipPlacement,
  resolveOrientation,
  rgbaToGray,
  type BoardScanResult,
} from "@scoriiu/fenshot";
import modelUrl from "@scoriiu/fenshot/model/chess-tiles-v2.onnx?url";
import wasmLoaderUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { checkedGame } from "../../domain/chess/position.ts";

export type BoardImageSource = "screenshot" | "camera";

const CAMERA_ALIGNMENT_SIZE = 256;
const MAX_CAMERA_ROTATION = 8;
const MIN_CHECKERBOARD_CORRELATION = 0.8;

let recognizer: ReturnType<typeof createRecognizer> | undefined;

function gameForPlacement(placement: string) {
  for (const turn of ["w", "b"]) {
    try {
      return checkedGame(`${placement} ${turn}`);
    } catch {
      continue;
    }
  }
  return null;
}

function hasClearPawnOrientation(placement: string) {
  const pawns = { P: { count: 0, rankSum: 0 }, p: { count: 0, rankSum: 0 } };
  for (const [row, rank] of placement.split("/").entries()) {
    for (const piece of rank) {
      if (piece !== "P" && piece !== "p") continue;
      pawns[piece].count += 1;
      pawns[piece].rankSum += 8 - row;
    }
  }
  const { P: white, p: black } = pawns;
  return (
    white.count >= 2 &&
    black.count >= 2 &&
    black.rankSum / black.count - white.rankSum / white.count >= 2
  );
}

function playablePosition(result: BoardScanResult | null) {
  if (!result?.reliable || !result.plausible) return null;

  const { placement, orientation } = resolveOrientation(result.placement);
  const flipped = orientation === "black";
  const game = gameForPlacement(placement);
  const alternate =
    game && hasClearPawnOrientation(placement)
      ? null
      : gameForPlacement(flipPlacement(placement));
  if (game) return { state: "ready", game, alternate, flipped } as const;
  if (alternate)
    return {
      state: "ready",
      game: alternate,
      alternate: null,
      flipped: !flipped,
    } as const;
  return null;
}

function drawRotatedFrame(
  context: CanvasRenderingContext2D,
  frame: ImageBitmap,
  degrees: number,
) {
  const { width, height } = context.canvas;
  context.resetTransform();
  context.clearRect(0, 0, width, height);
  context.translate(width / 2, height / 2);
  context.rotate((degrees * Math.PI) / 180);
  context.drawImage(frame, -width / 2, -height / 2, width, height);
}

async function alignCameraFrame(frame: ImageBitmap) {
  const canvas = document.createElement("canvas");
  const size = Math.min(CAMERA_ALIGNMENT_SIZE, frame.width);
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;

  // Compare small previews so only the best rotation needs another model run.
  let bestRotation = 0;
  let bestScore = MIN_CHECKERBOARD_CORRELATION;
  for (
    let degrees = -MAX_CAMERA_ROTATION;
    degrees <= MAX_CAMERA_ROTATION;
    degrees++
  ) {
    drawRotatedFrame(context, frame, degrees);
    const { data } = context.getImageData(0, 0, size, size);
    const gray = rgbaToGray(data, size, size);
    const corners = findChessboardCorners(gray);
    if (!corners) continue;
    const score = boardness(gray, corners);
    if (score > bestScore || (score === bestScore && degrees === 0)) {
      bestScore = score;
      bestRotation = degrees;
    }
  }
  if (!bestRotation) return null;

  canvas.width = frame.width;
  canvas.height = frame.height;
  drawRotatedFrame(context, frame, bestRotation);
  return createImageBitmap(canvas).catch(() => null);
}

export async function recognizePlayableBoard(
  image: Blob,
  source: BoardImageSource,
  signal: AbortSignal,
) {
  if (signal.aborted) return null;
  const bitmap = await createImageBitmap(image).catch(() => null);
  if (!bitmap) return null;
  try {
    if (signal.aborted) return null;
    const current = (recognizer ??= createRecognizer({
      modelUrl,
      wasmPaths: { mjs: wasmLoaderUrl, wasm: wasmUrl },
    }));
    try {
      const position = playablePosition(await current.recognize(bitmap));
      if (position || source !== "camera" || signal.aborted) return position;

      const aligned = await alignCameraFrame(bitmap);
      if (!aligned) return null;
      try {
        return signal.aborted
          ? null
          : playablePosition(await current.recognize(aligned));
      } finally {
        aligned.close();
      }
    } catch {
      if (recognizer === current) recognizer = undefined;
      return { state: "unavailable" } as const;
    }
  } finally {
    bitmap.close();
  }
}
