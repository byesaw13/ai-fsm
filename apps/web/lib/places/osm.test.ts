import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetNominatimThrottle,
  formatStreetAddress,
  geocodeProperty,
  parseGeocodeHit,
  pickNearestBusiness,
  reverseLookup,
  stopPlaceLabel,
} from "./osm";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const noSleep = async () => {};

beforeEach(() => _resetNominatimThrottle());

describe("parseGeocodeHit", () => {
  it("accepts a house-level hit", () => {
    expect(parseGeocodeHit([{ lat: "42.99", lon: "-71.46", address: { house_number: "42", road: "Maple Street" } }]))
      .toEqual({ latitude: 42.99, longitude: -71.46 });
  });
  it("rejects street- or town-level hits, which can be miles off", () => {
    expect(parseGeocodeHit([{ lat: "42.99", lon: "-71.46", address: { road: "Maple Street" } }])).toBeNull();
    expect(parseGeocodeHit([])).toBeNull();
    expect(parseGeocodeHit(null)).toBeNull();
  });
});

describe("geocodeProperty", () => {
  it("tries a structured search, then free text", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json([{ lat: "43.1", lon: "-71.2", address: { house_number: "12" } }]));
    const point = await geocodeProperty(
      { address: "12 Elm St", city: "Derry", state: "NH", zip: "03038" },
      { fetchImpl: f as unknown as typeof fetch, sleep: noSleep },
    );
    expect(point).toEqual({ latitude: 43.1, longitude: -71.2 });
    const first = new URL(f.mock.calls[0][0] as string);
    expect(first.pathname).toBe("/search");
    expect(first.searchParams.get("street")).toBe("12 Elm St");
    expect(first.searchParams.get("postalcode")).toBe("03038");
    const second = new URL(f.mock.calls[1][0] as string);
    expect(second.searchParams.get("q")).toBe("12 Elm St, Derry, NH");
    const init = f.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)["User-Agent"]).toMatch(/DovetailsFSM/);
  });

  it("throws when the service is down so the caller marks nothing", async () => {
    const f = vi.fn().mockResolvedValue(json({}, 429));
    await expect(
      geocodeProperty({ address: "12 Elm St" }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep }),
    ).rejects.toThrow(/429/);
  });

  it("waits at least a second between Nominatim requests", async () => {
    const sleep = vi.fn(async () => {});
    const f = vi.fn(async () => json([]));
    await geocodeProperty({ address: "12 Elm St" }, { fetchImpl: f as unknown as typeof fetch, sleep });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect((sleep.mock.calls[0] as unknown as [number])[0]).toBeGreaterThan(1000);
  });
});

describe("formatStreetAddress", () => {
  it("puts the street first, then the town", () => {
    expect(formatStreetAddress({ house_number: "1000", road: "South Willow Street", city: "Manchester", state: "New Hampshire" }))
      .toBe("1000 South Willow Street, Manchester");
    expect(formatStreetAddress({ road: "Route 101", village: "Bedford" })).toBe("Route 101, Bedford");
    expect(formatStreetAddress(undefined)).toBeNull();
  });
});

describe("pickNearestBusiness", () => {
  const stop = { latitude: 42.9500, longitude: -71.4300 };
  it("picks the nearest named business inside the radius", () => {
    expect(
      pickNearestBusiness(stop, [
        { lat: 42.9506, lon: -71.4300, tags: { name: "Far Cafe", amenity: "cafe" } },
        { center: { lat: 42.9503, lon: -71.4300 }, tags: { name: "The Home Depot", shop: "doityourself" } },
        { lat: 42.9600, lon: -71.4300, tags: { name: "Too Far", shop: "hardware" } },
        { lat: 42.9500, lon: -71.4300, tags: { amenity: "fuel" } },
      ]),
    ).toBe("The Home Depot");
  });
  it("returns null when nothing named is close", () => {
    expect(pickNearestBusiness(stop, [{ lat: 42.97, lon: -71.43, tags: { name: "X", shop: "y" } }])).toBeNull();
  });
});

describe("reverseLookup", () => {
  it("uses the business Nominatim lands on", async () => {
    const f = vi.fn().mockResolvedValueOnce(
      json({ name: "Lowe's", category: "shop", type: "doityourself", address: { house_number: "5", road: "Main St", town: "Hooksett" } }),
    );
    const place = await reverseLookup({ latitude: 43, longitude: -71.4 }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep });
    expect(place).toEqual({ address: "5 Main St, Hooksett", businessName: "Lowe's" });
    expect(f).toHaveBeenCalledTimes(1);
    expect(stopPlaceLabel(place)).toBe("Lowe's, 5 Main St, Hooksett");
  });

  it("asks Overpass for a shop nearby when the pin is in a parking lot", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json({ name: "", category: "amenity", type: "parking", address: { road: "S Willow St", city: "Manchester" } }))
      .mockResolvedValueOnce(json({ elements: [{ lat: 43.0003, lon: -71.4, tags: { name: "The Home Depot", shop: "doityourself" } }] }));
    const place = await reverseLookup({ latitude: 43, longitude: -71.4 }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep });
    expect(place).toEqual({ address: "S Willow St, Manchester", businessName: "The Home Depot" });
    expect(f.mock.calls[1][0]).toMatch(/overpass/);
  });

  it("keeps the address when Overpass fails", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json({ address: { house_number: "42", road: "Maple Street", city: "Manchester" } }))
      .mockRejectedValueOnce(new Error("timeout"));
    const place = await reverseLookup({ latitude: 43, longitude: -71.4 }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep });
    expect(place).toEqual({ address: "42 Maple Street, Manchester", businessName: null });
    expect(stopPlaceLabel(place)).toBe("42 Maple Street, Manchester");
  });
});
