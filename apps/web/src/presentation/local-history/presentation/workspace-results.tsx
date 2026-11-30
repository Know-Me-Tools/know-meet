// TJ-ARCH-MOB-001 compliant
import type { GroupKey } from "../application/workspace-model";
import type { Hit, searchEntries } from "../application/workspace-reading";
import { Action, Highlight } from "./workspace-controls";

type Props = {
  groups: ReturnType<typeof searchEntries>;
  query: string;
  newest: boolean;
  limited: boolean;
  expanded: readonly GroupKey[];
  expand(key: GroupKey): void;
  sort(v: boolean): void;
  clear(): void;
  open(key: GroupKey, hit: Hit): void;
};
export function resultControlId(key: GroupKey, hit: Hit) {
  return `hw-hit-${JSON.stringify([key, hit.source, hit.transcriptId, hit.sourceId, hit.offset])}`;
}

export function WorkspaceResults(p: Props) {
  return (
    <section aria-label="Search results" className="hw-results">
      <header className="hw-result-head">
        <div>
          <h2>Search results</h2>
          <p>
            {p.groups.length} {p.groups.length === 1 ? "group" : "groups"} matching “{p.query}”
          </p>
          {p.limited && <p>Search covers the History available while migration is paused.</p>}
        </div>
        <label>
          Sort by
          <select
            value={p.newest ? "newest" : "relevance"}
            onChange={(e) => p.sort(e.target.value === "newest")}
          >
            <option value="relevance">Relevance</option>
            <option value="newest">Newest</option>
          </select>
        </label>
      </header>
      {!p.groups.length && (
        <div className="hw-empty">
          <h3>{p.limited ? "No matches in available History" : "No results"}</h3>
          <p>Try a different word, name or title.</p>
          <Action onClick={p.clear}>Clear search</Action>
        </div>
      )}
      {p.groups.map(({ entry, hits }) => (
        <section className="hw-result-group" key={entry.key}>
          <h3>{entry.title}</h3>
          <p>
            {new Date(entry.at).toLocaleDateString()} · {hits.length}{" "}
            {hits.length === 1 ? "match" : "matches"}
          </p>
          {(p.expanded.includes(entry.key) ? hits : hits.slice(0, 3)).map((hit) => {
            const start = Math.max(0, hit.offset - 55),
              end = Math.min(hit.text.length, hit.offset + p.query.length + 95);
            return (
              <button
                type="button"
                className="hw-hit"
                id={resultControlId(entry.key, hit)}
                key={resultControlId(entry.key, hit)}
                onClick={() => p.open(entry.key, hit)}
              >
                <small>
                  {hit.source}
                  {hit.meta && ` · ${hit.meta}`}
                </small>
                <span>
                  {start > 0 ? "…" : ""}
                  <Highlight
                    text={hit.text.slice(start, end)}
                    query={p.query}
                    current={hit.offset - start}
                  />
                  {end < hit.text.length ? "…" : ""}
                </span>
              </button>
            );
          })}
          {hits.length > 3 && !p.expanded.includes(entry.key) && (
            <Action onClick={() => p.expand(entry.key)}>
              See all {hits.length} matches in this meeting
            </Action>
          )}
        </section>
      ))}
    </section>
  );
}
