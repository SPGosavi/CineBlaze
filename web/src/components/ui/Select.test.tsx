import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Select from "./Select";

const OPTIONS = [
  { value: "", label: "Any language" },
  { value: "en", label: "English" },
  { value: "hi", label: "Hindi" },
  { value: "ja", label: "Japanese" },
];

function Harness({ onChange = vi.fn() }: { onChange?: (v: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <>
      <span id="lang-label">Language</span>
      <Select
        labelledBy="lang-label"
        value={value}
        options={OPTIONS}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    </>
  );
}

describe("Select", () => {
  it("opens on click and picks an option", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    const button = screen.getByRole("button", {
      name: /language any language/i,
    });
    await userEvent.click(button);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("option", { name: "Hindi" }));
    expect(onChange).toHaveBeenCalledWith("hi");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(button).toHaveTextContent("Hindi");
    expect(button).toHaveFocus();
  });

  it("supports arrows, type-to-jump, Enter and Escape", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const button = screen.getByRole("button");

    button.focus();
    await userEvent.keyboard("{ArrowDown}");
    const listbox = screen.getByRole("listbox");
    expect(listbox).toHaveAttribute(
      "aria-activedescendant",
      expect.stringMatching(/-0$/)
    );

    await userEvent.keyboard("{ArrowDown}");
    expect(listbox.getAttribute("aria-activedescendant")).toMatch(/-1$/);

    await userEvent.keyboard("j");
    expect(listbox.getAttribute("aria-activedescendant")).toMatch(/-3$/);

    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("ja");

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("marks the current value as selected and closes on outside click", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("button"));
    expect(
      screen.getByRole("option", { name: "Any language" })
    ).toHaveAttribute("aria-selected", "true");

    await userEvent.click(document.body);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
