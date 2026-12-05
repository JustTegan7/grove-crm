"use client";

import "leaflet/dist/leaflet.css";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CircleMarker, LayerGroup, Map as LMap } from "leaflet";
import { Alert, Anchor, Badge, Button, Chip, CloseButton, Group, Loader, Paper, ScrollArea, Select, Stack, Text, Title, UnstyledButton } from "@mantine/core";
import { directionsHref, distanceMiles, formatMiles, mapSearchHref, type LatLng } from "@grove/core";
import { logActivityAction, moveStageAction } from "../../app/(app)/actions";
import { geocodePendingAction } from "../../app/(app)/map/actions";
import { IconPhone } from "./Icons";
import { useAct } from "./useAct";

type Point = {
  id: string;
  name: string;
  niche: string | null;
  contactName: string | null;
  contactRole: string | null;
  phone: string | null;
  address: string;
  stageId: string;
  ownerId: string;
  lastActivityOn: string | null;
  lat: number;
  lng: number;
};
type Data = { points: Point[]; pending: number; notFound: number; noAddress: number; missing: { id: string; name: string; address: string }[] };
type Stage = { id: string; label: string; color: string };
type Member = { id: string; name: string };

const LIST_MAX = 60;

export function LeadMap({ data, stages, members, meId, canSeeAll }: { data: Data; stages: Stage[]; members: Member[]; meId: string; canSeeAll: boolean }) {
  const router = useRouter();
  const { act, pending: acting } = useAct();
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LMap | null>(null);
  const pinsRef = useRef<LayerGroup | null>(null);
  const meRef = useRef<LayerGroup | null>(null);
  const LRef = useRef<typeof import("leaflet") | null>(null);
  const fitted = useRef(false);
  const [ready, setReady] = useState(false);

  const [shown, setShown] = useState<string[]>(stages.map((s) => s.id));
  const [owner, setOwner] = useState<string>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [me, setMe] = useState<LatLng | null>(null);
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState("");
  const [placing, setPlacing] = useState(data.pending > 0);
  const [placeError, setPlaceError] = useState("");

  const stageOf = useMemo(() => new Map(stages.map((s) => [s.id, s])), [stages]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const p of data.points) if (owner === "all" || p.ownerId === owner) c.set(p.stageId, (c.get(p.stageId) ?? 0) + 1);
    return c;
  }, [data.points, owner]);

  const visible = useMemo(
    () => data.points.filter((p) => shown.includes(p.stageId) && (owner === "all" || p.ownerId === owner)),
    [data.points, shown, owner],
  );
  const listed = useMemo(() => {
    const withDist = visible.map((p) => ({ ...p, miles: me ? distanceMiles(me, p) : null }));
    withDist.sort((a, b) => (a.miles != null && b.miles != null ? a.miles - b.miles : a.name.localeCompare(b.name)));
    return withDist;
  }, [visible, me]);
  const selected = data.points.find((p) => p.id === selectedId) ?? null;

  // Start the map once, in the browser only.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !boxRef.current || mapRef.current) return;
      LRef.current = L;
      const map = L.map(boxRef.current, { zoomControl: true, preferCanvas: true }).setView([39.5, -98.35], 4);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      pinsRef.current = L.layerGroup().addTo(map);
      meRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;
      setReady(true);
    })();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  // Draw the pins whenever the filters, data or selection change.
  useEffect(() => {
    const L = LRef.current;
    const map = mapRef.current;
    const layer = pinsRef.current;
    if (!ready || !L || !map || !layer) return;
    layer.clearLayers();
    const markers: CircleMarker[] = [];
    for (const p of visible) {
      const on = p.id === selectedId;
      const m = L.circleMarker([p.lat, p.lng], {
        radius: on ? 13 : 9,
        color: "#ffffff",
        weight: on ? 4 : 2,
        fillColor: stageOf.get(p.stageId)?.color ?? "#888888",
        fillOpacity: 1,
      });
      m.bindTooltip(p.name, { direction: "top", offset: [0, -8] });
      m.on("click", () => setSelectedId(p.id));
      m.addTo(layer);
      markers.push(m);
    }
    if (!fitted.current && markers.length) {
      fitted.current = true;
      map.fitBounds(L.featureGroup(markers).getBounds(), { padding: [40, 40], maxZoom: 15 });
    }
  }, [ready, visible, selectedId, stageOf]);

  // Your location as a blue dot.
  useEffect(() => {
    const L = LRef.current;
    const layer = meRef.current;
    if (!ready || !L || !layer) return;
    layer.clearLayers();
    if (me) L.circleMarker([me.lat, me.lng], { radius: 8, color: "#ffffff", weight: 3, fillColor: "#2F80ED", fillOpacity: 1 }).bindTooltip("You").addTo(layer);
  }, [ready, me]);

  // Place businesses whose address has not been looked up yet, a few at a time.
  useEffect(() => {
    if (data.pending === 0) return;
    let stop = false;
    (async () => {
      setPlacing(true);
      for (let i = 0; i < 200 && !stop; i++) {
        const res = await geocodePendingAction();
        if (!res.ok) {
          setPlaceError(res.error);
          break;
        }
        if (res.data.stalled) {
          setPlaceError("The map lookup is not answering right now. Open the map again later to place the rest.");
          break;
        }
        if (res.data.placed || res.data.notFound) router.refresh();
        if (res.data.left === 0) break;
      }
      if (!stop) setPlacing(false);
    })();
    return () => {
      stop = true;
    };
    // Runs once per page load. router.refresh() brings new pins without restarting the loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function focus(p: Point) {
    setSelectedId(p.id);
    mapRef.current?.flyTo([p.lat, p.lng], Math.max(mapRef.current.getZoom(), 16), { duration: 0.6 });
  }

  function nearMe() {
    setLocError("");
    if (!("geolocation" in navigator)) return setLocError("This browser cannot share your location.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setMe(here);
        mapRef.current?.flyTo([here.lat, here.lng], 15, { duration: 0.6 });
      },
      (err) => {
        setLocating(false);
        setLocError(err.code === err.PERMISSION_DENIED ? "Location is blocked. Allow it for this site in your browser settings." : "Could not find your location. Try again.");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }

  function logVisit(p: Point) {
    const f = new FormData();
    f.set("contactId", p.id);
    f.set("type", "note");
    f.set("body", "Stopped by in person");
    act(() => logActivityAction(f));
  }

  const ownerOptions = [
    { value: "all", label: canSeeAll ? "Everyone" : "All I can see" },
    { value: meId, label: "Mine" },
    ...members.filter((m) => m.id !== meId).map((m) => ({ value: m.id, label: m.name })),
  ];

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end" wrap="wrap">
        <div>
          <Title order={1} fz={30}>Map</Title>
          <Text c="dimmed" size="sm">
            {visible.length} of {data.points.length} on the map
          </Text>
        </div>
        <Group gap="xs">
          {canSeeAll && members.length > 1 && (
            <Select aria-label="Whose businesses" data={ownerOptions} value={owner} onChange={(v) => setOwner(v ?? "all")} allowDeselect={false} w={160} />
          )}
          <Button onClick={nearMe} loading={locating} variant="filled">Near me</Button>
        </Group>
      </Group>

      <Chip.Group multiple value={shown} onChange={setShown}>
        <Group gap={6}>
          {stages.map((s) => (
            <Chip key={s.id} value={s.id} size="sm" variant="outline">
              <Group gap={6} wrap="nowrap">
                <span style={{ width: 10, height: 10, borderRadius: 99, background: s.color, display: "inline-block" }} />
                {s.label} ({counts.get(s.id) ?? 0})
              </Group>
            </Chip>
          ))}
          <Button size="compact-sm" variant="subtle" onClick={() => setShown(shown.length === stages.length ? [] : stages.map((s) => s.id))}>
            {shown.length === stages.length ? "Hide all" : "Show all"}
          </Button>
        </Group>
      </Chip.Group>

      {placing && (
        <Alert variant="light" icon={<Loader size="xs" />}>
          Placing {data.pending} {data.pending === 1 ? "address" : "addresses"} on the map. Pins appear as they are found.
        </Alert>
      )}
      {placeError && <Alert color="red" variant="light">{placeError}</Alert>}
      {locError && <Alert color="red" variant="light">{locError}</Alert>}

      <div style={{ display: "grid", gap: 16 }} className="md:grid-cols-[1fr_320px]">
        <div style={{ position: "relative" }}>
          <div ref={boxRef} style={{ height: "min(62dvh, 640px)", minHeight: 360, borderRadius: 12, overflow: "hidden", zIndex: 0 }} aria-label="Map of businesses" role="region" />
          {selected && (
            <Paper shadow="md" radius="md" p="md" withBorder style={{ position: "absolute", left: 10, right: 10, bottom: 10, zIndex: 1000, maxWidth: 440 }}>
              <Group justify="space-between" align="flex-start" wrap="nowrap">
                <div style={{ minWidth: 0 }}>
                  <Anchor component={Link} href={`/businesses/${selected.id}`} fw={700} fz="lg" c="var(--fg)">{selected.name}</Anchor>
                  <Group gap={6} mt={4}>
                    <Badge color={stageOf.get(selected.stageId)?.color} variant="filled" size="sm" autoContrast>{stageOf.get(selected.stageId)?.label}</Badge>
                    {selected.niche && <Text size="xs" c="dimmed">{selected.niche}</Text>}
                    {me && <Text size="xs" c="dimmed">{formatMiles(distanceMiles(me, selected))}</Text>}
                  </Group>
                </div>
                <CloseButton aria-label="Close" onClick={() => setSelectedId(null)} />
              </Group>
              {(selected.contactName || selected.contactRole) && (
                <Text size="sm" mt="xs">{[selected.contactName, selected.contactRole].filter(Boolean).join(", ")}</Text>
              )}
              <Text size="sm" c="dimmed">{selected.address}</Text>
              {selected.lastActivityOn && <Text size="xs" c="dimmed" mt={2}>Last activity {selected.lastActivityOn}</Text>}
              <Group gap="xs" mt="sm">
                <Button component="a" href={directionsHref(selected)} target="_blank" rel="noopener noreferrer" size="xs">Directions</Button>
                {selected.phone && (
                  <Button component="a" href={`tel:${selected.phone}`} size="xs" variant="light" leftSection={<IconPhone />}>Call</Button>
                )}
                <Button size="xs" variant="light" onClick={() => logVisit(selected)} loading={acting}>Log visit</Button>
              </Group>
              <Select
                mt="sm"
                size="xs"
                label="Stage"
                data={stages.map((s) => ({ value: s.id, label: s.label }))}
                value={selected.stageId}
                allowDeselect={false}
                disabled={acting}
                onChange={(v) => v && v !== selected.stageId && act(() => moveStageAction(selected.id, v), () => router.refresh())}
              />
            </Paper>
          )}
        </div>

        <Paper withBorder radius="md" style={{ overflow: "hidden" }}>
          <Text fw={700} size="sm" px="md" py="xs" style={{ borderBottom: "1px solid var(--border)" }}>
            {me ? "Closest first" : "Businesses"}
          </Text>
          <ScrollArea.Autosize mah="min(62dvh, 640px)">
            {listed.length === 0 && <Text c="dimmed" size="sm" p="md">Nothing to show with these filters.</Text>}
            {listed.slice(0, LIST_MAX).map((p) => (
              <UnstyledButton
                key={p.id}
                onClick={() => focus(p)}
                w="100%"
                px="md"
                py={8}
                style={{ borderBottom: "1px solid var(--border)", background: p.id === selectedId ? "var(--surface-2)" : undefined }}
              >
                <Group gap="sm" wrap="nowrap">
                  <span style={{ width: 10, height: 10, borderRadius: 99, background: stageOf.get(p.stageId)?.color, flexShrink: 0 }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <Text size="sm" fw={600} truncate>{p.name}</Text>
                    <Text size="xs" c="dimmed" truncate>{stageOf.get(p.stageId)?.label}{p.contactName ? `, ${p.contactName}` : ""}</Text>
                  </div>
                  {p.miles != null && <Text size="xs" c="dimmed">{formatMiles(p.miles)}</Text>}
                </Group>
              </UnstyledButton>
            ))}
            {listed.length > LIST_MAX && <Text c="dimmed" size="xs" p="sm">Showing {LIST_MAX} of {listed.length}. Zoom in or filter to narrow it down.</Text>}
          </ScrollArea.Autosize>
        </Paper>
      </div>

      {(data.noAddress > 0 || data.notFound > 0) && (
        <Paper withBorder radius="md" p="md">
          {data.noAddress > 0 && (
            <Text size="sm">
              {data.noAddress} {data.noAddress === 1 ? "business has" : "businesses have"} no address yet. Add one on the business page, or import a sheet with an Address column.
            </Text>
          )}
          {data.notFound > 0 && (
            <details style={{ marginTop: data.noAddress > 0 ? 8 : 0 }}>
              <summary style={{ cursor: "pointer" }}>
                <Text span size="sm" fw={600}>{data.notFound} {data.notFound === 1 ? "address" : "addresses"} could not be found. Check the spelling.</Text>
              </summary>
              <Stack gap={4} mt="xs">
                {data.missing.map((m) => (
                  <Group key={m.id} gap="xs" wrap="nowrap">
                    <Anchor component={Link} href={`/businesses/${m.id}`} size="sm" fw={600}>{m.name}</Anchor>
                    <Anchor href={mapSearchHref(m.address)} target="_blank" rel="noopener noreferrer" size="xs" c="dimmed" truncate>{m.address}</Anchor>
                  </Group>
                ))}
              </Stack>
            </details>
          )}
        </Paper>
      )}
    </Stack>
  );
}
