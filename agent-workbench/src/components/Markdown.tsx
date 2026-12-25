import { memo, type ReactNode } from "react";
import { api } from "../lib/api";
import { fileParent, isLocalPath, looksLikeFile } from "../lib/artifacts";

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; text: string; lang: string }
  | { kind: "list"; ordered: boolean; index: string; text: string; depth: number }
  | { kind: "quote"; text: string }
  | { kind: "table"; rows: string[][] }
  | { kind: "divider" }
  | { kind: "paragraph"; text: string };

function parseTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function isDividerRow(cells: string[]) {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function parseBlocks(source: string): Block[] {
  const lines = source.split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let code: string[] | null = null;
  let codeLang = "";
  let table: string[][] | null = null;

  const flushParagraph = () => {
    const text = paragraph.join("\n").trim();
    if (text) blocks.push({ kind: "paragraph", text });
    paragraph = [];
  };
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((cells) => !isDividerRow(cells));
    if (rows.length) blocks.push({ kind: "table", rows });
    table = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const fence = line.match(/^\s*```(.*)$/);
    if (fence) {
      if (code) {
        blocks.push({ kind: "code", text: code.join("\n").trimEnd(), lang: codeLang });
        code = null;
        codeLang = "";
      } else {
        flushParagraph();
        flushTable();
        code = [];
        codeLang = fence[1].trim();
      }
      continue;
    }
    if (code) {
      code.push(raw);
      continue;
    }
    const cells = parseTableRow(line);
    if (cells) {
      flushParagraph();
      if (!table) table = [];
      table.push(cells);
      continue;
    }
    flushTable();
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2].trim() });
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushParagraph();
      blocks.push({ kind: "divider" });
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      blocks.push({ kind: "quote", text: quote[1].trim() });
      continue;
    }
    const list = line.match(/^(\s*)([-*+•]|\d+[.)])\s+(.*)$/);
    if (list) {
      flushParagraph();
      const ordered = /\d/.test(list[2]);
      blocks.push({
        kind: "list",
        ordered,
        index: ordered ? list[2].replace(/[.)]$/, "") : "",
        text: list[3].trim(),
        depth: Math.min(3, Math.floor(list[1].length / 2)),
      });
      continue;
    }
    paragraph.push(line);
  }
  if (code) blocks.push({ kind: "code", text: code.join("\n").trimEnd(), lang: codeLang });
  flushTable();
  flushParagraph();
  return blocks;
}

/**
 * 对话里的本地路径：单击直接打开所在文件夹（双击不再单独处理，
 * 避免只有选中文本没有反应）。悬停和按下都有明显的颜色反馈。
 */
function PathCode({ value }: { value: string }) {
  const openFolder = () => {
    const target = looksLikeFile(value) ? fileParent(value) : value;
    void api.openPath(target).catch(() => {});
  };
  return (
    <code
      className="md-inline-code md-path"
      title="单击打开所在文件夹"
      onClick={openFolder}
    >
      {value}
    </code>
  );
}

/** 行内样式：**粗体**、`代码`、*斜体*。 */
function inlineNodes(text: string): ReactNode[] {
  const pieces = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g);
  return pieces.map((piece, index) => {
    if (!piece) return null;
    if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4) {
      return <strong key={index}>{piece.slice(2, -2)}</strong>;
    }
    if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2) {
      const content = piece.slice(1, -1);
      if (isLocalPath(content)) {
        return <PathCode key={index} value={content} />;
      }
      return (
        <code className="md-inline-code" key={index}>
          {content}
        </code>
      );
    }
    if (piece.startsWith("*") && piece.endsWith("*") && piece.length > 2) {
      return <em key={index}>{piece.slice(1, -1)}</em>;
    }
    return <span key={index}>{piece}</span>;
  });
}

function blockValueEqual(a: Block, b: Block): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "divider" || b.kind === "divider") return true;
  if (a.kind === "heading" && b.kind === "heading") {
    return a.level === b.level && a.text === b.text;
  }
  if (a.kind === "code" && b.kind === "code") {
    return a.text === b.text && a.lang === b.lang;
  }
  if (a.kind === "list" && b.kind === "list") {
    return (
      a.ordered === b.ordered &&
      a.index === b.index &&
      a.text === b.text &&
      a.depth === b.depth
    );
  }
  if (a.kind === "quote" && b.kind === "quote") return a.text === b.text;
  if (a.kind === "table" && b.kind === "table") {
    if (a.rows.length !== b.rows.length) return false;
    for (let i = 0; i < a.rows.length; i += 1) {
      const rowA = a.rows[i];
      const rowB = b.rows[i];
      if (rowA.length !== rowB.length) return false;
      for (let j = 0; j < rowA.length; j += 1) {
        if (rowA[j] !== rowB[j]) return false;
      }
    }
    return true;
  }
  if (a.kind === "paragraph" && b.kind === "paragraph") return a.text === b.text;
  return false;
}

/** 单块渲染：流式追加时已稳定的块直接复用，只有正在生长的最后一块重算。 */
const MarkdownBlock = memo(
  function MarkdownBlock({ block }: { block: Block }) {
    if (block.kind === "heading") {
      const Tag = (`h${Math.min(6, block.level + 2)}`) as "h3";
      return (
        <Tag className={`md-heading md-h${block.level}`}>
          {inlineNodes(block.text)}
        </Tag>
      );
    }
    if (block.kind === "divider") return <hr className="md-hr" />;
    if (block.kind === "code") {
      return (
        <pre className="md-code">
          <code>{block.text || " "}</code>
        </pre>
      );
    }
    if (block.kind === "quote") {
      return <blockquote className="md-quote">{inlineNodes(block.text)}</blockquote>;
    }
    if (block.kind === "table") {
      return (
        <div className="md-table-wrap">
          <table className="md-table">
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) =>
                    rowIndex === 0 ? (
                      <th key={cellIndex}>{inlineNodes(cell)}</th>
                    ) : (
                      <td key={cellIndex}>{inlineNodes(cell)}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (block.kind === "list") {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag
          className="md-list"
          start={block.ordered ? Number(block.index) || 1 : undefined}
          style={{ marginLeft: block.depth * 14 }}
        >
          <li>{inlineNodes(block.text)}</li>
        </Tag>
      );
    }
    return <p className="md-paragraph">{inlineNodes(block.text)}</p>;
  },
  (prev, next) => blockValueEqual(prev.block, next.block),
);

/**
 * 桌面端 Markdown：标题、列表、引用、代码块、表格与行内样式。
 * 不引入第三方解析器，保持渲染轻量。
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className="md">
      {blocks.map((block, index) => {
        if (block.kind === "heading") {
          const Tag = (`h${Math.min(6, block.level + 2)}`) as "h3";
          return (
            <Tag className={`md-heading md-h${block.level}`} key={index}>
              {inlineNodes(block.text)}
            </Tag>
          );
        }
        if (block.kind === "divider") return <hr className="md-hr" key={index} />;
        if (block.kind === "code") {
          return (
            <pre className="md-code" key={index}>
              <code>{block.text || " "}</code>
            </pre>
          );
        }
        if (block.kind === "quote") {
          return (
            <blockquote className="md-quote" key={index}>
              {inlineNodes(block.text)}
            </blockquote>
          );
        }
        if (block.kind === "table") {
          return (
            <div className="md-table-wrap" key={index}>
              <table className="md-table">
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.map((cell, cellIndex) =>
                        rowIndex === 0 ? (
                          <th key={cellIndex}>{inlineNodes(cell)}</th>
                        ) : (
                          <td key={cellIndex}>{inlineNodes(cell)}</td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.kind === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return (
            <Tag
              className="md-list"
              key={index}
              start={block.ordered ? Number(block.index) || 1 : undefined}
              style={{ marginLeft: block.depth * 14 }}
            >
              <li>{inlineNodes(block.text)}</li>
            </Tag>
          );
        }
        return (
          <p className="md-paragraph" key={index}>
            {inlineNodes(block.text)}
          </p>
        );
      })}
    </div>
  );
});
