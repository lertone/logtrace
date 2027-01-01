import { memo, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from './Text';
import { useApp } from '../lib/store';
import type { Palette } from '../lib/theme';

/** 去掉终端 ANSI 控制序列，避免出现乱码方块。 */
export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; text: string; lang: string }
  | { kind: 'list'; ordered: boolean; index: string; text: string; depth: number }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'divider' }
  | { kind: 'paragraph'; text: string };

function parseTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

function isTableDivider(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function parseBlocks(source: string): Block[] {
  const lines = source.split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let code: string[] | null = null;
  let codeLang = '';
  let table: string[][] | null = null;

  const flushParagraph = () => {
    const text = paragraph.join('\n').trim();
    if (text) blocks.push({ kind: 'paragraph', text });
    paragraph = [];
  };

  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((cells) => !isTableDivider(cells));
    if (rows.length) blocks.push({ kind: 'table', rows });
    table = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const fence = line.match(/^\s*```(.*)$/);
    if (fence) {
      if (code) {
        blocks.push({ kind: 'code', text: code.join('\n').trimEnd(), lang: codeLang });
        code = null;
        codeLang = '';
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
    const tableCells = parseTableRow(line);
    if (tableCells) {
      flushParagraph();
      if (!table) table = [];
      table.push(tableCells);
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
      blocks.push({
        kind: 'heading',
        level: heading[1].length,
        text: heading[2].trim(),
      });
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushParagraph();
      blocks.push({ kind: 'divider' });
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      blocks.push({ kind: 'quote', text: quote[1].trim() });
      continue;
    }
    const list = line.match(/^(\s*)([-*+•]|\d+[.)])\s+(.*)$/);
    if (list) {
      flushParagraph();
      const ordered = /\d/.test(list[2]);
      blocks.push({
        kind: 'list',
        ordered,
        index: ordered ? list[2].replace(/[.)]$/, '') : '',
        text: list[3].trim(),
        depth: Math.min(3, Math.floor(list[1].length / 2)),
      });
      continue;
    }
    paragraph.push(line);
  }
  if (code) blocks.push({ kind: 'code', text: code.join('\n').trimEnd(), lang: codeLang });
  flushTable();
  flushParagraph();
  return blocks;
}

/** 行内样式：**粗体**、`代码`、*斜体*。 */
function inlineNodes(
  text: string,
  color: string,
  size: number,
  palette: Palette,
): ReactNode[] {
  const pieces = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g);
  return pieces.map((piece, index) => {
    if (!piece) return null;
    if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) {
      return (
        <Text key={index} style={{ color, fontSize: size, fontWeight: '700' }}>
          {piece.slice(2, -2)}
        </Text>
      );
    }
    if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) {
      return (
        <Text
          key={index}
          style={{
            color: palette.warn,
            fontSize: Math.max(10, size - 1.5),
            backgroundColor: palette.surface3,
            paddingHorizontal: 3,
            borderRadius: 3,
          }}
        >
          {piece.slice(1, -1)}
        </Text>
      );
    }
    if (piece.startsWith('*') && piece.endsWith('*') && piece.length > 2) {
      return (
        <Text key={index} style={{ color, fontSize: size, fontStyle: 'italic' }}>
          {piece.slice(1, -1)}
        </Text>
      );
    }
    return (
      <Text key={index} style={{ color, fontSize: size }}>
        {piece}
      </Text>
    );
  });
}

/**
 * 轻量 Markdown 渲染：标题、列表、引用、代码块、粗体/行内代码。
 * 连续的文字块（标题/段落/列表/引用）合并进同一个可选中的 Text 树，
 * 这样手机上长按拖选可以跨段复制，而不是只能选到单独一段。
 */
export const Markdown = memo(function Markdown({
  text,
  color,
  live = false,
  budget = 600,
  selectable = true,
}: {
  text: string;
  color: string;
  /** 流式输出只看尾部最新内容。 */
  live?: boolean;
  /** 未展开时最多渲染多少字符正文。 */
  budget?: number;
  selectable?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { palette } = useApp();
  const clean = stripAnsi(text);
  const blocks = parseBlocks(clean);

  let used = 0;
  let folded = false;
  const visible: Block[] = [];
  for (const block of blocks) {
    if (
      block.kind === 'code' ||
      block.kind === 'heading' ||
      block.kind === 'divider' ||
      block.kind === 'table'
    ) {
      visible.push(block);
      continue;
    }
    if (block.kind === 'list' || block.kind === 'quote' || block.kind === 'paragraph') {
      if (!expanded && used >= budget) {
        folded = true;
        break;
      }
      visible.push(block);
      used += block.text.length;
    }
  }
  if (expanded && live) {
    // 展开时流式内容仍然从尾部开始展示，避免历史太长。
    const tail = blocks.slice(-12);
    visible.length = 0;
    visible.push(...tail);
  }

  const groups: ReactNode[] = [];
  let run: Block[] = [];
  let runKey = 0;
  const flushRun = () => {
    if (run.length === 0) return;
    const key = `run-${runKey++}`;
    const blocksInRun = run;
    run = [];
    groups.push(
      <Text
        key={key}
        selectable={selectable}
        style={{ color, fontSize: 13, lineHeight: 20 }}
      >
        {blocksInRun.map((block, i) => {
          const sep = i > 0 ? '\n\n' : '';
          if (block.kind === 'heading') {
            const size = block.level === 1 ? 19 : block.level === 2 ? 16.5 : 14.5;
            return (
              <Text
                key={i}
                style={{
                  color,
                  fontSize: size,
                  fontWeight: '800',
                  lineHeight: size * 1.35,
                }}
              >
                {sep}
                {block.text}
              </Text>
            );
          }
          if (block.kind === 'list') {
            return (
              <Text key={i}>
                {sep}
                {'   '.repeat(block.depth)}
                <Text style={{ color: palette.faint }}>
                  {block.ordered ? `${block.index}. ` : '• '}
                </Text>
                {inlineNodes(block.text, color, 13, palette)}
              </Text>
            );
          }
          if (block.kind === 'quote') {
            return (
              <Text key={i} style={{ color: palette.muted }}>
                {sep}│ {inlineNodes(block.text, palette.muted, 12.5, palette)}
              </Text>
            );
          }
          if (block.kind === 'paragraph') {
            return (
              <Text key={i}>
                {sep}
                {inlineNodes(block.text, color, 13, palette)}
              </Text>
            );
          }
          return null;
        })}
      </Text>,
    );
  };

  visible.forEach((block, index) => {
    if (
      block.kind === 'heading' ||
      block.kind === 'paragraph' ||
      block.kind === 'list' ||
      block.kind === 'quote'
    ) {
      run.push(block);
      return;
    }
    flushRun();
    if (block.kind === 'table') {
      groups.push(
        <View
          key={`b-${index}`}
          style={{
            borderWidth: 1,
            borderColor: palette.border,
            borderRadius: 8,
            overflow: 'hidden',
          }}
        >
          {block.rows.map((row, rowIndex) => (
            <View
              key={rowIndex}
              style={{
                flexDirection: 'row',
                borderTopWidth: rowIndex === 0 ? 0 : StyleSheet.hairlineWidth,
                borderTopColor: palette.border,
                backgroundColor: rowIndex === 0 ? palette.surface3 : 'transparent',
              }}
            >
              {row.map((cell, cellIndex) => (
                <Text
                  key={cellIndex}
                  selectable={selectable}
                  style={{
                    flex: 1,
                    paddingHorizontal: 7,
                    paddingVertical: 5,
                    color,
                    fontSize: 11.5,
                    lineHeight: 16,
                    fontWeight: rowIndex === 0 ? '700' : '400',
                  }}
                >
                  {inlineNodes(cell, color, 11.5, palette)}
                </Text>
              ))}
            </View>
          );
        }
        if (block.kind === 'list') {
          return (
            <View
              key={index}
              style={{
                flexDirection: 'row',
                gap: 6,
                paddingLeft: 2 + block.depth * 14,
              }}
            >
              <Text selectable={selectable} style={{ color: palette.faint, fontSize: 12.5, lineHeight: 19 }}>
                {block.ordered ? `${block.index}.` : '•'}
              </Text>
              <Text selectable={selectable} style={{ flex: 1, color, fontSize: 13, lineHeight: 20 }}>
                {inlineNodes(block.text, color, 13, palette)}
              </Text>
            </View>
          );
        }
        return (
          <Text key={index} selectable={selectable} style={{ color, fontSize: 13, lineHeight: 20 }}>
            {inlineNodes(block.text, color, 13, palette)}
          </Text>
        );
      })}
      {!expanded && (clean.length > budget || folded) ? (
        <Text
          onPress={() => setExpanded(true)}
          style={{ color: palette.accent, fontSize: 11.5, fontWeight: '600' }}
        >
          展开全文（{clean.length} 字）
        </Text>
      ) : null}
    </View>
  );
});

const stylesCode = {
  color: '#d7dad9',
  fontSize: 11.5,
  lineHeight: 17,
  backgroundColor: '#0b0c0d',
  borderWidth: 1,
  borderColor: 'rgba(255,255,255,0.08)',
  borderRadius: 8,
  padding: 9,
  fontFamily: 'monospace' as const,
};
