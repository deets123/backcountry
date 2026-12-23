import { describe, expect, it } from "vitest";
import { ATTRIBUTION, BASEMAPS, baseStyle, candidateColor, DAY_COLORS, dayColor } from "./basemaps";

describe("basemaps", () => {
  it("uses only USGS National Map tiles with attribution", () => {
    for (const b of Object.values(BASEMAPS)) {
      expect(b.url).toMatch(/^https:\/\/basemap\.nationalmap\.gov\//);
      expect(b.url).not.toMatch(/openstreetmap/);
    }
    expect(ATTRIBUTION).toMatch(/OpenStreetMap contributors/);
  });
  it("builds a style with one visible raster layer", () => {
    const style = baseStyle("satellite");
    const layers = style.layers as { id: string; layout?: { visibility?: string } }[];
    expect(layers.map((l) => l.id).sort()).toEqual(["base-satellite", "base-topo"]);
    expect(layers.find((l) => l.id === "base-satellite")?.layout?.visibility).toBe("visible");
    expect(layers.find((l) => l.id === "base-topo")?.layout?.visibility).toBe("none");
    const src = (style.sources as Record<string, { maxzoom?: number; attribution?: string }>)["topo"];
    expect(src?.maxzoom).toBe(16);
    expect(src?.attribution).toBe(ATTRIBUTION);
  });
  it("never asks for the layer USGS retired on November 16, 2026", () => {
    expect(JSON.stringify(BASEMAPS)).not.toContain("ImageryTopo");
  });
  it("cycles candidate colors", () => {
    expect(candidateColor(1)).toBe("#d32f2f");
    expect(candidateColor(6)).toBe("#d32f2f");
  });
  it("gives each day its own color and repeats after seven", () => {
    expect(DAY_COLORS).toEqual(["#F5BD16", "#F0703A", "#2F9FD8", "#7A3FB0", "#8FD9C0", "#A81E5E", "#C9C3F2"]);
    expect(dayColor(1)).toBe("#F5BD16");
    expect(dayColor(8)).toBe("#F5BD16");
  });
});
