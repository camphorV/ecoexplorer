(() => {
  const planner = document.querySelector("#planner");
  const byId = (id) => document.getElementById(id);
  const csrf = document.querySelector('meta[name="csrf-token"]').content;
  const form = byId("route-form");
  const mapElement = byId("map");
  const result = byId("route-result");
  const routeStatus = byId("route-status");
  const tripStatus = byId("trip-status");
  const tripStart = byId("start-trip");
  const tripFinish = byId("finish-trip");
  const photoForm = byId("photo-form");
  const example = JSON.parse(planner.dataset.example);
  const sample = {
    start: { label: "Manipal Lake", coords: example.start },
    end: { label: "End Point Park", coords: example.end },
  };
  const fields = { start: byId("start-point"), end: byId("end-point") };
  let points = { ...sample };
  let selectPoint = "end";
  let map;
  let routeLayer;
  let markers;
  let routeRequest;
  let planned = false;
  let trip = JSON.parse(planner.dataset.trip);
  let tripBusy = false;
  let mapTilesLoaded = false;
  let timer;

  function status(element, message = "", error = false) {
    if (!element) return;
    element.textContent = message;
    element.hidden = !message;
    element.classList.toggle("is-error", error);
  }

  async function post(url, payload, signal) {
    const headers = { "X-CSRF-Token": csrf };
    let body = payload;
    if (!(payload instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(payload);
    }
    const response = await fetch(url, { method: "POST", body, headers, signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
    return data;
  }

  function coordinateText(coords) {
    return coords.map((value) => value.toFixed(5)).join(", ");
  }

  function readPoint(key) {
    const value = fields[key].value.trim();
    if (value === points[key].label) return points[key].coords;
    const coordinate = value.match(/^([+-]?\d{1,3}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)$/);
    if (!coordinate) return null;
    const lat = Number(coordinate[1]);
    const lng = Number(coordinate[2]);
    return Math.abs(lat) <= 85 && Math.abs(lng) <= 180 ? [lat, lng] : null;
  }

  function setPoint(key, coords, label = coordinateText(coords)) {
    points[key] = { label, coords };
    fields[key].value = label;
    fields[key].setCustomValidity("");
  }

  function formatTimer(seconds) {
    const elapsed = Math.max(0, Math.floor(seconds));
    return [Math.floor(elapsed / 3600), Math.floor((elapsed % 3600) / 60), elapsed % 60]
      .map((part) => String(part).padStart(2, "0")).join(":");
  }

  function renderTrip() {
    if (!tripStart) return;
    const active = Boolean(trip && !trip.finished_at);
    const clock = byId("trip-timer");
    tripStart.hidden = active;
    tripStart.disabled = !planned || tripBusy;
    tripFinish.hidden = !active;
    tripFinish.disabled = tripBusy;
    clock.hidden = !active;
    photoForm.hidden = !trip || Boolean(trip.has_photo);
    const photoLink = byId("photo-saved");
    photoLink.hidden = !trip?.has_photo;
    if (trip?.has_photo) photoLink.href = planner.dataset.viewPhoto.replace("/0/photo", "/" + trip.id + "/photo");
    window.clearInterval(timer);
    if (active) {
      const tick = () => { clock.textContent = formatTimer(Date.now() / 1000 - trip.started_at); };
      tick();
      timer = window.setInterval(tick, 1000);
    }
  }

  function clearRoute() {
    routeRequest?.abort();
    routeRequest = null;
    planned = false;
    result.hidden = true;
    routeLayer?.clearLayers();
    form.querySelector('[type="submit"]').disabled = false;
    renderTrip();
    status(routeStatus);
  }

  function drawMarkers(fit = false) {
    if (!map) return;
    markers.clearLayers();
    const coords = [];
    for (const key of ["start", "end"]) {
      const point = readPoint(key);
      if (!point) continue;
      coords.push(point);
      const marker = L.marker(point, {
        icon: L.divIcon({
          className: "route-marker " + key,
          html: key === "start" ? "A" : "B",
          iconSize: [30, 30],
          iconAnchor: [15, 15],
        }),
        keyboard: false,
        interactive: false,
      });
      markers.addLayer(marker);
    }
    if (fit && coords.length === 2) map.fitBounds(coords, { padding: [55, 55], maxZoom: 16 });
  }

  function updateMapLabel() {
    const isExample = fields.start.value === sample.start.label && fields.end.value === sample.end.label;
    byId("map-label").querySelector("span").textContent = isExample ? "Manipal, Karnataka" : "Route map";
  }

  function drawExample() {
    if (!map) return;
    const mode = new FormData(form).get("mode");
    L.polyline(example.routes[mode].points, { color: "#316348", weight: 5, opacity: .8 }).addTo(routeLayer);
  }

  if (window.L) {
    mapElement.replaceChildren();
    map = L.map(mapElement, { zoomControl: false, scrollWheelZoom: false }).setView([13.3574, 74.7858], 14);
    L.control.zoom({ position: "topright" }).addTo(map);
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>',
      maxZoom: 19,
    }).addTo(map);
    tiles.on("loading", () => { mapTilesLoaded = false; });
    tiles.on("tileload", () => { mapTilesLoaded = true; });
    tiles.on("load", () => {
      mapElement.classList.toggle("tiles-unavailable", !mapTilesLoaded);
      byId("map-notice").hidden = mapTilesLoaded;
    });
    routeLayer = L.layerGroup().addTo(map);
    markers = L.layerGroup().addTo(map);
    map.on("click", ({ latlng }) => {
      const longitude = ((((latlng.lng + 180) % 360) + 360) % 360) - 180;
      setPoint(selectPoint, [latlng.lat, longitude]);
      selectPoint = selectPoint === "start" ? "end" : "start";
      clearRoute();
      drawMarkers();
      updateMapLabel();
    });
    map.attributionControl.addAttribution('<a href="https://routing.openstreetmap.de/about.html">OSRM sample</a>');
    drawMarkers(true);
    drawExample();
  } else {
    mapElement.querySelector(".map-placeholder").textContent = "Map unavailable. Enter coordinates to estimate a trip.";
  }

  for (const [key, field] of Object.entries(fields)) {
    field.addEventListener("focus", () => { selectPoint = key; });
    field.addEventListener("input", () => {
      field.setCustomValidity("");
      clearRoute();
      drawMarkers();
      updateMapLabel();
    });
  }
  form.querySelectorAll('[name="mode"]').forEach((input) => input.addEventListener("change", () => {
    clearRoute();
    if (fields.start.value === sample.start.label && fields.end.value === sample.end.label) drawExample();
  }));

  byId("reset").addEventListener("click", () => {
    for (const key of ["start", "end"]) {
      setPoint(key, sample[key].coords, sample[key].label);
    }
    selectPoint = "end";
    clearRoute();
    drawMarkers(true);
    drawExample();
    updateMapLabel();
  });

  byId("locate").addEventListener("click", () => {
    if (!navigator.geolocation) {
      status(routeStatus, "Location access is unavailable. Pick a starting point on the map instead.", true);
      return;
    }
    const locate = byId("locate");
    locate.disabled = true;
    status(routeStatus, "Finding your location…");
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      locate.disabled = false;
      if (Math.abs(coords.latitude) > 85) {
        status(routeStatus, "Your location is outside the map’s supported range.", true);
        return;
      }
      setPoint("start", [coords.latitude, coords.longitude], "My location");
      clearRoute();
      drawMarkers(true);
      updateMapLabel();
      selectPoint = "end";
    }, () => {
      locate.disabled = false;
      status(routeStatus, "Couldn’t get your location. Pick a starting point on the map instead.", true);
    }, { timeout: 10000, maximumAge: 60000 });
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearRoute();
    const start = readPoint("start");
    const end = readPoint("end");
    if (!start || !end) {
      const field = start ? fields.end : fields.start;
      field.setCustomValidity("Select a point on the map or enter latitude, longitude.");
      field.reportValidity();
      return;
    }
    const submit = event.submitter || form.querySelector('[type="submit"]');
    const controller = new AbortController();
    routeRequest = controller;
    submit.disabled = true;
    status(routeStatus, "Planning your trip…");
    try {
      const route = await post(planner.dataset.route, { start, end, mode: new FormData(form).get("mode") }, controller.signal);
      if (controller !== routeRequest) return;
      const estimate = route.kind === "estimate";
      const isSample = route.kind === "sample";
      byId("route-distance").textContent = route.distance < 1000
        ? Math.round(route.distance) + " m"
        : (route.distance / 1000).toFixed(1) + " km";
      const minutes = Math.max(1, Math.round(route.duration / 60));
      byId("route-time").textContent = minutes >= 60
        ? Math.floor(minutes / 60) + " h " + minutes % 60 + " min"
        : minutes + " min";
      byId("route-kind").textContent = estimate ? "Straight-line estimate" : isSample ? "OpenStreetMap sample" : "OpenRouteService";
      const steps = route.steps.map((step) => {
        const item = document.createElement("li");
        item.textContent = step;
        return item;
      });
      byId("route-steps").replaceChildren(...steps);
      byId("directions").hidden = !steps.length;
      byId("directions").open = false;
      result.hidden = false;
      if (map) {
        const line = L.polyline(route.points, {
          color: "#316348", weight: 5, opacity: .9, dashArray: estimate ? "8 10" : null,
        }).addTo(routeLayer);
        map.invalidateSize({ pan: false });
        map.fitBounds(line.getBounds(), { padding: [50, 50], maxZoom: 16 });
      }
      planned = true;
      renderTrip();
      status(routeStatus, estimate
        ? "This estimate follows a straight line. Use marked paths for your trip."
        : isSample ? "Sample route through Manipal." : "Route found. Open the directions for the full trip.");
    } catch (error) {
      if (error.name !== "AbortError") status(routeStatus, error.message, true);
    } finally {
      if (controller === routeRequest) {
        routeRequest = null;
        submit.disabled = false;
      }
    }
  });

  async function tripAction(action) {
    tripBusy = true;
    renderTrip();
    const submit = photoForm.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await action();
    } catch (error) {
      status(tripStatus, error.message, true);
    } finally {
      tripBusy = false;
      submit.disabled = false;
      renderTrip();
    }
  }

  if (tripStart) {
    renderTrip();
    tripStart.addEventListener("click", () => tripAction(async () => {
      trip = await post(planner.dataset.start, {});
      photoForm.reset();
      status(tripStatus, "Trip started. Have a good journey!");
    }));
    tripFinish.addEventListener("click", () => tripAction(async () => {
      const started = await post(planner.dataset.finish, { trip_id: trip.id });
      trip = { ...trip, ...started };
      byId("coin-count").textContent = started.coins;
      status(tripStatus, "Trip finished in " + formatTimer(started.finished_at - started.started_at) + ". You earned 5 EcoCoins.");
    }));
    photoForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!trip || tripBusy) return;
      const photo = byId("selfie").files[0];
      if (!photo || photo.size >= 8 * 1024 * 1024 - 4096) {
        status(tripStatus, "Choose a photo under 8 MB.", true);
        return;
      }
      tripAction(async () => {
        const payload = new FormData(photoForm);
        payload.set("trip_id", trip.id);
        const { coins } = await post(planner.dataset.photo, payload);
        trip.has_photo = true;
        photoForm.reset();
        byId("coin-count").textContent = coins;
        status(tripStatus, "Photo saved. You earned 5 EcoCoins.");
      });
    });
  }
})();
