import { useEffect } from "react";

const SCROLL_IDLE_MS = 650;

export function useScrollbarActivity() {
  useEffect(() => {
    const idleTimers = new Map<Element, ReturnType<typeof setTimeout>>();
    function onScroll(event: Event) {
      const target = event.target === document ? document.scrollingElement : event.target;
      if (!(target instanceof Element) || !target.matches("html, [data-quiet-scrollbar]")) return;
      target.setAttribute("data-scrolling", "");
      clearTimeout(idleTimers.get(target));
      idleTimers.set(
        target,
        setTimeout(() => {
          target.removeAttribute("data-scrolling");
          idleTimers.delete(target);
        }, SCROLL_IDLE_MS),
      );
    }
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      for (const [target, timer] of idleTimers) {
        clearTimeout(timer);
        target.removeAttribute("data-scrolling");
      }
    };
  }, []);
}
