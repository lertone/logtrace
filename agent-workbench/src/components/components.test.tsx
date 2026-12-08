import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StatCard } from "./StatCard";
import { Toasts } from "./Toasts";

describe("StatCard", () => {
  it("renders value, suffix and footnote", () => {
    render(
      <StatCard
        label="今日活跃"
        value={42}
        suffix="分钟"
        foot={<span>较昨日 +8</span>}
        icon={<span data-testid="icon">i</span>}
      />,
    );
    expect(screen.getByText("今日活跃")).toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("分钟")).toBeInTheDocument();
    expect(screen.getByText("较昨日 +8")).toBeInTheDocument();
    expect(screen.getByTestId("icon")).toBeInTheDocument();
  });
});

describe("Toasts", () => {
  it("closes a toast and runs its action", async () => {
    const onClose = vi.fn();
    const action = vi.fn();
    render(
      <Toasts
        items={[
          { id: 1, kind: "ok", message: "已保存" },
          { id: 2, kind: "info", message: "可撤销", action: { label: "撤销", onClick: action } },
        ]}
        onClose={onClose}
      />,
    );
    expect(screen.getByText("已保存")).toBeInTheDocument();
    await userEvent.click(screen.getByText("撤销"));
    expect(action).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith(2);
    await userEvent.click(screen.getAllByLabelText("关闭")[0]);
    expect(onClose).toHaveBeenCalledWith(1);
  });
});
