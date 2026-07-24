import type { ReactNode } from "react";

/**
 * Tiny, dependency-free markdown renderer for the exact subset that
 * apps/agent/report.ts emits: h1–h3, GFM pipe tables, `- ` lists, `---` rules,
 * paragraphs, and inline **bold** / `code` / _italic_ / [links](url).
 *
 * It is deliberately NOT a general markdown parser — we control the source, so
 * this stays small and predictable. If report.ts grows new markdown, extend
 * this in lockstep.
 */
export function Markdown({ source }: { source: string }) {
  const blocks = parseBlocks(source);
  return (
    <div className="space-y-4">
      {blocks.map((b, i) => (
        <Block key={i} block={b} />
      ))}
    </div>
  );
}

// ── Block model ─────────────────────────────────────────────────────
type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "table"; headers: string[]; rows: string[][] }
  | { kind: "hr" };

function parseBlocks(md: string): Block[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  const splitRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());

  while (i < lines.length) {
    const line = lines[i].replace(/\s+$/, "");

    if (line.trim() === "") {
      i++;
      continue;
    }
    if (line.trim() === "---") {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2],
      });
      i++;
      continue;
    }
    // Table: a run of pipe lines; row 2 is the --- separator.
    if (line.trimStart().startsWith("|")) {
      const tbl: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        tbl.push(lines[i]);
        i++;
      }
      const rows = tbl.map(splitRow);
      const isSep = (r: string[]) => r.every((c) => /^:?-+:?$/.test(c));
      const headers = rows[0] ?? [];
      const body = rows.slice(1).filter((r) => !isSep(r));
      blocks.push({ kind: "table", headers, rows: body });
      continue;
    }
    // List: consecutive "- " lines.
    if (/^\s*-\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*-\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*-\s+/, ""));
        i++;
      }
      blocks.push({ kind: "list", items });
      continue;
    }
    // Paragraph: gather consecutive plain lines.
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      lines[i].trim() !== "---" &&
      !/^(#{1,3})\s/.test(lines[i]) &&
      !lines[i].trimStart().startsWith("|") &&
      !/^\s*-\s+/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push({ kind: "paragraph", text: para.join(" ") });
  }
  return blocks;
}

function Block({ block }: { block: Block }) {
  switch (block.kind) {
    case "hr":
      return <hr className="border-border" />;
    case "heading": {
      const cls =
        block.level === 1
          ? "text-3xl font-semibold tracking-[-0.02em]"
          : block.level === 2
            ? "mt-4 border-b border-border pb-2 text-xl font-semibold tracking-[-0.01em]"
            : "text-[0.8rem] font-semibold uppercase tracking-[0.08em] text-muted";
      const inner = <Inline text={block.text} />;
      if (block.level === 1) return <h1 className={cls}>{inner}</h1>;
      if (block.level === 2) return <h2 className={cls}>{inner}</h2>;
      return <h3 className={cls}>{inner}</h3>;
    }
    case "paragraph":
      return (
        <p className="text-sm leading-relaxed text-fg">
          <Inline text={block.text} />
        </p>
      );
    case "list":
      return (
        <ul className="space-y-2 text-sm leading-relaxed">
          {block.items.map((it, i) => (
            <li key={i} className="flex gap-2.5">
              <span aria-hidden className="mt-1.5 text-accent-hi">
                ▪
              </span>
              <span className="min-w-0">
                <Inline text={it} />
              </span>
            </li>
          ))}
        </ul>
      );
    case "table":
      return (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface/50">
          <table className="w-full text-sm">
            <thead className="text-left">
              <tr className="border-b border-border">
                {block.headers.map((h, i) => (
                  <th
                    key={i}
                    className="px-4 py-3 text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint"
                  >
                    <Inline text={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {block.rows.map((row, r) => (
                <tr key={r} className="transition hover:bg-elevated/40">
                  {row.map((cell, c) => (
                    <td key={c} className="px-4 py-3 align-top">
                      <Inline text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

// ── Inline: **bold** `code` _italic_ [text](url) ────────────────────
const INLINE = /(\*\*[^*]+\*\*)|(`[^`]+`)|(\[[^\]]+\]\([^)]+\))|(_[^_]+_)/g;

function Inline({ text }: { text: string }): ReactNode {
  const nodes: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  INLINE.lastIndex = 0;

  while ((m = INLINE.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];

    if (tok.startsWith("**")) {
      nodes.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="rounded bg-elevated px-1.5 py-0.5 font-mono text-xs"
        >
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)!;
      nodes.push(
        <a
          key={key++}
          href={link[2]}
          target="_blank"
          rel="noreferrer noopener"
          className="text-accent-hi underline-offset-2 transition hover:underline"
        >
          {link[1]}
        </a>,
      );
    } else {
      // italic — only when the underscores sit on word boundaries, so tokens
      // like service_name are left as literal text.
      const prev = text[m.index - 1];
      const next = text[m.index + tok.length];
      const okPrev = prev === undefined || /[\s(>\-—:]/.test(prev);
      const okNext = next === undefined || /[\s).,;:!?<]/.test(next);
      if (okPrev && okNext) {
        nodes.push(<em key={key++}>{tok.slice(1, -1)}</em>);
      } else {
        nodes.push(tok);
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}
