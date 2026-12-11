import React, { useMemo, useState } from "react";

// The build summary: the run as the foundation harness recorded it (build-summary.json) and what the site holds now
// (the inventory the page reads when it opens). Plain React and inline styles only, so it doesn't depend on the admin
// component library's API.

interface Gate { gate: string; passed: boolean; advisory?: boolean }
interface Stage {
  id: string; title: string; outcome: string; reason?: string | null; earlier?: boolean;
  fixAttempts?: number; costUsd?: number; minutes?: number; gates?: Gate[]; commit?: string | null; tag?: string | null;
}
interface Route { stageId: string; path: string; title: string; sourceUrl?: string | null; pageType?: string | null; template?: string | null; language: string }
interface Summary {
  project: string; brand?: string; runId: string; finishedAt: string; outcome: string; xperienceVersion?: string | null;
  harnessCommit?: string | null; costUsd: number; capUsd: number; minutes: number; sourceUrl?: string | null;
  scope?: { primaryLanguage?: string; languages?: string[]; secondChannel?: string | null; adminLanguage?: string | null };
  stages: Stage[]; routes: Route[]; report?: string | null;
}
interface ContentType { name: string; displayName: string; kind: string; items: number; url: string }
interface Page { name: string; path: string; language: string; contentType: string; template?: string | null; url: string }
interface Item { name: string; kind: string; url: string }
interface Component { identifier: string; name: string; pages: number }
interface Inventory {
  contentTypes: ContentType[]; pages: Page[]; contentItems: Item[]; forms: Item[];
  pageTemplates: Component[]; sections: Component[]; widgets: Component[]; error?: string | null;
}
interface BuildSummaryProps { readonly summary: string; readonly inventory: Inventory }

const ui = {
  // The admin canvas has a fixed height and overflow: hidden, so the page scrolls itself.
  scroller: { height: "100%", overflowY: "auto", boxSizing: "border-box" } as React.CSSProperties,
  // Explicit colours: the admin's surrounding styles otherwise bleed into the page.
  page: { padding: "24px 32px", maxWidth: 1200, fontSize: 14, lineHeight: 1.5, color: "#1f1f1f" } as React.CSSProperties,
  link: { color: "#1f5fbf" } as React.CSSProperties,
  h1: { fontSize: 24, fontWeight: 600, margin: "0 0 4px" } as React.CSSProperties,
  h2: { fontSize: 18, fontWeight: 600, margin: "32px 0 8px" } as React.CSSProperties,
  muted: { opacity: 0.7 } as React.CSSProperties,
  tiles: { display: "flex", flexWrap: "wrap", gap: 12, margin: "16px 0" } as React.CSSProperties,
  tile: { border: "1px solid rgba(128,128,128,.35)", borderRadius: 8, padding: "10px 14px", minWidth: 140 } as React.CSSProperties,
  tileValue: { fontSize: 20, fontWeight: 600 } as React.CSSProperties,
  table: { borderCollapse: "collapse", width: "100%" } as React.CSSProperties,
  th: { textAlign: "left", borderBottom: "1px solid rgba(128,128,128,.5)", padding: "6px 8px", fontWeight: 600 } as React.CSSProperties,
  td: { borderBottom: "1px solid rgba(128,128,128,.2)", padding: "6px 8px", verticalAlign: "top" } as React.CSSProperties,
  pill: (good: boolean | null): React.CSSProperties => ({
    display: "inline-block", padding: "0 8px", borderRadius: 10, fontSize: 12, fontWeight: 600,
    background: good === null ? "#ececec" : good ? "#dff3e5" : "#fbe3e3", color: good === null ? "#444" : good ? "#17602f" : "#9b1c1c",
  }),
  pre: { whiteSpace: "pre-wrap", fontSize: 12, background: "rgba(128,128,128,.08)", padding: 12, borderRadius: 6, maxHeight: 480, overflow: "auto" } as React.CSSProperties,
};

const usd = (n?: number | null) => (typeof n === "number" ? `$${n.toFixed(2)}` : "-");
const outcomeGood = (outcome: string) => (outcome === "green" || outcome === "pass" ? true : outcome === "skipped" ? null : false);

const Link = ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href} style={ui.link}>{children}</a>;

function Table<T>({ rows, columns, empty }: { rows: T[]; columns: [string, (row: T) => React.ReactNode][]; empty: string }) {
  if (rows.length === 0) return <p style={ui.muted}>{empty}</p>;
  return (
    <table style={ui.table}>
      <thead><tr>{columns.map(([title]) => <th key={title} style={ui.th}>{title}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>{columns.map(([title, cell]) => <td key={title} style={ui.td}>{cell(row)}</td>)}</tr>)}</tbody>
    </table>
  );
}

const Components = ({ title, rows }: { title: string; rows: Component[] }) => (
  <>
    <h2 style={ui.h2}>{title} ({rows.length})</h2>
    <Table rows={rows} empty="None registered." columns={[
      ["Name", (c) => c.name], ["Identifier", (c) => <code>{c.identifier}</code>], ["Pages using it", (c) => c.pages],
    ]} />
  </>
);

export const BuildSummaryTemplate = ({ summary, inventory }: BuildSummaryProps) => {
  const run = useMemo<Summary | null>(() => { try { return JSON.parse(summary); } catch { return null; } }, [summary]);
  const [showReport, setShowReport] = useState(false);
  const inv = inventory ?? ({} as Inventory);

  if (!run) {
    return <div style={ui.scroller}><div style={ui.page}><h1 style={ui.h1}>Build summary</h1><p>No build summary was found in this project.</p></div></div>;
  }
  const green = run.stages.filter((s) => s.outcome === "green").length;
  const attempted = run.stages.filter((s) => s.outcome !== "skipped").length;
  const scope = run.scope ?? {};

  return (
    <div style={ui.scroller}>
    <div style={ui.page}>
      <h1 style={ui.h1}>Build summary: {run.brand || run.project}</h1>
      <div style={ui.muted}>
        Built by the foundation harness. Run <code>{run.runId}</code>, finished {new Date(run.finishedAt).toLocaleString()}
        {run.xperienceVersion ? `, Xperience ${run.xperienceVersion}` : ""}{run.harnessCommit ? `, harness ${run.harnessCommit.slice(0, 7)}` : ""}.
        {run.sourceUrl ? <> Source: <a href={run.sourceUrl} target="_blank" rel="noreferrer" style={ui.link}>{run.sourceUrl}</a>.</> : null}
      </div>

      <div style={ui.tiles}>
        <div style={ui.tile}><div style={ui.muted}>Outcome</div><div style={ui.tileValue}><span style={ui.pill(outcomeGood(run.outcome))}>{run.outcome}</span></div></div>
        <div style={ui.tile}><div style={ui.muted}>Stages green</div><div style={ui.tileValue}>{green} / {attempted}</div></div>
        <div style={ui.tile}><div style={ui.muted}>Cost</div><div style={ui.tileValue}>{usd(run.costUsd)}</div><div style={ui.muted}>of a {usd(run.capUsd)} cap</div></div>
        <div style={ui.tile}><div style={ui.muted}>Pages</div><div style={ui.tileValue}>{inv.pages?.length ?? 0}</div></div>
        <div style={ui.tile}><div style={ui.muted}>Content types</div><div style={ui.tileValue}>{inv.contentTypes?.length ?? 0}</div></div>
        <div style={ui.tile}><div style={ui.muted}>Languages</div><div style={ui.tileValue}>{[scope.primaryLanguage, ...(scope.languages ?? [])].filter(Boolean).join(", ") || "-"}</div></div>
      </div>

      <h2 style={ui.h2}>Stages</h2>
      <Table rows={run.stages} empty="No stages." columns={[
        ["Stage", (s) => <><strong>{s.title}</strong> <span style={ui.muted}>{s.id}</span></>],
        ["Outcome", (s) => <><span style={ui.pill(outcomeGood(s.outcome))}>{s.outcome}</span>{s.earlier ? <span style={ui.muted}> (before the last resume)</span> : null}{s.reason ? <div style={ui.muted}>{s.reason}</div> : null}</>],
        ["Checks", (s) => (s.gates ?? []).map((g) => <span key={g.gate} style={{ ...ui.pill(g.passed ? true : false), marginRight: 4 }}>{g.gate}{g.advisory ? " (advisory)" : ""}</span>)],
        ["Fix passes", (s) => s.fixAttempts ?? "-"],
        ["Cost", (s) => usd(s.costUsd)],
        ["Commit", (s) => (s.tag ? <code>{s.tag}</code> : s.commit ? <code>{s.commit.slice(0, 7)}</code> : "-")],
      ]} />

      {inv.error ? <p style={ui.pill(false)}>The live inventory could not be read: {inv.error}</p> : null}

      <h2 style={ui.h2}>Pages ({inv.pages?.length ?? 0})</h2>
      <Table rows={inv.pages ?? []} empty="No pages." columns={[
        ["Page", (p) => <Link href={p.url}>{p.name}</Link>], ["URL", (p) => <code>{p.path}</code>], ["Language", (p) => p.language],
        ["Content type", (p) => p.contentType], ["Template", (p) => (p.template ? <code>{p.template}</code> : "-")],
      ]} />

      <h2 style={ui.h2}>Content types ({inv.contentTypes?.length ?? 0})</h2>
      <Table rows={inv.contentTypes ?? []} empty="No content types." columns={[
        ["Content type", (t) => <Link href={t.url}>{t.displayName}</Link>], ["Code name", (t) => <code>{t.name}</code>],
        ["Use", (t) => t.kind], ["Items", (t) => t.items],
      ]} />

      <Components title="Page templates" rows={inv.pageTemplates ?? []} />
      <Components title="Sections" rows={inv.sections ?? []} />
      <Components title="Widgets" rows={inv.widgets ?? []} />

      <h2 style={ui.h2}>Reusable content items ({inv.contentItems?.length ?? 0})</h2>
      <Table rows={inv.contentItems ?? []} empty="No reusable content items." columns={[
        ["Item", (i) => <Link href={i.url}>{i.name}</Link>], ["Content type", (i) => i.kind],
      ]} />

      <h2 style={ui.h2}>Forms ({inv.forms?.length ?? 0})</h2>
      <Table rows={inv.forms ?? []} empty="No forms." columns={[["Form", (f) => <Link href={f.url}>{f.name}</Link>]]} />

      <h2 style={ui.h2}>Pages brought over from the source ({run.routes.length})</h2>
      <Table rows={run.routes} empty="No source pages recorded." columns={[
        ["Title", (r) => r.title], ["New URL", (r) => <code>{r.path}</code>],
        ["Source", (r) => (r.sourceUrl ? <a href={r.sourceUrl} target="_blank" rel="noreferrer" style={ui.link}>{r.sourceUrl}</a> : "-")],
        ["Page type", (r) => (r.pageType ? <code>{r.pageType}</code> : "-")], ["Stage", (r) => r.stageId],
      ]} />

      {run.report ? (
        <>
          <h2 style={ui.h2}>Build report</h2>
          <button type="button" onClick={() => setShowReport(!showReport)}>{showReport ? "Hide" : "Show"} the full report</button>
          {showReport ? <pre style={ui.pre}>{run.report}</pre> : null}
        </>
      ) : null}
    </div>
    </div>
  );
};
