import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindTrailPicker, setPicked, trailChoices, trailPicker } from "./trailpicker";

const NAMES = ["Red Creek Trail", "Big Stonecoal Trail", "Upper Red Creek Trail", "Boar's Nest Trail", "Dobbin <b>Grade</b>"];
let root: HTMLElement, changed: ReturnType<typeof vi.fn>, names: string[];
const draw = (chosen: string[] = []) => { root = document.createElement("div"); document.body.replaceChildren(root); root.innerHTML = trailPicker({ id: "mustVisit", label: "Trails to include", chosen }); changed = vi.fn(); bindTrailPicker(root, "mustVisit", () => trailChoices(names), changed); };
beforeEach(() => { names = NAMES; draw(); });
const input = () => root.querySelector<HTMLInputElement>("input")!;
const type = (v: string) => { input().value = v; input().dispatchEvent(new Event("input", { bubbles: true })); };
const offers = () => [...root.querySelectorAll<HTMLElement>("[data-pick]")].map((b) => b.dataset.pick), tags = () => [...root.querySelectorAll<HTMLElement>("[data-unpick]")].map((b) => b.dataset.unpick);
const key = (k: string) => { const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }); input().dispatchEvent(e); return e; };

describe("picking trails", () => {
  it("offers this area's trails as you type, those that start with it first, and adds the one tapped", () => {
    expect(offers()).toEqual([]); type("red cr"); expect(offers()).toEqual(["Red Creek Trail", "Upper Red Creek Trail"]);
    root.querySelector<HTMLElement>("[data-pick]")!.click(); expect(changed).toHaveBeenCalledWith(["Red Creek Trail"]); expect(tags()).toEqual(["Red Creek Trail"]); expect(input().value).toBe(""); expect(offers()).toEqual([]);
    type("red cr"); expect(offers()).toEqual(["Upper Red Creek Trail"]);  // not one that's already there
  });
  it("a tag is removed with a tap, and says what the tap does", () => {
    draw(["Red Creek Trail", "Boar's Nest Trail"]); expect(root.querySelector("[data-unpick]")!.getAttribute("aria-label")).toBe("Remove Red Creek Trail"); root.querySelector<HTMLElement>("[data-unpick]")!.click(); expect(changed).toHaveBeenCalledWith(["Boar's Nest Trail"]); expect(tags()).toEqual(["Boar's Nest Trail"]);
  });
  it("a name that isn't here is never added, and says so", () => {
    type("Nowhere"); expect(offers()).toEqual([]); expect(root.textContent).toContain("No trail here is called “Nowhere”."); expect(key("Enter").defaultPrevented).toBe(true); expect(changed).not.toHaveBeenCalled();
  });
  it("Enter takes a name typed in full, or the only one left", () => { type("big stonecoal trail"); key("Enter"); expect(changed).toHaveBeenLastCalledWith(["Big Stonecoal Trail"]); type("red"); key("Enter"); expect(changed).toHaveBeenCalledTimes(1); type("upper"); key("Enter"); expect(changed).toHaveBeenLastCalledWith(["Big Stonecoal Trail", "Upper Red Creek Trail"]); });
  it("a name typed in full counts without a tap when they leave the box; a tap on another isn't taken over", () => {
    const leave = () => input().dispatchEvent(new Event("change", { bubbles: true })); type("RED creek trail"); leave(); expect(changed).toHaveBeenLastCalledWith(["Red Creek Trail"]); expect(input().value).toBe(""); type("big sto"); leave(); expect(changed).toHaveBeenCalledTimes(1); expect(input().value).toBe("big sto");
    draw(); type("red creek trail"); const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true }); root.querySelector("[data-pick]")!.dispatchEvent(down); expect(down.defaultPrevented).toBe(true);  // the box keeps the focus, so the tap decides
  });
  it("names are only text, long lists are cut, and before they've loaded it says so", () => {
    type("dobbin"); expect(root.querySelector("b")).toBeNull(); expect(root.textContent).toContain("Dobbin <b>Grade</b>"); names = Array.from({ length: 50 }, (_, i) => `Trail ${i}`); type("trail"); expect(offers()).toHaveLength(8);
    names = []; type("red"); expect(root.textContent).toContain("This area's trails are still loading.");
  });
  it("a tag whose name comes later gets it, and keeps the focus", () => {
    draw(["123456789"]); root.querySelector<HTMLElement>("[data-unpick]")!.focus(); setPicked(root, "mustVisit", ["123456789"], () => "Bear Rocks Trailhead");
    const tag = root.querySelector<HTMLElement>("[data-unpick]")!; expect(tag.textContent).toBe("Bear Rocks Trailhead×"); expect(tag.getAttribute("aria-label")).toBe("Remove Bear Rocks Trailhead"); expect(document.activeElement).toBe(tag);
  });
  it("can be set from outside without losing what's being typed", () => { type("big"); setPicked(root, "mustVisit", ["Red Creek Trail"]); expect(tags()).toEqual(["Red Creek Trail"]); expect(input().value).toBe("big"); type("red"); expect(offers()).toEqual(["Upper Red Creek Trail"]); });
});
