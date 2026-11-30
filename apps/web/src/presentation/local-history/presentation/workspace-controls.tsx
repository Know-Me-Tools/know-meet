// TJ-ARCH-MOB-001 compliant
import { Button } from "@know-meet/ui/components/button";
import { KmIcon } from "@know-meet/ui/components/km-icon";
import type { ComponentProps, ReactNode } from "react";
import { offsets } from "../application/workspace-reading";

type IconName = ComponentProps<typeof KmIcon>["name"];
export function Icon({ name }: { name: IconName }) {
  return <KmIcon name={name} className="hw-icon" />;
}
export function Action({
  icon,
  children,
  ...props
}: ComponentProps<typeof Button> & { icon?: IconName; children?: ReactNode }) {
  return (
    <Button type="button" variant="secondary" {...props}>
      {icon && <Icon name={icon} />} {children}
    </Button>
  );
}
export function Highlight({
  text,
  query,
  current,
}: {
  text: string;
  query: string;
  current?: number;
}) {
  const nodes: ReactNode[] = [];
  let end = 0;
  for (const offset of offsets(text, query)) {
    nodes.push(
      text.slice(end, offset),
      <mark key={offset} data-current={offset === current || undefined}>
        {text.slice(offset, offset + query.length)}
      </mark>,
    );
    end = offset + query.length;
  }
  nodes.push(text.slice(end));
  return <>{nodes}</>;
}
export function sourceElement(source: string) {
  return "hw-source-" + source;
}
export function focusSource(source: string) {
  const el = document.getElementById(sourceElement(source));
  el?.focus({ preventScroll: true });
  (el?.querySelector("mark[data-current]") ?? el)?.scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}
