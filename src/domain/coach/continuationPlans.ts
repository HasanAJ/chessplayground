import { Chess, type Move, type PieceSymbol, type Square } from "chess.js";
import type { Translator } from "../../i18n/translate.ts";
import { opposite, pieceNameKeys, withTurn } from "../chess/position.ts";
import { pieceValues } from "../chess/material.ts";
import { capturedSquare } from "../chess/moves.ts";
import { boardFocus, type BoardFocus } from "./boardFocus.ts";
import type { CandidateAnalysis } from "./candidates.ts";
import { explainMove, type Explanation } from "./explanations.ts";

const PLAN_PLIES = 7;

type PlanPiece = { square: Square; type: PieceSymbol };
type Plan =
  | { kind: "defend"; step: Move; target: PlanPiece; defender?: PlanPiece }
  | { kind: "attack"; step: Move; target: PlanPiece }
  | { kind: "draw" | "capture" | "check" | "promotion"; step: Move };

export type ContinuationPlan = Plan & {
  ply: number;
  detail: string;
  focus: BoardFocus;
};

/** The plan if `ply` is the later continuation step where it pays off. */
export function planShownAt(plan: ContinuationPlan | undefined, ply: number) {
  return ply > 1 && plan?.ply === ply ? plan : undefined;
}

function canSupport(board: Chess, from: Square, target: Square) {
  const captures = board
    .moves({ verbose: true })
    .filter((reply) => reply.captured && capturedSquare(reply) === target);
  // No legal capture can mean that the added defender already prevents a king capture.
  return (
    captures.length === 0 ||
    captures.some((reply) =>
      new Chess(reply.after)
        .moves({ square: from, verbose: true })
        .some((recapture) => recapture.captured && recapture.to === reply.to),
    )
  );
}

function captureTargets(board: Chess, from: Square, color: Move["color"]) {
  const fields = board.fen().split(" ");
  fields[1] = color;
  fields[3] = "-";
  return new Set(
    new Chess(fields.join(" "))
      .moves({ square: from, verbose: true })
      .filter((capture) => capture.captured)
      .map(capturedSquare),
  );
}

function repeatsTactic(direct: Move, step: Move) {
  if (step.promotion) return direct.promotion === step.promotion;
  if (step.captured)
    return (
      direct.captured === step.captured &&
      capturedSquare(direct) === capturedSquare(step)
    );
  return step.san.endsWith("#")
    ? direct.san.endsWith("#")
    : /[+#]$/.test(direct.san);
}

/** Follow a quiet move's piece and keep only goals reached in the supplied line. */
function findContinuationPlan({
  move,
  continuation,
}: CandidateAnalysis): Plan | undefined {
  const before = new Chess(move.before);
  const firstMoves = before.moves({ square: move.from, verbose: true });
  const targets = before
    .board()
    .flat()
    .filter((piece) => piece !== null)
    .filter((piece) => piece.type !== "k")
    .sort((a, b) => pieceValues[b.type] - pieceValues[a.type]);
  const route: Square[] = [move.from];

  for (const step of continuation.slice(0, PLAN_PLIES)) {
    if (step.color !== move.color) {
      if (step.captured || step.promotion || /[+#]$/.test(step.san)) break;
      continue;
    }
    if (step.from !== route.at(-1) || route.includes(step.to)) break;
    route.push(step.to);
    const after = new Chess(step.after);

    if (after.isDraw()) return { kind: "draw", step };

    const direct =
      step !== move
        ? firstMoves.find(
            (first) =>
              first.to === step.to && first.promotion === step.promotion,
          )
        : undefined;

    if (step !== move && (step.captured || step.promotion || after.isCheck())) {
      // The line may take a detour to an outcome the piece already had.
      if (direct && repeatsTactic(direct, step)) break;
      return {
        kind: step.promotion
          ? "promotion"
          : step.captured
            ? "capture"
            : "check",
        step,
      };
    }

    const directPosition = direct ? new Chess(direct.after) : undefined;
    const defended = targets.find(
      (target) =>
        target.color === move.color &&
        target.square !== move.from &&
        after.get(target.square)?.type === target.type &&
        after.get(target.square)?.color === target.color &&
        before.isAttacked(target.square, opposite(move.color)) &&
        after.isAttacked(target.square, opposite(move.color)) &&
        !before.attackers(target.square, move.color).includes(move.from) &&
        after.attackers(target.square, move.color).includes(step.to) &&
        canSupport(after, step.to, target.square) &&
        !(
          directPosition
            ?.attackers(target.square, move.color)
            .includes(step.to) &&
          canSupport(directPosition, step.to, target.square)
        ),
    );
    if (defended) {
      const opponent = withTurn(before.fen(), opposite(move.color));
      const defenders = before
        .attackers(defended.square, move.color)
        .filter((from) => canSupport(opponent, from, defended.square));
      const square = defenders.length === 1 ? defenders[0] : undefined;
      const defender =
        square &&
        after.get(square)?.type === before.get(square)?.type &&
        after.get(square)?.color === move.color &&
        after.attackers(defended.square, move.color).includes(square) &&
        canSupport(after, square, defended.square)
          ? { square, type: before.get(square)!.type }
          : undefined;
      return { kind: "defend", step, target: defended, defender };
    }

    const attacks = targets.filter(
      (target) =>
        target.color !== move.color &&
        after.get(target.square)?.type === target.type &&
        after.get(target.square)?.color === target.color &&
        !before.attackers(target.square, move.color).includes(move.from) &&
        after.attackers(target.square, move.color).includes(step.to),
    );
    if (!attacks.length) continue;
    const legalTargets = captureTargets(after, step.to, move.color);
    const directTargets =
      directPosition && captureTargets(directPosition, step.to, move.color);
    const attacked = attacks.find(
      (target) =>
        legalTargets.has(target.square) && !directTargets?.has(target.square),
    );
    if (attacked) return { kind: "attack", step, target: attacked };
  }
  return undefined;
}

export function explainContinuationPlan(
  candidate: CandidateAnalysis,
  t: Translator,
): (Explanation & { plan: ContinuationPlan }) | undefined {
  const plan = findContinuationPlan(candidate);
  if (!plan) return undefined;
  const { move, continuation } = candidate;
  const { kind, step } = plan;
  const ply = continuation.indexOf(step) + 1;
  const name = (type: PieceSymbol) => t(pieceNameKeys[type]);
  const explain = (
    title: string,
    text: string,
    detail: string,
    focus: BoardFocus,
    target: Square,
  ) => ({
    title,
    text,
    plan: { ...plan, ply, detail, focus },
    focus:
      ply === 1
        ? focus
        : boardFocus(
            t("coach.explanation.plan.focus"),
            [{ from: move.from, to: move.to }],
            [target],
          ),
  });
  if (kind === "defend" || kind === "attack") {
    const { target } = plan;
    const detail = t(
      `coach.explanation.${kind}.text`,
      name(move.piece),
      name(target.type),
      target.square,
    );
    const description =
      ply === 1
        ? detail
        : t(
            `coach.explanation.plan.${kind}.text`,
            name(move.piece),
            step.to,
            name(target.type),
            target.square,
          );
    const defender = kind === "defend" ? plan.defender : undefined;
    const sharedDefense = defender
      ? t(
          "coach.explanation.plan.sharedDefense",
          name(defender.type),
          defender.square,
        )
      : "";
    return explain(
      t(
        ply === 1
          ? `coach.explanation.${kind}.title`
          : `coach.explanation.plan.${kind}.title`,
        name(target.type),
      ),
      [description, sharedDefense].filter(Boolean).join(" "),
      detail,
      boardFocus(t(`coach.explanation.${kind}.focus`, name(target.type)), [
        { from: step.to, to: target.square },
        ...(defender ? [{ from: defender.square, to: target.square }] : []),
      ]),
      target.square,
    );
  }
  const after = new Chess(step.after);
  const outcome = explainMove(new Chess(step.before), after, step, t);
  return explain(
    t(
      kind === "draw"
        ? "coach.explanation.draw.title"
        : `coach.explanation.plan.${kind}.title`,
    ),
    t("coach.explanation.plan.outcome", outcome.text),
    outcome.text,
    outcome.focus,
    kind !== "draw" && step.captured ? capturedSquare(step) : step.to,
  );
}
