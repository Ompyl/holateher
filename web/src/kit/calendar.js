// Month calendar popup for picking a day (always 6 rows, so it keeps its height while paging months).

/**
 * Render a calendar into `el` (an element with class "cal panel").
 * @param {HTMLElement} el
 * @param {{month: string, selected?: string, today: string, min?: string, max?: string, has?: (iso: string) => boolean}} o  ISO days / "YYYY-MM";
 *   has: only these days can be picked (days with data)
 */
export function renderCalendar(el, o) {
  const [y, m] = o.month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const startDow = (first.getUTCDay() + 6) % 7, days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const title = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(first);
  let h = `<div class="calhd"><button data-m="-1" aria-label="Previous month">‹</button><span>${title}</span>` +
    `<button data-m="1" aria-label="Next month">›</button></div><div class="calgrid">` +
    ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map(d => `<span class="dow">${d}</span>`).join("") + "<span></span>".repeat(startDow);
  for (let d = 1; d <= days; d++) {
    const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const ok = (!o.min || iso >= o.min) && (!o.max || iso <= o.max) && (!o.has || o.has(iso));
    h += `<button class="${iso === o.selected ? "sel" : ""} ${iso === o.today ? "today" : ""}" ${ok ? `data-d="${iso}"` : "disabled"}>${d}</button>`;
  }
  h += "<span></span>".repeat(42 - startDow - days);
  el.innerHTML = h + "</div>";
}

/**
 * Wire a day button to a calendar popup.
 * @param {HTMLElement} btn
 * @param {HTMLElement} cal
 * @param {{current: () => string, today: () => string, min?: () => string, max?: () => string, has?: (iso: string) => boolean, onPick: (iso: string) => void}} o
 */
export function attachCalendar(btn, cal, o) {
  let month = null;
  const draw = () => renderCalendar(cal, { month, selected: o.current(), today: o.today(), min: o.min?.(), max: o.max?.(), has: o.has });
  btn.addEventListener("click", e => {
    e.stopPropagation();
    if (cal.classList.toggle("open")) { month = (o.current() || o.today()).slice(0, 7); draw(); }
  });
  cal.addEventListener("click", e => {
    e.stopPropagation();
    const b = /** @type {HTMLElement} */ (e.target).closest("button"); if (!b) return;
    if (b.dataset.m) {
      const d = new Date(month + "-15T12:00:00Z"); d.setUTCMonth(d.getUTCMonth() + +b.dataset.m);
      month = d.toISOString().slice(0, 7); draw();
    }
    if (b.dataset.d) { cal.classList.remove("open"); o.onPick(b.dataset.d); }
  });
  document.addEventListener("click", () => cal.classList.remove("open"));
}
