// embarch-ui Atlas tab: the way to the old floor map and back.
//
// `map-on` on the panel shows the map (atlas.js) in place of the views of
// atlas-facts.js. A link with a parameter of the map's own opens the map;
// `#atlas?view=map` opens it plainly. Nothing else knows of this file: it is
// deleted together with the map.

(function () {
  "use strict";

  const panel = document.querySelector('.tab-panel[data-tab="atlas"]');
  const map = panel && panel.querySelector(".atlas");
  if (!map) return;

  function button(text, title, on, parent) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn atlas-switch";
    b.textContent = text;
    b.title = title;
    b.addEventListener("click", function () {
      show(on);
      other[on ? "map" : "facts"].focus();
    });
    parent.appendChild(b);
    return b;
  }

  function show(on) { panel.classList.toggle("map-on", on); }

  const other = {
    facts: button("Old map", "The floor map of a 0.x atlas (graph.json)", true, document.getElementById("af-end")),
    map: button("Close the old map", "Back to the atlas", false, map.querySelector(".atlas-toolbar")),
  };

  document.addEventListener("embarch:route", function (ev) {
    const d = ev.detail || {}, params = d.params || {};
    if (d.tab === "atlas" && Object.keys(params).length) show(!params.ask);
  });
})();
