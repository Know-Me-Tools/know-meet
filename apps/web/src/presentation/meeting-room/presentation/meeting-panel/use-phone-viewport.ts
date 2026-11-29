// TJ-ARCH-MOB-001 compliant
import { useEffect, useState } from "react";

export function usePhoneViewport(active: boolean): number | null {
  const [keyboardHeight, setKeyboardHeight] = useState<number | null>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return undefined;

    const measure = () => {
      // The keyboard shrinks the visual viewport on mobile browsers that leave the layout size intact.
      // Ignore pinch zoom; the browser handles its own panning.
      setKeyboardHeight(
        viewport.scale === 1 && window.innerHeight - viewport.height > 100 ? viewport.height : null,
      );
    };
    measure();
    viewport.addEventListener("resize", measure);
    return () => viewport.removeEventListener("resize", measure);
  }, [active]);

  return active ? keyboardHeight : null;
}
