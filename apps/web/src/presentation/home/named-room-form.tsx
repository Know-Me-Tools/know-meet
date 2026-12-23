// TJ-ARCH-MOB-001 compliant
import { NAMED_ROOM_MAX_LENGTH, parseNamedRoomName } from "@know-meet/domain";
import { Button } from "@know-meet/ui/components/button";
import { Input } from "@know-meet/ui/components/input";
import type * as React from "react";
import { useRef } from "react";
import { ErrorCard } from "../guest-meeting/error-card";
import { startErrorCopy } from "../guest-meeting/meeting-copy";
import { useStartMeeting } from "../guest-meeting/use-start-meeting";
import { describedBy, FormField } from "../public-shared/form-field";
import { submitForm, useField } from "../public-shared/use-field";

const ID = "reusable-room-name";
function problem(value: string): string {
  return parseNamedRoomName(value) === null
    ? "Enter a room name using letters, numbers, spaces or single hyphens (up to 48 characters)."
    : "";
}

export function NamedRoomForm() {
  const formRef = useRef<HTMLFormElement>(null);
  const name = useField(problem);
  const { busy, error, startNamed } = useStartMeeting();
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !submitForm(formRef.current, [name.check])) return;
    const code = parseNamedRoomName(name.value);
    if (code !== null) startNamed(code);
  };
  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={submit}
      className="grid max-w-[460px] gap-1.5 rounded-tile bg-surface p-s4"
    >
      <FormField
        id={ID}
        label="Reusable room name"
        error={name.error}
        hint="Share this name or its link ahead of time. Anyone who knows or guesses the name can join. Spaces become hyphens."
        announceError
      >
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-s2 max-bp421:grid-cols-1">
          <Input
            id={ID}
            name="room-name"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="team-planning"
            maxLength={NAMED_ROOM_MAX_LENGTH + 8}
            aria-describedby={describedBy(ID, true)}
            {...name.inputProps}
            data-testid="km-named-room-input"
          />
          <Button
            type="submit"
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            data-testid="km-named-room-open"
          >
            {busy ? "Opening…" : "Open room"}
          </Button>
        </div>
      </FormField>
      {error === null ? null : <ErrorCard copy={startErrorCopy(error)} />}
    </form>
  );
}
