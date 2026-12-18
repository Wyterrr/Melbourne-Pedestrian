"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check, CircleHelp, Lightbulb, X } from "lucide-react";
import { getOnboardingTour } from "@/lib/onboarding";
import styles from "./AppOnboarding.module.css";

const STORAGE_PREFIX = "pedestrian-onboarding:v2";
const VISIT_EVENT = "pedestrian-onboarding-visit";
const seenInSession = new Set<string>();

function readInvitationSeen(pathname: string) {
  try {
    return seenInSession.has(pathname) || window.localStorage.getItem(`${STORAGE_PREFIX}:${pathname}`) === "seen";
  } catch {
    return seenInSession.has(pathname);
  }
}

function subscribeToVisits(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(VISIT_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(VISIT_EVENT, callback);
  };
}

function markInvitationSeen(pathname: string) {
  seenInSession.add(pathname);
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}:${pathname}`, "seen");
  } catch {
    // The guide also works when browser storage is unavailable.
  }
  window.dispatchEvent(new Event(VISIT_EVENT));
}

interface TourPosition {
  spotlight: { top: number; left: number; width: number; height: number } | null;
  top: number;
  left: number;
}

export default function AppOnboarding({ pathname }: { pathname: string }) {
  const hasSeenInvitation = useSyncExternalStore(
    subscribeToVisits,
    () => readInvitationSeen(pathname),
    () => true
  );
  const [open, setOpen] = useState(false);
  const [invitationOpen, setInvitationOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [position, setPosition] = useState<TourPosition | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tour = getOnboardingTour(pathname);
  const step = tour.steps[stepIndex];
  const lastStep = stepIndex === tour.steps.length - 1;
  const StepIcon = step.icon;
  const TourIcon = tour.icon;

  function dismissInvitation() {
    markInvitationSeen(pathname);
    setInvitationOpen(false);
  }

  function startTour() {
    dismissInvitation();
    setStepIndex(0);
    setPosition(null);
    setOpen(true);
  }

  useEffect(() => {
    if (hasSeenInvitation) return;
    // Let the initial map loading overlay disappear before offering the guide.
    const timer = window.setTimeout(() => {
      setInvitationOpen(true);
      markInvitationSeen(pathname);
    }, pathname === "/" ? 5000 : 1000);
    return () => window.clearTimeout(timer);
  }, [hasSeenInvitation, pathname]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => {
      dialog.close();
      trigger?.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let frame = 0;
    let target: HTMLElement | null = null;
    const resizeObserver = new ResizeObserver(scheduleMeasurement);

    function measure() {
      frame = 0;
      const nextTarget = document.querySelector<HTMLElement>(step.target);
      if (nextTarget !== target) {
        if (target) resizeObserver.unobserve(target);
        target = nextTarget;
        if (target) {
          resizeObserver.observe(target);
          target.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
              ? "instant"
              : "smooth",
          });
        }
      }

      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const width = Math.min(368, viewportWidth - 32);
      const height = Math.min(cardRef.current?.offsetHeight ?? 360, viewportHeight - 32);
      const rect = target?.getBoundingClientRect();
      let spotlight: TourPosition["spotlight"] = null;
      let left = (viewportWidth - width) / 2;
      let top = (viewportHeight - height) / 2;

      if (rect && rect.width > 0 && rect.height > 0 && rect.bottom > 8 && rect.top < viewportHeight - 8) {
        const x = Math.max(8, rect.left - 6);
        const y = Math.max(8, rect.top - 6);
        const right = Math.min(viewportWidth - 8, rect.right + 6);
        const bottom = Math.min(viewportHeight - 8, rect.bottom + 6);
        spotlight = { top: y, left: x, width: Math.max(0, right - x), height: bottom - y };
        if (right + 16 + width <= viewportWidth - 16) {
          left = right + 16;
          top = y + (bottom - y - height) / 2;
        } else if (x - 16 - width >= 16) {
          left = x - 16 - width;
          top = y + (bottom - y - height) / 2;
        } else if (bottom + 16 + height <= viewportHeight - 16) {
          top = bottom + 16;
        } else if (y - 16 - height >= 16) {
          top = y - 16 - height;
        } else {
          top = viewportHeight - height - 16;
        }
      }

      const nextPosition = {
        spotlight,
        top: Math.max(16, Math.min(top, viewportHeight - height - 16)),
        left: Math.max(16, Math.min(left, viewportWidth - width - 16)),
      };
      setPosition((previous) =>
        JSON.stringify(previous) === JSON.stringify(nextPosition) ? previous : nextPosition
      );
    }

    function scheduleMeasurement() {
      if (!frame) frame = requestAnimationFrame(measure);
    }

    const focusFrame = requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
    if (cardRef.current) resizeObserver.observe(cardRef.current);
    // Report sections can arrive after the tour starts, once their data has loaded.
    const mutationObserver = new MutationObserver(scheduleMeasurement);
    mutationObserver.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", scheduleMeasurement);
    window.addEventListener("scroll", scheduleMeasurement, true);
    scheduleMeasurement();

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(focusFrame);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener("resize", scheduleMeasurement);
      window.removeEventListener("scroll", scheduleMeasurement, true);
    };
  }, [open, step]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Ouvrir le tutoriel — ${tour.label}`}
        aria-haspopup="dialog"
        onClick={startTour}
        title="Tutoriel facultatif"
        className="ml-0.5 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border-l border-zinc-200 px-1.5 py-1.5 text-xs font-semibold text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 sm:gap-1.5 sm:px-3"
      >
        <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Tuto</span>
      </button>

      {invitationOpen && !open && createPortal(
        <aside
          aria-labelledby="onboarding-invitation-title"
          className={`${styles.invitation} fixed bottom-20 left-1/2 z-40 w-[368px] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-2xl border-2 border-zinc-900/85 bg-white p-4 text-zinc-900 shadow-[0_12px_40px_rgba(0,0,0,0.16)]`}
        >
          <div className="flex items-start justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
              <TourIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {tour.label} · Guide facultatif
            </span>
            <button type="button" onClick={dismissInvitation} aria-label="Masquer l’invitation au tutoriel" className="-mt-1 -mr-1 cursor-pointer rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <h2 id="onboarding-invitation-title" className="mt-2 text-base font-bold tracking-tight">Un coup de main pour commencer ?</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-600">Découvrez les outils de cette vue en quelques étapes, à votre rythme.</p>
          <div className="mt-4 flex items-center justify-between gap-2">
            <button type="button" onClick={dismissInvitation} className="cursor-pointer rounded-lg px-2 py-2 text-xs font-semibold text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900">Plus tard</button>
            <button type="button" onClick={startTour} className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-700">
              Découvrir les outils <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <p className="mt-2 text-[10px] text-zinc-500">Toujours accessible avec le bouton Tuto en bas de l’écran.</p>
        </aside>,
        document.body
      )}

      {open && createPortal(
        <dialog
          ref={dialogRef}
          className={styles.dialog}
          aria-labelledby="onboarding-title"
          aria-describedby="onboarding-description onboarding-tip"
          onCancel={(event) => { event.preventDefault(); setOpen(false); }}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" && !lastStep) {
              event.preventDefault();
              setStepIndex((index) => index + 1);
            } else if (event.key === "ArrowLeft" && stepIndex > 0) {
              event.preventDefault();
              setStepIndex((index) => index - 1);
            }
          }}
        >
          <div aria-hidden="true" className={position?.spotlight ? styles.spotlight : styles.shade} style={position?.spotlight ?? undefined} />
          <div
            ref={cardRef}
            className={`${styles.card} rounded-2xl border-2 border-zinc-900/85 bg-white p-5`}
            style={position ? { top: position.top, left: position.left } : { top: "50%", left: "50%", transform: "translate(-50%, -50%)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold tracking-wider text-zinc-500 uppercase">Mode d’emploi · {tour.label}</span>
              <button type="button" onClick={() => setOpen(false)} aria-label="Fermer le tutoriel" className="-mr-1 cursor-pointer rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="mt-3 flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white"><StepIcon className="h-4 w-4" aria-hidden="true" /></span>
              <span className="font-mono text-[11px] font-semibold text-zinc-500" aria-live="polite">Étape {stepIndex + 1} sur {tour.steps.length}</span>
            </div>
            <h2 ref={titleRef} id="onboarding-title" tabIndex={-1} className="mt-4 text-xl leading-tight font-bold tracking-tight outline-none">{step.title}</h2>
            <p id="onboarding-description" className="mt-3 text-sm leading-relaxed text-zinc-600">{step.description}</p>
            <div id="onboarding-tip" className="mt-4 flex items-start gap-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-600">
              <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-800" aria-hidden="true" />
              <p>{step.tip}</p>
            </div>
            <div className="mt-5 flex gap-1" role="progressbar" aria-label="Progression du tutoriel" aria-valuemin={0} aria-valuemax={tour.steps.length} aria-valuenow={stepIndex + 1}>
              {tour.steps.map((item, index) => <span key={item.target} className={`h-1 flex-1 rounded-full ${index <= stepIndex ? "bg-zinc-900" : "bg-zinc-200"}`} />)}
            </div>
            <div className="mt-4 flex items-center justify-between gap-2">
              <button type="button" onClick={() => setOpen(false)} className="cursor-pointer rounded-lg px-1 py-2 text-xs font-medium text-zinc-500 hover:text-zinc-900">Quitter le tuto</button>
              <div className="flex items-center gap-2">
                <button type="button" disabled={stepIndex === 0} onClick={() => setStepIndex((index) => index - 1)} aria-label="Étape précédente" className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-zinc-200 text-zinc-700 hover:bg-zinc-100 disabled:cursor-default disabled:opacity-30"><ArrowLeft className="h-4 w-4" aria-hidden="true" /></button>
                <button type="button" onClick={() => lastStep ? setOpen(false) : setStepIndex((index) => index + 1)} className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-zinc-900 px-3 text-xs font-semibold text-white hover:bg-zinc-700">
                  {lastStep ? "Terminer" : "Suivant"}
                  {lastStep ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                </button>
              </div>
            </div>
            <p className="mt-3 text-center text-[10px] text-zinc-400">Échap pour fermer · ← → pour parcourir les étapes</p>
          </div>
        </dialog>,
        document.body
      )}
    </>
  );
}
