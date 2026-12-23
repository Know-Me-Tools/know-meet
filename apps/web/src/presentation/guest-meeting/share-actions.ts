// TJ-ARCH-MOB-001 compliant
// Copy join code / Copy join link (lobby share card and room bar). The existing role-status
// announces code copies; the accessible kit toast confirms the actual link copy result.
import { toast } from "@know-meet/ui/components/toast";
import type { Announce } from "./live-status";
import { ROOM_COPY } from "./meeting-copy";
import { joinLink } from "./meeting-routes";

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function copyJoinCode(code: string, announce: Announce): void {
  void writeClipboard(code).then((copied) =>
    announce(copied ? "Join code copied" : ROOM_COPY.copyFailed),
  );
}

export function copyJoinLink(code: string): void {
  void writeClipboard(joinLink(code)).then((copied) => {
    toast.add({
      title: copied ? "Join link copied" : "Couldn’t copy. Select the link and copy it yourself.",
      type: copied ? "success" : "error",
    });
  });
}
