"use client";

// The map behind the Lead Map. Google Maps (satellite, hybrid, Street View) when a browser key is
// set, otherwise the free OpenStreetMap map, so the page always works.
import type { LatLng } from "@grove/core";

export type Box = { s: number; w: number; n: number; e: number };
export type Pin = LatLng & {
  id: string;
  name: string;
  color: string;
  on: boolean;
};

export interface MapEngine {
  kind: "google" | "osm";
  setPins(pins: Pin[], onPick: (id: string) => void): void;
  /** Zooms to fit the pins, never closer than street level. */
  fit(pins: LatLng[]): void;
  flyTo(at: LatLng, minZoom: number): void;
  setMe(at: LatLng | null): void;
  onMove(cb: (box: Box, center: LatLng, zoom: number) => void): void;
  /** While on, a tap on the map reports its spot. Returns a function that turns it off. */
  onTap(cb: (at: LatLng) => void): () => void;
  /** Opens Street View facing the business. False when Google has no imagery nearby. */
  streetView?(at: LatLng): Promise<boolean>;
  destroy(): void;
}

const GOOGLE_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
const GOOGLE_MAP_ID = process.env.NEXT_PUBLIC_GOOGLE_MAP_ID || "DEMO_MAP_ID";

/**
 * Starts the map. If Google rejects the key later (wrong key, billing, site not allowed),
 * `onSwap` gets a fresh OpenStreetMap engine in the same box so the page keeps working.
 */
export function createEngine(
  el: HTMLElement,
  start: { center: LatLng; zoom: number },
  onSwap?: (next: MapEngine) => void,
): Promise<MapEngine> {
  if (!GOOGLE_KEY) return osmEngine(el, start);
  return googleEngine(el, start, GOOGLE_KEY, (view) => {
    console.error(
      "Google Maps rejected the key. Check NEXT_PUBLIC_GOOGLE_MAPS_KEY and its allowed websites. Using the basic map.",
    );
    el.replaceChildren();
    void osmEngine(el, view).then((next) => onSwap?.(next));
  }).catch((e) => {
    console.error("Google Maps failed to load, using the basic map", e);
    el.replaceChildren();
    return osmEngine(el, start);
  });
}

/** Google calls window.gm_authFailure when the key is refused. */
declare global {
  interface Window {
    gm_authFailure?: () => void;
  }
}

function dot(color: string, size: number, ring: number) {
  const d = document.createElement("div");
  d.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;background:${color};border:${ring}px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.45);cursor:pointer;transform:translateY(50%)`;
  return d;
}

async function googleEngine(
  el: HTMLElement,
  start: { center: LatLng; zoom: number },
  key: string,
  onAuthFail: (view: { center: LatLng; zoom: number }) => void,
): Promise<MapEngine> {
  const { setOptions, importLibrary } =
    await import("@googlemaps/js-api-loader");
  setOptions({ key, v: "weekly" });
  const [
    { Map },
    { LatLngBounds },
    { AdvancedMarkerElement },
    { StreetViewService, StreetViewSource },
    { spherical },
  ] = await Promise.all([
    importLibrary("maps"),
    importLibrary("core"),
    importLibrary("marker"),
    importLibrary("streetView"),
    importLibrary("geometry"),
  ]);
  const map = new Map(el, {
    center: start.center,
    zoom: start.zoom,
    mapId: GOOGLE_MAP_ID,
    mapTypeControl: true,
    mapTypeControlOptions: { mapTypeIds: ["roadmap", "hybrid", "satellite"] },
    streetViewControl: true,
    fullscreenControl: true,
    clickableIcons: false,
    gestureHandling: "greedy",
  });
  let failed = false;
  window.gm_authFailure = () => {
    if (failed) return;
    failed = true;
    onAuthFail({
      center: map.getCenter()?.toJSON() ?? start.center,
      zoom: map.getZoom() ?? start.zoom,
    });
  };
  // Marker calls throw once Google has refused the key, so every call is guarded.
  const safe = (fn: () => void) => {
    if (failed) return;
    try {
      fn();
    } catch (e) {
      console.error("Google Maps call failed", e);
    }
  };
  let pins: google.maps.marker.AdvancedMarkerElement[] = [];
  let meMarker: google.maps.marker.AdvancedMarkerElement | null = null;
  const listeners: google.maps.MapsEventListener[] = [];
  const sv = new StreetViewService();

  return {
    kind: "google",
    setPins(list, onPick) {
      safe(() => {
        for (const m of pins) m.map = null;
        pins = list.map((p) => {
          const m = new AdvancedMarkerElement({
            map,
            position: p,
            title: p.name,
            content: dot(p.color, p.on ? 26 : 18, p.on ? 4 : 2),
            zIndex: p.on ? 1000 : undefined,
            gmpClickable: true,
          });
          m.addListener("click", () => onPick(p.id));
          return m;
        });
      });
    },
    fit(list) {
      if (!list.length) return;
      const b = new LatLngBounds();
      for (const p of list) b.extend(p);
      map.fitBounds(b, 40);
      const once = map.addListener("idle", () => {
        once.remove();
        if ((map.getZoom() ?? 0) > 15) map.setZoom(15);
      });
    },
    flyTo(at, minZoom) {
      map.panTo(at);
      if ((map.getZoom() ?? 0) < minZoom) map.setZoom(minZoom);
    },
    setMe(at) {
      safe(() => setMeNow(at));
    },
    onMove(cb) {
      listeners.push(
        map.addListener("idle", () => {
          const b = map.getBounds();
          const c = map.getCenter();
          if (!b || !c) return;
          const ne = b.getNorthEast();
          const sw = b.getSouthWest();
          cb(
            { s: sw.lat(), w: sw.lng(), n: ne.lat(), e: ne.lng() },
            c.toJSON(),
            map.getZoom() ?? 0,
          );
        }),
      );
    },
    onTap(cb) {
      map.setOptions({ draggableCursor: "crosshair" });
      const l = map.addListener(
        "click",
        (e: google.maps.MapMouseEvent) => e.latLng && cb(e.latLng.toJSON()),
      );
      return () => {
        l.remove();
        map.setOptions({ draggableCursor: null });
      };
    },
    async streetView(at) {
      if (failed) return false;
      try {
        const { data } = await sv.getPanorama({
          location: at,
          radius: 60,
          sources: [StreetViewSource.OUTDOOR],
        });
        const pano = data.location?.latLng;
        if (!pano || !data.location?.pano) return false;
        const view = map.getStreetView();
        view.setPano(data.location.pano);
        view.setPov({ heading: spherical.computeHeading(pano, at), pitch: 5 });
        view.setVisible(true);
        return true;
      } catch {
        return false;
      }
    },
    destroy() {
      failed = true;
      if (window.gm_authFailure) window.gm_authFailure = undefined;
      for (const l of listeners) l.remove();
      try {
        for (const m of pins) m.map = null;
        if (meMarker) meMarker.map = null;
      } catch {
        // Google already tore the map down.
      }
    },
  };

  function setMeNow(at: LatLng | null) {
    if (!at) {
      if (meMarker) meMarker.map = null;
      meMarker = null;
      return;
    }
    if (!meMarker)
      meMarker = new AdvancedMarkerElement({
        map,
        title: "You",
        content: dot("#2F80ED", 16, 3),
        zIndex: 2000,
      });
    meMarker.position = at;
  }
}

async function osmEngine(
  el: HTMLElement,
  start: { center: LatLng; zoom: number },
): Promise<MapEngine> {
  const L = (await import("leaflet")).default;
  const map = L.map(el, { zoomControl: true, preferCanvas: true }).setView(
    [start.center.lat, start.center.lng],
    start.zoom,
  );
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  const pinLayer = L.layerGroup().addTo(map);
  const meLayer = L.layerGroup().addTo(map);
  return {
    kind: "osm",
    setPins(list, onPick) {
      pinLayer.clearLayers();
      for (const p of list) {
        L.circleMarker([p.lat, p.lng], {
          radius: p.on ? 13 : 9,
          color: "#ffffff",
          weight: p.on ? 4 : 2,
          fillColor: p.color,
          fillOpacity: 1,
          bubblingMouseEvents: false,
        })
          .bindTooltip(p.name, { direction: "top", offset: [0, -8] })
          .on("click", () => onPick(p.id))
          .addTo(pinLayer);
      }
    },
    fit(list) {
      if (list.length)
        map.fitBounds(L.latLngBounds(list.map((p) => [p.lat, p.lng])), {
          padding: [40, 40],
          maxZoom: 15,
        });
    },
    flyTo(at, minZoom) {
      map.flyTo([at.lat, at.lng], Math.max(map.getZoom(), minZoom), {
        duration: 0.6,
      });
    },
    setMe(at) {
      meLayer.clearLayers();
      if (at)
        L.circleMarker([at.lat, at.lng], {
          radius: 8,
          color: "#ffffff",
          weight: 3,
          fillColor: "#2F80ED",
          fillOpacity: 1,
        })
          .bindTooltip("You")
          .addTo(meLayer);
    },
    onMove(cb) {
      const fire = () => {
        const b = map.getBounds();
        const c = map.getCenter();
        cb(
          { s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() },
          { lat: c.lat, lng: c.lng },
          map.getZoom(),
        );
      };
      map.on("moveend", fire);
      fire();
    },
    onTap(cb) {
      const box = map.getContainer();
      box.style.cursor = "crosshair";
      const h = (e: { latlng: { lat: number; lng: number } }) =>
        cb({ lat: e.latlng.lat, lng: e.latlng.lng });
      map.on("click", h);
      return () => {
        map.off("click", h);
        box.style.cursor = "";
      };
    },
    destroy() {
      map.remove();
    },
  };
}
