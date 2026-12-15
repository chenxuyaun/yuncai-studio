import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "../main";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("海蓝纸船工作台", () => {
  it("启动示例项目、写下一条设定并进入推敲态", async () => {
    render(<App />);

    expect(screen.getByText("海蓝纸船")).toBeTruthy();
    expect(screen.getByText("世界观共创生成器")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("先写下一条设定。")).toBeTruthy(), { timeout: 8000 });
    expect(screen.getByText("我的底稿")).toBeTruthy();
    expect(screen.getByText("参考小说")).toBeTruthy();

    const input = screen.getByLabelText("设定或对话") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "城里所有的钟，都由潮水拨动。" } });
    fireEvent.click(screen.getByRole("button", { name: /检查这条设定/ }));

    await waitFor(() => expect(screen.getByText("推敲这条设定。")).toBeTruthy(), { timeout: 8000 });
    expect(screen.getAllByText(/城里所有的钟/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("矛盾检查").length).toBeGreaterThan(0);
    expect(screen.getAllByText("反例验证").length).toBeGreaterThan(0);
    expect(screen.getAllByText("因果补链").length).toBeGreaterThan(0);
    expect(screen.getAllByText("边界限定").length).toBeGreaterThan(0);
  });
});
