import { useEffect, useId, useState, type ReactNode } from "react";
import { Eye } from "lucide-react";
import { useTranslation } from "../../i18n/LanguageProvider.tsx";
import { sideName } from "../../domain/chess/position.ts";
import { moveDescription } from "../../domain/chess/moves.ts";
import { planShownAt } from "../../domain/coach/continuationPlans.ts";
import { SquareText } from "../board/SquareHighlight.tsx";
import { movePreviewEvents, type MovePreviewProps } from "./previewEvents.ts";

export function Continuation(props: MovePreviewProps) {
  const { t } = useTranslation();
  const { candidate } = props;
  return (
    <div className="continuation" aria-label={t("coach.continuation.label")}>
      <p className="exploration-note">{t("coach.exploration.note")}</p>
      <div className="continuation-moves">
        {candidate.continuation.map((move, index) => {
          const ply = index + 1;
          const side = sideName(move.color, t);
          const description = moveDescription(move, t);
          const focus = ply === 1 ? candidate.explanationFocus : undefined;
          const planStep = Boolean(planShownAt(candidate.plan, ply));
          const heading = planStep
            ? t("coach.continuation.planStep")
            : ply === 1
              ? t("coach.best.heading")
              : ply === 2
                ? t("coach.continuation.replyHeading")
                : side;
          const selected =
            props.preview?.candidate === candidate && props.preview.ply === ply;
          const label = t(
            "coach.continuation.previewMove",
            ply,
            side,
            description,
          );
          return (
            <button
              key={move.lan + ply}
              type="button"
              className={[selected && "current-step", planStep && "plan-step"]
                .filter(Boolean)
                .join(" ")}
              aria-pressed={selected}
              aria-label={planStep ? `${heading}. ${label}` : label}
              {...movePreviewEvents({ ...props, ply, focus })}
              onClick={() => props.onInspect(candidate, ply, "click", focus)}
            >
              <span className="continuation-step-label">{heading}</span>
              <span className="continuation-description">
                <SquareText text={description} focusable={false} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
export function MoveExploration({
  children,
  ...props
}: MovePreviewProps & { children: ReactNode }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const body = useId();
  const { candidate, onClearInspection: clear, onInspect: inspect } = props;
  useEffect(() => () => clear(candidate), [candidate, clear]);
  const toggle = () => {
    if (expanded) clear(candidate);
    else inspect(candidate, 1, "click", candidate.explanationFocus);
    setExpanded(!expanded);
  };
  const events = movePreviewEvents({
    ...props,
    ply: 1,
    focus: candidate.explanationFocus,
    enabled: !expanded,
  });
  return (
    <>
      <div className="plan-actions">
        {children}
        <button
          type="button"
          className="plan-preview"
          aria-expanded={expanded}
          aria-controls={body}
          {...events}
          onClick={toggle}
        >
          <Eye size={14} />{" "}
          {t(expanded ? "coach.exploration.close" : "coach.exploration.open")}
        </button>
      </div>
      <div id={body} className="move-exploration" hidden={!expanded}>
        {expanded && <Continuation {...props} />}
      </div>
    </>
  );
}
