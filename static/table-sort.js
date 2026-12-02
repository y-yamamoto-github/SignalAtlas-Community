(() => {
  "use strict";

  const collator = new Intl.Collator("ja", { numeric: true });

  function create(columns, initialKey = null, initialDirection = "ascending") {
    let active = columns.find((column) => column.key === initialKey);
    let direction = initialDirection;

    function order(rows) {
      if (!active) return [...rows];
      const items = rows.map((row) => {
        const value = active.value(row);
        const missing = value == null || (typeof value === "number" && !Number.isFinite(value))
          || (typeof value === "string" && !value.trim());
        return { row, value, missing };
      });
      items.sort((a, b) => {
        if (a.missing || b.missing) return Number(a.missing) - Number(b.missing);
        const result = typeof a.value === "number"
          ? a.value - b.value
          : collator.compare(a.value, b.value);
        return direction === "ascending" ? result : -result;
      });
      return items.map((item) => item.row);
    }

    function header(row, onChange) {
      const cells = columns.map((column) => {
        const cell = document.createElement("th");
        cell.scope = "col";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "table-sort-button";
        button.dataset.sortKey = column.key;
        button.textContent = column.label;
        const indicator = document.createElement("span");
        indicator.className = "table-sort-indicator";
        indicator.setAttribute("aria-hidden", "true");
        button.append(indicator);
        cell.append(button);

        button.onclick = () => {
          direction = nextDirection(column);
          active = column;
          refresh();
          onChange();
        };
        return { column, cell, button, indicator };
      });
      function nextDirection(column) {
        if (active !== column) return column.direction ?? "ascending";
        return direction === "ascending" ? "descending" : "ascending";
      }
      function refresh() {
        for (const { column, cell, button, indicator } of cells) {
          const selected = active === column;
          if (selected) cell.setAttribute("aria-sort", direction);
          else cell.removeAttribute("aria-sort");
          indicator.textContent = selected ? (direction === "ascending" ? "↑" : "↓") : "↕";
          const next = nextDirection(column) === "ascending" ? "昇順" : "降順";
          button.title = column.label + "を" + next + "に並べ替え";
        }
      }
      refresh();
      row.replaceChildren(...cells.map(({ cell }) => cell));
    }

    return { header, order, get key() { return active?.key ?? null; } };
  }

  window.AtlasTableSort = Object.freeze({ create });
})();
