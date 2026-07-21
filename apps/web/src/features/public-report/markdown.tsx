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
      return <hr className="border-[--color-border]" />;
    case "heading": {
      const cls =
        block.level === 1
          ? "text-2xl font-semibold tracking-tight"
          : block.level === 2
            ? "mt-2 text-lg font-semibold tracking-tight"
            : "text-sm font-semibold uppercase tracking-wide text-[--color-muted]";
      const inner = <Inline text={block.text} />;
      if (block.level === 1) return <h1 className={cls}>{inner}</h1>;
      if (block.level === 2) return <h2 className={cls}>{inner}</h2>;
      return <h3 className={cls}>{inner}</h3>;
    }
    case "paragraph":
      return (
        <p className="text-sm leading-relaxed text-[--color-fg]">
          <Inline text={block.text} />
        </p>
      );
    case "list":
      return (
        <ul className="space-y-1.5 text-sm">
          {block.items.map((it, i) => (
            <li key={i} className="flex gap-2">
              <span className="text-[--color-muted]">•</span>
              <span>
                <Inline text={it} />
              </span>
            </li>
          ))}
        </ul>
      );
    case "table":
      return (
        <div className="overflow-x-auto rounded-lg border border-[--color-border]">
          <table className="w-full text-sm">
            <thead className="border-b border-[--color-border] text-left text-[--color-muted]">
              <tr>
                {block.headers.map((h, i) => (
                  <th key={i} className="px-4 py-2.5 font-medium">
                    <Inline text={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr
                  key={r}
                  className="border-b border-[--color-border] last:border-0"
                >
                  {row.map((cell, c) => (
                    <td key={c} className="px-4 py-2.5">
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
          className="rounded bg-[--color-surface] px-1 py-0.5 text-xs"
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
          className="text-[--color-accent] hover:underline"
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
