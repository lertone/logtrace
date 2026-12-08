import { describe, expect, it } from "vitest";
import {
  decisionMeta,
  fmtDuration,
  fmtTokens,
  kindMeta,
  projectLabel,
  shortPath,
  timeAgo,
} from "./format";

describe("format helpers", () => {
  it("formats durations in minutes, hours and days", () => {
    expect(fmtDuration(0)).toBe("—");
    expect(fmtDuration(-5)).toBe("—");
    expect(fmtDuration(42)).toBe("42 分钟");
    expect(fmtDuration(90)).toBe("1.5 小时");
    expect(fmtDuration(60 * 48)).toBe("2.0 天");
  });

  it("formats token counts compactly", () => {
    expect(fmtTokens(0)).toBe("—");
    expect(fmtTokens(999)).toBe("999");
    expect(fmtTokens(1500)).toBe("1.5k");
    expect(fmtTokens(25_000)).toBe("25k");
    expect(fmtTokens(3_400_000)).toBe("3.40M");
  });

  it("describes relative timestamps", () => {
    expect(timeAgo("")).toBe("—");
    expect(timeAgo("not-a-date")).toBe("not-a-date");
    expect(timeAgo(new Date().toISOString())).toBe("刚刚");
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    expect(timeAgo(twoHoursAgo)).toBe("2 小时前");
  });

  it("prefers the project alias and falls back to the name", () => {
    const projects = [{ name: "logtrace", alias: "Log Trace" }, { name: "other" }];
    expect(projectLabel(projects, "logtrace")).toBe("Log Trace");
    expect(projectLabel(projects, "other")).toBe("other");
    expect(projectLabel(projects, "missing")).toBe("missing");
    expect(projectLabel(projects, "")).toBe("");
  });

  it("shortens long paths from the left", () => {
    const home = "C:\\Users\\HP\\Desktop\\Log Trace\\agent-workbench";
    expect(shortPath(home)).toBe("~\\Desktop\\Log Trace\\agent-workbench");
    expect(shortPath("C:\\a\\b\\c", 4)).toBe("…b\\c");
  });

  it("maps ledger kinds and decisions to readable labels", () => {
    expect(kindMeta("security_event")).toEqual({ label: "安全事件", tone: "danger" });
    expect(kindMeta("unknown-kind").tone).toBe("muted");
    expect(decisionMeta("block").tone).toBe("danger");
    expect(decisionMeta("auto").label).toBe("自动放行");
  });
});
