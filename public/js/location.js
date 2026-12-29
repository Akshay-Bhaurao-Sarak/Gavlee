(() => {
  const dialog = document.getElementById("locationDialog");
  if (dialog) {
    const form = dialog.querySelector("form");
    const editor = form.querySelector(".location-editor");
    const save = editor.querySelector(".save-location");
    const reset = form.querySelector('[value="reset"]');
    for (const choice of form.querySelectorAll("[data-mode]")) {
      choice.addEventListener("click", () => {
        editor.disabled = editor.hidden = false;
        if (reset) reset.disabled = true;
        save.value = choice.dataset.mode;
        save.textContent = save.value === "home" ? "Save home address" : "Drop here for this order";
        editor.querySelector("[name=location]").focus();
      });
    }
    dialog.addEventListener("close", () => {
      form.reset();
      editor.querySelector("[name=location]").dispatchEvent(new Event("input"));
      editor.disabled = editor.hidden = true;
      if (reset) reset.disabled = false;
      form.querySelector("[role=alert]").textContent = "";
    });
    document.querySelector(".nav-location").addEventListener("click", () => dialog.showModal());
    dialog.querySelector(".close-location").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", e => { if (e.target === dialog) dialog.close(); });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const button = event.submitter;
      if (!button) return;
      const body = Object.fromEntries(new FormData(form));
      body.action = button.value;
      button.disabled = true;
      try {
        const response = await fetch(form.getAttribute("action"), {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        if (response.redirected) return location.assign(response.url);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not save this location.");
        location.reload();
      } catch (error) {
        form.querySelector("[role=alert]").textContent = error.message;
      } finally { button.disabled = false; }
    });
  }

  const { key, mapId } = document.currentScript.dataset;
  let loader;
  function loadGoogleMaps() {
    if (!loader) loader = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      window.gavleeMapsReady = () => resolve(window.google.maps);
      window.gm_authFailure = () => window.dispatchEvent(new Event("gavleeMapsFailed"));
      script.onerror = reject;
      script.src = "https://maps.googleapis.com/maps/api/js?" + new URLSearchParams({
        key, loading: "async", callback: "gavleeMapsReady", libraries: "marker", v: "weekly",
      });
      document.head.append(script);
    });
    return loader;
  }

  const savedMap = document.getElementById("deliveryMap");
  if (savedMap && key) {
    const fallback = savedMap.nextElementSibling;
    let failed = false;
    function useEmbed() {
      failed = true;
      savedMap.hidden = true;
      fallback.hidden = false;
    }
    window.addEventListener("gavleeMapsFailed", useEmbed);
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      loadGoogleMaps().then(async maps => {
        const { lat, lng, point } = savedMap.dataset;
        const center = lat && lng ? { lat: Number(lat), lng: Number(lng) }
          : (await new maps.Geocoder().geocode({ address: point, region: "IN" })).results[0].geometry.location;
        if (failed) return;
        savedMap.hidden = false;
        const map = new maps.Map(savedMap, {
          center, mapId, zoom: lat ? 17 : 14, mapTypeId: "hybrid",
          tilt: 0, streetViewControl: false, clickableIcons: false,
        });
        new maps.marker.AdvancedMarkerElement({ map, position: center, title: "Delivery location" });
        new maps.TrafficLayer().setMap(map);
        fallback.hidden = true;
      }).catch(useEmbed);
    });
    observer.observe(savedMap.parentElement);
  }

  let nextListId = 0;
  for (const box of document.querySelectorAll(".place-fields")) {
    const input = box.querySelector("[name=location]");
    const selectedPoint = box.querySelector("[name=selectedPoint]");
    const list = box.querySelector(".place-options");
    const street = box.querySelector("[name=address]");
    const status = box.querySelector(".place-result");
    const container = box.querySelector(".place-map");
    const preview = box.querySelector(".place-satellite");
    const adjust = box.querySelector(".adjust-place");
    const find = box.querySelector(".find-place");
    let map, marker, version = 0, fallback = !key;
    let position = box.dataset.lat ? { lat: Number(box.dataset.lat), lng: Number(box.dataset.lng) } : null;

    function satellite() {
      const params = new URLSearchParams({ t: "h", output: "embed", z: position ? 17 : 4 });
      if (position) params.set("q", position.lat + "," + position.lng);
      else params.set("ll", "22,79");
      preview.src = "https://www.google.com/maps?" + params;
      preview.hidden = false;
      container.hidden = true;
      adjust.hidden = !window.L;
      adjust.textContent = position ? "Adjust pin" : "Choose on map";
    }

    function selectPoint(lat, lng, label = "") {
      const point = "@" + lat.toFixed(6) + "," + lng.toFixed(6);
      input.value = label || point;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      selectedPoint.value = point;
      search();
    }

    // Without a browser key, the embedded satellite preview cannot report clicks.
    // Use a separate point picker, then reopen Google Maps at the verified pin.
    adjust.addEventListener("click", () => {
      if (!container.hidden) return satellite();
      preview.hidden = true;
      container.hidden = false;
      adjust.textContent = "Satellite view";
      if (!map) {
        map = L.map(container, { scrollWheelZoom: false, worldCopyJump: true });
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Photon',
        }).addTo(map);
        map.on("click", event => {
          const { lat, lng } = event.latlng.wrap();
          selectPoint(lat, lng);
        });
      }
      map.invalidateSize().setView(position || [22, 79], position ? 17 : 4);
      if (marker) marker.remove();
      if (position) {
        marker = L.marker(position, { draggable: true }).addTo(map);
        marker.on("dragend", () => {
          const { lat, lng } = marker.getLatLng().wrap();
          selectPoint(lat, lng);
        });
      }
    });

    function pin() {
      if (!position) return;
      if (fallback) return satellite();
      if (!map || !position) return;
      map.setCenter(position);
      map.setZoom(Math.max(18, map.getZoom() || 0));
      if (!marker) {
        marker = new google.maps.marker.AdvancedMarkerElement({
          map, position, gmpDraggable: true, title: "Drag to adjust delivery location",
        });
        marker.addListener("dragend", () => selectPoint(marker.position.lat, marker.position.lng));
      } else marker.position = position;
    }

    function usePreview() {
      if (fallback) return;
      fallback = true;
      map = marker = null;
      container.replaceChildren();
      if (position && !container.hidden) satellite();
    }
    window.addEventListener("gavleeMapsFailed", usePreview);
    async function showMap() {
      if (!position || !box.clientWidth) return;
      if (fallback) return satellite();
      container.hidden = false;
      if (map) return pin();
      try {
        const maps = await loadGoogleMaps();
        if (fallback || !position || container.hidden || map) return;
        map = new maps.Map(container, {
          center: position || { lat: 22, lng: 79 }, zoom: position ? 18 : 4,
          mapId, mapTypeId: "hybrid", streetViewControl: false,
          mapTypeControl: false, tilt: 0, clickableIcons: false,
        });
        map.addListener("click", event => selectPoint(event.latLng.lat(), event.latLng.lng()));
        pin();
      } catch { usePreview(); }
    }
    let pendingVersion;
    async function search() {
      if (pendingVersion === version) return;
      const current = ++version;
      pendingVersion = current;
      status.textContent = "Checking location…";
      try {
        const response = await fetch("/locations", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ location: selectedPoint.value || input.value }),
        });
        const data = await response.json();
        if (current !== version) return;
        if (response.status === 422 && location.pathname === "/account/signup" && !box.closest("dialog")) {
          location.replace("/outside-delivery-area");
          return;
        }
        if (!response.ok) throw new Error(data.error);
        if (input.value.startsWith("@")) input.value = data.area;
        position = { lat: data.lat, lng: data.lng };
        const display = selectedPoint.value ? input.value : data.area;
        status.textContent = display + (fallback ? " · Use Adjust pin to refine the location." : " · Drag the pin to refine the location.");
        showMap();
      } catch (error) {
        if (version === current) status.textContent = error.message;
      } finally {
        if (pendingVersion === current) pendingVersion = undefined;
      }
    }
    input.addEventListener("input", event => {
      selectedPoint.value = "";
      closeOptions();
      if (key && !fallback && event.isTrusted && !event.isComposing && input.value.trim().length >= 3) {
        timer = setTimeout(suggest, 300);
      }
      version++;
      // Don't carry the previous building number over to a new map selection.
      if (box.closest("dialog") && input.value !== input.defaultValue && street.value === street.defaultValue) {
        street.value = "";
      }
      position = null;
      if (marker) {
        if (fallback) marker.remove();
        else marker.map = null;
        marker = null;
      }
      container.hidden = preview.hidden = adjust.hidden = true;
      status.textContent = "Select Show on map to check this location.";
    });
    let timer, token, predictions = [], active = -1, request = 0;
    list.id = "place-options-" + ++nextListId;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", list.id);
    input.setAttribute("aria-expanded", "false");

    function closeOptions() {
      clearTimeout(timer);
      request++;
      predictions = [];
      active = -1;
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }

    async function suggest() {
      const id = ++request;
      const query = input.value.trim();
      try {
        const maps = await loadGoogleMaps();
        const places = await maps.importLibrary("places");
        if (id !== request) return;
        token ||= new places.AutocompleteSessionToken();
        const result = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: query, includedRegionCodes: ["in"], sessionToken: token,
        });
        if (id !== request || document.activeElement !== input) return;
        predictions = result.suggestions.map(item => item.placePrediction).filter(Boolean);
        if (!predictions.length) return;
        predictions.forEach((prediction, index) => {
          const row = document.createElement("div");
          row.id = list.id + "-" + index;
          row.setAttribute("role", "option");
          row.setAttribute("aria-selected", "false");
          const name = document.createElement("strong");
          name.textContent = prediction.mainText?.text || prediction.text.text;
          const area = document.createElement("small");
          area.textContent = prediction.secondaryText?.text || "";
          row.append(name, area);
          row.addEventListener("click", () => choose(prediction));
          list.append(row);
        });
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
      } catch {
        if (id === request) status.textContent = "Suggestions unavailable. Enter a location and select Show on map.";
      }
    }

    async function choose(prediction) {
      closeOptions();
      token = null;
      input.value = prediction.text.text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const current = version;
      status.textContent = "Finding the selected place…";
      try {
        const place = prediction.toPlace();
        await place.fetchFields({ fields: ["location"] });
        if (current !== version) return;
        selectPoint(place.location.lat(), place.location.lng(), prediction.text.text);
      } catch {
        if (current === version) search();
      }
    }

    list.addEventListener("mousedown", event => event.preventDefault());
    input.addEventListener("blur", closeOptions);
    input.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (event.key === "Escape" && !list.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeOptions();
      } else if (predictions.length && ["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        active = active < 0 ? (step === 1 ? 0 : predictions.length - 1)
          : (active + step + predictions.length) % predictions.length;
        Array.from(list.children).forEach((row, i) => row.setAttribute("aria-selected", String(active === i)));
        const row = list.children[active];
        input.setAttribute("aria-activedescendant", row.id);
        row.scrollIntoView({ block: "nearest" });
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (active >= 0) choose(predictions[active]);
        else { closeOptions(); search(); }
      }
    });
    input.addEventListener("change", event => {
      if (event.isTrusted && input.value.trim() && !position && !selectedPoint.value) search();
    });
    find.addEventListener("click", search);
  }
})();
