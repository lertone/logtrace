import claudecode from "../assets/agent-icons/claudecode.svg?raw";
import googlegemini from "../assets/agent-icons/googlegemini.svg?raw";
import cursor from "../assets/agent-icons/cursor.svg?raw";
import windsurf from "../assets/agent-icons/windsurf.svg?raw";
import cline from "../assets/agent-icons/cline.svg?raw";
import githubcopilot from "../assets/agent-icons/githubcopilot.svg?raw";
import opencode from "../assets/agent-icons/opencode.svg?raw";
import amp from "../assets/agent-icons/amp.svg?raw";
import jetbrains from "../assets/agent-icons/jetbrains.svg?raw";
import warp from "../assets/agent-icons/warp.svg?raw";
import zedindustries from "../assets/agent-icons/zedindustries.svg?raw";
import trae from "../assets/agent-icons/trae.svg?raw";
import qwen from "../assets/agent-icons/qwen.svg?raw";
import alibabacloud from "../assets/agent-icons/alibabacloud.svg?raw";
import baidu from "../assets/agent-icons/baidu.svg?raw";
import tencenthy from "../assets/agent-icons/tencenthy.svg?raw";
import kimi from "../assets/agent-icons/kimi.svg?raw";
import minimax from "../assets/agent-icons/minimax.svg?raw";
import xiaomi from "../assets/agent-icons/xiaomi.svg?raw";
import deepseek from "../assets/agent-icons/deepseek.svg?raw";
import huawei from "../assets/agent-icons/huawei.svg?raw";
import bytedance from "../assets/agent-icons/bytedance.svg?raw";
import mistralai from "../assets/agent-icons/mistralai.svg?raw";
import openai from "../assets/agent-icons/openai.svg?raw";
import unity from "../assets/agent-icons/unity.svg?raw";
import zcode from "../assets/agent-icons/zcode.svg?raw";

interface Logo {
  svg: string;
  color: string;
}

const LOGOS: Record<string, Logo> = {
  "claude-code": { svg: claudecode, color: "#D97757" },
  "gemini-cli": { svg: googlegemini, color: "#8E75F5" },
  cursor: { svg: cursor, color: "#E8ECF3" },
  windsurf: { svg: windsurf, color: "#0EA5E9" },
  cline: { svg: cline, color: "#00A67E" },
  "copilot-cli": { svg: githubcopilot, color: "#E8ECF3" },
  opencode: { svg: opencode, color: "#E8ECF3" },
  amp: { svg: amp, color: "#F34E3F" },
  junie: { svg: jetbrains, color: "#E8ECF3" },
  warp: { svg: warp, color: "#01A4FF" },
  zed: { svg: zedindustries, color: "#4C8DFF" },
  trae: { svg: trae, color: "#2FE3A4" },
  "qwen-code": { svg: qwen, color: "#6A5CFF" },
  "tongyi-lingma": { svg: alibabacloud, color: "#FF8A00" },
  comate: { svg: baidu, color: "#4066FF" },
  codebuddy: { svg: tencenthy, color: "#2F8BFF" },
  "kimi-cli": { svg: kimi, color: "#C084FC" },
  "minimax-code": { svg: minimax, color: "#FF5C8A" },
  "mimo-code": { svg: xiaomi, color: "#FF6900" },
  "deepseek-cli": { svg: deepseek, color: "#5B7BFF" },
  "deveco-code": { svg: huawei, color: "#FF4D6D" },
  "marscode": { svg: bytedance, color: "#5B8CFF" },
  "mistral-vibe": { svg: mistralai, color: "#FF7A3D" },
  antigravity: { svg: googlegemini, color: "#8E75F5" },
  codex: { svg: openai, color: "#E8ECF3" },
  zcode: { svg: zcode, color: "#F59E0B" },
  "trae-cn": { svg: trae, color: "#2FE3A4" },
  "workbuddy": { svg: tencenthy, color: "#2F8BFF" },
  "workbuddy-ai": { svg: tencenthy, color: "#2F8BFF" },
  "doubao": { svg: bytedance, color: "#5B8CFF" },
  qoder: { svg: alibabacloud, color: "#FF8A00" },
  "qoder-cn": { svg: alibabacloud, color: "#FF8A00" },
  iflow: { svg: alibabacloud, color: "#FF8A00" },
  tuanjie: { svg: unity, color: "#E8ECF3" },
};

const PALETTE = [
  "#6EA8FE",
  "#8B7CFF",
  "#3DDC97",
  "#F2B45C",
  "#59C2D6",
  "#B18CFF",
  "#FF8A65",
  "#4ADE80",
];

function initials(name: string): string {
  const clean = name.replace(/[·•()（）]/g, " ").trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  const chars = Array.from(clean.replace(/\s/g, ""));
  return chars.slice(0, 2).join("").toUpperCase() || "AI";
}

function colorFor(id: string): string {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  return PALETTE[hash % PALETTE.length];
}

export function AgentIcon({
  id,
  name,
  size = 30,
}: {
  id: string;
  name: string;
  size?: number;
}) {
  const logo = LOGOS[id];
  if (logo) {
    return (
      <span
        className="agent-avatar has-logo"
        style={{ width: size, height: size, color: logo.color }}
        dangerouslySetInnerHTML={{ __html: logo.svg }}
        aria-hidden
      />
    );
  }
  const color = colorFor(id);
  return (
    <span
      className="agent-avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.34)),
        color,
        background: `linear-gradient(140deg, ${color}26, ${color}0d)`,
        borderColor: `${color}40`,
      }}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}
