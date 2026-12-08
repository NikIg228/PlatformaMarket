import { afterEach, expect, it, vi } from "vitest";
vi.mock("../workspaces/workspace", () => ({ Workspace: "workspace" }));
import { ClinicEntry } from "./clinic-entry";
afterEach(() => vi.unstubAllGlobals());
it.each(["personal", "switching", "organization"])("ignores legacy purchase mode %s", mode => {
  const getItem = vi.fn(() => mode), setItem = vi.fn();
  vi.stubGlobal("window", { sessionStorage: { getItem, setItem } });
  const result = ClinicEntry({ children: "content" });
  expect(result.props).toEqual({ role: "clinic", children: "content" });
  expect(getItem).not.toHaveBeenCalled(); expect(setItem).not.toHaveBeenCalled();
});
