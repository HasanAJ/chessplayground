import {
  createRecognizer,
  flipPlacement,
  resolveOrientation,
  type BoardScanResult,
} from "@scoriiu/fenshot";
import modelUrl from "@scoriiu/fenshot/model/chess-tiles-v2.onnx?url";
import wasmLoaderUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { checkedGame } from "../../domain/chess/position.ts";
import { alignCameraFrame } from "./cameraFrame.ts";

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

export type RecognizedBoard = NonNullable<ReturnType<typeof playablePosition>>;

function fitsInFrame(scan: BoardScanResult | null) {
  // The detector pads missing tiles at the edge. A whole clipped file
  // can otherwise be classified as empty with high confidence.
  if (!scan?.frame) return false;
  const { x0, y0, x1, y1 } = scan.corners;
  return (
    x0 >= 0 && y0 >= 0 && x1 <= scan.frame.width && y1 <= scan.frame.height
  );
}

export async function recognizePlayableBoard(
  source: { screenshot: Blob } | { camera: HTMLCanvasElement },
  signal: AbortSignal,
) {
  if (signal.aborted) return null;
  const image = "camera" in source ? source.camera : source.screenshot;
  const bitmap = await createImageBitmap(image).catch(() => null);
  if (!bitmap) return null;
  const current = (recognizer ??= createRecognizer({
    modelUrl,
    wasmPaths: { mjs: wasmLoaderUrl, wasm: wasmUrl },
  }));
  let aligned: ImageBitmap | null = null;
  try {
    if (signal.aborted) return null;
    const scan = await current.recognize(bitmap);
    if (signal.aborted) return null;
    if ("screenshot" in source) return playablePosition(scan);
    const position = fitsInFrame(scan) && playablePosition(scan);
    if (position) return position;

    aligned = await alignCameraFrame(bitmap);
    if (!aligned || signal.aborted) return null;
    return playablePosition(await current.recognize(aligned));
  } catch {
    if (recognizer === current) recognizer = undefined;
    return { state: "unavailable" } as const;
  } finally {
    aligned?.close();
    bitmap.close();
  }
}
