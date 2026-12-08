let loaded;
async function sdk() {
  if (!loaded)
    loaded = (async () => {
      const res = await fetch("/api/config");
      if (!res.ok) throw Error("Map configuration unavailable from the server.");
      const { arcgisKey } = await res.json();
      if (!arcgisKey) throw Error("The map needs an ArcGIS browser key.");
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = "https://js.arcgis.com/4.34/esri/themes/light/main.css";
      document.head.append(css);
      await new Promise((ok, no) => {
        const s = document.createElement("script");
        s.src = "https://js.arcgis.com/4.34/";
        s.onload = ok;
        s.onerror = () => no(Error("Map service unavailable"));
        document.head.append(s);
      });
      const mods = await new Promise((ok, no) =>
        window.require(
          [
            "esri/config",
            "esri/Map",
            "esri/views/MapView",
            "esri/layers/GraphicsLayer",
            "esri/Graphic",
          ],
          (...x) => ok(x),
          no,
        ),
      );
      mods[0].apiKey = arcgisKey;
      return mods;
    })().catch((e) => {
      loaded = null;
      throw e;
    });
  return loaded;
}
export async function mountMap(el, point, click) {
  const [, ArcMap, View, Layer, Graphic] = await sdk();
  if (!el.isConnected) return null;
  const layer = new Layer(),
    players = new Layer(),
    view = new View({
      container: el,
      map: new ArcMap({ basemap: "arcgis/streets", layers: [layer, players] }),
      center: point || [-98, 39],
      zoom: point ? 16 : 3,
      popup: { dockEnabled: false },
      ui: { components: ["zoom", "attribution"] },
    });
  try {
    await view.when();
  } catch (e) {
    view.destroy();
    throw Error(
      e?.message?.includes("key")
        ? "ArcGIS rejected the browser key. Check its deployed-site referrer."
        : "ArcGIS could not load the basemap. Check the browser console and key permissions.",
    );
  }
  const graphic = (geometry, symbol, title, content) =>
    new Graphic({
      geometry,
      symbol,
      attributes: { label: title, detail: content },
      popupTemplate: {
        title: "{label}",
        content: [
          {
            type: "fields",
            fieldInfos: [{ fieldName: "detail", label: "Details" }],
          },
        ],
      },
    });
  const pt = (p) => ({ type: "point", longitude: p[0], latitude: p[1] });
  const marker = (p, color, name, detail, size = 12) =>
    graphic(
      pt(p),
      {
        type: "simple-marker",
        color,
        size,
        outline: { color: "white", width: 2 },
      },
      name,
      detail,
    );
  const polygon = (rings, title) =>
    graphic(
      { type: "polygon", rings, spatialReference: { wkid: 4326 } },
      {
        type: "simple-fill",
        color: [45, 140, 112, 0.09],
        outline: { color: "#13816c", width: 2 },
      },
      title,
      "Play boundary",
    );
  if (click)
    view.on("click", (e) => {
      if (e.mapPoint) click([e.mapPoint.longitude, e.mapPoint.latitude]);
    });
  const tracked = new Map();
  let lastBoundary, lastZones;
  return {
    destroy: () => view.destroy(),
    center: (p) => view.goTo({ center: p, zoom: 16 }).catch(() => {}),
    draw(c, me, marks = {}) {
      const g = [];
      if (click || c.boundary !== lastBoundary || c.zones !== lastZones) {
        if (c.boundary?.[0]?.length >= 3)
          g.push(polygon(c.boundary, "Field boundary"));
        else
          for (const p of c.boundary?.[0] || [])
            g.push(marker(p, "#13816c", "Boundary vertex", "Field edge", 7));
        function circle(p, r, color, title, detail) {
          const ring = Array.from({ length: 41 }, (_, i) => {
            const a = (i * Math.PI) / 20;
            return [
              p[0] +
                (r * Math.cos(a)) /
                  (111195 * Math.max(0.01, Math.cos((p[1] * Math.PI) / 180))),
              p[1] + (r * Math.sin(a)) / 111195,
            ];
          });
          g.push(
            graphic(
              {
                type: "polygon",
                rings: [ring],
                spatialReference: { wkid: 4326 },
              },
              {
                type: "simple-fill",
                color,
                outline: { color: "#55766b", width: 1 },
              },
              title,
              detail,
            ),
          );
        }
        for (const z of c.zones || []) {
          circle(
            z.pos,
            z.radius,
            [244, 175, 49, 0.19],
            z.kind,
            "Objective area",
          );
          g.push(
            marker(
              z.pos,
              "#bf7827",
              z.kind,
              z.radius + " m interaction radius",
            ),
          );
        }
        layer.removeAll();
        layer.addMany(g);
        lastBoundary = c.boundary;
        lastZones = c.zones;
      }
      const visible = new Set();
      function place(id, position, kind, name) {
        visible.add(id);
        let item = tracked.get(id);
        if (
          item &&
          item.kind === kind &&
          item.name === name &&
          item.x === position[0] &&
          item.y === position[1]
        )
          return;
        const heat = kind === "Heatmap";
        let shape;
        if (heat) {
          const ring = Array.from({ length: 41 }, (_, i) => {
            const a = (i * Math.PI) / 20;
            return [
              position[0] +
                (100 * Math.cos(a)) /
                  (111195 *
                    Math.max(0.01, Math.cos((position[1] * Math.PI) / 180))),
              position[1] + (100 * Math.sin(a)) / 111195,
            ];
          });
          shape = graphic(
            {
              type: "polygon",
              rings: [ring],
              spatialReference: { wkid: 4326 },
            },
            {
              type: "simple-fill",
              color: [226, 124, 49, 0.28],
              outline: { color: "#99653b", width: 1 },
            },
            "Activity",
            "Approximate player area",
          );
        } else
          shape = marker(
            position,
            id === "self" ? "#12695d" : "#963f54",
            name,
            id === "self" ? "Latest device location" : "Visible player",
            id === "self" ? 15 : 12,
          );
        if (item && item.kind === kind && item.name === name)
          item.graphic.geometry = shape.geometry;
        else {
          if (item) players.remove(item.graphic);
          players.add(shape);
          item = { graphic: shape, kind, name };
        }
        Object.assign(item, { x: position[0], y: position[1] });
        tracked.set(id, item);
      }
      for (const [id, m] of Object.entries(marks))
        if (m.pos) place(id, m.pos, m.level, m.name);
      if (me) place("self", me, "Exact", "Your position");
      for (const [id, item] of tracked)
        if (!visible.has(id)) {
          players.remove(item.graphic);
          tracked.delete(id);
        }
    },
  };
}
export async function parks(name, center) {
  const q = new URLSearchParams({
    where: name
      ? "UPPER(NAME) LIKE '%" + name.toUpperCase().replaceAll("'", "''") + "%'"
      : "1=1",
    outFields: "NAME",
    outSR: "4326",
    geometryPrecision: "5",
    returnGeometry: "true",
    resultRecordCount: "8",
    f: "json",
  });
  if (center) {
    q.set(
      "geometry",
      [center[0] - 0.2, center[1] - 0.2, center[0] + 0.2, center[1] + 0.2].join(
        ",",
      ),
    );
    q.set("geometryType", "esriGeometryEnvelope");
    q.set("inSR", "4326");
    q.set("spatialRel", "esriSpatialRelIntersects");
  }
  const r = await fetch(
    "https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/USA_Detailed_Parks/FeatureServer/0/query?" +
      q,
  );
  const data = await r.json();
  if (data.error || !r.ok)
    throw Error("Park search unavailable. Draw a boundary or try again.");
  return data.features || [];
}
