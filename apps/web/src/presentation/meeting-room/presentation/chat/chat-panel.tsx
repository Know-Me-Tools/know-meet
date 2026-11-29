// TJ-ARCH-MOB-001 compliant
// The meeting Chat tab keeps the conversation and composer mounted across tab switches.
import type { ChatMessage, RemoteParticipant } from "@know-meet/domain";
import { focusFillClass } from "@know-meet/ui/lib/focus";
import { cn } from "@know-meet/ui/lib/utils";
import { useEffect, useLayoutEffect, useRef } from "react";
import { currentRecipientName } from "../../domain/chat-audience";
import { ChatComposer } from "./chat-composer";
import { CHAT_COPY } from "./chat-copy";
import { ChatMessageItem } from "./chat-message-item";
import type { ChatState } from "./use-chat";

/** How close to the end (px) still counts as "reading the latest". */
const STICK_TO_END_PX = 48;

interface ChatPanelProps {
  /** The meeting panel is open on Chat. */
  readonly active: boolean;
  readonly messages: readonly ChatMessage[];
  readonly remotes: readonly RemoteParticipant[];
  readonly chat: ChatState;
}

function useStickToEnd(count: number, active: boolean) {
  const bodyRef = useRef<HTMLElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const body = bodyRef.current;
    if (body === null || !active) return undefined;
    const onScroll = () => {
      if (body.clientHeight === 0) return;
      atEnd.current = body.scrollHeight - body.scrollTop - body.clientHeight < STICK_TO_END_PX;
    };
    body.addEventListener("scroll", onScroll, { passive: true });
    // The kept-mounted sheet becomes measurable after its own open transition starts.
    const observer = new ResizeObserver(() => {
      if (body.clientHeight > 0 && atEnd.current) body.scrollTop = body.scrollHeight;
    });
    observer.observe(body);
    return () => {
      body.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [active]);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (active && body !== null && atEnd.current && count > 0) body.scrollTop = body.scrollHeight;
  }, [active, count]);
  return bodyRef;
}

export function ChatPanel({ active, messages, remotes, chat }: ChatPanelProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useStickToEnd(messages.length, active);

  return (
    <div
      data-testid="km-chat-panel"
      className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-y-auto overscroll-contain"
    >
      <p className="px-s4 pb-s2 text-sm text-muted-foreground">{CHAT_COPY.lede}</p>
      <section
        ref={bodyRef}
        role="log"
        aria-label={CHAT_COPY.logLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chat log is a keyboard-scrollable region.
        tabIndex={0}
        className={cn(
          "min-h-0 overflow-y-auto overscroll-contain rounded-base px-s4 py-s2",
          focusFillClass,
          "focus-visible:**:bg-transparent! focus-visible:**:text-inherit!",
        )}
      >
        {messages.length === 0 ? (
          <div className="grid gap-1.5 py-s4 text-sm text-muted-foreground">
            <strong className="font-display text-base text-foreground">
              {CHAT_COPY.emptyHeading}
            </strong>
            <span>{CHAT_COPY.emptyText}</span>
          </div>
        ) : (
          <ol className="grid gap-s3">
            {messages.map((message) => (
              <ChatMessageItem
                key={message.id}
                message={message}
                recipientName={
                  chat.recipientNames.get(message.id) ?? currentRecipientName(message, remotes)
                }
              />
            ))}
          </ol>
        )}
      </section>
      <div className="px-s4 pt-s2 pb-s4">
        <ChatComposer remotes={remotes} inputRef={inputRef} onSend={chat.send} />
      </div>
    </div>
  );
}
